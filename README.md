# session-counters

A Claude Code mod that adds to your status line:

```
125.1k (42.0%) · Compactions: 3 · Subagents: 0 running / 12 spawned
Models: 2 Opus, 7 Fable, 3 Haiku
Session  ██████████████████████████████████████░░   95%  resets 22:30
Week     ███████████████████████░░░░░░░░░░░░░░░░░   59%  resets Thu 13:00
```

- **Compactions**: how many times this conversation has been summarised to free up space.
- **Subagents**: helpers Claude started, and how many are still running.
- **Models**: those helpers by model. A helper that isn't Opus turns red while it runs.
- **Session / Week**: how much of your plan's usage limits you've used, and when each resets. A bar turns red from 70%.

Counts are kept per conversation, so they survive a restart or `--resume`. Nothing is sent to the model.

## Install

At the prompt of Claude Code in a terminal, type:

```
/plugin install session-counters --marketplace lucario-05/session-counters
```

Answer `y` to add the marketplace, then press Enter to install it for your user. It works straight away.

From a shell instead:

```
claude plugin install session-counters --marketplace lucario-05/session-counters
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `lucario-05/session-counters`, then **Add plugin**.

## The context counter at the start of the line (optional)

The `125.1k (42.0%)` part comes from [ccstatusline](https://github.com/sirmalloc/ccstatusline), a separate free tool by another author, not part of this mod. The mod adds its counts after whatever your status line already shows. To get the same counter:

1. Open `~/.claude/settings.json` and add:
   ```json
   "statusLine": { "type": "command", "command": "npx -y ccstatusline@2.2.34" }
   ```
2. Copy `extras/ccstatusline-settings.json` from this repository to `~/.config/ccstatusline/settings.json`.

The version is pinned so it does not change under you; `@latest` would run whatever its author publishes next, each time the line refreshes. You need [Node.js](https://nodejs.org) installed for `npx` to work.

## Remove

```
/plugin uninstall session-counters
```
