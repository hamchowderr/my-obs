import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, touchSession, removeSession, pruneIdle, decide, finishedFiles, objectKey, IDLE_MS, callApp, inCall, CALL_TTL_MS } from './lib.mjs';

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