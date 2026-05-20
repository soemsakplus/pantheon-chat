# Pentheon-Chat

Local web UI for the `claude` CLI. Multi-tab sessions, per-session model, agent
shortcuts auto-detected from the project's `agents/` folder, streaming over
WebSocket, file upload, markdown rendering, animated sprite mascot.

```
┌──────────────────────────────────────────────────────────────┐
│  ◆ Pentheon-Chat                            [cwd: my-proj]   │
├─────────┬──────────────────────────────────────┬─────────────┤
│ model   │  [tab1] [tab2] [tab3]+                │ main skills │
│ default │  ┌────────────────────────────────┐   │  ▸ converse │
│ agents  │  │ Aria   agent                   │   │  ▸ plan_task│
│ ▸ main  │  │ ▶ hello root, how can I help? │   │  ▸ delegate │
│ ▸ coder │  └────────────────────────────────┘   │  ▸ ...      │
│ ▸ ...   │  [📎] [send message…           ] [▶] │             │
└─────────┴──────────────────────────────────────┴─────────────┘
```

## Install into a project

### Manual

```bash
# from the target project root
cp -R /path/to/pentheon-chat/web_chat       ./
cp    /path/to/pentheon-chat/start.sh       ./pentheon-chat
cp    /path/to/pentheon-chat/requirements.txt ./pentheon-chat.requirements.txt
chmod +x ./pentheon-chat

python3.11 -m venv .venv
.venv/bin/pip install -r pentheon-chat.requirements.txt
```

### Via `main` (Pantheon projects)

1. Drop this whole `pentheon-chat/` folder into `<project>/shared/import/`
2. In the target project, tell `main`: **`main import pentheon-chat`**
3. After install, **`main start server`**
4. Open the URL `main` prints (default http://localhost:8765)

See [INSTALL.md](INSTALL.md) for the full installer prompt (this is the file
`main` reads when you trigger import).

## Requirements

- Python ≥ 3.11
- `claude` CLI on PATH (Claude Code)
- macOS for the in-app folder picker (uses `osascript`); other dirs still work
  via manual config

## Run manually

```bash
./pentheon-chat                 # default port 8765
PORT=9000 ./pentheon-chat       # override
HOST=0.0.0.0 ./pentheon-chat    # expose on LAN (be careful — no auth)
```

## Features

- **Multi-tab sessions** — each tab = independent Claude conversation, like
  separate terminal windows. `+` opens a new one, `×` terminates (kills running
  subprocess + deletes history).
- **Per-session model & active agent**, persisted to disk; switching tabs
  syncs the dropdown.
- **Agent shortcuts** (sidebar left) — auto-detected from `<cwd>/agents/*`.
  Click → fires `"<agent> start"` in the active tab.
- **Skill shortcuts** (sidebar right) — parsed from
  `<cwd>/agents/<active_agent>/SKILL.md`. Click → fires `"run skill: <name>"`.
- **Folder picker** — uses macOS `osascript`'s native dialog.
- **Real-time streaming** — partial deltas over WebSocket, typing animation.
- **Markdown composer** — Tab indent, list auto-continue, Enter to send,
  Shift+Enter for newline.
- **File upload** — drag-drop or paperclip; files placed in
  `web_chat/uploads/` and `--add-dir`'d so the agent can read them.
- **Stop button** — paper-plane swaps to a red stop while streaming; click to
  cancel the running turn (kills the subprocess; partial reply is kept with
  `— cancelled —` marker).
- **Sub-agent display** — when the agent uses the Task tool to spawn a
  sub-agent, a dashed `(sub)` tab appears with the sub-agent's prompt and
  result. Read-only.
- **Aria sprite mascot** — animates per state (idle / jump / focus / teach /
  surprised / sleep / walk-down). Sleeps when the WebSocket disconnects, wakes
  on reconnect. Click for an easter egg.

## Configuration

Nothing currently. Possible future env vars:

- `PORT` (already wired) — server port
- `HOST` — bind address
- `VENV_DIR` — alternate venv path

## Data layout (per install)

```
<project>/
  web_chat/
    backend.py
    static/...
    sessions/<uuid>.json    ← chat histories (persisted)
    uploads/<hash>_<name>   ← uploaded files (manual cleanup)
```

Delete a session: click the `×` on its tab (kills history). Or `rm
web_chat/sessions/<uuid>.json` manually.

## Limits / non-features

- No auth. Bind only to `127.0.0.1` unless you know what you're doing.
- `--permission-mode bypassPermissions` — the agent runs tools without
  prompting. Pick working folders intentionally.
- `AskUserQuestion` / `ExitPlanMode` are disallowed (they'd block the stream);
  agent phrases questions inline instead.
- Folder picker is macOS-only (uses `osascript`).
- Sub-agent tabs are display-only — you can't reply in them; for follow-ups,
  talk in the parent tab.

## Uninstall

```bash
rm -rf web_chat .venv pentheon-chat pentheon-chat.requirements.txt \
       .pentheon-chat.log .pentheon-chat.pid
```
