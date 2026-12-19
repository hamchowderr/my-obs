import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bmpMaxLuma, isBlackFrame, staleMonitorFix } from './lib.mjs';
import { checkCapture } from './capture.mjs';

// 24-bit BMP, w x h, every pixel [b,g,r]; optional one lit pixel at (0,0).
function bmp(w, h, bgr = [0, 0, 0], lit = null) {
  const row = Math.ceil((w * 3) / 4) * 4, size = 54 + row * h, b = Buffer.alloc(size);
  b.write('BM', 0, 'latin1'); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b.set(bgr, 54 + y * row + x * 3);
  if (lit) b.set(lit, 54);
  return b;
}
const dataUrl = (buf) => `data:image/bmp;base64,${buf.toString('base64')}`;

const OLD = 'DISPLAY#LEN&0', NEW = 'DISPLAY#LEN&2';
function fakeObs({ width = 0, kind = 'monitor_capture', current = OLD, monitors = [NEW], shot = bmp(64, 36) } = {}) {
  const calls = [];
  const settings = { monitor_id: current };
  return {
    calls, settings,
    async call(type, d) {
      calls.push([type, d]);
      switch (type) {
        case 'GetSceneItemList': return { sceneItems: [
          { sourceName: 'Screen', inputKind: kind, sceneItemEnabled: true, sceneItemTransform: { sourceWidth: width } },
          { sourceName: 'Computer Audio', inputKind: 'wasapi_output_capture', sceneItemEnabled: true, sceneItemTransform: { sourceWidth: 0 } },
        ] };
        case 'GetInputSettings': return { inputSettings: { ...settings } };
        case 'GetInputPropertiesListPropertyItems': return { propertyItems: monitors.map((v) => ({ itemEnabled: true, itemName: `: 1920x1200 @ 0,0 (${v})`, itemValue: v })) };
        case 'SetInputSettings': Object.assign(settings, d.inputSettings); width = 1920; return {};
        case 'GetSourceScreenshot': return { imageData: dataUrl(settings.monitor_id === current && width === 0 ? bmp(64, 36) : shot) };
        default: throw new Error(`unexpected ${type}`);
      }
    },
  };
}

test('bmpMaxLuma reads 24-bit BMPs with row padding', () => {
  assert.equal(bmpMaxLuma(bmp(3, 2)), 0);
  assert.ok(Math.abs(bmpMaxLuma(bmp(3, 2, [0, 0, 0], [255, 255, 255])) - 255) < 0.01);
  assert.throws(() => bmpMaxLuma(Buffer.from('not an image')), /not a BMP/);
});

test('isBlackFrame: all black is black; one lit pixel or a dark theme is not', () => {
  assert.equal(isBlackFrame(bmp(64, 36)), true);
  assert.equal(isBlackFrame(bmp(64, 36, [0, 0, 0], [200, 200, 200])), false);
  assert.equal(isBlackFrame(bmp(64, 36, [30, 30, 30])), false);
});

test('staleMonitorFix switches only when the saved monitor is gone and exactly one is listed', () => {
  const item = (v) => ({ itemEnabled: true, itemValue: v });
  assert.equal(staleMonitorFix(OLD, [item(NEW)]), NEW);
  assert.equal(staleMonitorFix(NEW, [item(NEW)]), null);
  assert.equal(staleMonitorFix(OLD, [item(NEW), item('DISPLAY#OTHER')]), null);
  assert.equal(staleMonitorFix(OLD, []), null);
});

test('a source that lost its monitor is switched to the only monitor and the picture is checked again', async () => {
  const obs = fakeObs({ shot: bmp(64, 36, [40, 40, 40], [255, 255, 255]) });
  const r = await checkCapture(obs, 'Screen Only', { settleMs: 0 });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.fixed.length, 1);
  assert.match(r.fixed[0], /"Screen" had lost its monitor; switched it to 1920x1200/);
  assert.equal(obs.settings.monitor_id, NEW);
});

test('with several monitors a dead source is reported, not guessed', async () => {
  const obs = fakeObs({ monitors: [NEW, 'DISPLAY#OTHER'] });
  const r = await checkCapture(obs, 'Screen Only', { settleMs: 0 });
  assert.deepEqual(r.fixed, []);
  assert.ok(r.warnings.some((w) => /"Screen" captures nothing/.test(w)));
  assert.ok(r.warnings.some((w) => /is black/.test(w)));
  assert.ok(!obs.calls.some(([t]) => t === 'SetInputSettings'));
});

test('a working capture produces no warning and changes nothing', async () => {
  const obs = fakeObs({ width: 1920, current: NEW, shot: bmp(64, 36, [20, 20, 20], [230, 230, 230]) });
  const r = await checkCapture(obs, 'Screen Only', { settleMs: 0 });
  assert.deepEqual(r, { warnings: [], fixed: [] });
  assert.ok(!obs.calls.some(([t]) => t === 'SetInputSettings' || t === 'GetInputSettings'));
});

test('a black picture is reported even when the source has a size', async () => {
  const obs = fakeObs({ width: 1920, current: NEW });
  const r = await checkCapture(obs, 'Screen Only', { settleMs: 0 });
  assert.deepEqual(r.warnings, ['scene "Screen Only" is black: the recording has no picture']);
});

test('a scene with no screen-capture source is reported', async () => {
  const obs = fakeObs({ kind: 'browser_source', width: 1920, shot: bmp(64, 36, [0, 0, 0], [255, 255, 255]) });
  const r = await checkCapture(obs, 'Screen Only', { settleMs: 0 });
  assert.deepEqual(r.warnings, ['scene "Screen Only" has no enabled screen-capture source']);
});
