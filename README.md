# my-obs

A Claude Code plugin that makes OBS record your screen while you work with an AI coding tool. You don't have to remember to press record, and nothing records while you're away.

- Recording starts when a Claude Code session starts, and on your next prompt after an idle break.
- It stops after the last session ends and a grace period passes (10 minutes by default), or once every session has been idle for 30 minutes. A session whose window was closed or crashed is dropped too.
- Codex CLI, Gemini CLI and Grok Build CLI sessions count the same way once you connect them (see [Other AI CLIs](#other-ai-clis)).
- Scripted runs are not recorded: `claude -p`, the Agent SDK, `codex exec`, `gemini -p` and `grok -p`.
- Each session start and prompt adds a chapter marker to the recording, named after the project folder, the event and the tool (for example `my-obs · prompt · Claude Code`), so moments are easy to find when clipping. Chapters need Hybrid MP4 (OBS 30.2 or newer, which setup picks). The prompt text is never used.
- A recording you start yourself in OBS is never stopped or paused by my-obs.
- While recording, OBS switches to a profile and scene you choose. Your previous profile and scene come back afterwards.
- Finished files can go to an upload command, for example rclone to an S3 or R2 bucket.

Windows only:

- The presence watcher also records Claude work that runs no local hooks: chat, the Code tab and Projects in the Claude desktop app, and claude.ai in a browser. It counts you as working while a Claude window is in front and you have used the keyboard or mouse in the last 2 minutes.
- With the presence watcher on, calls are left out: while Zoom, Teams, Slack, Discord, Webex or a browser (Google Meet and other web calls) is using the microphone, my-obs pauses its recording and resumes when the call ends. It never starts a recording during a call. Dictation apps are not counted as calls. Any browser using the microphone counts, so browser voice features pause recording too.

## Requirements

- [OBS Studio](https://obsproject.com) 30 or newer (it includes obs-websocket).
- Node.js 22 or newer. The plugin has no npm dependencies.
- Windows, macOS or Linux. On Linux, start OBS once yourself before running setup.

## Install

In Claude Code:

```
claude plugin marketplace add hamchowderr/my-obs
claude plugin install my-obs@my-obs
```

Then, once, prepare OBS:

```
/my-obs:rec setup
```

or run it yourself from the plugin folder: `node scripts/rec.mjs setup`.

Setup does the following, and is safe to run again:

1. Turns on OBS's websocket server with a random password, if it is off and OBS is closed. If OBS is open, it tells you where to turn it on. The password stays in OBS's own config file; my-obs reads it from there.
2. Opens OBS if it isn't running, minimized to the tray.
3. Creates the OBS profile `Dev Recording` (or updates it): Advanced output, MP4 files (Hybrid MP4 on OBS 30.2 and newer), saved to your recording folder, with a new file every 60 minutes.
4. Creates the scene `Screen Only` with a screen capture source, unless a scene by that name exists. An existing scene is left as it is.
5. Switches OBS back to the profile you had.

Setup refuses to run while OBS is recording.

After setup:

- Pick the microphone and desktop audio in OBS **Settings → Audio**. Those devices are recorded in every scene.
- For lighter recording, pick a hardware encoder (NVENC, Quick Sync, AMF or Apple VT) in OBS **Settings → Output → Recording**.
- On macOS, allow OBS under **System Settings → Privacy & Security → Screen Recording** the first time it records.

## Options

Set them with `/config` or `claude plugin configure my-obs@my-obs`. Run setup again after you change the folder, profile or scene.

| Option | Default | Purpose |
|---|---|---|
| `recording_folder` | `~/Videos/Dev Recordings` | Where OBS saves recordings |
| `obs_profile` | `Dev Recording` | OBS profile used while recording |
| `obs_scene` | `Screen Only` | Scene to record; leave empty to keep the current one |
| `idle_minutes` | 30 | A session with no prompt or activity for this long stops counting |
| `grace_minutes` | 10 | Wait this long after the last session ends before stopping |
| `upload_command` | empty | Runs once for each finished file, with `{file}` and `{key}` filled in (see [Uploads](#uploads)) |

## Use

Ask Claude with `/my-obs:rec status`, `off`, `on`, `start`, `stop` or `upload`, or run `node scripts/rec.mjs <command>`.

| Command | What it does |
|---|---|
| `status` | Shows whether OBS is recording, why, and where the log is |
| `off` | Stops any recording my-obs started and blocks new ones until `on`. Use it before you show passwords or private screens |
| `on` | Allows recording again |
| `start` / `stop` | Records work done outside an AI tool |
| `upload` | Runs the upload command on finished recordings now |
| `setup` | Prepares OBS (above). `--profile`, `--scene` and `--folder` override the options for one run |
| `connect <tool>` / `disconnect <tool>` | Adds or removes another AI CLI |
| `presence-install` / `presence-uninstall` | Windows: turns the presence watcher on or off |

## Picture check

When a recording starts, and every 5 minutes while it runs, my-obs checks that the scene shows the screen. OBS records black video without an error when its screen source has lost its monitor, for example after Windows renumbers a display.

- A Windows display capture that lost its monitor is switched to the current one when there is only one monitor.
- Otherwise the log gets a `WARNING:` line: a screen source that captures nothing, a black scene, or a scene with no screen source. Fix the source in OBS (right-click it > Properties).

## Other AI CLIs

```
node scripts/rec.mjs connect codex
node scripts/rec.mjs connect gemini
node scripts/rec.mjs connect grok
```

Each command adds my-obs hooks to that tool's user settings and keeps the old file as `*.before-my-obs`:

| Tool | File |
|---|---|
| Codex CLI | `~/.codex/hooks.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Grok Build CLI | `~/.grok/hooks/my-obs.json` (its own file) |

- Codex runs a new hook only after you trust it: start `codex`, type `/hooks` and trust the three my-obs hooks.
- Restart any session of that tool that is already open.
- The hooks keep working after plugin updates, as long as Claude Code has run once since the update.

## Presence watcher (Windows)

```
node scripts/rec.mjs presence-install
```

It runs hidden from a shortcut in your Startup folder and does nothing until a Claude window is in front. `presence-uninstall` removes it.

## Uploads

`upload_command` runs once for each finished file. `{file}` becomes the file's full path and `{key}` becomes `YYYY/MM/DD/<file name>`. The command must delete the local file when the upload succeeds. The file OBS is still writing is never passed to it.

Example with [rclone](https://rclone.org) and a bucket named `my-bucket` on a remote named `r2`:

```
rclone moveto "{file}" "r2:my-bucket/{key}"
```

Leave the option empty to keep files on your computer.

## Files

The log, state and saved options are in the plugin's data folder. `status` prints the log path.

## Develop

```
npm test
claude --plugin-dir .
```

## License

MIT
