#!/usr/bin/env node
// my-obs: OBS records the screen while a Claude Code session is active.
//
//   node rec.mjs setup                   create the OBS profile and scene (run once)
//   node rec.mjs status                  what OBS and the tracker think
//   node rec.mjs start | stop            manual override (work outside Claude Code)
//   node rec.mjs off | on                pause auto-recording (sensitive work) / resume it
//   node rec.mjs reconcile [--grace N]   start/stop OBS to match active sessions
//   node rec.mjs upload                  run the upload command on finished recordings
//   node rec.mjs presence-install        Windows: watch for Claude Desktop / claude.ai in the foreground
//   node rec.mjs presence-uninstall      remove that watcher
//   node rec.mjs connect codex|gemini|grok  also record while that AI CLI is in use (disconnect to undo)
//
// Hooks (hook.mjs) only edit the session list and spawn `reconcile` detached,
// because SessionEnd hooks get a 1.5 s budget.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectObs } from './obs-client.mjs';
import { checkCapture } from './capture.mjs';
import crypto from 'node:crypto';
import { emptyState, decide, pruneIdle, finishedFiles, newestFile, objectKey, touchSession, callApp, inCall,
  obsConfigDirs, defaultObsPath, pickCaptureKind, recFormat } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---- data dir + config ----------------------------------------------------------

function dataDir() {
  if (process.env.CLAUDE_PLUGIN_DATA) return process.env.CLAUDE_PLUGIN_DATA;
  // Run by hand or from the skill: find the plugin's data dir (my-obs@<marketplace>).
  const base = path.join(os.homedir(), '.claude', 'plugins', 'data');
  try {
    const hit = fs.readdirSync(base).find((n) => /^my-obs-/.test(n));
    if (hit) return path.join(base, hit);
  } catch {}
  return path.join(os.homedir(), '.claude', 'state', 'my-obs');
}

export const DATA = dataDir();
fs.mkdirSync(DATA, { recursive: true });
const STATE_FILE = path.join(DATA, 'state.json');
const CONFIG_FILE = path.join(DATA, 'config.json');
const LOCK_FILE = path.join(DATA, 'reconcile.lock');
const LOG_FILE = path.join(DATA, 'rec.log');

const DEFAULTS = {
  recording_folder: path.join(os.homedir(), 'Videos', 'Dev Recordings'),
  obs_profile: 'Dev Recording',
  obs_scene: 'Screen Only',
  idle_minutes: 30,
  grace_minutes: 10,
  upload_command: '',
  obs_path: defaultObsPath(process.platform),
};
const WIN = process.platform === 'win32';

// Hooks get userConfig as CLAUDE_PLUGIN_OPTION_<KEY>; save it so the CLI and the
// detached workers (which may run without those vars) see the same values.
function loadConfig() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
  const fromEnv = {};
  for (const k of Object.keys(DEFAULTS)) {
    const v = process.env[`CLAUDE_PLUGIN_OPTION_${k.toUpperCase()}`];
    if (v !== undefined) fromEnv[k] = v;
  }
  if (Object.keys(fromEnv).length) {
    saved = { ...saved, ...fromEnv };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(saved, null, 2));
  }
  const c = { ...DEFAULTS };
  for (const [k, v] of Object.entries(saved)) if (v !== '' && v !== null) c[k] = v;
  c.idle_minutes = Number(c.idle_minutes) || DEFAULTS.idle_minutes;
  c.grace_minutes = Number(c.grace_minutes) >= 0 ? Number(c.grace_minutes) : DEFAULTS.grace_minutes;
  return c;
}

export const CFG = loadConfig();
const OBS_DIRS = obsConfigDirs(process.platform, process.env, os.homedir());
const OBS_CFG = OBS_DIRS.find((d) => fs.existsSync(d)) || OBS_DIRS[0];
const WS_CONFIG = path.join(OBS_CFG, 'plugin_config', 'obs-websocket', 'config.json');

export function log(msg) {
  fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`);
}

export function readState() {
  try { return { ...emptyState(), ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) }; }
  catch { return emptyState(); }
}

export function writeState(s) {
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

const mtimeOf = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return null; } };
// Signal 0 checks existence only. EPERM means the process exists but belongs to someone else.
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Detached, hidden child that outlives the caller (hooks exit immediately).
export function spawnDetached(args) {
  spawn(process.execPath, [path.join(HERE, 'rec.mjs'), ...args], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA },
  }).unref();
}

// ---- other AI CLIs ------------------------------------------------------------------

// Other CLIs call DATA/hook-launcher.mjs, a path that never changes. It imports
// hook.mjs from the plugin root recorded in DATA/plugin-root.txt, which every Claude
// Code session start refreshes, so plugin updates never break their hooks.
const ROOT_FILE = path.join(DATA, 'plugin-root.txt');
const LAUNCHER = path.join(DATA, 'hook-launcher.mjs');
const fwd = (p) => p.replace(/\\/g, '/');

export function rememberPluginRoot() {
  const root = fwd(path.resolve(HERE, '..'));
  try { if (fs.readFileSync(ROOT_FILE, 'utf8').trim() === root) return; } catch {}
  fs.writeFileSync(ROOT_FILE, root);
}

function writeLauncher() {
  rememberPluginRoot();
  fs.writeFileSync(LAUNCHER, `// Written by my-obs (rec.mjs connect). Runs the current my-obs hook.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
process.env.CLAUDE_PLUGIN_DATA = here;
const root = fs.readFileSync(path.join(here, 'plugin-root.txt'), 'utf8').trim();
await import(pathToFileURL(path.join(root, 'scripts', 'hook.mjs')).href);
`);
}

// Where each CLI keeps user-level hooks, its event names and its timeout unit.
const CLIS = {
  codex: {
    file: path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json'),
    events: { SessionStart: 'start', UserPromptSubmit: 'touch', SessionEnd: 'end' },
    timeout: (mode) => (mode === 'end' ? 3 : 10), // seconds; SessionEnd allows at most 3
    after: 'Codex runs new hooks only after you trust them: start codex, type /hooks and trust the three my-obs hooks.',
  },
  gemini: {
    file: path.join(os.homedir(), '.gemini', 'settings.json'),
    events: { SessionStart: 'start', BeforeAgent: 'touch', SessionEnd: 'end' },
    timeout: (mode) => (mode === 'end' ? 3000 : 10000), // milliseconds
    after: 'Restart any open Gemini CLI session.',
  },
  grok: {
    // Grok Build CLI reads every *.json in ~/.grok/hooks, so my-obs owns this whole file.
    file: path.join(os.homedir(), '.grok', 'hooks', 'my-obs.json'),
    ownFile: true,
    events: { SessionStart: 'start', UserPromptSubmit: 'touch', SessionEnd: 'end' },
    timeout: (mode) => (mode === 'end' ? 3 : 10), // seconds
    after: 'Restart any open grok session.',
  },
};
const isOurs = (h) => /hook-launcher\.mjs/.test(h?.command || '');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`${file} is not valid JSON; fix it first (${e.message})`);
  }
}

function writeJsonWithBackup(file, data) {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.before-my-obs`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

// Remove every my-obs hook from a CLI's hooks object, dropping groups left empty.
function stripOurs(hooks = {}) {
  for (const [ev, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    hooks[ev] = groups.map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
  return hooks;
}

function connectCli(tool) {
  const cli = CLIS[tool];
  if (!cli) throw new Error(`unknown tool "${tool}"; supported: ${Object.keys(CLIS).join(', ')}`);
  writeLauncher();
  const cfg = cli.ownFile ? {} : readJson(cli.file);
  cfg.hooks = stripOurs(cfg.hooks || {});
  for (const [ev, mode] of Object.entries(cli.events)) {
    const hook = { type: 'command', command: `node "${fwd(LAUNCHER)}" ${mode} --tool ${tool}`, timeout: cli.timeout(mode) };
    if (tool === 'gemini') hook.name = `my-obs-${mode}`;
    (cfg.hooks[ev] ||= []).push({ hooks: [hook] });
  }
  writeJsonWithBackup(cli.file, cfg);
  log(`connected ${tool} (${cli.file})`);
  console.log(`my-obs hooks added to ${cli.file}. ${cli.after}`);
}

function disconnectCli(tool) {
  const cli = CLIS[tool];
  if (!cli) throw new Error(`unknown tool "${tool}"`);
  if (cli.ownFile) {
    fs.rmSync(cli.file, { force: true });
    log(`disconnected ${tool}`);
    console.log(`removed ${cli.file}`);
    return;
  }
  const cfg = readJson(cli.file);
  if (!cfg.hooks) { console.log(`no my-obs hooks in ${cli.file}`); return; }
  cfg.hooks = stripOurs(cfg.hooks);
  if (!Object.keys(cfg.hooks).length) delete cfg.hooks;
  writeJsonWithBackup(cli.file, cfg);
  log(`disconnected ${tool}`);
  console.log(`my-obs hooks removed from ${cli.file}`);
}

function connectedClis() {
  return Object.entries(CLIS).filter(([, c]) => {
    try { return JSON.stringify(readJson(c.file).hooks || {}).includes('hook-launcher.mjs'); } catch { return false; }
  }).map(([t]) => t);
}

// ---- OBS --------------------------------------------------------------------------

// The websocket password stays in OBS's own config; it is read, never copied or printed.
async function connect() {
  const ws = JSON.parse(fs.readFileSync(WS_CONFIG, 'utf8'));
  if (!ws.server_enabled) throw new Error('obs-websocket is off: OBS > Tools > WebSocket Server Settings');
  return connectObs({ port: ws.server_port || 4455, password: ws.auth_required ? ws.server_password : undefined });
}

async function tryConnect() {
  let obs;
  try { obs = await connect(); } catch { return null; }
  try { await waitReady(obs); return obs; } catch { obs.disconnect(); return null; }
}

function savedProfile() {
  try {
    const ini = fs.readFileSync(path.join(OBS_CFG, 'user.ini'), 'utf8');
    return ini.match(/^Profile=(.*)$/m)?.[1]?.trim() || null;
  } catch { return null; }
}

// Connect, launching OBS minimized to the tray if it isn't running.
async function connectOrLaunch() {
  let obs = await tryConnect();
  if (obs) return { obs, launchedProfile: null };
  const before = savedProfile();
  log(`launching OBS (saved profile: ${before})`);
  launchObs();
  for (let i = 0; i < 30 && !obs; i++) { await sleep(1000); obs = await tryConnect(); }
  if (!obs) throw new Error('OBS did not open its websocket within 30 s');
  await waitReady(obs);
  return { obs, launchedProfile: before };
}

// Start OBS through the WMI process service so it is nobody's child and nothing
// that cleans up a hook's process tree can reach it. Detached children of hooks
// survived Claude exiting in tests on CC 2.1.348; this is a safeguard, not a fix
// for an observed kill.
function launchObs() {
  const flags = ['--minimize-to-tray', '--disable-shutdown-check'];
  if (process.platform === 'darwin') {
    // macOS apps start through `open`; -g keeps OBS in the background.
    spawn('open', ['-g', '-a', CFG.obs_path, '--args', ...flags], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  if (!WIN) {
    spawn(CFG.obs_path, flags, { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const q = (s) => s.replace(/'/g, "''");
  const cmdLine = `"${CFG.obs_path}" --minimize-to-tray --disable-shutdown-check`;
  const ps = `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${q(cmdLine)}'; CurrentDirectory = '${q(path.dirname(CFG.obs_path))}' }; exit $r.ReturnValue`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`OBS launch through WMI failed (${r.status}): ${(r.stderr || '').trim().slice(0, 300)}`);
}

// Right after the websocket opens, OBS answers 207 "not ready" until it has loaded.
async function waitReady(obs) {
  for (let i = 0; i < 30; i++) {
    try { await obs.call('GetRecordStatus'); return; }
    catch (e) { if (!/\(207/.test(e.message)) throw e; await sleep(1000); }
  }
  throw new Error('OBS stayed "not ready" for 30 s');
}

// OBS records a black picture without error when the capture source has lost its screen.
async function verifyCapture(obs) {
  try {
    const { currentProgramSceneName } = await obs.call('GetCurrentProgramScene');
    const { warnings, fixed } = await checkCapture(obs, currentProgramSceneName);
    for (const f of fixed) log(f);
    for (const w of warnings) log(`WARNING: ${w}`);
  } catch (e) { log(`capture check failed: ${e.message}`); }
}

async function isRecording(obs) {
  return (await obs.call('GetRecordStatus')).outputActive;
}

async function startRecording(state) {
  const { obs, launchedProfile } = await connectOrLaunch();
  try {
    if (await isRecording(obs)) { log('start skipped: OBS already recording (not ours)'); return; }
    const { currentProfileName } = await obs.call('GetProfileList');
    state.prevProfile = launchedProfile || currentProfileName;
    if (currentProfileName !== CFG.obs_profile) {
      await obs.call('SetCurrentProfile', { profileName: CFG.obs_profile });
      await sleep(1500); // a profile switch reloads the outputs
    }
    try {
      state.prevScene = (await obs.call('GetCurrentProgramScene')).currentProgramSceneName;
      if (CFG.obs_scene) await obs.call('SetCurrentProgramScene', { sceneName: CFG.obs_scene });
    } catch (e) { log(`scene switch skipped: ${e.message}`); }
    await obs.call('StartRecord');
    state.owned = true;
    // OBS accepts StartRecord even when the output then fails (no encoder, bad folder).
    let active = false;
    for (let i = 0; i < 10 && !active; i++) { await sleep(500); active = await isRecording(obs); }
    if (!active) log('recording did not start: OBS accepted StartRecord but no output is active; see the OBS log (Help > Log Files)');
    else { log(`recording started (profile ${CFG.obs_profile}, was ${state.prevProfile})`); await verifyCapture(obs); }
    spawnDetached(['watch']);
  } finally { obs.disconnect(); }
}

async function stopRecording(state) {
  const obs = await tryConnect();
  if (!obs) { state.owned = false; log('stop: OBS not running'); return null; }
  try {
    let out = null;
    if (await isRecording(obs)) out = (await obs.call('StopRecord')).outputPath;
    await sleep(1500);
    if (out) out = newestFile(videoFiles(path.dirname(out)))?.path || out;
    if (state.prevScene) await obs.call('SetCurrentProgramScene', { sceneName: state.prevScene }).catch(() => {});
    if (state.prevProfile && state.prevProfile !== CFG.obs_profile) {
      await obs.call('SetCurrentProfile', { profileName: state.prevProfile }).catch((e) => log(`profile restore failed: ${e.message}`));
    }
    state.owned = false; state.prevProfile = null; state.prevScene = null;
    log(`recording stopped: ${out}`);
    return out;
  } finally { obs.disconnect(); }
}

// ---- reconcile (single flight) --------------------------------------------------------

function takeLock() {
  try {
    if (Date.now() - fs.statSync(LOCK_FILE).mtimeMs > 120000) fs.rmSync(LOCK_FILE, { force: true }); // stale
  } catch {}
  try { fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' }); return true; }
  catch { return false; }
}

async function reconcile(graceSec = 0) {
  if (graceSec > 0) await sleep(graceSec * 1000);
  for (let i = 0; i < 40 && !takeLock(); i++) await sleep(1500);
  try {
    const state = readState();
    const before = Object.keys(state.sessions);
    pruneIdle(state, Date.now(), mtimeOf, CFG.idle_minutes * 60000, isAlive);
    const pruned = before.filter((id) => !state.sessions[id]);
    // Hooks keep editing the session list while this runs (OBS calls take seconds).
    // Save only what reconcile owns, on top of the latest file, so a session that
    // ended or started meanwhile is not overwritten.
    const save = () => {
      const cur = readState();
      for (const id of pruned) delete cur.sessions[id];
      for (const k of ['owned', 'prevProfile', 'prevScene']) cur[k] = state[k];
      writeState(cur);
    };
    const obs = await tryConnect();
    const rs = obs ? await obs.call('GetRecordStatus') : {};
    const recording = Boolean(rs.outputActive); const paused = Boolean(rs.outputPaused);
    obs?.disconnect();
    if (!recording && state.owned) { state.owned = false; log('recording ended outside my-obs'); }
    const action = decide(state, recording, paused);
    const grace = CFG.grace_minutes * 60;
    if (action === 'stop' && graceSec === 0 && grace > 0 && !state.disabled) {
      // never stop straight away: a waiter re-checks after the grace period
      save();
      spawnDetached(['reconcile', '--grace', String(grace)]);
      return;
    }
    if (action === 'start') await startRecording(state);
    if (action === 'pause' || action === 'resume') {
      const o = await tryConnect();
      if (o) {
        try { await o.call(action === 'pause' ? 'PauseRecord' : 'ResumeRecord'); log(action === 'pause' ? `recording paused: in a call (${state.callApp})` : 'recording resumed: call ended'); }
        finally { o.disconnect(); }
      }
    }
    if (action === 'stop') { await stopRecording(state); spawnDetached(['upload']); }
    save();
  } finally { fs.rmSync(LOCK_FILE, { force: true }); }
}

// ---- upload -------------------------------------------------------------------------------

// upload_command runs once per finished file, with {file} (full path) and {key}
// (YYYY/MM/DD/<name>) filled in. It must remove the local file on success
// (e.g. `rclone moveto "{file}" "r2:bucket/{key}"`). Empty = keep files locally.
function videoFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => /\.(mp4|mkv|mov)$/i.test(n))
      .map((n) => { const p = path.join(dir, n); return { name: n, path: p, mtime: fs.statSync(p).mtimeMs }; });
  } catch { return []; }
}

async function upload() {
  if (!CFG.upload_command || !fs.existsSync(CFG.recording_folder)) return;
  const obs = await tryConnect();
  const recording = obs ? await isRecording(obs) : false;
  obs?.disconnect();
  const files = videoFiles(CFG.recording_folder);
  for (const f of finishedFiles(files, recording, Date.now())) {
    const cmd = CFG.upload_command.replaceAll('{file}', f.path).replaceAll('{key}', objectKey(f.name, f.mtime));
    const r = spawnSync(cmd, { shell: true, windowsHide: true, encoding: 'utf8' });
    log(r.status === 0 ? `uploaded ${f.name}` : `upload failed ${f.name}: ${(r.stderr || r.error?.message || '').trim().slice(0, 400)}`);
  }
}

// ---- watchdog -------------------------------------------------------------------------------

// Runs while a my-obs recording is on. Every 5 min: drop dead or idle sessions, check the picture,
// stop if none are left (a crash or closed window sends no SessionEnd), and
// upload the hourly files OBS has finished. Exits once the recording is no longer ours.
const WATCH_PID = path.join(DATA, 'watch.pid');

async function watch() {
  try {
    const other = Number(fs.readFileSync(WATCH_PID, 'utf8'));
    if (other && other !== process.pid && isAlive(other)) return; // one watchdog at a time
  } catch {}
  fs.writeFileSync(WATCH_PID, String(process.pid));
  try {
    for (;;) {
      await sleep(Number(process.env.MY_OBS_WATCH_MS) || 5 * 60000); // env override for tests
      await reconcile();
      if (!readState().owned) return;
      const obs = await tryConnect();
      if (obs) { try { await verifyCapture(obs); } finally { obs.disconnect(); } }
      await upload();
    }
  } finally { fs.rmSync(WATCH_PID, { force: true }); }
}

// ---- presence watcher (Windows) ----------------------------------------------------------------

// Claude Desktop chat, Projects threads and claude.ai run no local hooks, so
// presence.ps1 watches the foreground window and calls `rec.mjs presence`.
const STARTUP_LNK = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'my-obs presence.lnk');

function runPs(script) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8' });
}

function presenceCommand() {
  return { exe: 'C:\\Windows\\System32\\conhost.exe', args: `--headless pwsh.exe -NoProfile -ExecutionPolicy Bypass -File "${path.join(HERE, 'presence.ps1')}"` };
}

function presenceRunning() {
  const r = runPs("@(Get-CimInstance Win32_Process -Filter \"Name='pwsh.exe'\" | Where-Object CommandLine -match 'presence\\.ps1').Count");
  return Number((r.stdout || '0').trim()) > 0;
}

function presenceInstall() {
  const { exe, args } = presenceCommand();
  const q = (s) => s.replace(/'/g, "''");
  // Startup-folder shortcut (no admin needed), then start it now through WMI.
  const r = runPs(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${q(STARTUP_LNK)}'); $s.TargetPath = '${q(exe)}'; $s.Arguments = '${q(args)}'; $s.WindowStyle = 7; $s.Save()
if (-not @(Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" | Where-Object CommandLine -match 'presence\\.ps1').Count) {
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '"${q(exe)}" ${q(args)}' }; exit $r.ReturnValue }`);
  if (r.status !== 0) throw new Error(`presence install failed: ${(r.stderr || '').trim().slice(0, 300)}`);
  log('presence watcher installed and started');
}

function presenceUninstall() {
  runPs(`Remove-Item -LiteralPath '${STARTUP_LNK.replace(/'/g, "''")}' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" | Where-Object CommandLine -match 'presence\\.ps1' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`);
  const s = readState(); delete s.sessions.presence; writeState(s);
  log('presence watcher removed');
}

async function presence() {
  const s = readState();
  const known = Boolean(s.sessions.presence);
  touchSession(s, 'presence', null, Date.now());
  writeState(s);
  if (!known || !s.owned) await reconcile();
}

// ---- calls ------------------------------------------------------------------------------------

// presence.ps1 reports the programs holding the microphone (OBS left out):
// on every change, and once a minute while any program holds it.
async function callSignal(names) {
  const s = readState();
  const now = Date.now();
  const was = inCall(s, now);
  const app = callApp(names);
  if (app) { s.callSeen = now; s.callApp = app; } else { s.callSeen = null; s.callApp = null; }
  writeState(s);
  if (Boolean(app) !== was) { log(app ? `call detected (${app})` : 'call ended'); await reconcile(); }
}

// ---- chapters ---------------------------------------------------------------------------------

// A chapter marker in the recording at each session start and prompt, so moments are
// easy to find when clipping. Only Hybrid MP4 (OBS 30.2+) stores chapters. Waits up to
// 20 s for a session start to begin the recording; marks only recordings my-obs owns.
const NO_CHAPTERS = path.join(DATA, 'no-chapters');

async function chapter(name) {
  if (fs.existsSync(NO_CHAPTERS)) return;
  for (let i = 0; i < 10; i++) {
    const s = readState();
    if (s.disabled || inCall(s, Date.now())) return;
    if (s.owned) {
      const obs = await tryConnect();
      if (!obs) return;
      try {
        const rs = await obs.call('GetRecordStatus');
        if (!rs.outputActive || rs.outputPaused) return;
        await obs.call('CreateRecordChapter', { chapterName: name });
        log(`chapter: ${name}`);
      } catch (e) {
        // OBS refused the request (older OBS, or a format without chapters):
        // stop trying until the next setup. Connection errors just skip this marker.
        if (/CreateRecordChapter failed/.test(e.message)) { fs.writeFileSync(NO_CHAPTERS, e.message); log(`chapters off: ${e.message}`); }
        else log(`chapter skipped: ${e.message}`);
      } finally { obs.disconnect(); }
      return;
    }
    await sleep(2000);
  }
}

// ---- setup ------------------------------------------------------------------------------------

function obsProcessRunning() {
  if (WIN) {
    const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq obs64.exe', '/NH'], { windowsHide: true, encoding: 'utf8' });
    return /obs64\.exe/i.test(r.stdout || '');
  }
  return spawnSync('pgrep', ['-ix', 'obs'], { encoding: 'utf8' }).status === 0;
}

// Turn on obs-websocket with a random password. OBS rewrites this file when it
// exits, so it is only edited while OBS is closed. The password stays in the file.
function enableWebsocket() {
  let ws = {};
  try { ws = JSON.parse(fs.readFileSync(WS_CONFIG, 'utf8')); } catch {}
  if (ws.server_enabled) return false;
  if (obsProcessRunning()) {
    throw new Error('obs-websocket is off. In OBS, open Tools > WebSocket Server Settings and tick "Enable WebSocket server", or quit OBS and run setup again.');
  }
  ws = {
    ...ws, first_load: false, server_enabled: true, server_port: ws.server_port || 4455, auth_required: true,
    server_password: ws.server_password || crypto.randomBytes(12).toString('base64url'), alerts_enabled: Boolean(ws.alerts_enabled),
  };
  fs.mkdirSync(path.dirname(WS_CONFIG), { recursive: true });
  fs.writeFileSync(WS_CONFIG, JSON.stringify(ws, null, 2));
  return true;
}

// Create or update the OBS profile and scene my-obs records with. Safe to run again.
// --profile, --scene and --folder override the plugin options for this run only.
async function setup(args) {
  const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  const profile = opt('profile', CFG.obs_profile);
  const scene = opt('scene', CFG.obs_scene);
  const folder = path.resolve(opt('folder', CFG.recording_folder));
  const say = (m) => { console.log(m); log(`setup: ${m}`); };

  if (enableWebsocket()) say(`Turned on obs-websocket (${WS_CONFIG}). Its password stays in that file.`);
  const { obs } = await connectOrLaunch();
  try {
    if (await isRecording(obs)) throw new Error('OBS is recording. Stop the recording and run setup again.');
    const { obsVersion } = await obs.call('GetVersion');
    const { profiles, currentProfileName } = await obs.call('GetProfileList');
    if (!profiles.includes(profile)) {
      await obs.call('CreateProfile', { profileName: profile }); // also switches to it
      say(`Created OBS profile "${profile}".`);
    } else if (currentProfileName !== profile) {
      await obs.call('SetCurrentProfile', { profileName: profile });
    }
    await sleep(1500); // a profile switch reloads the outputs

    fs.mkdirSync(folder, { recursive: true });
    const format = recFormat(obsVersion);
    const params = [
      ['Output', 'Mode', 'Advanced'],
      ['AdvOut', 'RecType', 'Standard'],
      ['AdvOut', 'RecFilePath', WIN ? fwd(folder) : folder],
      ['AdvOut', 'RecFormat2', format],
      ['AdvOut', 'RecSplitFile', 'true'],
      ['AdvOut', 'RecSplitFileType', 'Time'],
      ['AdvOut', 'RecSplitFileTime', '60'],
    ];
    for (const [parameterCategory, parameterName, parameterValue] of params) {
      await obs.call('SetProfileParameter', { parameterCategory, parameterName, parameterValue });
    }
    say(`Profile "${profile}": records ${format} files into ${folder}, starting a new file every 60 minutes.`);

    if (scene) {
      const { scenes } = await obs.call('GetSceneList');
      if (scenes.some((s) => s.sceneName === scene)) {
        say(`Scene "${scene}" already exists; left as it is.`);
      } else {
        await obs.call('CreateScene', { sceneName: scene });
        const { inputKinds } = await obs.call('GetInputKindList', { unversioned: true });
        const kind = pickCaptureKind(inputKinds);
        if (!kind) {
          say(`Created scene "${scene}". OBS offers no screen capture source here: add one to the scene yourself.`);
        } else {
          const inputName = `${scene} capture`;
          const { inputs } = await obs.call('GetInputList');
          if (inputs.some((i) => i.inputName === inputName)) await obs.call('CreateSceneItem', { sceneName: scene, sourceName: inputName });
          else await obs.call('CreateInput', { sceneName: scene, inputName, inputKind: kind, sceneItemEnabled: true });
          say(`Created scene "${scene}" with a screen capture (${kind}).`);
        }
      }
    }
    if (currentProfileName !== profile) await obs.call('SetCurrentProfile', { profileName: currentProfileName });
  } finally { obs.disconnect(); }
  say('Microphone and desktop audio come from OBS Settings > Audio and are recorded in every scene.');
  say('For lighter recording, pick a hardware encoder (NVENC, Quick Sync, AMF or Apple VT) in OBS Settings > Output > Recording.');
  if (process.platform === 'darwin') say('macOS asks for Screen Recording permission for OBS the first time it records: allow it in System Settings > Privacy & Security.');
}

// ---- CLI ------------------------------------------------------------------------------------

async function status() {
  const s = readState();
  const obs = await tryConnect();
  let recording = null; let profile = null; let paused = null;
  if (obs) {
    const rs = await obs.call('GetRecordStatus');
    recording = rs.outputActive; paused = rs.outputPaused;
    profile = (await obs.call('GetProfileList')).currentProfileName;
    obs.disconnect();
  }
  console.log(JSON.stringify({
    obs: obs ? 'running' : 'not running or websocket off', recording, paused, profile,
    inCall: inCall(s, Date.now()) ? s.callApp : false,
    autoRecording: s.disabled ? 'off' : 'on', startedByMyObs: s.owned,
    activeSessions: Object.keys(s.sessions).length,
    otherClis: connectedClis(),
    presenceWatcher: process.platform === 'win32' ? (presenceRunning() ? 'running' : 'off') : 'n/a',
    recordingFolder: CFG.recording_folder, upload: CFG.upload_command ? 'on' : 'off', log: LOG_FILE,
  }, null, 2));
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const grace = rest[0] === '--grace' ? Number(rest[1]) : 0;
  const s = readState();
  switch (cmd) {
    case 'status': return status();
    case 'reconcile': return reconcile(grace);
    case 'upload': return upload();
    case 'watch': return watch();
    case 'presence': return presence();
    case 'connect': return connectCli(rest[0]);
    case 'disconnect': return disconnectCli(rest[0]);
    case 'call': return callSignal(rest[0] === '--apps' ? String(rest[1] || '').split(',') : []);
    case 'setup': fs.rmSync(NO_CHAPTERS, { force: true }); return setup(rest);
    case 'chapter': return chapter(rest.join(' ') || 'marker');
    case 'presence-install':
    case 'presence-uninstall':
      if (!WIN) { console.log('The presence watcher and call pausing are Windows-only. Recording through Claude Code and the other CLIs works here.'); return; }
      if (cmd === 'presence-install') presenceInstall(); else presenceUninstall();
      return status();
    case 'start':
      s.sessions.manual = { transcript: null, lastSeen: Date.now() + 365 * 864e5 };
      s.disabled = false; writeState(s);
      await reconcile(); return status();
    case 'stop': {
      delete s.sessions.manual;
      const out = await stopRecording(s);
      writeState(s);
      if (out) spawnDetached(['upload']);
      console.log(out ? `saved ${out}` : 'nothing was recording');
      return;
    }
    case 'off': s.disabled = true; delete s.sessions.manual; writeState(s); await reconcile(); return status();
    case 'on': s.disabled = false; writeState(s); await reconcile(); return status();
    default: console.log('usage: rec.mjs setup [--profile P --scene S --folder F]|status|start|stop|off|on|upload|connect <codex|gemini|grok>|disconnect <codex|gemini|grok>|presence-install|presence-uninstall|reconcile [--grace N]');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { log(`error: ${e.stack || e.message}`); console.error(e.message); process.exitCode = 1; });
}
