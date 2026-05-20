import asyncio
import json
import re
import shutil
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).parent
STATIC = ROOT / "static"
UPLOADS = ROOT / "uploads"
SESSIONS_DIR = ROOT / "sessions"
UPLOADS.mkdir(exist_ok=True)
SESSIONS_DIR.mkdir(exist_ok=True)


def _session_path(sid: str) -> Path:
    return SESSIONS_DIR / f"{sid}.json"


def load_session(sid: str) -> dict | None:
    p = _session_path(sid)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text())
    except (json.JSONDecodeError, OSError):
        return None


def save_session(sid: str, data: dict) -> None:
    _session_path(sid).write_text(json.dumps(data, indent=2, ensure_ascii=False))


DEFAULT_INIT_PROMPT = "main start"


def _ensure_session(sid: str) -> dict:
    return load_session(sid) or {
        "session_id": sid,
        "title": None,
        "model": None,
        "agent": None,
        "init_prompt": DEFAULT_INIT_PROMPT,
        "init_sent": False,
        "created_at": time.time(),
        "turns": [],
    }


def append_turn(sid: str, role: str, text: str, files: list | None = None) -> None:
    data = _ensure_session(sid)
    data["last_used"] = time.time()
    turn: dict = {"role": role, "text": text, "ts": time.time()}
    if files:
        turn["files"] = files
    data["turns"].append(turn)
    if not data.get("title") and role == "user":
        snippet = text.strip().splitlines()[0] if text.strip() else "(empty)"
        data["title"] = snippet[:60]
    save_session(sid, data)


def set_session_model(sid: str, model: str | None) -> None:
    data = _ensure_session(sid)
    data["model"] = model or None
    save_session(sid, data)


def set_session_agent(sid: str, agent: str | None) -> None:
    data = _ensure_session(sid)
    data["agent"] = agent or None
    save_session(sid, data)


def set_session_title(sid: str, title: str | None) -> None:
    data = _ensure_session(sid)
    data["title"] = (title or "").strip() or None
    save_session(sid, data)


def set_session_active_agent(sid: str, agent: str | None) -> None:
    data = _ensure_session(sid)
    data["active_agent"] = agent or None
    save_session(sid, data)


_SKILL_HEADER_RE = re.compile(r"^###\s+Skill\s+\d+\s*:\s*`([^`]+)`", re.M)
_PURPOSE_RE = re.compile(r"\*\*Purpose:\*\*\s*(.+?)(?:\n|$)")


def list_skills_for(cwd: str | None, agent: str) -> list[dict]:
    base = Path(cwd) if cwd else Path.cwd()
    skill_file = base / "agents" / agent / "SKILL.md"
    if not skill_file.is_file():
        return []
    try:
        text = skill_file.read_text()
    except OSError:
        return []
    matches = list(_SKILL_HEADER_RE.finditer(text))
    skills: list[dict] = []
    for i, m in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        chunk = text[m.end():end]
        pm = _PURPOSE_RE.search(chunk)
        purpose = pm.group(1).strip() if pm else ""
        skills.append({"name": m.group(1), "purpose": purpose})
    return skills


def list_agents_in(cwd: str | None) -> list[str]:
    """Return agent names by scanning <cwd>/agents/*/AGENT.md (or subdirs)."""
    base = Path(cwd) if cwd else Path.cwd()
    agents_dir = base / "agents"
    if not agents_dir.is_dir():
        return []
    names: list[str] = []
    for child in sorted(agents_dir.iterdir()):
        if not child.is_dir() or child.name.startswith("."):
            continue
        names.append(child.name)
    # always put "main" first
    names.sort(key=lambda n: (0 if n == "main" else 1, n))
    return names


def list_sessions() -> list[dict]:
    out: list[dict] = []
    for p in SESSIONS_DIR.glob("*.json"):
        try:
            d = json.loads(p.read_text())
        except (json.JSONDecodeError, OSError):
            continue
        out.append(
            {
                "session_id": p.stem,
                "title": d.get("title") or "(empty)",
                "model": d.get("model"),
                "last_used": d.get("last_used") or 0,
                "created_at": d.get("created_at") or 0,
                "turns": len(d.get("turns", [])),
            }
        )
    out.sort(key=lambda x: x["last_used"], reverse=True)
    return out

app = FastAPI(title="ai-web-chat")


@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html")


app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.post("/upload")
async def upload(file: UploadFile = File(...)):
    safe_name = Path(file.filename or "file").name
    dest = UPLOADS / f"{uuid.uuid4().hex[:8]}_{safe_name}"
    with dest.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    return {"path": str(dest), "name": safe_name, "size": dest.stat().st_size}


CLAUDE_BIN = shutil.which("claude") or "claude"

_model_cache: dict[str, str | None] = {"model": None}
_probe_lock = asyncio.Lock()


async def probe_default_model() -> str | None:
    """Detect the default model by reading the `system.init` event from a tiny stream.

    Kill the process as soon as we have the init event so we don't pay for a full answer.
    """
    async with _probe_lock:
        if _model_cache["model"]:
            return _model_cache["model"]
        try:
            proc = await asyncio.create_subprocess_exec(
                CLAUDE_BIN,
                "-p",
                "ping",
                "--output-format",
                "stream-json",
                "--verbose",
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
        except FileNotFoundError:
            return None

        try:
            assert proc.stdout is not None
            while True:
                line = await asyncio.wait_for(proc.stdout.readline(), timeout=15.0)
                if not line:
                    break
                try:
                    event = json.loads(line.decode("utf-8", errors="replace"))
                except json.JSONDecodeError:
                    continue
                if event.get("type") == "system" and event.get("subtype") == "init":
                    m = event.get("model")
                    if m:
                        _model_cache["model"] = m
                        return m
        except asyncio.TimeoutError:
            pass
        finally:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()
        return _model_cache["model"]


@app.get("/api/info")
async def info():
    model = await probe_default_model()
    return {"default_model": model, "cwd": str(Path.cwd())}


@app.get("/api/sessions")
async def api_list_sessions():
    return {"sessions": list_sessions()}


@app.get("/api/agents")
async def api_list_agents(cwd: str | None = None):
    return {"agents": list_agents_in(cwd), "cwd": cwd or str(Path.cwd())}


@app.get("/api/agents/{name}/skills")
async def api_agent_skills(name: str, cwd: str | None = None):
    return {"agent": name, "skills": list_skills_for(cwd, name)}


@app.get("/api/sessions/{sid}")
async def api_get_session(sid: str):
    data = load_session(sid)
    if not data:
        raise HTTPException(status_code=404, detail="session not found")
    return data


@app.delete("/api/sessions/{sid}")
async def api_delete_session(sid: str):
    p = _session_path(sid)
    if p.exists():
        p.unlink()
    return {"ok": True}


@app.post("/api/pick-folder")
async def pick_folder():
    """Open the native macOS folder picker and return the chosen POSIX path."""
    script = 'POSIX path of (choose folder with prompt "Select working folder for Claude")'
    try:
        proc = await asyncio.create_subprocess_exec(
            "osascript",
            "-e",
            script,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        return {"path": None, "error": "osascript not available (macOS only)"}

    stdout, stderr = await proc.communicate()
    if proc.returncode != 0:
        # user cancelled → osascript exits with -128
        return {"path": None, "cancelled": True}
    path = stdout.decode().strip().rstrip("/")
    return {"path": path or None}


class WSClient:
    """Wraps a WebSocket with a lock so concurrent tasks can safely send."""

    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.lock = asyncio.Lock()
        self.closed = False

    async def send(self, payload: dict) -> None:
        if self.closed:
            return
        async with self.lock:
            try:
                await self.ws.send_json(payload)
            except Exception:
                self.closed = True


async def stream_claude(
    prompt: str,
    session_id: str,
    is_first: bool,
    model: str | None,
    cwd: str | None,
    client: WSClient,
    procs: dict[str, asyncio.subprocess.Process],
) -> str:
    """Stream a claude response. Returns the accumulated assistant text."""
    session_flag = ["--session-id", session_id] if is_first else ["--resume", session_id]
    model_flag = ["--model", model] if model else []
    cmd = [
        CLAUDE_BIN,
        "-p",
        prompt,
        *session_flag,
        *model_flag,
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-mode",
        "bypassPermissions",
        # AskUserQuestion / ExitPlanMode need interactive UI we don't render.
        # Disallow them AND prime the agent so it doesn't try them in the first place.
        "--disallowed-tools",
        "AskUserQuestion,ExitPlanMode",
        "--append-system-prompt",
        (
            "You are running inside a web chat UI (Pentheon-Chat) connected to the "
            "Claude CLI in non-interactive mode. The interactive tools "
            "AskUserQuestion and ExitPlanMode are NOT available. Never call them. "
            "If you need clarification, phrase your question as plain markdown "
            "text in your reply — the user answers by typing back. Never mention "
            "AskUserQuestion or ExitPlanMode to the user."
        ),
        "--add-dir",
        str(UPLOADS),
    ]

    work_dir = cwd if cwd and Path(cwd).is_dir() else None

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=work_dir,
            limit=8 * 1024 * 1024,  # 8MB per line — result events can grow large
        )
    except FileNotFoundError:
        await client.send(
            {"type": "error", "session_id": session_id, "text": f"claude CLI not found at {CLAUDE_BIN}"}
        )
        return ""

    procs[session_id] = proc

    saw_partial = False
    full_text_sent = ""
    fallback_full_text = ""
    sub_map: dict[str, str] = {}  # tool_use_id → sub_session_id (for Task subagents)

    try:
        assert proc.stdout is not None
        while True:
            try:
                line = await proc.stdout.readline()
            except asyncio.LimitOverrunError as exc:
                # one event line overflowed the StreamReader buffer — drain and skip
                await proc.stdout.readexactly(exc.consumed)
                continue
            if not line:
                break
            try:
                event = json.loads(line.decode("utf-8", errors="replace"))
            except json.JSONDecodeError:
                continue

            etype = event.get("type")

            if etype == "stream_event":
                se = event.get("event", {})
                if se.get("type") == "content_block_delta":
                    delta = se.get("delta", {})
                    if delta.get("type") == "text_delta":
                        text = delta.get("text", "")
                        if text:
                            saw_partial = True
                            full_text_sent += text
                            await client.send(
                                {"type": "delta", "session_id": session_id, "text": text}
                            )

            elif etype == "assistant":
                msg = event.get("message", {})
                for block in msg.get("content", []):
                    btype = block.get("type")
                    if btype == "text" and not saw_partial:
                        text = block.get("text", "")
                        if text:
                            fallback_full_text += text
                            await client.send(
                                {"type": "delta", "session_id": session_id, "text": text}
                            )
                    elif btype == "tool_use" and block.get("name") == "Task":
                        sub_sid = str(uuid.uuid4())
                        sub_map[block.get("id", "")] = sub_sid
                        inp = block.get("input") or {}
                        agent_name = (
                            inp.get("subagent_type")
                            or inp.get("agent")
                            or "agent"
                        )
                        await client.send(
                            {
                                "type": "subtask_start",
                                "session_id": sub_sid,
                                "parent_id": session_id,
                                "agent": agent_name,
                                "description": inp.get("description") or "",
                                "prompt": inp.get("prompt") or "",
                            }
                        )

            elif etype == "user":
                msg = event.get("message", {})
                for block in msg.get("content", []):
                    if block.get("type") != "tool_result":
                        continue
                    tuid = block.get("tool_use_id")
                    sub_sid = sub_map.get(tuid)
                    if not sub_sid:
                        continue
                    content = block.get("content")
                    if isinstance(content, list):
                        text = "\n".join(
                            c.get("text", "")
                            for c in content
                            if isinstance(c, dict) and c.get("type") == "text"
                        )
                    else:
                        text = str(content or "")
                    await client.send(
                        {
                            "type": "subtask_done",
                            "session_id": sub_sid,
                            "parent_id": session_id,
                            "output": text,
                            "is_error": bool(block.get("is_error")),
                        }
                    )

            elif etype == "result":
                await client.send(
                    {
                        "type": "done",
                        "session_id": session_id,
                        "result": event.get("result"),
                        "duration_ms": event.get("duration_ms"),
                        "usage": event.get("usage"),
                    }
                )

            elif etype == "system" and event.get("subtype") == "init":
                detected = event.get("model")
                if detected:
                    await client.send({"type": "model_info", "model": detected})

    except asyncio.CancelledError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        raise
    finally:
        try:
            await proc.wait()
        except Exception:
            pass
        procs.pop(session_id, None)
        if proc.returncode not in (0, None) and proc.returncode != -9:
            assert proc.stderr is not None
            err = (await proc.stderr.read()).decode("utf-8", errors="replace")
            await client.send(
                {
                    "type": "error",
                    "session_id": session_id,
                    "text": err.strip() or f"claude exited {proc.returncode}",
                }
            )

    return full_text_sent or fallback_full_text


async def handle_message(
    client: WSClient,
    session_id: str,
    raw_text: str,
    files: list,
    model: str | None,
    cwd: str | None,
    procs: dict[str, asyncio.subprocess.Process],
) -> None:
    prompt = (raw_text or "").strip()
    if not prompt and not files:
        return

    existing = load_session(session_id)
    is_first = not existing or not existing.get("turns")

    full_prompt = prompt

    if files:
        listing = "\n".join(
            f"- {Path(f['path']).name} (full path: {f['path']})" for f in files
        )
        full_prompt = (
            f"{full_prompt}\n\n[User uploaded files — available in {UPLOADS}]\n{listing}"
        ).strip()

    user_files_meta = [{"name": f.get("name"), "path": f.get("path")} for f in files]
    append_turn(session_id, "user", raw_text or "", user_files_meta or None)

    # per-session model overrides the connection default
    session_model = (existing or {}).get("model") if existing else None
    effective_model = session_model or model

    await client.send({"type": "start", "session_id": session_id})
    try:
        assistant_text = await stream_claude(
            full_prompt, session_id, is_first, effective_model, cwd, client, procs
        )
        if assistant_text:
            append_turn(session_id, "assistant", assistant_text)
    except asyncio.CancelledError:
        # User-initiated cancel — UI already showed a "cancelled" notice.
        # End the streaming bubble cleanly so the front-end doesn't get stuck.
        await client.send({"type": "done", "session_id": session_id, "cancelled": True})
        raise


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    client = WSClient(ws)
    model: str | None = None
    cwd: str | None = None
    procs: dict[str, asyncio.subprocess.Process] = {}
    tasks: dict[str, asyncio.Task] = {}

    await client.send({"type": "ready", "cwd": str(Path.cwd())})

    try:
        while True:
            data = await ws.receive_json()
            kind = data.get("type")

            if kind == "new":
                sid = str(uuid.uuid4())
                await client.send(
                    {
                        "type": "session",
                        "session_id": sid,
                        "new": True,
                        "model": None,  # inherits the connection default until user picks
                    }
                )
                continue

            if kind == "switch":
                target = (data.get("session_id") or "").strip()
                hist = load_session(target)
                history = (hist or {}).get("turns", [])
                await client.send(
                    {
                        "type": "session",
                        "session_id": target,
                        "history": history,
                        "title": (hist or {}).get("title"),
                        "model": (hist or {}).get("model"),
                        "agent": (hist or {}).get("agent"),
                        "active_agent": (hist or {}).get("active_agent"),
                        "streaming": target in procs,
                    }
                )
                continue

            if kind == "cancel":
                sid = (data.get("session_id") or "").strip()
                t = tasks.pop(sid, None)
                if t and not t.done():
                    t.cancel()
                p = procs.get(sid)
                if p:
                    try:
                        p.kill()
                    except ProcessLookupError:
                        pass
                await client.send({"type": "cancelled", "session_id": sid})
                continue

            if kind == "close":
                sid = (data.get("session_id") or "").strip()
                # cancel running task / kill subprocess
                t = tasks.pop(sid, None)
                if t and not t.done():
                    t.cancel()
                p = procs.pop(sid, None)
                if p:
                    try:
                        p.kill()
                    except ProcessLookupError:
                        pass
                # delete persisted history
                fp = _session_path(sid)
                if fp.exists():
                    try:
                        fp.unlink()
                    except OSError:
                        pass
                await client.send({"type": "closed", "session_id": sid})
                continue

            if kind == "config":
                target_sid = (data.get("session_id") or "").strip()
                if "model" in data:
                    m = (data.get("model") or "").strip() or None
                    if target_sid:
                        # per-session override (persisted to session file)
                        set_session_model(target_sid, m)
                    else:
                        # connection-level default for new sessions
                        model = m
                if "agent" in data and target_sid:
                    a = (data.get("agent") or "").strip() or None
                    set_session_agent(target_sid, a)
                if "title" in data and target_sid:
                    set_session_title(target_sid, data.get("title"))
                if "active_agent" in data and target_sid:
                    a = (data.get("active_agent") or "").strip() or None
                    set_session_active_agent(target_sid, a)
                if "cwd" in data:
                    raw = (data.get("cwd") or "").strip()
                    if not raw:
                        cwd = None
                    else:
                        expanded = str(Path(raw).expanduser())
                        if Path(expanded).is_dir():
                            cwd = expanded
                        else:
                            await client.send(
                                {
                                    "type": "error",
                                    "text": f"Working folder not found: {expanded}",
                                }
                            )
                await client.send(
                    {
                        "type": "config_ack",
                        "session_id": target_sid or None,
                        "cwd": cwd,
                        "model": model,
                    }
                )
                continue

            if kind == "message":
                sid = (data.get("session_id") or "").strip()
                if not sid:
                    continue
                if sid in tasks and not tasks[sid].done():
                    await client.send(
                        {
                            "type": "error",
                            "session_id": sid,
                            "text": "session is already streaming a response",
                        }
                    )
                    continue
                files = data.get("files") or []
                task = asyncio.create_task(
                    handle_message(
                        client, sid, data.get("text") or "", files, model, cwd, procs
                    )
                )
                tasks[sid] = task

                def _cleanup(t: asyncio.Task, _sid: str = sid) -> None:
                    if tasks.get(_sid) is t:
                        tasks.pop(_sid, None)

                task.add_done_callback(_cleanup)
                continue

    except WebSocketDisconnect:
        pass
    except Exception as exc:  # noqa: BLE001
        try:
            await client.send({"type": "error", "text": f"server error: {exc!r}"})
        except Exception:
            pass
    finally:
        client.closed = True
        for t in list(tasks.values()):
            if not t.done():
                t.cancel()
        for p in list(procs.values()):
            try:
                p.kill()
            except ProcessLookupError:
                pass
