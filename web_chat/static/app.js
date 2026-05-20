(() => {
  // ---------- DOM ----------
  const chatRoot = document.getElementById("chat");
  const tabsStrip = document.getElementById("tabs-strip");
  const newTabBtn = document.getElementById("new-tab-btn");
  const input = document.getElementById("input");
  const sendBtn = document.getElementById("send-btn");
  const uploadBtn = document.getElementById("upload-btn");
  const fileInput = document.getElementById("file-input");
  const attachmentsEl = document.getElementById("attachments");
  const composer = document.querySelector(".composer");
  const modelSelect = document.getElementById("model-select");
  const cwdBtn = document.getElementById("cwd-btn");
  const cwdLabel = document.getElementById("cwd-label");
  const agentsList = document.getElementById("agents-list");
  const skillsList = document.getElementById("skills-list");
  const skillsTitleName = document.getElementById("skills-title-name");

  // ---------- markdown ----------
  marked.setOptions({
    gfm: true,
    breaks: true,
    highlight: (code, lang) => {
      try {
        if (lang && hljs.getLanguage(lang)) {
          return hljs.highlight(code, { language: lang }).value;
        }
        return hljs.highlightAuto(code).value;
      } catch {
        return code;
      }
    },
  });
  const renderMarkdown = (text) =>
    DOMPurify.sanitize(marked.parse(text || ""), { ADD_ATTR: ["target"] });

  // ---------- state ----------
  let ws = null;
  /** @type {Map<string, Tab>} */
  const tabs = new Map();
  let activeSid = null;
  let syncingDropdown = false;
  const savedModel = localStorage.getItem("aiwc.model") || "";
  let currentCwd = localStorage.getItem("aiwc.cwd") || "";
  modelSelect.value = savedModel;
  if (currentCwd) {
    cwdLabel.textContent = currentCwd;
    cwdBtn.classList.add("active");
  }

  // ---------- helpers ----------
  function escapeHtml(s) {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }
  function fmtTime(epoch) {
    if (!epoch) return "";
    const d = new Date(epoch * 1000);
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return "just now";
    if (diff < 3600) return Math.floor(diff / 60) + "m ago";
    if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
    return d.toLocaleDateString();
  }

  // ---------- Tab ----------
  class Tab {
    constructor(sid, { title = null, persisted = false, model = "", agent = "", activeAgent = "main", isSub = false, parentId = null } = {}) {
      this.sid = sid;
      this.title = title || (isSub ? "(sub) agent" : "new session");
      this.streaming = false;
      this.streamingEl = null;
      this.streamingBuf = "";
      this.pendingFiles = [];
      this.draft = "";
      this.model = model || "";
      this.agent = agent || "";
      this.activeAgent = activeAgent || "main";
      this.persisted = persisted;
      this.isSub = isSub;
      this.parentId = parentId;

      this.panel = document.createElement("div");
      this.panel.className = "chat-panel" + (this.isSub ? " sub" : "");
      this.panel.dataset.sid = sid;
      this.panel.hidden = true;
      chatRoot.appendChild(this.panel);

      this.tabEl = document.createElement("div");
      this.tabEl.className = "tab" + (this.isSub ? " sub" : "");
      this.tabEl.dataset.sid = sid;
      this.tabEl.innerHTML = `
        <span class="tab-dot" hidden></span>
        <span class="tab-title"></span>
        <button class="tab-close" title="Close session (terminate + delete)">×</button>`;
      this.tabEl.querySelector(".tab-title").textContent = this.title;
      this.tabEl.addEventListener("click", (e) => {
        if (e.target.closest(".tab-close")) return;
        if (e.target.closest(".tab-title-input")) return;
        activate(this.sid);
      });
      this.tabEl.querySelector(".tab-title").addEventListener("dblclick", (e) => {
        if (this.isSub) return;
        e.stopPropagation();
        this.startRenaming();
      });
      this.tabEl.querySelector(".tab-close").addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.isSub) {
          // sub tabs are display-only; close locally only
          closeTab(this.sid);
        } else {
          send({ type: "close", session_id: this.sid });
        }
      });
      tabsStrip.insertBefore(this.tabEl, newTabBtn);

      this.showEmpty();
    }

    showEmpty() {
      this.panel.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon"><div class="sprite sprite-xl idle" data-mascot></div></div>
          <h1>How can I help, root?</h1>
          <p>เริ่มพิมพ์ข้อความด้านล่าง หรือลากไฟล์มาวาง — แบบเดียวกับ <code>claude</code> ใน terminal · คลิก Aria ดูเล่นได้</p>
        </div>`;
      const mascot = this.panel.querySelector("[data-mascot]");
      if (mascot) attachMascotClick(mascot);
    }

    clearEmpty() {
      const e = this.panel.querySelector(".empty-state");
      if (e) e.remove();
    }

    setTitle(t) {
      this.title = t || this.title;
      this.tabEl.querySelector(".tab-title").textContent = this.title;
    }

    startRenaming() {
      const titleEl = this.tabEl.querySelector(".tab-title");
      const old = this.title;
      const input = document.createElement("input");
      input.type = "text";
      input.value = old;
      input.className = "tab-title-input";
      input.maxLength = 60;
      titleEl.replaceWith(input);
      input.focus();
      input.select();

      const finish = (commit) => {
        const newVal = input.value.trim();
        const span = document.createElement("span");
        span.className = "tab-title";
        span.textContent = commit && newVal ? newVal : old;
        input.replaceWith(span);
        // re-bind dblclick on the new span
        span.addEventListener("dblclick", (e) => {
          if (this.isSub) return;
          e.stopPropagation();
          this.startRenaming();
        });
        if (commit && newVal && newVal !== old) {
          this.title = newVal;
          send({ type: "config", session_id: this.sid, title: newVal });
        }
      };

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
      input.addEventListener("click", (e) => e.stopPropagation());
    }

    setStreaming(on) {
      this.streaming = on;
      this.tabEl.querySelector(".tab-dot").hidden = !on;
      if (this.sid === activeSid) {
        setSendEnabled(!on);
        if (typeof refreshAgentButtons === "function") refreshAgentButtons();
        if (typeof refreshSkills === "function") refreshSkills();
      }
    }

    addUserMessage(text, files) {
      this.clearEmpty();
      const wrap = document.createElement("div");
      wrap.className = "message user";
      const fileList =
        files && files.length
          ? `<div class="attachments" style="margin-top:8px">${files
              .map((f) => `<span class="chip">📎 ${escapeHtml(f.name)}</span>`)
              .join("")}</div>`
          : "";
      wrap.innerHTML = `
        <div class="avatar">R</div>
        <div class="bubble">
          <div class="role">root</div>
          <div class="content user-content">${renderMarkdown(text)}</div>
          ${fileList}
        </div>`;
      wrap.querySelectorAll("pre code").forEach((b) => hljs.highlightElement(b));
      attachCopyButton(wrap.querySelector(".bubble"), () => text);
      this.panel.appendChild(wrap);
      if (this.sid === activeSid) scrollToBottom();
      // set title from first user msg if still default
      if (this.title === "new session" && text.trim()) {
        this.setTitle(text.trim().split("\n")[0].slice(0, 40));
      }
    }

    addAssistantHistory(text) {
      this.clearEmpty();
      const wrap = document.createElement("div");
      wrap.className = "message assistant";
      wrap.innerHTML = `
        <div class="avatar sprite sprite-md idle"></div>
        <div class="bubble">
          <div class="role">agent</div>
          <div class="content">${renderMarkdown(text)}</div>
        </div>`;
      wrap.querySelectorAll("pre code").forEach((b) => hljs.highlightElement(b));
      wrap.querySelectorAll("a").forEach((a) => a.setAttribute("target", "_blank"));
      attachCopyButton(wrap.querySelector(".bubble"), () => text);
      this.panel.appendChild(wrap);
      if (this.sid === activeSid) scrollToBottom();
    }

    beginAssistantStreaming() {
      this.clearEmpty();
      const wrap = document.createElement("div");
      wrap.className = "message assistant";
      wrap.innerHTML = `
        <div class="avatar sprite sprite-md jump"></div>
        <div class="bubble">
          <div class="role">agent</div>
          <div class="content"><div class="typing"><span></span><span></span><span></span></div></div>
        </div>`;
      this.panel.appendChild(wrap);
      this.streamingAvatar = wrap.querySelector(".avatar");
      this.streamingEl = wrap.querySelector(".content");
      // keep jumping the whole time agent is thinking — cuter than focus
      this.streamingBuf = "";
      this.setStreaming(true);
      if (this.sid === activeSid) scrollToBottom();
    }

    appendDelta(text) {
      if (!this.streamingEl) return;
      this.streamingBuf += text;
      this.streamingEl.innerHTML =
        renderMarkdown(this.streamingBuf) + '<span class="cursor"></span>';
      if (this.sid === activeSid) scrollToBottom();
    }

    endStreaming() {
      const finalText = this.streamingBuf;
      if (this.streamingEl) {
        this.streamingEl.innerHTML = renderMarkdown(finalText) || "<em>(no response)</em>";
        this.streamingEl.querySelectorAll("pre code").forEach((b) => hljs.highlightElement(b));
        this.streamingEl.querySelectorAll("a").forEach((a) => a.setAttribute("target", "_blank"));
        const bubble = this.streamingEl.closest(".bubble");
        if (bubble && !bubble.querySelector(".copy-btn")) {
          attachCopyButton(bubble, () => finalText);
        }
      }
      // sprite: clear thinking → teach briefly → idle
      const av = this.streamingAvatar;
      if (av) {
        av.classList.remove("jump", "focus", "surprised");
        av.classList.add("teach");
        setTimeout(() => {
          av.classList.remove("teach");
          av.classList.add("idle");
        }, 1800);
      }
      this.streamingAvatar = null;
      this.streamingEl = null;
      this.streamingBuf = "";
      this.setStreaming(false);
    }

    addError(text) {
      const e = document.createElement("div");
      e.className = "error";
      e.textContent = text;
      this.panel.appendChild(e);
      if (this.sid === activeSid) scrollToBottom();
    }

    destroy() {
      this.panel.remove();
      this.tabEl.remove();
    }
  }

  // ---------- copy button ----------
  function attachCopyButton(bubble, getText) {
    const btn = document.createElement("button");
    btn.className = "copy-btn";
    btn.title = "Copy message";
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
      </svg><span>Copy</span>`;
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(getText());
        btn.classList.add("copied");
        btn.querySelector("span").textContent = "Copied";
        setTimeout(() => {
          btn.classList.remove("copied");
          btn.querySelector("span").textContent = "Copy";
        }, 1500);
      } catch {
        btn.querySelector("span").textContent = "Failed";
      }
    });
    bubble.appendChild(btn);
  }

  function scrollToBottom() {
    chatRoot.scrollTop = chatRoot.scrollHeight;
  }

  // ---- mascot helpers ----
  const SPRITE_STATES = ["idle", "jump", "focus", "teach", "surprised", "sleep", "walk"];

  function spriteSetState(el, state) {
    SPRITE_STATES.forEach((s) => el.classList.remove(s));
    el.classList.add(state);
  }

  function setMascotState(state) {
    document.querySelectorAll("[data-mascot]").forEach((el) => spriteSetState(el, state));
  }

  function attachMascotClick(el) {
    const cycle = ["idle", "focus", "teach", "jump", "surprised", "sleep", "walk"];
    let i = 0;
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      i = (i + 1) % cycle.length;
      spriteSetState(el, cycle[i]);
    });
  }

  function setSendEnabled(on) {
    const tab = currentTab();
    const isStreaming = !!(tab && tab.streaming);
    const isSub = !!(tab && tab.isSub);
    const connected = ws && ws.readyState === WebSocket.OPEN;

    // Streaming → button becomes a STOP button (always clickable while connected)
    if (isStreaming && !isSub) {
      sendBtn.classList.add("stopping");
      sendBtn.disabled = !connected;
      sendBtn.title = "Stop generating (cancel this turn)";
    } else {
      sendBtn.classList.remove("stopping");
      sendBtn.disabled = !on || !connected || isSub;
      sendBtn.title = "Send (Enter)";
    }
    input.disabled = isSub;
    input.placeholder = isSub
      ? "(sub-agent tab is read-only)"
      : "Send a message…  (Markdown supported · Enter = send · Shift+Enter = newline · Tab = indent)";
  }

  function currentTab() {
    return activeSid ? tabs.get(activeSid) : null;
  }

  // ---------- tab management ----------
  function activate(sid) {
    if (!tabs.has(sid)) return;
    if (activeSid && tabs.has(activeSid)) {
      const prev = tabs.get(activeSid);
      prev.panel.hidden = true;
      prev.tabEl.classList.remove("active");
      prev.draft = input.value;
      prev.pendingFiles = pendingFilesSync();
    }
    activeSid = sid;
    localStorage.setItem("aiwc.session", sid);
    const tab = tabs.get(sid);
    tab.panel.hidden = false;
    tab.tabEl.classList.add("active");
    input.value = tab.draft || "";
    autoresize();
    renderPendingFiles(tab.pendingFiles);
    // sync dropdowns to this tab
    syncingDropdown = true;
    modelSelect.value = tab.model || "";
    syncingDropdown = false;
    refreshAgentButtons();
    refreshSkills();
    setSendEnabled(true);
    scrollToBottom();
    input.focus();
  }

  function openTab(sid, opts = {}) {
    if (tabs.has(sid)) {
      activate(sid);
      return tabs.get(sid);
    }
    const tab = new Tab(sid, opts);
    tabs.set(sid, tab);
    activate(sid);
    return tab;
  }

  function openSubTab(sid, parentId, agent, description, prompt) {
    if (tabs.has(sid)) return tabs.get(sid);
    const parent = tabs.get(parentId);
    const parentTitle = parent ? parent.title : parentId.slice(0, 8);
    const tab = new Tab(sid, {
      title: `(sub) ${agent}`,
      isSub: true,
      parentId,
      agent,
    });
    tabs.set(sid, tab);
    tab.clearEmpty();
    // header
    const header = document.createElement("div");
    header.className = "sub-banner";
    header.innerHTML = `
      <div><strong>sub-agent:</strong> ${escapeHtml(agent)}
      ${description ? `· <em>${escapeHtml(description)}</em>` : ""}</div>
      <div class="sub-banner-sub">spawned by ${escapeHtml(parentTitle)} · read-only display</div>`;
    tab.panel.appendChild(header);
    // initial prompt as user-like message
    tab.addUserMessage(prompt || "(no prompt)", []);
    // typing indicator
    tab.beginAssistantStreaming();
    return tab;
  }

  function closeTab(sid) {
    const tab = tabs.get(sid);
    if (!tab) return;
    tab.destroy();
    tabs.delete(sid);
    if (activeSid === sid) {
      activeSid = null;
      // pick another tab to activate, or create a new one
      const next = tabs.values().next().value;
      if (next) {
        activate(next.sid);
      } else {
        send({ type: "new" });
      }
    }
  }

  // ---------- websocket ----------
  function send(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
  }

  function connect() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.onopen = async () => {
      sendConfig();
      setMascotState("idle");
      // restore: list server sessions and attempt to reopen the last active one
      try {
        const res = await fetch("/api/sessions");
        const data = await res.json();
        const list = data.sessions || [];
        const lastActive = localStorage.getItem("aiwc.session");
        if (list.length === 0) {
          send({ type: "new" });
        } else {
          // open all persisted sessions as tabs
          for (const s of list) {
            send({ type: "switch", session_id: s.session_id });
          }
          // remember preferred active
          if (lastActive && list.some((s) => s.session_id === lastActive)) {
            setTimeout(() => activate(lastActive), 100);
          }
        }
      } catch {
        send({ type: "new" });
      }
      setSendEnabled(true);
    };
    ws.onclose = () => {
      setSendEnabled(false);
      setMascotState("sleep");
      setTimeout(connect, 1500);
    };
    ws.onerror = (e) => console.error("ws error", e);
    ws.onmessage = (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      handle(data);
    };
  }

  function handle(data) {
    const sid = data.session_id;
    switch (data.type) {
      case "ready":
        if (data.cwd && !currentCwd) cwdLabel.textContent = data.cwd;
        break;
      case "session": {
        if (!sid) return;
        const isNew = !!data.new;
        const title = data.title || (isNew ? "new session" : null);
        const model = data.model || "";
        const activeAgent = data.active_agent || "main";
        let tab = tabs.get(sid);
        if (!tab) {
          tab = new Tab(sid, { title, persisted: !isNew, model, activeAgent });
          tabs.set(sid, tab);
        } else {
          if (title) tab.setTitle(title);
          tab.model = model;
          tab.activeAgent = activeAgent;
          if (sid === activeSid) {
            syncingDropdown = true;
            modelSelect.value = model;
            syncingDropdown = false;
            refreshSkills();
          }
        }
        // render history if provided (replaces current panel content)
        if (Array.isArray(data.history)) {
          tab.panel.innerHTML = "";
          if (data.history.length === 0) {
            tab.showEmpty();
          } else {
            for (const t of data.history) {
              if (t.role === "user") tab.addUserMessage(t.text || "", t.files || []);
              else if (t.role === "assistant") tab.addAssistantHistory(t.text || "");
            }
          }
        }
        if (data.streaming) tab.setStreaming(true);
        if (isNew || !activeSid) activate(sid);
        break;
      }
      case "model_info":
        applyDetectedModel(data.model);
        break;
      case "config_ack":
        // brief visual flash on active tab
        if (activeSid) {
          const t = tabs.get(activeSid);
          if (t) t.tabEl.style.borderColor = "var(--accent)";
          setTimeout(() => {
            if (t) t.tabEl.style.borderColor = "";
          }, 400);
        }
        break;
      case "start": {
        const tab = tabs.get(sid);
        if (tab) tab.beginAssistantStreaming();
        break;
      }
      case "delta": {
        const tab = tabs.get(sid);
        if (tab) tab.appendDelta(data.text || "");
        break;
      }
      case "done": {
        const tab = tabs.get(sid);
        if (tab) {
          if (data.cancelled) {
            tab.streamingBuf = (tab.streamingBuf || "") + "\n\n*— cancelled by user —*";
          }
          tab.endStreaming();
        }
        break;
      }
      case "cancelled": {
        const tab = tabs.get(sid);
        if (tab && tab.streaming) {
          // server confirms cancel; the matching `done` will end the bubble
          tab.streamingBuf = (tab.streamingBuf || "") + "\n\n*— cancelled —*";
        }
        break;
      }
      case "error": {
        const tab = sid ? tabs.get(sid) : currentTab();
        if (tab) {
          tab.endStreaming();
          tab.addError(data.text || "Unknown error");
        }
        break;
      }
      case "closed":
        closeTab(sid);
        break;
      case "subtask_start": {
        openSubTab(sid, data.parent_id, data.agent || "agent", data.description || "", data.prompt || "");
        // make parent's streaming avatar look surprised briefly
        const parent = tabs.get(data.parent_id);
        const av = parent && parent.streamingAvatar;
        if (av) {
          const prev = ["jump", "focus", "idle", "teach"].find((c) => av.classList.contains(c));
          av.classList.remove("jump", "focus", "idle", "teach");
          av.classList.add("surprised");
          setTimeout(() => {
            av.classList.remove("surprised");
            av.classList.add(prev || "focus");
          }, 900);
        }
        break;
      }
      case "subtask_done": {
        const sub = tabs.get(sid);
        if (sub) {
          sub.streamingBuf = data.output || "";
          sub.endStreaming();
          if (data.is_error) sub.addError("sub-agent returned an error");
        }
        break;
      }
    }
  }

  // ---------- model + cwd ----------
  let detectedModel = null;
  function aliasFor(id) {
    if (!id) return "";
    if (/opus/i.test(id)) return "opus";
    if (/sonnet/i.test(id)) return "sonnet";
    if (/haiku/i.test(id)) return "haiku";
    return "";
  }
  function applyDetectedModel(id) {
    if (!id || detectedModel === id) return;
    detectedModel = id;
    const alias = aliasFor(id);
    const def = modelSelect.querySelector('option[value=""]');
    if (def) def.textContent = `default (${alias || id})`;
  }
  fetch("/api/info")
    .then((r) => r.json())
    .then((d) => {
      if (d.default_model) applyDetectedModel(d.default_model);
      if (d.cwd && !currentCwd) cwdLabel.textContent = d.cwd;
    })
    .catch(() => {});

  function sendConfig() {
    // connection-level default + folder
    send({ type: "config", model: modelSelect.value, cwd: currentCwd });
  }
  modelSelect.addEventListener("change", () => {
    if (syncingDropdown) return;
    const value = modelSelect.value;
    const tab = currentTab();
    if (tab) {
      tab.model = value;
      send({ type: "config", session_id: tab.sid, model: value });
    } else {
      localStorage.setItem("aiwc.model", value);
      localStorage.setItem("aiwc.model.picked", "1");
      sendConfig();
    }
  });

  // ---------- agents sidebar ----------
  let availableAgents = [];

  function starterPromptFor(agent) {
    // Use the project's standard trigger pattern; main has a known one, others
    // follow the convention "<agent> start" which main can route.
    return `${agent} start`;
  }

  async function refreshAgents() {
    try {
      const q = currentCwd ? "?cwd=" + encodeURIComponent(currentCwd) : "";
      const res = await fetch("/api/agents" + q);
      const data = await res.json();
      availableAgents = data.agents || [];
      refreshAgentButtons();
    } catch (e) {
      console.warn("agents fetch failed", e);
    }
  }

  function refreshAgentButtons() {
    agentsList.innerHTML = "";
    if (!availableAgents.length) {
      const e = document.createElement("div");
      e.className = "agents-empty";
      e.textContent = "no agents/ dir in working folder";
      agentsList.appendChild(e);
      return;
    }
    const tab = currentTab();
    const disabled = !tab || tab.streaming || tab.isSub;
    for (const name of availableAgents) {
      const b = document.createElement("button");
      b.className = "agent-btn";
      b.disabled = disabled;
      b.title = `Click to send "${starterPromptFor(name)}" in this session`;
      b.innerHTML = `<span class="agent-marker">▸</span><span>${escapeHtml(name)}</span>`;
      b.addEventListener("click", () => {
        const t = currentTab();
        if (!t || t.streaming || t.isSub) return;
        const prompt = starterPromptFor(name);
        t.activeAgent = name;
        send({ type: "config", session_id: t.sid, active_agent: name });
        t.addUserMessage(prompt, []);
        send({ type: "message", session_id: t.sid, text: prompt, files: [] });
        refreshSkills();
      });
      agentsList.appendChild(b);
    }
  }

  refreshAgents();

  // ---------- skills sidebar ----------
  const skillsCache = new Map(); // agent → [{name, purpose}]

  async function fetchSkills(agent) {
    if (skillsCache.has(agent)) return skillsCache.get(agent);
    try {
      const q = currentCwd ? "&cwd=" + encodeURIComponent(currentCwd) : "";
      const res = await fetch(
        `/api/agents/${encodeURIComponent(agent)}/skills?_=${Date.now()}${q}`
      );
      const data = await res.json();
      const list = data.skills || [];
      skillsCache.set(agent, list);
      return list;
    } catch {
      return [];
    }
  }

  async function refreshSkills() {
    const tab = currentTab();
    const agent = (tab && tab.activeAgent) || "main";
    skillsTitleName.textContent = agent;
    skillsList.innerHTML = '<div class="agents-empty">loading…</div>';
    const skills = await fetchSkills(agent);
    // bail if user moved on
    const cur = currentTab();
    const curAgent = (cur && cur.activeAgent) || "main";
    if (curAgent !== agent) return;
    skillsList.innerHTML = "";
    if (!skills.length) {
      const e = document.createElement("div");
      e.className = "agents-empty";
      e.textContent = "no SKILL.md or no skills parsed";
      skillsList.appendChild(e);
      return;
    }
    const disabled = !cur || cur.streaming || cur.isSub;
    for (const s of skills) {
      const b = document.createElement("button");
      b.className = "agent-btn";
      b.disabled = disabled;
      b.title = s.purpose ? `${s.name}\n${s.purpose}` : s.name;
      b.innerHTML = `<span class="agent-marker">·</span><span>${escapeHtml(s.name)}</span>`;
      b.addEventListener("click", () => {
        const t = currentTab();
        if (!t || t.streaming || t.isSub) return;
        const prompt = `run skill: ${s.name}`;
        t.addUserMessage(prompt, []);
        send({ type: "message", session_id: t.sid, text: prompt, files: [] });
      });
      skillsList.appendChild(b);
    }
  }

  refreshSkills();

  cwdBtn.addEventListener("click", async () => {
    cwdBtn.disabled = true;
    try {
      const res = await fetch("/api/pick-folder", { method: "POST" });
      const data = await res.json();
      if (data.cancelled) return;
      if (data.error) {
        const t = currentTab();
        if (t) t.addError(data.error);
        return;
      }
      if (data.path) {
        currentCwd = data.path;
        cwdLabel.textContent = data.path;
        cwdBtn.classList.add("active");
        localStorage.setItem("aiwc.cwd", data.path);
        sendConfig();
        skillsCache.clear();
        refreshAgents();
        refreshSkills();
      }
    } finally {
      cwdBtn.disabled = false;
    }
  });

  // ---------- composer ----------
  function pendingFilesSync() {
    return Array.from(attachmentsEl.querySelectorAll(".chip[data-path]")).map((c) => ({
      name: c.dataset.name,
      path: c.dataset.path,
    }));
  }
  function renderPendingFiles(files) {
    attachmentsEl.innerHTML = "";
    files.forEach((f, i) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.dataset.name = f.name;
      chip.dataset.path = f.path;
      chip.innerHTML = `📎 ${escapeHtml(f.name)} <span class="x" data-i="${i}">×</span>`;
      attachmentsEl.appendChild(chip);
    });
    attachmentsEl.querySelectorAll(".x").forEach((x) =>
      x.addEventListener("click", () => {
        const idx = parseInt(x.dataset.i, 10);
        const cur = pendingFilesSync();
        cur.splice(idx, 1);
        renderPendingFiles(cur);
      })
    );
  }

  function cancelCurrent() {
    const tab = currentTab();
    if (!tab || !tab.streaming) return;
    send({ type: "cancel", session_id: tab.sid });
  }

  function sendMessage() {
    const tab = currentTab();
    if (!tab) return;
    if (tab.streaming) {
      cancelCurrent();
      return;
    }
    const text = input.value.trim();
    const files = pendingFilesSync();
    if (!text && files.length === 0) return;
    tab.addUserMessage(text || "(files only)", files);
    send({ type: "message", session_id: tab.sid, text, files });
    input.value = "";
    tab.draft = "";
    autoresize();
    renderPendingFiles([]);
  }
  sendBtn.addEventListener("click", sendMessage);

  // markdown-aware editor
  const LIST_RE = /^(\s*)([-*+]|\d+\.)\s(\[[ xX]\]\s)?/;
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      const { selectionStart: s, selectionEnd: en, value } = input;
      if (s === en) {
        const lineStart = value.lastIndexOf("\n", s - 1) + 1;
        const line = value.slice(lineStart, s);
        const m = line.match(LIST_RE);
        if (m) {
          const rest = line.slice(m[0].length);
          if (rest.trim() === "") {
            e.preventDefault();
            input.value = value.slice(0, lineStart) + value.slice(s);
            input.selectionStart = input.selectionEnd = lineStart;
            autoresize();
            return;
          }
          e.preventDefault();
          let marker = m[2];
          if (/^\d+\.$/.test(marker)) marker = String(parseInt(marker, 10) + 1) + ".";
          const prefix = "\n" + m[1] + marker + " " + (m[3] ? "[ ] " : "");
          input.value = value.slice(0, s) + prefix + value.slice(s);
          input.selectionStart = input.selectionEnd = s + prefix.length;
          autoresize();
          return;
        }
      }
      e.preventDefault();
      sendMessage();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en, value } = input;
      const lineStart = value.lastIndexOf("\n", s - 1) + 1;
      const lineEnd = value.indexOf("\n", en);
      const blockEnd = lineEnd === -1 ? value.length : lineEnd;
      const block = value.slice(lineStart, blockEnd);
      const indent = "   ";
      let newBlock;
      let deltaStart = 0;
      let deltaEnd = 0;
      if (e.shiftKey) {
        newBlock = block
          .split("\n")
          .map((ln) => {
            if (ln.startsWith(indent)) {
              deltaEnd -= indent.length;
              if (lineStart + ln.length <= s) deltaStart -= indent.length;
              return ln.slice(indent.length);
            }
            return ln;
          })
          .join("\n");
      } else {
        if (s === en) {
          input.value = value.slice(0, s) + indent + value.slice(s);
          input.selectionStart = input.selectionEnd = s + indent.length;
          autoresize();
          return;
        }
        newBlock = block
          .split("\n")
          .map((ln) => {
            deltaEnd += indent.length;
            if (lineStart + ln.length <= s) deltaStart += indent.length;
            return indent + ln;
          })
          .join("\n");
      }
      input.value = value.slice(0, lineStart) + newBlock + value.slice(blockEnd);
      input.selectionStart = s + deltaStart;
      input.selectionEnd = en + deltaEnd;
      autoresize();
    }
  });

  function autoresize() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 240) + "px";
  }
  input.addEventListener("input", autoresize);

  // new tab
  newTabBtn.addEventListener("click", () => send({ type: "new" }));

  // file upload
  uploadBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    for (const f of fileInput.files) uploadFile(f);
    fileInput.value = "";
  });
  ["dragenter", "dragover"].forEach((ev) =>
    composer.addEventListener(ev, (e) => {
      e.preventDefault();
      composer.classList.add("dragover");
    })
  );
  ["dragleave", "drop"].forEach((ev) =>
    composer.addEventListener(ev, (e) => {
      e.preventDefault();
      composer.classList.remove("dragover");
    })
  );
  composer.addEventListener("drop", (e) => {
    for (const f of e.dataTransfer.files) uploadFile(f);
  });
  async function uploadFile(file) {
    const placeholder = document.createElement("span");
    placeholder.className = "chip uploading";
    placeholder.textContent = `↑ ${file.name}…`;
    attachmentsEl.appendChild(placeholder);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/upload", { method: "POST", body: fd });
      if (!res.ok) throw new Error(`upload failed: ${res.status}`);
      const data = await res.json();
      placeholder.remove();
      const cur = pendingFilesSync();
      cur.push({ name: data.name, path: data.path });
      renderPendingFiles(cur);
    } catch {
      placeholder.textContent = `✗ ${file.name}`;
      placeholder.style.color = "var(--danger)";
      setTimeout(() => placeholder.remove(), 2000);
    }
  }

  // ---------- init ----------
  setSendEnabled(false);
  connect();
})();
