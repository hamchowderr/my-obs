// Pure state logic for dev recording. No OBS or filesystem side effects here,
// so it can be unit-tested; rec.mjs wires it to OBS and disk.

import path from 'node:path';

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
// the user started by hand is left alone. Nothing starts during a call, and a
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

// After a split, OBS's StopRecord names the recording's first file, so the file
// just finished is the newest one in the folder.
export function newestFile(files) {
  return files.reduce((best, f) => (!best || f.mtime > best.mtime ? f : best), null);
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

// The process that owns a session for each CLI (process names on Windows, macOS and Linux).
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
  if (tool === 'grok') return /(^|\s)(-p|--single)(\s|=|$)/.test(commandLine);
  return false;
}

// ---- platforms ----
// OBS keeps its config here (first match wins; Flatpak OBS on Linux uses the second).
export function obsConfigDirs(platform, env, home) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  if (platform === 'win32') return [join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'obs-studio')];
  if (platform === 'darwin') return [join(home, 'Library', 'Application Support', 'obs-studio')];
  return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'obs-studio'),
    join(home, '.var', 'app', 'com.obsproject.Studio', 'config', 'obs-studio')];
}

export function defaultObsPath(platform) {
  if (platform === 'win32') return 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe';
  if (platform === 'darwin') return '/Applications/OBS.app';
  return 'obs';
}

// Screen-capture source kinds by platform, best first.
export const CAPTURE_KINDS = ['monitor_capture', 'screen_capture', 'display_capture', 'pipewire-screen-capture-source', 'pipewire-desktop-capture-source', 'xshm_input_v2', 'xshm_input'];
export function pickCaptureKind(kinds) {
  return CAPTURE_KINDS.find((k) => kinds.includes(k)) || null;
}

// Hybrid MP4 arrived in OBS 30.2, fragmented MP4 in 30.0. Older versions record MKV.
export function recFormat(obsVersion) {
  const [maj, min] = String(obsVersion).split('.').map(Number);
  if (maj > 30 || (maj === 30 && min >= 2)) return 'hybrid_mp4';
  if (maj === 30) return 'fragmented_mp4';
  return 'mkv';
}

// `ps -A -o pid=,ppid=,comm=` and `ps -A -o pid=,args=` joined into the
// { ProcessId, ParentProcessId, Name, CommandLine } shape findAncestor reads.
export function parsePs(commOut, argsOut) {
  const args = new Map();
  for (const line of argsOut.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) args.set(Number(m[1]), m[2].trim());
  }
  const procs = [];
  for (const line of commOut.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    procs.push({ ProcessId: pid, ParentProcessId: Number(m[2]), Name: m[3].trim().split('/').pop(), CommandLine: args.get(pid) || '' });
  }
  return procs;
}

// ---- chapters ----
const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', grok: 'Grok Build' };
// Chapter title for a hook event: project folder, event, tool. Never the prompt text,
// which can hold anything the user typed.
export function chapterName(tool, mode, cwd) {
  const project = cwd ? String(cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '';
  const event = mode === 'start' ? 'session start' : 'prompt';
  return [project, event, TOOL_NAMES[tool] || tool].filter(Boolean).join(' · ');
}

// ---- capture check ----
// Brightest pixel in an uncompressed 24- or 32-bit BMP (what OBS returns for imageFormat 'bmp').
export function bmpMaxLuma(buf) {
  if (buf.length < 54 || buf.toString('latin1', 0, 2) !== 'BM') throw new Error('not a BMP');
  const offset = buf.readUInt32LE(10), w = buf.readInt32LE(18), h = Math.abs(buf.readInt32LE(22));
  const bpp = buf.readUInt16LE(28), compression = buf.readUInt32LE(30);
  if ((bpp !== 24 && bpp !== 32) || (compression !== 0 && compression !== 3)) throw new Error(`unsupported BMP (${bpp} bit, compression ${compression})`);
  const px = bpp / 8, row = Math.ceil((w * px) / 4) * 4;
  let max = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = offset + y * row + x * px; // BGR(A)
      const luma = 0.114 * buf[i] + 0.587 * buf[i + 1] + 0.299 * buf[i + 2];
      if (luma > max) max = luma;
    }
  }
  return max;
}

// A real screen always has some lit pixel (text, icons, taskbar); a dead capture is pure black.
export const BLACK_LUMA = 8;
export function isBlackFrame(bmp) {
  return bmpMaxLuma(bmp) <= BLACK_LUMA;
}

// Settings key that names the monitor, for the capture kinds where it is known.
export const MONITOR_PROP = { monitor_capture: 'monitor_id' };

// The monitor to switch a capture source to, or null. Only when the saved one is gone and
// exactly one is listed: with several, picking one would be a guess.
export function staleMonitorFix(current, items) {
  const values = items.filter((i) => i.itemEnabled !== false).map((i) => i.itemValue);
  if (values.includes(current) || values.length !== 1) return null;
  return values[0];
}
