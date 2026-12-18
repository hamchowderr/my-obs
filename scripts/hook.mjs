#!/usr/bin/env node
// my-obs session hook, shared by every AI CLI:
//   node hook.mjs start|touch|end [--tool claude|codex|gemini|grok]
// start = session started, touch = prompt sent (resumes after an idle stop), end = session ended.
// Claude Code wires it in hooks/hooks.json; `rec.mjs connect <tool>` wires the other CLIs
// through DATA/hook-launcher.mjs. Must stay fast (session-end budgets are 1–3 s): edit the
// session list, spawn `rec.mjs reconcile` detached, exit 0.

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { readState, writeState, spawnDetached, log, rememberPluginRoot } from './rec.mjs';
import { touchSession, removeSession, hookInput, findAncestor, TOOL_PROCESS, isHeadless, parsePs, chapterName } from './lib.mjs';

const mode = process.argv[2];
const ti = process.argv.indexOf('--tool');
const tool = ti > 0 ? process.argv[ti + 1] : 'claude';

function done() {
  // Gemini CLI parses a hook's stdout as JSON; an empty object means "no changes".
  if (tool === 'gemini') process.stdout.write('{}');
  process.exit(0);
}

if (tool === 'claude') {
  // Cloud sessions run on a remote machine with no OBS.
  if (process.env.CLAUDE_CODE_REMOTE === 'true') done();
  // Headless runs (claude -p, SDK) are scripts, not someone working. Measured on
  // Claude Code 2.1.348: they carry CLAUDE_CODE_ENTRYPOINT=sdk-* and
  // CLAUDE_CODE_SESSION_ATTENDED=0; the interactive CLI has cli / 1. Undocumented.
  if (/^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT || '') || process.env.CLAUDE_CODE_SESSION_ATTENDED === '0') done();
}

let payload = {};
try { payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}
const { id, transcript } = hookInput(tool, payload);

function processList() {
  const opts = { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  if (process.platform === 'win32') {
    return JSON.parse(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'], opts).stdout);
  }
  // comm and args are read separately because either can contain spaces
  return parsePs(spawnSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], opts).stdout || '',
    spawnSync('ps', ['-A', '-o', 'pid=,args='], opts).stdout || '');
}

// The process that owns the session, so a closed or crashed window ends it even when
// no session-end hook runs. Claude Code passes CLAUDE_PID; other CLIs are found by
// walking up the process tree (once per session).
// Returns { pid, headless }: headless is true for scripted runs (`codex exec`, `gemini -p`).
function owner() {
  if (tool === 'claude') return { pid: Number(process.env.CLAUDE_PID) || null, headless: false };
  if (!TOOL_PROCESS[tool]) return { pid: null, headless: false };
  try {
    const procs = processList();
    const pid = findAncestor(procs, process.pid, TOOL_PROCESS[tool]);
    const cmd = procs.find((p) => p.ProcessId === pid)?.CommandLine || '';
    return { pid, headless: isHeadless(tool, cmd) };
  } catch { return { pid: null, headless: false }; }
}

try {
  if (tool === 'claude' && mode === 'start') rememberPluginRoot();
  const s = readState();
  const known = Boolean(id && s.sessions[id]);
  const own = mode === 'end' || known ? { pid: null, headless: false } : owner();
  if (own.headless) { log(`hook ${tool} ${mode}: scripted run, not recorded`); done(); }
  if (mode === 'end') removeSession(s, id);
  else touchSession(s, id, transcript, Date.now(), own.pid);
  writeState(s);
  // touch only needs OBS when this session had dropped out (idle) or nothing is recording
  if (mode !== 'touch' || !known || !s.owned) spawnDetached(['reconcile']);
  if (mode !== 'end' && !s.disabled) spawnDetached(['chapter', chapterName(tool, mode, payload.cwd || process.cwd())]);
} catch (e) {
  try { log(`hook ${tool} ${mode} error: ${e.message}`); } catch {}
}
done();
