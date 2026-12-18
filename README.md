# my-obs

A Claude Code plugin that makes OBS record your screen while you work in Claude Code.

- Recording starts when a Claude Code session starts, and on your next prompt after an idle break.
- It stops after the last session ends, after a grace period (10 minutes by default), or when every session has been idle for 30 minutes. A session whose window was closed or crashed is dropped as well.
- Headless `claude -p` and SDK runs never start a recording.
- Other AI CLIs can start it too: `node scripts/rec.mjs connect codex`, `connect gemini` or `connect grok` (Grok Build CLI) adds my-obs hooks to that CLI's user settings (`~/.codex/hooks.json`, `~/.gemini/settings.json`, or its own file `~/.grok/hooks/my-obs.json`; the old file is kept as `*.before-my-obs`). Their sessions count exactly like Claude Code sessions. Scripted runs (`codex exec`, `gemini -p`, `grok -p`) are skipped. Codex runs a new hook only after you trust it: open `codex`, type `/hooks` and trust the three my-obs hooks. `disconnect <tool>` removes them.
- On Windows, an optional presence watcher (`node scripts/rec.mjs presence-install`) also records Claude work that runs no local hooks: the Claude Desktop app's chat, Code tab and Projects threads, and claude.ai in a browser. It counts you as working when a Claude window is in front and you have used the keyboard or mouse in the last 2 minutes. It runs hidden from a Startup-folder shortcut and records nothing until then.
- Calls are left out (Windows, with the presence watcher). While Zoom, Teams, a browser (Google Meet and other web calls), Slack, Discord or Webex holds the microphone, my-obs pauses its recording and resumes when the call ends; it never starts one during a call. Other people in a call have not agreed to be recorded. Dictation apps such as Wispr Flow are not counted as calls. Any browser using the microphone counts, so browser voice features pause it too.
- A recording you start yourself in OBS is never stopped or paused by my-obs.
- While recording, OBS switches to a profile and scene you choose. Your previous profile and scene come back afterwards.
- Finished files can be passed to an upload command, for example rclone to an S3 or R2 bucket.

## Requirements

- OBS Studio 28 or newer, with **Tools → WebSocket Server Settings → Enable WebSocket server** turned on. my-obs reads the port and password from OBS's own config file, so you don't type them anywhere.
- Node.js 22 or newer. The plugin has no npm dependencies.
- An OBS profile for recording (default name `Dev Recording`) and a scene to record (default `Screen Only`). In the profile, turn on **Automatic file splitting** so long sessions become hourly files.

## Install

```
claude plugin marketplace add <path or GitHub repo of this plugin>
claude plugin install my-obs@my-obs
```

Set its options with `/config` or `claude plugin configure my-obs@my-obs`:

| Option | Default | Purpose |
|---|---|---|
| `recording_folder` | `~/Videos/Dev Recordings` | Must match the Recording Path in the OBS profile |
| `obs_profile` | `Dev Recording` | OBS profile used while recording |
| `obs_scene` | `Screen Only` | Scene to record; leave empty to keep the current one |
| `idle_minutes` | 30 | No prompt or Claude activity for this long and a session stops counting |
| `grace_minutes` | 10 | Wait after the last session ends before stopping |
| `upload_command` | empty | Runs once for each finished file, with `{file}` and `{key}` filled in. It must delete the local file when the upload succeeds |

## Use

Ask Claude with `/my-obs:rec status`, `off`, `on`, `start`, `stop` or `upload`, or run `node scripts/rec.mjs <command>` yourself.

- `off` stops any recording my-obs started and blocks new ones until you run `on`. Use it before you show secrets or private screens.
- `start` and `stop` record work done outside Claude Code.

The log and state files are in the plugin's data folder. `status` prints the log path.

## Develop

```
npm test
claude --plugin-dir .
```

## License

MIT
