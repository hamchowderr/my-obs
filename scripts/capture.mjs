// Checks that the recording scene really shows the screen. OBS records a black picture
// without any error when a capture source has lost its monitor (a stale monitor ID after
// Windows renumbers a display), so the only proof is the source's size and the picture.

import { CAPTURE_KINDS, MONITOR_PROP, staleMonitorFix, isBlackFrame } from './lib.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns { warnings: [...], fixed: [...] }, plain sentences for rec.log.
export async function checkCapture(obs, sceneName, { settleMs = 1500 } = {}) {
  const warnings = [], fixed = [];
  const { sceneItems } = await obs.call('GetSceneItemList', { sceneName });
  const captures = sceneItems.filter((i) => CAPTURE_KINDS.includes(i.inputKind) && i.sceneItemEnabled);
  if (!captures.length) warnings.push(`scene "${sceneName}" has no enabled screen-capture source`);

  for (const item of captures) {
    const name = item.sourceName;
    if (item.sceneItemTransform?.sourceWidth > 0) continue;
    const prop = MONITOR_PROP[item.inputKind];
    let to = null;
    if (prop) {
      const { inputSettings } = await obs.call('GetInputSettings', { inputName: name });
      const { propertyItems } = await obs.call('GetInputPropertiesListPropertyItems', { inputName: name, propertyName: prop });
      to = staleMonitorFix(inputSettings[prop], propertyItems);
      if (to) {
        await obs.call('SetInputSettings', { inputName: name, inputSettings: { [prop]: to }, overlay: true });
        const label = propertyItems.find((p) => p.itemValue === to)?.itemName?.replace(/^[:\s]+/, '') || 'the only monitor';
        fixed.push(`source "${name}" had lost its monitor; switched it to ${label}`);
      }
    }
    if (!to) warnings.push(`source "${name}" captures nothing (0x0): pick the screen in its OBS properties`);
  }
  if (fixed.length) await pause(settleMs);

  try {
    const shot = await obs.call('GetSourceScreenshot', { sourceName: sceneName, imageFormat: 'bmp', imageWidth: 64, imageHeight: 36 });
    if (isBlackFrame(Buffer.from(shot.imageData.split(',')[1], 'base64'))) {
      warnings.push(`scene "${sceneName}" is black: the recording has no picture`);
    }
  } catch (e) { warnings.push(`could not check the picture: ${e.message}`); }
  return { warnings, fixed };
}
