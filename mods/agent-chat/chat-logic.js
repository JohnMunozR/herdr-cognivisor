// Pure logic for mods/agent-chat: auto-switch resolution, tool grouping, row-height estimation, slash commands, and file path extraction.
// Zero gpui-kit, gpui-base, or herdr imports so Node --test exercises it directly.

export const CHAT_VIEW_KEY = "cognivisor.chatView";
export const MAX_PREVIEW_CHARS = 4000;
export const DEFAULT_INITIAL_WINDOW = 200;

const VIEWER_MODS = new Set(["files-search", "changes-review", "pr-review", "git-history"]);

const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Z0-9]|[=>])/g;

export const DEFAULT_SLASH_COMMANDS = {
  claude: [
    { name: "/clear", desc: "Clear conversation history and start fresh" },
    { name: "/compact", desc: "Compact conversation context to free tokens" },
    { name: "/plan", desc: "Enter planning mode before editing" },
    { name: "/model", desc: "Switch active Claude model" },
    { name: "/cost", desc: "Show token usage and session cost" },
    { name: "/status", desc: "Show Claude Code session status" },
    { name: "/review", desc: "Review current code changes" },
    { name: "/resume", desc: "Resume a previous Claude session" },
    { name: "/memory", desc: "Inspect or edit CLAUDE.md memory" },
    { name: "/init", desc: "Initialize project CLAUDE.md guide" },
    { name: "/doctor", desc: "Run Claude Code diagnostics" },
    { name: "/help", desc: "Show available commands and shortcuts" },
  ],
  agy: [
    { name: "/plan", desc: "Plan step-by-step before implementation" },
    { name: "/compact", desc: "Summarize context to free window space" },
    { name: "/grill-me", desc: "Align on design decisions interactively" },
    { name: "/boost", desc: "Deep thinking, multi-perspective planning & verification" },
    { name: "/goal", desc: "Run thoroughly until the goal is achieved" },
    { name: "/teamwork", desc: "Coordinate a team of autonomous agents" },
    { name: "/learn", desc: "Persist lessons and behavior for future tasks" },
    { name: "/schedule", desc: "Run an instruction on a schedule or timer" },
    { name: "/browser", desc: "Browse or interact with web applications" },
    { name: "/new", desc: "Start a new conversation" },
    { name: "/resume", desc: "Resume an existing conversation" },
    { name: "/help", desc: "Show available commands" },
  ],
  other: [
    { name: "/help", desc: "Show available commands" },
    { name: "/clear", desc: "Clear conversation" },
    { name: "/compact", desc: "Compact context" },
    { name: "/model", desc: "Select model" },
  ],
};

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function truncatePreview(text, maxChars = MAX_PREVIEW_CHARS) {
  const s = String(text ?? "");
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function isRunnerAgent(agent, terminalsByAddr = null) {
  if (!agent) return true;
  if (agent.labels?.cognivisorRunner === "true") return true;
  if (terminalsByAddr && agent.address) {
    const term = terminalsByAddr.get(agent.address);
    if (term?.labels?.cognivisorRunner === "true") return true;
  }
  return false;
}

export function detectAgentKind(agent) {
  const raw = [
    agent?.app,
    agent?.program?.id,
    agent?.program?.name,
    agent?.name,
    agent?.command,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (raw.includes("claude")) return "claude";
  if (raw.includes("antigravity") || /\bagy\b/.test(raw)) return "agy";
  return "other";
}

export function agentDisplayName(agent) {
  if (!agent) return "Agent";
  const kind = detectAgentKind(agent);
  if (kind === "claude") return "Claude Code";
  if (kind === "agy") return "Antigravity";
  return agent.program?.name || agent.app || "Agent";
}

/**
 * Resolve whether #main-stack should show "main-chat" or "main-terminal".
 * Viewer tabs and multi-pane split tabs always stay on "main-terminal".
 */
export function resolveMainStackTarget({
  activeTab,
  panes = [],
  agents = [],
  terminals = [],
  chatViewOverrides = {},
  openFileEntry = null,
} = {}) {
  if (!activeTab || !activeTab.id) {
    return { target: "main-terminal", eligible: false, agent: null, mode: "auto" };
  }

  const tabPanes = (Array.isArray(panes) ? panes : []).filter((p) => p?.tab === activeTab.id);
  const isViewer =
    Boolean(openFileEntry) ||
    tabPanes.some((p) => VIEWER_MODS.has(p?.mod));
  if (isViewer) {
    return { target: "main-terminal", eligible: false, agent: null, mode: "auto" };
  }

  const paneCount = typeof activeTab.panes === "number" ? activeTab.panes : tabPanes.length || 1;
  if (paneCount > 1) {
    return { target: "main-terminal", eligible: false, agent: null, mode: "auto" };
  }

  const termMap = new Map();
  for (const t of Array.isArray(terminals) ? terminals : []) {
    if (t?.address) termMap.set(t.address, t);
  }

  const tabAgents = (Array.isArray(agents) ? agents : []).filter(
    (a) => a && a.tab === activeTab.id && !isRunnerAgent(a, termMap),
  );
  if (tabAgents.length === 0) {
    return { target: "main-terminal", eligible: false, agent: null, mode: "auto" };
  }

  const primaryAgent = tabAgents.find((a) => a.focused) || tabAgents[0];
  const override = chatViewOverrides?.[activeTab.id]?.mode ?? "auto";
  const target = override === "terminal" ? "main-terminal" : "main-chat";
  return { target, eligible: true, agent: primaryAgent, mode: override };
}

export function toggleTabChatMode(chatViewOverrides, tabId, currentTarget, now = Date.now()) {
  const base =
    chatViewOverrides && typeof chatViewOverrides === "object" && !Array.isArray(chatViewOverrides)
      ? { ...chatViewOverrides }
      : {};
  if (!tabId) return base;
  const nextMode = currentTarget === "main-chat" ? "terminal" : "chat";
  base[tabId] = { mode: nextMode, updatedAt: now };
  return base;
}

export function classifyToolCategory(toolName) {
  const name = String(toolName || "").toLowerCase();
  if (
    name === "edit" ||
    name === "multiedit" ||
    name === "write" ||
    name === "notebookedit" ||
    name === "edit_file" ||
    name === "write_file" ||
    name === "replace_file_content" ||
    name === "multi_replace_file_content"
  ) {
    return "edit";
  }
  if (
    name === "read" ||
    name === "read_file" ||
    name === "view_file" ||
    name === "view_file_outline" ||
    name === "ls" ||
    name === "list_dir"
  ) {
    return "file";
  }
  if (
    name === "bash" ||
    name === "run_command" ||
    name === "shell" ||
    name === "exec" ||
    name === "command_status"
  ) {
    return "terminal";
  }
  if (
    name === "grep" ||
    name === "glob" ||
    name === "grep_search" ||
    name === "find_by_name" ||
    name === "search_web" ||
    name === "websearch" ||
    name === "webfetch"
  ) {
    return "search";
  }
  return "other";
}

export function extractToolFilePath(toolName, args) {
  if (!args || typeof args !== "object") return null;
  const candidates = [
    args.file_path,
    args.path,
    args.Path,
    args.TargetFile,
    args.AbsolutePath,
    args.FilePath,
    args.notebook_path,
    args.DirectoryPath,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

export function basenameOf(filePath) {
  const s = String(filePath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!s) return "";
  const idx = s.lastIndexOf("/");
  return idx >= 0 ? s.slice(idx + 1) : s;
}

export function summarizeToolCall(toolName, args) {
  const name = String(toolName || "Tool");
  const cat = classifyToolCategory(name);
  const filePath = extractToolFilePath(name, args);
  if (filePath) {
    const base = basenameOf(filePath);
    if (cat === "edit") return `Edited ${base}`;
    if (cat === "file") return `Read ${base}`;
    return `${name} ${base}`;
  }
  if (cat === "terminal") {
    const cmd = String(args?.command ?? args?.CommandLine ?? args?.cmd ?? "").trim().split("\n")[0];
    if (cmd) return cmd.length > 52 ? `${cmd.slice(0, 51)}…` : cmd;
    return "Ran command";
  }
  if (cat === "search") {
    const q = String(args?.pattern ?? args?.query ?? args?.Query ?? args?.glob ?? "").trim();
    if (q) return `Searched "${q.length > 36 ? `${q.slice(0, 35)}…` : q}"`;
    return "Searched";
  }
  return name;
}

export function summarizeToolGroup(calls) {
  if (!Array.isArray(calls) || calls.length === 0) return "Tool activity";
  if (calls.length === 1) return calls[0].summary || calls[0].toolName || "Tool";

  const counts = { file: 0, edit: 0, terminal: 0, search: 0, other: 0 };
  for (const c of calls) {
    const cat = c.category || classifyToolCategory(c.toolName);
    counts[cat] = (counts[cat] || 0) + 1;
  }

  const parts = [];
  if (counts.file) parts.push(`Read ${counts.file} ${counts.file === 1 ? "file" : "files"}`);
  if (counts.edit) parts.push(`Edited ${counts.edit} ${counts.edit === 1 ? "file" : "files"}`);
  if (counts.terminal) parts.push(`Ran ${counts.terminal} ${counts.terminal === 1 ? "command" : "commands"}`);
  if (counts.search) parts.push(`${counts.search} ${counts.search === 1 ? "search" : "searches"}`);
  if (counts.other) parts.push(`${counts.other} ${counts.other === 1 ? "tool" : "tools"}`);
  return parts.join(" · ");
}

/**
 * Fold consecutive tool_call items into compact tool_group items while preserving order.
 */
export function groupChatItems(rawItems) {
  const out = [];
  let pendingGroup = null;

  const flushGroup = () => {
    if (!pendingGroup) return;
    pendingGroup.summary = summarizeToolGroup(pendingGroup.calls);
    out.push(pendingGroup);
    pendingGroup = null;
  };

  for (const item of Array.isArray(rawItems) ? rawItems : []) {
    if (!item) continue;
    if (item.kind === "tool_call") {
      if (!pendingGroup) {
        pendingGroup = {
          id: `tg-${item.id}`,
          kind: "tool_group",
          ts: item.ts || 0,
          calls: [item],
          summary: "",
        };
      } else {
        pendingGroup.calls.push(item);
      }
    } else if (item.kind === "tool_group") {
      flushGroup();
      out.push({
        ...item,
        summary: item.summary || summarizeToolGroup(item.calls),
      });
    } else {
      flushGroup();
      out.push(item);
    }
  }
  flushGroup();
  return out;
}

/**
 * Deterministic height estimator for v_virtual_list rows.
 */
export function estimateChatRowHeight(item, contentWidth = 720, expandedIds = null) {
  const width = Math.max(260, Math.min(760, Number(contentWidth) || 720));
  const charsPerLine = Math.max(28, Math.floor((width - 48) / 8.2));
  const isExpanded = Boolean(expandedIds && item?.id && expandedIds.has(item.id));

  if (!item) return 44;

  switch (item.kind) {
    case "user": {
      const bubbleChars = Math.max(20, Math.floor(charsPerLine * 0.72));
      const lines = countWrappedLines(item.text || "", bubbleChars);
      return Math.max(48, 28 + lines * 22);
    }
    case "assistant": {
      const md = String(item.markdown || "");
      const lines = countMarkdownVisualLines(md, charsPerLine);
      return Math.max(44, 24 + lines * 22);
    }
    case "thinking": {
      if (!isExpanded) return 38;
      const lines = Math.min(28, countWrappedLines(item.text || "", charsPerLine));
      return 48 + lines * 18;
    }
    case "tool_group": {
      const calls = Array.isArray(item.calls) ? item.calls : [];
      if (!isExpanded) {
        const chipRows = Math.max(1, Math.ceil(calls.length / 3));
        return 14 + chipRows * 34;
      }
      let h = 44;
      for (const c of calls) {
        const inLines = Math.min(8, countWrappedLines(c.inputPreview || "", charsPerLine));
        const outLines = c.outputPreview
          ? Math.min(8, countWrappedLines(c.outputPreview, charsPerLine))
          : 0;
        h += 42 + inLines * 16 + (outLines ? 18 + outLines * 16 : 0);
      }
      return h;
    }
    case "question": {
      const opts = Array.isArray(item.question?.options) ? item.question.options.length : 0;
      return 74 + opts * 28;
    }
    case "status":
    default:
      return 34;
  }
}

function countWrappedLines(text, charsPerLine) {
  const raw = String(text || "").split("\n");
  let total = 0;
  for (const line of raw) {
    total += Math.max(1, Math.ceil(line.length / charsPerLine));
  }
  return Math.max(1, total);
}

function countMarkdownVisualLines(md, charsPerLine) {
  const raw = String(md || "").split("\n");
  let lines = 0;
  let inFence = false;
  for (const line of raw) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      lines += 1.2;
      continue;
    }
    if (inFence) {
      lines += Math.max(1, Math.ceil(line.length / Math.max(28, charsPerLine - 4)));
      continue;
    }
    if (/^#{1,3}\s/.test(line)) {
      lines += 1.5;
      continue;
    }
    lines += Math.max(1, Math.ceil(line.length / charsPerLine));
  }
  return Math.max(1, Math.ceil(lines));
}

export function filterSlashCommands(agentKind, query) {
  const list = DEFAULT_SLASH_COMMANDS[agentKind] || DEFAULT_SLASH_COMMANDS.other;
  const q = String(query || "").trim().toLowerCase();
  if (!q || q === "/") return list;
  const needle = q.startsWith("/") ? q.slice(1) : q;
  return list.filter(
    (cmd) =>
      cmd.name.toLowerCase().includes(needle) ||
      cmd.desc.toLowerCase().includes(needle),
  );
}

export function formatTokenCount(n) {
  const v = Number(n) || 0;
  if (v < 1000) return `${v}`;
  if (v < 1_000_000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
  return `${(v / 1_000_000).toFixed(2)}M`;
}

/**
 * Strip the single "\n" that TextareaState inserts at the cursor just before firing "submit".
 */
export function stripSubmitNewline(now, before) {
  const cur = String(now ?? "");
  if (typeof before !== "string" || cur === before) return cur;
  let i = 0;
  while (i < cur.length && i < before.length && cur[i] === before[i]) i += 1;
  let j = 0;
  while (
    j < cur.length - i &&
    j < before.length - i &&
    cur[cur.length - 1 - j] === before[before.length - 1 - j]
  ) {
    j += 1;
  }
  return cur.slice(i, cur.length - j) === "\n" ? before : cur;
}

/**
 * Single-pass O(n) Markdown block parser for Agent Chat replies so every block
 * renders with native GPUI `div()`/`v_flex()` and strictly obeys `.font_family(chatFont)`
 * and `.text_size(chatFontSize)` (unlike TextView.markdown which locks to Herdr's global UI font).
 */
export function parseChatMarkdownBlocks(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^\s*(`{3,}|~{3,})\s*([a-zA-Z0-9_+-]*)/.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2] || "";
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Heading
    const headMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headMatch) {
      blocks.push({ kind: "heading", level: headMatch[1].length, text: headMatch[2].trim() });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", text: qLines.join("\n") });
      continue;
    }

    // List item (unordered or ordered)
    const listMatch = /^(\s*)(?:[-*+]|\d+\.)\s+(.+)$/.exec(line);
    if (listMatch) {
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)(?:([-*+])|(\d+\.))\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        items.push({
          indent: Math.min(3, Math.floor(m[1].length / 2)),
          marker: m[3] || "•",
          text: m[4].trim(),
        });
        i += 1;
      }
      blocks.push({ kind: "list", items });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(`{3,}|~{3,})/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^(\s*)(?:[-*+]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i += 1;
    }
    if (pLines.length > 0) {
      blocks.push({ kind: "paragraph", text: pLines.join("\n") });
    }
  }

  return blocks;
}

/**
 * Clean inline Markdown markers for crisp display in native GPUI containers
 * (strips raw **bold** markers and turns [label](url) into clean label text).
 */
export function cleanInlineMarkdown(text) {
  return String(text || "")
    .replace(/\[([^\]]+)\]\((?:https?|file):\/\/[^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1");
}

/**
 * Derive the live working-indicator label and elapsed seconds while an agent is responding.
 */
export function describeWorkingActivity({
  agent,
  groupedItems = [],
  sending = false,
  awaitingReply = false,
  startedAt = 0,
  now = Date.now(),
} = {}) {
  const active = Boolean(sending || awaitingReply || agent?.status === "working");
  if (!active) return null;

  const name = agentDisplayName(agent);
  let label = sending ? `Sending to ${name}…` : `${name} is thinking…`;

  // If the latest tool_group has an active running call, surface what it is running
  for (let i = groupedItems.length - 1; i >= 0; i -= 1) {
    const it = groupedItems[i];
    if (it?.kind === "tool_group" && Array.isArray(it.calls)) {
      const running = it.calls.find((c) => c?.status === "running");
      if (running) {
        label = `Running · ${running.summary || running.toolName || "tool"}`;
      }
      break;
    }
    if (it?.kind === "user") break;
  }

  const since = Number(agent?.since || startedAt || 0);
  const elapsedSec = since > 0 && now >= since ? Math.floor((now - since) / 1000) : 0;
  return { active: true, label, elapsedSec };
}

export function normalizeAttachedPaths(existing = [], incoming = [], maxFiles = 10) {
  const out = [];
  const seen = new Set();
  for (const raw of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const p = String(raw || "").trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length >= maxFiles) break;
  }
  return out;
}

export function removeAttachedPath(existing = [], targetPath) {
  return (Array.isArray(existing) ? existing : []).filter((p) => p !== targetPath);
}

export function formatMessageWithAttachments(text, attachedPaths = []) {
  const cleanText = String(text || "").trim();
  const files = Array.isArray(attachedPaths) ? attachedPaths.filter(Boolean) : [];
  if (files.length === 0) return cleanText;
  const refs = files.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(" ");
  return cleanText ? `${cleanText}\n${refs}` : refs;
}

/**
 * Parse clipboard file URIs from `text/uri-list` or `x-special/gnome-copied-files`
 * (e.g. "copy\nfile:///home/user/my%20doc.pdf\n") into local filesystem paths.
 */
export function parseClipboardFileUris(raw) {
  const out = [];
  const seen = new Set();
  for (const line of String(raw || "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#") || s === "copy" || s === "cut") continue;
    let filePath = "";
    if (/^file:\/\//i.test(s)) {
      const stripped = s.replace(/^file:\/\/(?:localhost)?/i, "");
      try {
        filePath = decodeURIComponent(stripped);
      } catch {
        filePath = stripped;
      }
    } else if (s.startsWith("/")) {
      filePath = s;
    }
    if (filePath && !seen.has(filePath)) {
      seen.add(filePath);
      out.push(filePath);
    }
  }
  return out;
}
