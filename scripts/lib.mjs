// Pure state logic for dev recording. No OBS or filesystem side effects here,
// so it can be unit-tested; rec.mjs wires it to OBS and disk.

export const IDLE_MS = 30 * 60 * 1000; // a session with no activity for this long stops counting
export const GRACE_SEC = 10 * 60; // wait after the last session ends before stopping

export function emptyState() {
  return { sessions: {}, owned: false, prevProfile: null, prevScene: null, disabled: false };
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

// recording: whether OBS is recording now. Returns 'start' | 'stop' | 'none'.
// Only a recording this tool started is ever stopped; a recording Chowderr
// started by hand is left alone.
export function decide(state, recording) {
  const active = Object.keys(state.sessions).length > 0;
  if (state.disabled) return state.owned && recording ? 'stop' : 'none';
  if (active && !recording) return 'start';
  if (!active && recording && state.owned) return 'stop';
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
