# INSTALL.md — Pentheon-Chat installer (read by `main`)

> This file is the **installer prompt**. When root says `main import pentheon-chat`,
> `main` opens this file and performs the steps below verbatim. Do not paraphrase;
> follow each step in order.

---

## Identity

- **Bundle name:** `pentheon-chat`
- **What it is:** a local web UI (FastAPI + vanilla JS, ~3 files) that proxies
  the `claude` CLI over WebSocket so root can chat with agents in a browser.
- **Author:** root (soemsakplus)
- **Bundle layout** (drop-in copy of these files = working install):
  ```
  pentheon-chat/
    INSTALL.md          ← this file
    README.md           ← human-facing docs
    requirements.txt    ← Python deps
    start.sh            ← launcher script
    web_chat/           ← the actual app
      backend.py
      static/
        index.html
        style.css
        app.js
        sprites/*.png   (Aria animation frames)
      README.md
  ```

---

## Trigger phrases

- `main import pentheon-chat` — run the install steps in this file
- `main start server` — run **§B Start the server**
- `main stop server` — run **§C Stop the server**

If `main` is currently in dormant mode, accept these as activation triggers.

---

## §A. Install steps

Run these in the **target project's root** (i.e. `cwd` when root invoked you).

### A1. Pre-flight

```bash
# Python 3.11+ required
python3 --version || python3.13 --version || python3.12 --version || python3.11 --version

# Claude Code CLI required
which claude
```

If neither check passes, **stop** and tell root what's missing.

### A2. Copy bundle into project root

```bash
# Bundle home — auto-detect (first match wins). Update if you keep it elsewhere.
for cand in tools/pentheon-chat shared/import/pentheon-chat; do
  if [ -d "$cand" ]; then SRC="$cand"; break; fi
done
[ -n "${SRC:-}" ] || { echo "error: pentheon-chat bundle not found"; exit 1; }

cp -R "$SRC/web_chat"          ./
cp     "$SRC/requirements.txt" ./pentheon-chat.requirements.txt
cp     "$SRC/start.sh"         ./pentheon-chat
chmod +x ./pentheon-chat
```

The repo now has:
- `web_chat/` (app source)
- `pentheon-chat` (launcher, executable)
- `pentheon-chat.requirements.txt` (deps file)

### A3. Set up the venv

Reuse an existing `.venv` if it already has Python ≥ 3.11; otherwise create one:

```bash
if [ ! -d .venv ]; then
  python3.13 -m venv .venv 2>/dev/null \
    || python3.12 -m venv .venv 2>/dev/null \
    || python3.11 -m venv .venv
fi
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q -r pentheon-chat.requirements.txt
```

### A4. Smoke test

```bash
.venv/bin/python -c "from web_chat.backend import app; print('ok')"
```

Expected output: `ok`. If anything else, **stop** and report the error to root.

### A5. Report back to root

Reply (in root's language):

> Pentheon-Chat installed. To start: say **`main start server`** (or run `./pentheon-chat`). Then open http://localhost:8765 in your browser.

Do **not** auto-start the server — wait for root's trigger.

---

## §B. Start the server

When root says `main start server`:

1. Confirm `web_chat/backend.py` exists in `cwd`. If not, suggest running `main import pentheon-chat` first.
2. Check if port 8765 is free (`lsof -ti :8765` returns empty). If busy, ask root which port to use.
3. Launch in the background:
   ```bash
   nohup ./pentheon-chat > .pentheon-chat.log 2>&1 &
   echo $! > .pentheon-chat.pid
   ```
4. Wait up to 10 seconds for `Uvicorn running on` to appear in `.pentheon-chat.log`:
   ```bash
   for i in $(seq 1 20); do
     grep -q "Uvicorn running" .pentheon-chat.log && break
     sleep 0.5
   done
   ```
5. Read the URL from the log (or default `http://127.0.0.1:8765`) and report to root:

   > Server up at http://localhost:8765 — open it in your browser.

   Optionally `open http://localhost:8765` on macOS to auto-launch the default browser.

---

## §C. Stop the server

When root says `main stop server`:

```bash
if [ -f .pentheon-chat.pid ]; then
  kill "$(cat .pentheon-chat.pid)" 2>/dev/null || true
  rm -f .pentheon-chat.pid
fi
pkill -f "uvicorn web_chat.backend:app" 2>/dev/null || true
```

Report:

> Stopped.

---

## §D. Uninstall

Tell root the manual steps; do **not** delete without confirmation:

```bash
rm -rf web_chat .venv pentheon-chat pentheon-chat.requirements.txt .pentheon-chat.log .pentheon-chat.pid
```

---

## Notes for `main`

- **No agents/skills are added.** Pentheon-Chat reads `agents/` from the target
  project's `cwd` at runtime — sidebar shortcuts will auto-populate from whatever
  agents that project has.
- **The web UI uses `--permission-mode bypassPermissions`** so the agent can run
  tools without prompts. Warn root once if they pick a working folder containing
  sensitive files via the in-app folder picker.
- **`AskUserQuestion` and `ExitPlanMode` are disallowed** at the CLI level
  (interactive tools would block the stream) — the agent will phrase questions
  as inline text.
- **Sessions persist** in `web_chat/sessions/*.json` per target project.
- **Uploads** go to `web_chat/uploads/`; clean periodically.
