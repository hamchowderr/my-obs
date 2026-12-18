import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { authString } from './obs-client.mjs';

test('auth string follows obs-websocket v5: b64(sha256(b64(sha256(pw+salt))+challenge))', () => {
  const h = (s) => crypto.createHash('sha256').update(s).digest('base64');
  assert.equal(authString('pw', 'salt', 'chal'), h(h('pwsalt') + 'chal'));
  assert.notEqual(authString('pw', 'salt', 'chal'), authString('pw', 'salt', 'other'));
});
