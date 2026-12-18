// Pure state logic for dev recording. No OBS or filesystem side effects here,
// so it can be unit-tested; rec.mjs wires it to OBS and disk.

export const IDLE_MS = 30 * 60 * 1000; // a session with no activity for this long stops counting
export const GRACE_SEC = 10 * 60; // wait after the last session ends before stopping

export function emptyState() {
  return { sessions: {}, owned: false, prevProfile: null, prevScene: null, disabled: false, callSeen: null, callApp: null };
}

export function touchSession(state, id, transcript, now, pid = null) {
  if (!id) return state;
  const prev = state.sessions[id] || {};
  state.sessions[id] = { transcript: transcript || prev.transcript || null, lastSeen: now, pid: pid || prev.pid || null };
  return state;
}

export function removeSession(state, id) {
  delete state.sessions[id];
  return state;
}

// Drop sessions with no activity for idleMs. Activity = the later of the last hook
// event and the transcript file's last write (a long agent run keeps writing it).
// A session whose Claude Code process (CLAUDE_PID) has exited is dropped at once:
// SessionEnd does not fire when a terminal is closed or Claude crashes.
// mtimeOf(path) returns ms or null; isAlive(pid) returns a boolean.
export function pruneIdle(state, now, mtimeOf, idleMs = IDLE_MS, isAlive = () => true) {
  for (const [id, s] of Object.entries(state.sessions)) {
    if (s.pid && !isAlive(s.pid)) { delete state.sessions[id]; continue; }
    const m = s.transcript ? mtimeOf(s.transcript) : null;
    const last = Math.max(s.lastSeen || 0, m || 0);
    if (now - last > idleMs) delete state.sessions[id];
  }
  return state;
}

// ---- calls ----
// Programs that hold the microphone during a call. Browsers count because Google
// Meet (and any web call) runs in them; msedgewebview2 hosts the Teams app.
// Dictation tools (Wispr Flow) and OBS itself are not calls.
export const CALL_TTL_MS = 3 * 60 * 1000; // the watcher re-reports a call every minute
const CALL_APP = /^(zoom|cpthost|ms-teams|teams|msteams|msedgewebview2|chrome|msedge|firefox|brave|arc|opera|vivaldi|slack|discord|webex|ciscocollabhost|skype|whatsapp|signal|gotomeeting|g2m)/i;

// names: process names holding the mic now. Returns the first call app, or null.
export function callApp(names) {
  return names.map((n) => String(n).trim().replace(/\.exe$/i, '')).find((n) => n && CALL_APP.test(n)) || null;
}

export function inCall(state, now, ttl = CALL_TTL_MS) {
  return Boolean(state.callSeen && now - state.callSeen < ttl);
}

// recording/paused: OBS's record state now. Returns 'start' | 'stop' | 'pause' | 'resume' | 'none'.
// Only a recording this tool started is ever stopped or paused; a recording
// Chowderr started by hand is left alone. Nothing starts during a call, and a
// my-obs recording pauses for the call and resumes after it.
export function decide(state, recording, paused = false, now = Date.now()) {
  const active = Object.keys(state.sessions).length > 0;
  const call = inCall(state, now);
  if (state.disabled) return state.owned && recording ? 'stop' : 'none';
  if (!active && recording && state.owned) return 'stop';
  if (active && !recording) return call ? 'none' : 'start';
  if (recording && state.owned && call && !paused) return 'pause';
  if (recording && state.owned && !call && paused) return 'resume';
  return 'none';
}

// Upload candidates: finished recordings only. Skip anything written in the last
// settleMs, and while recording skip the newest file (the one OBS is writing).
// files: [{ path, mtime }]
export function finishedFiles(files, recording, now, settleMs = 120000) {
  const sorted = [...files].sort((a, b) => a.mtime - b.mtime);
  const pool = recording ? sorted.slice(0, -1) : sorted;
  return pool.filter((f) => now - f.mtime > settleMs);
}

// R2 object key: YYYY/MM/DD/<file name>, dated by the file's local write time.
export function objectKey(name, mtime) {
  const d = new Date(mtime);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}/${name}`;
}

// ---- other AI CLIs ----
// Each CLI sends its own hook payload. Returns { id, transcript } with the
// session id prefixed by the tool, so sessions from different tools never clash.
export function hookInput(tool, p = {}) {
  const id = p.session_id || p.sessionId || p.conversation_id || p.conversationId || null;
  const transcript = p.transcript_path || p.transcriptPath || null;
  return { id: id && tool !== 'claude' ? `${tool}:${id}` : id, transcript };
}

// procs: [{ ProcessId, ParentProcessId, Name, CommandLine }]. Walks up from pid and
// returns the first ancestor pid that test(proc) accepts, or null.
export function findAncestor(procs, pid, test) {
  const byId = new Map(procs.map((p) => [p.ProcessId, p]));
  const seen = new Set();
  let cur = byId.get(pid);
  while (cur && !seen.has(cur.ProcessId)) {
    seen.add(cur.ProcessId);
    const parent = byId.get(cur.ParentProcessId);
    if (parent && test(parent)) return parent.ProcessId;
    cur = parent;
  }
  return null;
}

// The process that owns a session for each CLI (Windows process names).
export const TOOL_PROCESS = {
  codex: (p) => /^codex(\.exe)?$/i.test(p.Name),
  gemini: (p) => /^node(\.exe)?$/i.test(p.Name) && /gemini/i.test(p.CommandLine || ''),
  // grok.exe is a copy of agent-host.exe, which can also run hooks from its daemon
  grok: (p) => /^(grok|agent-host)(\.exe)?$/i.test(p.Name),
};

// Scripted runs are not someone working: `codex exec ...`, `gemini -p ...` / `--prompt`.
export function isHeadless(tool, commandLine) {
  if (tool === 'codex') return /(^|\s)(exec|e)(\s|$)/.test(commandLine);
  if (tool === 'gemini') return /(^|\s)(-p|--prompt)(\s|=|$)/.test(commandLine);
  if (tool === 'grok') return /(^|\s)(-p|--print|--prompt)(\s|=|$)/.test(commandLine);
  return false;
}
