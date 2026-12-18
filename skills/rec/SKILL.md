---
name: rec
description: Check or control my-obs screen recording. Use when the user asks whether they are being recorded, wants recording paused for sensitive work ("stop recording", "don't record this", "go off the record"), wants it back on, wants to record work outside Claude Code, or asks where recordings are.
argument-hint: "[setup | status | off | on | start | stop | upload | connect <codex|gemini|grok>]"
---

my-obs records the screen with OBS while any Claude Code session is active, and (on Windows, with the presence watcher installed) while the Claude Desktop app or claude.ai is in use. Hooks start it for local Claude Code sessions; the watcher covers Desktop chat, Projects threads and claude.ai, which run no local hooks. It stops after the last session ends (plus a grace period) or after everything has been idle. During a call (Zoom, Teams, Meet in a browser, Slack, Discord, Webex using the microphone) the watcher pauses the recording; status shows "paused": true and "inCall" with the app.

Run the command with Bash, then report the result in one or two plain sentences:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/rec.mjs" <command>
```

| User wants | Command | Effect |
|---|---|---|
| First-time setup / OBS profile or scene missing | `setup` | Turns on obs-websocket if OBS is closed, creates or updates the OBS profile and scene, restores the previous profile. Refuses while OBS is recording |
| Is it recording? / where are files? | `status` | JSON: OBS running, recording, profile, active sessions, folder, log path |
| Nothing recorded for a while (secrets, private screens) | `off` | Stops a recording my-obs started and blocks auto-start until `on` |
| Recording back | `on` | Re-enables auto-recording and starts if a session is active |
| Record work outside Claude Code | `start` | Starts now and keeps going until `stop` |
| Stop that manual recording now | `stop` | Stops and saves; auto-recording restarts on the next prompt unless `off` was used |
| Push finished files now | `upload` | Runs the configured upload command on finished recordings |
| Also record Claude Desktop / Projects / claude.ai work | `presence-install` | Windows: adds a hidden startup watcher and starts it |
| Stop watching the Desktop app | `presence-uninstall` | Removes the watcher |
| Also record while Codex, Gemini CLI or Grok Build is in use | `connect codex` / `connect gemini` / `connect grok` | Adds my-obs hooks to that CLI's user settings; Codex then needs `/hooks` → trust once |
| Stop recording for that CLI | `disconnect <tool>` | Removes those hooks |

If `$ARGUMENTS` names one of these commands, run it directly.

If status says the websocket is off, run `setup`: it turns the websocket on when OBS is closed, or says where to turn it on in OBS. The presence watcher and call pausing are Windows-only. Never print or read out the websocket password.
