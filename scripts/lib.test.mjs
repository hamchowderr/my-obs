import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, touchSession, removeSession, pruneIdle, decide, finishedFiles, newestFile, objectKey, IDLE_MS, callApp, inCall, CALL_TTL_MS } from './lib.mjs';

const T = 1_700_000_000_000;

test('first session starts recording; nothing happens while already recording', () => {
  const s = touchSession(emptyState(), 'a', null, T);
  assert.equal(decide(s, false), 'start');
  assert.equal(decide(s, true), 'none');
});

test('two sessions share one recording; stop only after the last ends', () => {
  const s = touchSession(touchSession(emptyState(), 'a', null, T), 'b', null, T);
  s.owned = true;
  removeSession(s, 'a');
  assert.equal(decide(s, true), 'none');
  removeSession(s, 'b');
  assert.equal(decide(s, true), 'stop');
});

test('a recording started by hand is never stopped', () => {
  const s = emptyState();
  s.owned = false;
  assert.equal(decide(s, true), 'none');
  s.disabled = true;
  assert.equal(decide(s, true), 'none');
});

test('off stops our recording and blocks starts', () => {
  const s = touchSession(emptyState(), 'a', null, T);
  s.disabled = true;
  assert.equal(decide(s, false), 'none');
  s.owned = true;
  assert.equal(decide(s, true), 'stop');
});

test('idle sessions drop out unless the transcript is still being written', () => {
  const s = touchSession(touchSession(emptyState(), 'idle', '/t/idle', T), 'busy', '/t/busy', T);
  const now = T + IDLE_MS + 1000;
  pruneIdle(s, now, (p) => (p === '/t/busy' ? now - 5000 : T));
  assert.deepEqual(Object.keys(s.sessions), ['busy']);
});

test('a session whose Claude process has exited drops out at once', () => {
  const s = touchSession(touchSession(emptyState(), 'dead', null, T, 111), 'live', null, T, 222);
  pruneIdle(s, T + 1000, () => null, IDLE_MS, (pid) => pid === 222);
  assert.deepEqual(Object.keys(s.sessions), ['live']);
});

test('upload skips the file being written and fresh files', () => {
  const now = T;
  const files = [
    { path: 'old', mtime: now - 3_600_000 },
    { path: 'mid', mtime: now - 600_000 },
    { path: 'current', mtime: now - 1000 },
  ];
  assert.deepEqual(finishedFiles(files, true, now).map((f) => f.path), ['old', 'mid']);
  assert.deepEqual(finishedFiles(files, false, now).map((f) => f.path), ['old', 'mid']);
  assert.deepEqual(finishedFiles([{ path: 'x', mtime: now - 600_000 }], true, now), []);
});

test('object key is dated by local write time', () => {
  const m = new Date(2026, 11, 7, 9, 0).getTime();
  assert.equal(objectKey('2026-12-07 09-00-00.mp4', m), '2026/12/07/2026-12-07 09-00-00.mp4');
});


test('call apps are recognised; dictation, OBS and Claude are not calls', () => {
  assert.equal(callApp(['obs64', 'Zoom']), 'Zoom');
  assert.equal(callApp(['chrome.exe']), 'chrome');
  assert.equal(callApp(['ms-teams']), 'ms-teams');
  assert.equal(callApp(['msedgewebview2']), 'msedgewebview2');
  assert.equal(callApp(['Wispr Flow', 'obs64', 'claude', 'ffmpeg']), null);
  assert.equal(callApp([]), null);
  assert.equal(callApp(['']), null);
});

test('a call pauses my-obs recording and the end of the call resumes it', () => {
  const s = touchSession(emptyState(), 'a', null, T);
  s.owned = true; s.callSeen = T;
  assert.equal(decide(s, true, false, T + 1000), 'pause');
  assert.equal(decide(s, true, true, T + 1000), 'none');
  s.callSeen = null;
  assert.equal(decide(s, true, true, T + 1000), 'resume');
  assert.equal(decide(s, true, false, T + 1000), 'none');
});

test('nothing starts during a call; a call report expires if the watcher stops reporting', () => {
  const s = touchSession(emptyState(), 'a', null, T);
  s.callSeen = T;
  assert.equal(decide(s, false, false, T + 1000), 'none');
  assert.equal(inCall(s, T + CALL_TTL_MS + 1), false);
  assert.equal(decide(s, false, false, T + CALL_TTL_MS + 1), 'start');
});

test('a recording started by hand is never paused; sessions ending during a call still stop', () => {
  const s = touchSession(emptyState(), 'a', null, T);
  s.callSeen = T; s.owned = false;
  assert.equal(decide(s, true, false, T + 1000), 'none');
  removeSession(s, 'a'); s.owned = true;
  assert.equal(decide(s, true, true, T + 1000), 'stop');
});
import { hookInput, findAncestor, TOOL_PROCESS } from './lib.mjs';

test('hook input from each CLI maps to one session id and transcript', () => {
  assert.deepEqual(hookInput('claude', { session_id: 'a', transcript_path: 't' }), { id: 'a', transcript: 't' });
  assert.deepEqual(hookInput('codex', { session_id: 'a', transcript_path: 't' }), { id: 'codex:a', transcript: 't' });
  assert.deepEqual(hookInput('cursor', { conversation_id: 'c' }), { id: 'cursor:c', transcript: null });
  assert.deepEqual(hookInput('copilot', { sessionId: 's', transcriptPath: 'p' }), { id: 'copilot:s', transcript: 'p' });
  assert.deepEqual(hookInput('gemini', {}), { id: null, transcript: null });
});

test('the owning CLI process is found by walking up from the hook', () => {
  const procs = [
    { ProcessId: 1, ParentProcessId: 0, Name: 'explorer.exe' },
    { ProcessId: 2, ParentProcessId: 1, Name: 'WindowsTerminal.exe' },
    { ProcessId: 3, ParentProcessId: 2, Name: 'node.exe', CommandLine: 'node C:/npm/node_modules/@google/gemini-cli/dist/index.js' },
    { ProcessId: 4, ParentProcessId: 3, Name: 'cmd.exe' },
    { ProcessId: 5, ParentProcessId: 4, Name: 'node.exe', CommandLine: 'node hook-launcher.mjs start --tool gemini' },
    { ProcessId: 6, ParentProcessId: 2, Name: 'codex.exe' },
    { ProcessId: 7, ParentProcessId: 6, Name: 'pwsh.exe' },
    { ProcessId: 8, ParentProcessId: 7, Name: 'node.exe', CommandLine: 'node hook-launcher.mjs start --tool codex' },
  ];
  assert.equal(findAncestor(procs, 5, TOOL_PROCESS.gemini), 3);
  assert.equal(findAncestor(procs, 8, TOOL_PROCESS.codex), 6);
  assert.equal(findAncestor(procs, 8, TOOL_PROCESS.gemini), null);
  assert.equal(findAncestor([{ ProcessId: 9, ParentProcessId: 9, Name: 'x' }], 9, () => false), null);
});

import { isHeadless } from './lib.mjs';

test('scripted CLI runs are recognised as headless', () => {
  assert.equal(isHeadless('codex', 'C:\\x\\codex.exe exec --skip-git-repo-check "hi"'), true);
  assert.equal(isHeadless('codex', 'C:\\x\\codex.exe'), false);
  assert.equal(isHeadless('codex', 'C:\\x\\codex.exe resume'), false);
  assert.equal(isHeadless('gemini', 'node C:/npm/gemini-cli/dist/index.js -p "hi"'), true);
  assert.equal(isHeadless('gemini', 'node C:/npm/gemini-cli/dist/index.js'), false);
});

test('Grok Build: owning process and scripted runs', () => {
  const procs = [
    { ProcessId: 1, ParentProcessId: 0, Name: 'pwsh.exe' },
    { ProcessId: 2, ParentProcessId: 1, Name: 'grok.exe', CommandLine: 'grok' },
    { ProcessId: 3, ParentProcessId: 2, Name: 'node.exe', CommandLine: 'node hook-launcher.mjs start --tool grok' },
  ];
  assert.equal(findAncestor(procs, 3, TOOL_PROCESS.grok), 2);
  assert.equal(isHeadless('grok', 'C:\\Users\\x\\.grok\\bin\\grok.exe -p "explain"'), true);
  assert.equal(isHeadless('grok', 'C:\\Users\\x\\.grok\\bin\\grok.exe --single "explain"'), true);
  assert.equal(isHeadless('grok', 'C:\\Users\\x\\.grok\\bin\\grok.exe'), false);
  assert.deepEqual(hookInput('grok', { sessionId: 'g1', hookEventName: 'SessionStart' }), { id: 'grok:g1', transcript: null });
});

import { obsConfigDirs, defaultObsPath, pickCaptureKind, recFormat, parsePs } from './lib.mjs';

test('OBS config folder per platform', () => {
  assert.deepEqual(obsConfigDirs('win32', { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'C:\\Users\\x'), ['C:\\Users\\x\\AppData\\Roaming\\obs-studio']);
  assert.deepEqual(obsConfigDirs('darwin', {}, '/Users/x'), ['/Users/x/Library/Application Support/obs-studio']);
  assert.deepEqual(obsConfigDirs('linux', {}, '/home/x'), ['/home/x/.config/obs-studio', '/home/x/.var/app/com.obsproject.Studio/config/obs-studio']);
  assert.equal(obsConfigDirs('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/x')[0], '/cfg/obs-studio');
  assert.equal(defaultObsPath('darwin'), '/Applications/OBS.app');
  assert.equal(defaultObsPath('linux'), 'obs');
});

test('screen capture kind: best available for the platform', () => {
  assert.equal(pickCaptureKind(['image_source', 'monitor_capture', 'window_capture']), 'monitor_capture');
  assert.equal(pickCaptureKind(['screen_capture', 'display_capture']), 'screen_capture');
  assert.equal(pickCaptureKind(['xshm_input', 'pipewire-screen-capture-source']), 'pipewire-screen-capture-source');
  // OBS 32.2 on Linux X11 lists its screen capture as xshm_input_v2, even with unversioned: true.
  assert.equal(pickCaptureKind(['image_source', 'color_source', 'xshm_input_v2', 'pipewire-camera-source', 'v4l2_input']), 'xshm_input_v2');
  assert.equal(pickCaptureKind(['image_source']), null);
});

test('recording format by OBS version', () => {
  assert.equal(recFormat('33.0.3'), 'hybrid_mp4');
  assert.equal(recFormat('30.2.0'), 'hybrid_mp4');
  assert.equal(recFormat('30.1.2'), 'fragmented_mp4');
  assert.equal(recFormat('29.1.3'), 'mkv');
});

test('ps output becomes the process list findAncestor reads', () => {
  const comm = '    1     0 /sbin/launchd\n  500     1 /Applications/Some App.app/Contents/MacOS/Some App\n  610   500 codex\n  611   610 node\n';
  const args = '    1 /sbin/launchd\n  500 /Applications/Some App.app/Contents/MacOS/Some App\n  610 codex exec "hi"\n  611 node /x/hook-launcher.mjs start --tool codex\n';
  const procs = parsePs(comm, args);
  assert.equal(procs.length, 4);
  assert.deepEqual(procs[1], { ProcessId: 500, ParentProcessId: 1, Name: 'Some App', CommandLine: '/Applications/Some App.app/Contents/MacOS/Some App' });
  assert.deepEqual(procs[2], { ProcessId: 610, ParentProcessId: 500, Name: 'codex', CommandLine: 'codex exec "hi"' });
});

import { chapterName } from './lib.mjs';

test('chapter names: project, event and tool, never the prompt', () => {
  assert.equal(chapterName('claude', 'start', 'C:\\Users\\x\\code\\my-obs'), 'my-obs · session start · Claude Code');
  assert.equal(chapterName('codex', 'touch', '/home/x/code/api/'), 'api · prompt · Codex');
  assert.equal(chapterName('grok', 'touch', null), 'prompt · Grok Build');
  assert.equal(chapterName('newtool', 'start', '/x'), 'x · session start · newtool');
});

test('newestFile picks the file written last, not the first of the recording', () => {
  const files = [
    { path: 'a/2026-12-18 12-09-34.mp4', mtime: 1000 },
    { path: 'a/2026-12-18 16-09-36.mp4', mtime: 5000 },
    { path: 'a/2026-12-18 13-09-36.mp4', mtime: 2000 },
  ];
  assert.equal(newestFile(files).path, 'a/2026-12-18 16-09-36.mp4');
  assert.equal(newestFile([]), null);
});
