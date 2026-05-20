# ai-web-chat

Local web chat UI for the `claude` CLI on this machine. FastAPI backend + vanilla JS frontend, streamed over WebSocket.

## Features

- Real-time streaming responses from local `claude` CLI (no API key needed)
- Per-tab session id (passed to `claude --session-id`) so each tab has its own conversation
- **New session** button to start fresh
- Markdown rendering with syntax-highlighted code blocks
- Multi-line composer (Enter = send, Shift+Enter = newline, auto-grow)
- File upload via button or drag-and-drop (files are placed in `web_chat/uploads/` and `--add-dir`'d to Claude so it can read them)
- Typing indicator + animated streaming cursor

## Run

```bash
# from repo root
.venv/bin/python -m uvicorn web_chat.backend:app --reload --port 8765
```

Open http://localhost:8765

## How it works

- Browser opens a WebSocket to `/ws`. Server assigns a UUID `session_id`.
- On each user message, server runs:
  ```
  claude -p "<prompt>" --session-id <uuid> --output-format stream-json --verbose --include-partial-messages --add-dir web_chat/uploads
  ```
- Server parses JSONL events; `content_block_delta` events are forwarded as `{type: "delta", text}` over WS.
- Frontend appends deltas to the current bubble and re-renders markdown live.
- **New session** generates a fresh UUID — Claude starts a clean conversation.

## Notes

- `claude` CLI must be on PATH for the backend process.
- All file uploads go to `web_chat/uploads/` and are visible to Claude via `--add-dir`. Clear it manually if it gets full.
- For network access from another device on your LAN, add `--host 0.0.0.0` to the uvicorn command.
