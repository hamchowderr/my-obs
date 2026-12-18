---
name: rec
description: Check or control my-obs screen recording. Use when the user asks whether they are being recorded, wants recording paused for sensitive work ("stop recording", "don't record this", "go off the record"), wants it back on, wants to record work outside Claude Code, or asks where recordings are.
argument-hint: "[status | off | on | start | stop | upload]"
---

my-obs records the screen with OBS while any Claude Code session is active. Hooks start it; it stops after the last session ends (plus a grace period) or after every session has been idle.

Run the command with Bash, then report the result in one or two plain sentences:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/rec.mjs" <command>
```

| User wants | Command | Effect |
|---|---|---|
| Is it recording? / where are files? | `status` | JSON: OBS running, recording, profile, active sessions, folder, log path |
| Nothing recorded for a while (secrets, private screens) | `off` | Stops a recording my-obs started and blocks auto-start until `on` |
| Recording back | `on` | Re-enables auto-recording and starts if a session is active |
| Record work outside Claude Code | `start` | Starts now and keeps going until `stop` |
| Stop that manual recording now | `stop` | Stops and saves; auto-recording restarts on the next prompt unless `off` was used |
| Push finished files now | `upload` | Runs the configured upload command on finished recordings |

If `$ARGUMENTS` names one of these commands, run it directly.

If status says the websocket is off, the user must enable it in OBS under Tools > WebSocket Server Settings. Never print or read out the websocket password.
