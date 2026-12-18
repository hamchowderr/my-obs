#!/usr/bin/env node
// my-obs Claude Code hook. Wired in hooks/hooks.json:
//   SessionStart -> start, UserPromptSubmit -> touch (resumes after an idle stop), SessionEnd -> end
// Must stay fast (SessionEnd has a 1.5 s budget): edit the session list,
// spawn `rec.mjs reconcile` detached, print nothing, exit 0.

import fs from 'node:fs';
import { readState, writeState, spawnDetached, log } from './rec.mjs';
import { touchSession, removeSession } from './lib.mjs';

const mode = process.argv[2];
// Cloud sessions run on a remote machine with no OBS.
if (process.env.CLAUDE_CODE_REMOTE === 'true') process.exit(0);
// Headless runs (claude -p, SDK) are scripts, not someone working. Measured on
// Claude Code 2.1.348: they carry CLAUDE_CODE_ENTRYPOINT=sdk-* and
// CLAUDE_CODE_SESSION_ATTENDED=0; the interactive CLI has cli / 1. Undocumented.
if (/^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT || '') || process.env.CLAUDE_CODE_SESSION_ATTENDED === '0') process.exit(0);
let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}

try {
  const s = readState();
  const known = Boolean(s.sessions[input.session_id]);
  if (mode === 'end') removeSession(s, input.session_id);
  else touchSession(s, input.session_id, input.transcript_path, Date.now(), Number(process.env.CLAUDE_PID) || null);
  writeState(s);
  // touch only needs OBS when this session had dropped out (idle) or nothing is recording
  if (mode !== 'touch' || !known || !s.owned) spawnDetached(['reconcile']);
} catch (e) {
  try { log(`hook ${mode} error: ${e.message}`); } catch {}
}
process.exit(0);

