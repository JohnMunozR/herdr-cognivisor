// Pure logic for mods/agent-chat: auto-switch resolution, tool grouping, row-height estimation, slash commands, and file path extraction.
// Zero gpui-kit, gpui-base, or herdr imports so Node --test exercises it directly.

export const CHAT_VIEW_KEY = "foundry.chatView";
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
  if (agent.labels?.foundryRunner === "true") return true;
  if (terminalsByAddr && agent.address) {
    const term = terminalsByAddr.get(agent.address);
    if (term?.labels?.foundryRunner === "true") return true;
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
export function estimateChatRowHeight(item, contentWidth = 720, expandedIds = null, fontSize = 14) {
  const width = Math.max(260, Math.min(740, Number(contentWidth) || 720));
  const fs = Math.max(11, Number(fontSize) || 14);
  const charsPerLine = Math.max(32, Math.floor((width - 24) / (fs * 0.5)));
  const isExpanded = Boolean(expandedIds && item?.id && expandedIds.has(item.id));

  if (!item) return 40;

  switch (item.kind) {
    case "user": {
      const titleSize = Math.max(20, Math.min(28, fs + 7));
      const titleChars = Math.max(24, Math.floor((width - 20) / (titleSize * 0.46)));
      const lines = countWrappedLines(item.text || "", titleChars);
      return Math.max(78, 52 + lines * Math.round(titleSize * 1.35));
    }
    case "assistant": {
      return estimateAssistantMarkdownHeight(String(item.markdown || ""), width, fs);
    }
    case "thinking": {
      if (!isExpanded) return 32;
      const lines = Math.min(28, countWrappedLines(item.text || "", charsPerLine));
      return 44 + lines * 18;
    }
    case "tool_group": {
      const calls = Array.isArray(item.calls) ? item.calls : [];
      if (!isExpanded) {
        return calls.length > 0 ? 100 : 44;
      }
      let h = 106;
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
    case "slash_output": {
      const outLines = item.output
        ? Math.min(48, String(item.output).split("\n").length)
        : 1;
      const optRows = item.isInteractiveMenu && Array.isArray(item.menuOptions) && item.menuOptions.length > 0
        ? Math.ceil(item.menuOptions.length / 2) * 34 + 40
        : item.isInteractiveMenu
          ? 38
          : 0;
      return Math.max(82, 58 + outLines * 17 + optRows);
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

function estimateAssistantMarkdownHeight(md, width, fontSize) {
  const blocks = parseChatMarkdownBlocks(md);
  const lineH = Math.round(fontSize * 1.48);
  const charsPerLine = Math.max(36, Math.floor((width - 16) / (fontSize * 0.48)));
  const monoChars = Math.max(32, Math.floor((width - 36) / Math.max(6.5, (fontSize - 1.5) * 0.6)));
  // Answer header (28px Nodo Antena) + top/bottom padding + row py(5)*2
  let h = 54;
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (i > 0) h += 7; // v_flex().gap(7)
    if (b.kind === "heading") {
      const sz = b.level === 1 ? fontSize + 5 : b.level === 2 ? fontSize + 3 : fontSize + 1;
      const hChars = Math.max(24, Math.floor((width - 16) / (sz * 0.5)));
      const lines = countWrappedLines(cleanInlineMarkdown(b.text), hChars);
      h += 6 + lines * Math.round(sz * 1.35);
    } else if (b.kind === "code") {
      const codeLines = countWrappedLines(b.code || "", monoChars);
      h += (b.lang ? 24 : 0) + 20 + codeLines * Math.round((fontSize - 1.5) * 1.45);
    } else if (b.kind === "list") {
      for (let j = 0; j < (b.items || []).length; j += 1) {
        const li = b.items[j];
        if (j > 0) h += 3;
        const liChars = Math.max(24, charsPerLine - 4 - (li.indent || 0) * 3);
        const lines = countWrappedLines(cleanInlineMarkdown(li.text), liChars);
        h += lines * lineH;
      }
    } else if (b.kind === "quote") {
      const lines = countWrappedLines(cleanInlineMarkdown(b.text), Math.max(24, charsPerLine - 4));
      h += 6 + lines * lineH;
    } else if (b.kind === "hr") {
      h += 9;
    } else {
      const lines = countWrappedLines(cleanInlineMarkdown(b.text || ""), charsPerLine);
      h += lines * lineH;
    }
  }
  return Math.max(68, Math.ceil(h + 8));
}

/**
 * Compute dynamic composer Textarea height (1 to maxLines=3 visual lines),
 * expanding upward smoothly up to 3 lines before internal scrolling kicks in.
 */
export function computeComposerHeight(text, contentWidth = 720, fontSize = 14, maxLines = 3) {
  const width = Math.max(220, Math.min(740, Number(contentWidth) || 720) - 104);
  const fs = Math.max(11, Number(fontSize) || 14);
  const charsPerLine = Math.max(22, Math.floor(width / (fs * 0.52)));
  const raw = String(text || "");
  const visualLines = raw.length === 0 ? 1 : countWrappedLines(raw, charsPerLine);
  const clampedLines = Math.max(1, Math.min(maxLines, visualLines));
  const lineH = Math.round(fs * 1.5);
  return 12 + clampedLines * lineH;
}

/**
 * Compute smooth breathing circle dimensions (expand -> contract cycle)
 * inside a fixed container box so there is zero layout shift.
 */
export function computeBreathingDotFrame(phase = 0, boxSize = 16) {
  const p = Number.isFinite(phase) ? phase : 0;
  const box = Math.max(10, Number(boxSize) || 16);
  // Smooth cosine ease in [0, 1]
  const t = 0.5 - 0.5 * Math.cos(p);
  const coreMin = Math.max(4, Math.round(box * 0.30));
  const coreMax = Math.max(coreMin + 2, Math.round(box * 0.62));
  const coreSize = Math.round((coreMin + t * (coreMax - coreMin)) * 10) / 10;

  const haloMin = Math.max(coreMin + 2, Math.round(box * 0.45));
  const haloMax = box;
  const haloSize = Math.round((haloMin + t * (haloMax - haloMin)) * 10) / 10;

  const haloAlpha = Math.round((0.14 + t * 0.24) * 255)
    .toString(16)
    .padStart(2, "0");

  return { box, coreSize, haloSize, haloAlpha };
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

const ANSI_ESCAPE_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

function stripAnsiLine(line) {
  return String(line || "").replace(ANSI_ESCAPE_RE, "").replace(/\r/g, "").trimEnd();
}

function trimBlankEdges(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  return lines.slice(start, end);
}

/**
 * Returns true if the message is a CLI slash command (e.g. "/help", "/status", "/model").
 */
export function isSlashCommandMessage(text) {
  return /^\/[a-zA-Z0-9_-]+(?:\s|$)/.test(String(text || "").trim());
}

/**
 * Diff terminal screen snapshots before and after running a slash command so Agent Chat
 * displays the exact local CLI output (and interactive TUI menus like /model, /resume, /status)
 * that never get written to the JSONL transcript file.
 */
export function extractSlashCommandTerminalOutput(beforeLines = [], afterLines = [], command = "") {
  const before = trimBlankEdges(
    (Array.isArray(beforeLines) ? beforeLines : String(beforeLines || "").split("\n")).map(stripAnsiLine),
  );
  const after = trimBlankEdges(
    (Array.isArray(afterLines) ? afterLines : String(afterLines || "").split("\n")).map(stripAnsiLine),
  );

  if (after.length === 0) {
    return { output: "", lineCount: 0, isInteractiveMenu: false, menuOptions: [] };
  }

  // Strip common unchanged prefix lines between before & after snapshots
  let prefix = 0;
  const maxPrefix = Math.min(before.length, after.length);
  while (prefix < maxPrefix && before[prefix] === after[prefix]) {
    prefix += 1;
  }

  // If the entire screen was replaced (e.g., TUI modal/overlay or /clear), keep all after lines;
  // otherwise keep the newly appended/changed suffix.
  let diffLines = prefix > 0 && prefix < after.length ? after.slice(prefix) : after.slice();

  // Also check if an anchor from the end of `before` shifted upward due to scrolling
  if (prefix === 0 && before.length >= 3) {
    const tailAnchor = before[before.length - 1];
    const tailAnchor2 = before[before.length - 2];
    for (let i = after.length - 1; i >= 1; i -= 1) {
      if (after[i] === tailAnchor && after[i - 1] === tailAnchor2 && i < after.length - 1) {
        diffLines = after.slice(i + 1);
        break;
      }
    }
  }

  diffLines = trimBlankEdges(diffLines);

  // Strip redundant echoed command line at very top if followed by actual output
  const cmdTrim = String(command || "").trim();
  if (cmdTrim && diffLines.length > 1) {
    const firstClean = diffLines[0].replace(/^[❯›>$]\s*/, "").trim();
    if (firstClean === cmdTrim) {
      diffLines = trimBlankEdges(diffLines.slice(1));
    }
  }

  // Drop bare trailing input prompt chrome if there is real content above it
  while (
    diffLines.length > 1 &&
    (/^[❯›>$]\s*$/.test(diffLines[diffLines.length - 1].trim()) ||
      /^[─━═\-]{6,}$/.test(diffLines[diffLines.length - 1].trim()))
  ) {
    diffLines.pop();
  }
  diffLines = trimBlankEdges(diffLines);

  // Detect interactive TUI menu options (cursor ❯/› or numbered list + Esc/Enter hint)
  const menuOptions = [];
  let selectedIdx = -1;
  let hasNavHint = false;
  for (const line of diffLines) {
    const trimmed = line.trim();
    if (/(?:esc(?:ape)?\s+to\s+(?:cancel|close|exit)|enter\s+to\s+(?:select|confirm)|↑\/↓|use\s+arrow)/i.test(trimmed)) {
      hasNavHint = true;
      continue;
    }
    const numMatch = /^([❯›>*•]?)\s*(\d+)[.)]\s+(.+)$/.exec(trimmed);
    if (numMatch) {
      const selected = Boolean(numMatch[1] && /[❯›>*]/.test(numMatch[1]));
      const idx = menuOptions.length;
      if (selected) selectedIdx = idx;
      menuOptions.push({
        index: Number(numMatch[2]),
        label: numMatch[3].trim(),
        selected,
      });
      continue;
    }
    const cursorMatch = /^([❯›])\s+(.+)$/.exec(trimmed);
    if (cursorMatch && cursorMatch[2].trim() !== cmdTrim) {
      selectedIdx = menuOptions.length;
      menuOptions.push({
        index: menuOptions.length + 1,
        label: cursorMatch[2].trim(),
        selected: true,
      });
    }
  }

  const isInteractiveMenu = hasNavHint || (menuOptions.length >= 2 && selectedIdx >= 0);
  if (isInteractiveMenu && menuOptions.length > 0) {
    const baseSelected = selectedIdx >= 0 ? selectedIdx : 0;
    for (let i = 0; i < menuOptions.length; i += 1) {
      const delta = i - baseSelected;
      const navKeys = [];
      for (let step = 0; step < Math.abs(delta); step += 1) {
        navKeys.push(delta > 0 ? "Down" : "Up");
      }
      navKeys.push("Enter");
      menuOptions[i].submitKeys = navKeys;
    }
  }

  const MAX_LINES = 48;
  const capped = diffLines.length > MAX_LINES
    ? [...diffLines.slice(0, MAX_LINES - 1), `… (${diffLines.length - (MAX_LINES - 1)} more lines — open Terminal for full output)`]
    : diffLines;

  return {
    output: capped.join("\n"),
    lineCount: capped.length,
    isInteractiveMenu,
    menuOptions: isInteractiveMenu ? menuOptions.slice(0, 8) : [],
  };
}

export const AGENT_MODEL_PRESETS = Object.freeze({
  claude: [
    { id: "sonnet", label: "Claude Sonnet", desc: "Balanced speed & coding quality" },
    { id: "opus", label: "Claude Opus", desc: "Deepest reasoning for complex tasks" },
    { id: "haiku", label: "Claude Haiku", desc: "Fast & lightweight responses" },
    { id: "default", label: "Default", desc: "Use Claude Code configured default" },
  ],
  agy: [
    { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)", desc: "Balanced reasoning & speed" },
    { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", desc: "Deep reasoning & architecture" },
    { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)", desc: "Fast iteration & quick edits" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", desc: "Anthropic Sonnet via Antigravity" },
    { id: "claude-opus-4-6", label: "Claude Opus 4.6", desc: "Anthropic Opus via Antigravity" },
  ],
  other: [
    { id: "default", label: "Default", desc: "Agent default model" },
  ],
});

/**
 * Return quick-select model presets for the active agent kind.
 */
export function getModelPresetsForAgent(kind) {
  return AGENT_MODEL_PRESETS[kind] || AGENT_MODEL_PRESETS.other;
}

/**
 * Compute live session usage telemetry for the Usage popover card.
 */
export function summarizeSessionUsage(parserState = null, groupedItems = []) {
  const usage = parserState?.usage || {};
  const inputTokens = Number(usage.inputTokens) || 0;
  const outputTokens = Number(usage.outputTokens) || 0;
  const totalTokens = inputTokens + outputTokens;
  const model = String(usage.model || "").trim() || "Default";
  const items = Array.isArray(groupedItems) ? groupedItems : [];
  let userTurns = 0;
  let assistantTurns = 0;
  let toolCalls = 0;
  for (const item of items) {
    if (!item) continue;
    if (item.kind === "user") userTurns += 1;
    else if (item.kind === "assistant") assistantTurns += 1;
    else if (item.kind === "tool_group") toolCalls += Array.isArray(item.calls) ? item.calls.length : 0;
  }
  return {
    model,
    inputTokens,
    outputTokens,
    totalTokens,
    userTurns,
    assistantTurns,
    toolCalls,
  };
}

/**
 * Extract the first human-readable prompt title from the head of a JSONL transcript.
 */
export function extractFirstPromptFromTranscriptHead(rawHead, maxChars = 72) {
  const lines = String(rawHead || "").split(/\r?\n/);
  for (const line of lines) {
    const s = line.trim();
    if (!s || s[0] !== "{") continue;
    try {
      const obj = JSON.parse(s);
      // Claude Code user entry
      if (obj.type === "user" && obj.message) {
        const content = obj.message.content;
        const text = typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map((b) => (typeof b === "string" ? b : b?.text || "")).join(" ")
            : "";
        const cleaned = text.replace(/\s+/g, " ").trim();
        if (cleaned) {
          return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
        }
      }
      // Antigravity CLI transcript entry
      const parts = obj.parts || obj.content?.parts || obj.message?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          const txt = typeof p?.text === "string" ? p.text : "";
          const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(txt);
          if (m && m[1]) {
            const cleaned = m[1].replace(/\s+/g, " ").trim();
            if (cleaned) {
              return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
            }
          }
        }
      }
    } catch {
      // skip truncated line at head boundary
    }
  }
  return "";
}

/**
 * Format a compact relative age label (e.g. "2m ago", "3h ago", "2d ago").
 */
export function formatRelativeAge(mtimeMs, now = Date.now()) {
  const ms = Number(mtimeMs) || 0;
  if (ms <= 0 || now < ms) return "";
  const sec = Math.floor((now - ms) / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

/**
 * Parse live `agy models` stdout (handling carriage-return spinner frames cleanly).
 * Returns [{ id, label, desc }].
 */
export function parseAgyModelsOutput(raw) {
  const text = String(raw || "").replace(ANSI_ESCAPE_RE, "");
  const out = [];
  const seen = new Set();
  for (const rawLine of text.split("\n")) {
    // Take only text after the last carriage return on the line (strips spinner frames)
    const afterCr = rawLine.includes("\r") ? rawLine.slice(rawLine.lastIndexOf("\r") + 1) : rawLine;
    const line = afterCr.trim();
    if (!line || /^fetching\b/i.test(line) || /^available\b/i.test(line)) continue;
    const m = /^([a-zA-Z0-9._:-]+)\s{2,}(.+)$/.exec(line);
    if (!m) continue;
    const id = m[1].trim();
    const label = m[2].trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label, desc: id });
  }
  return out;
}

/**
 * Parse live `agy usage` stdout into structured quota bars.
 * Returns [{ group, window, remainingPct, resetAt }].
 */
export function parseAgyUsageOutput(raw) {
  const text = String(raw || "").replace(ANSI_ESCAPE_RE, "");
  const out = [];
  for (const rawLine of text.split("\n")) {
    const afterCr = rawLine.includes("\r") ? rawLine.slice(rawLine.lastIndexOf("\r") + 1) : rawLine;
    const line = afterCr.trim();
    if (!line || /^fetching\b/i.test(line) || /^quota:?$/i.test(line)) continue;
    const m = /^(.+?)\s{2,}(.+?)\s{2,}(\d+)%(?:\s{2,}(.+))?$/.exec(line);
    if (!m) continue;
    const group = m[1].trim();
    const windowLabel = m[2].trim();
    const remainingPct = Math.max(0, Math.min(100, Number(m[3]) || 0));
    const rawReset = (m[4] || "").trim();
    const resetAt = rawReset && !rawReset.startsWith("1969-") && !rawReset.startsWith("1970-01-01")
      ? rawReset
      : "";
    out.push({ group, window: windowLabel, remainingPct, resetAt });
  }
  return out;
}
