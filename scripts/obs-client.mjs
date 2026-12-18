// Minimal obs-websocket v5 client on Node's built-in WebSocket (Node 22+).
// Protocol: https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md
// Hello (op 0) -> Identify (op 1) -> Identified (op 2); Request (op 6) -> RequestResponse (op 7).

import crypto from 'node:crypto';

const sha256b64 = (s) => crypto.createHash('sha256').update(s).digest('base64');

// auth = base64(sha256(base64(sha256(password + salt)) + challenge))
export function authString(password, salt, challenge) {
  return sha256b64(sha256b64(password + salt) + challenge);
}

export async function connectObs({ host = '127.0.0.1', port = 4455, password, timeoutMs = 3000 } = {}) {
  const ws = new WebSocket(`ws://${host}:${port}`, 'obswebsocket.json');
  const pending = new Map();
  let nextId = 1;

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error('OBS websocket: connect timeout')); }, timeoutMs);
    ws.onerror = () => { clearTimeout(timer); reject(new Error('OBS websocket: not reachable')); };
    ws.onclose = (e) => { clearTimeout(timer); reject(new Error(`OBS websocket closed (${e.code} ${e.reason || ''})`.trim())); };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.op === 0) {
        const d = { rpcVersion: 1, eventSubscriptions: 0 };
        const a = msg.d.authentication;
        if (a) {
          if (!password) { reject(new Error('OBS websocket needs a password')); ws.close(); return; }
          d.authentication = authString(password, a.salt, a.challenge);
        }
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (msg.op === 2) {
        clearTimeout(timer);
        resolve();
      }
    };
  });

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.op !== 7) return;
    const p = pending.get(msg.d.requestId);
    if (!p) return;
    pending.delete(msg.d.requestId);
    const st = msg.d.requestStatus;
    if (st.result) p.resolve(msg.d.responseData || {});
    else p.reject(new Error(`${msg.d.requestType} failed (${st.code}${st.comment ? `: ${st.comment}` : ''})`));
  };
  ws.onclose = () => { for (const p of pending.values()) p.reject(new Error('OBS websocket closed')); pending.clear(); };

  return {
    call(requestType, requestData) {
      const requestId = String(nextId++);
      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
      });
    },
    disconnect() { try { ws.close(); } catch {} },
  };
}
