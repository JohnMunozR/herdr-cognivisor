// Native GPUI Agent Chat View for Herdr Foundry (Claude Code & Antigravity CLI first-class, generic fallback).
import { View, div, svg } from "gpui-kit";
import {
  v_flex,
  h_flex,
  TextareaState,
  Textarea,
  Scrollbar,
  v_virtual_list,
  VirtualListScrollHandle,
  TextView,
} from "gpui-base";
import {
  spaces,
  panes,
  terminals,
  agents,
  terminalRows,
  exec,
  hc,
  run,
  watchFolder,
  shared,
  setShared,
  props,
  theme,
  settings,
  layout,
  layoutOptions,
  home,
  appHome,
  window,
} from "herdr";
import * as fs from "fs/promises";
import {
  CHAT_VIEW_KEY,
  DEFAULT_INITIAL_WINDOW,
  agentDisplayName,
  basenameOf,
  cleanInlineMarkdown,
  computeBreathingDotFrame,
  computeComposerHeight,
  describeWorkingActivity,
  detectAgentKind,
  estimateChatRowHeight,
  extractFirstPromptFromTranscriptHead,
  extractSlashCommandTerminalOutput,
  filterSlashCommands,
  formatMessageWithAttachments,
  formatRelativeAge,
  formatTokenCount,
  getModelPresetsForAgent,
  groupChatItems,
  isSlashCommandMessage,
  normalizeAttachedPaths,
  parseAgyModelsOutput,
  parseAgyUsageOutput,
  parseChatMarkdownBlocks,
  parseClipboardFileUris,
  removeAttachedPath,
  resolveMainStackTarget,
  stripSubmitNewline,
  summarizeSessionUsage,
  toggleTabChatMode,
} from "./chat-logic.js";
import {
  encodeClaudeProjectDir,
  extractPidsFromHcGet,
  resolveAgySessionFile,
  resolveClaudeSessionFile,
} from "./session-locator.js";
import {
  createParserState,
  feedTranscriptChunk,
  parseFallbackTerminalText,
} from "./transcript-parser.js";
import { parseBlockedCard } from "./card-parser.js";
import { classifyMarkdownLink } from "./markdown-view-logic.js";
import { computeDropdownMetrics } from "./dropdown-logic.js";
import { createModLogger, renderErrorFallbackCard } from "./diagnostics.js";
import {
  resolveEditorialPalette,
  resolveEditorialFonts,
  renderEditorialSectionLabel,
  renderSourceCard,
  renderEditorialEmptyState,
  extractSourceCardsFromTools,
  withHexAlpha,
} from "./editorial-ui.js";

const ICON = {
  chat: "mods/agent-chat/icons/chat.svg",
  terminal: "mods/agent-chat/icons/terminal.svg",
  send: "mods/agent-chat/icons/send.svg",
  stop: "mods/agent-chat/icons/stop.svg",
  chevDown: "mods/agent-chat/icons/chevron-down.svg",
  chevRight: "mods/agent-chat/icons/chevron-right.svg",
  file: "mods/agent-chat/icons/file.svg",
  edit: "mods/agent-chat/icons/edit.svg",
  search: "mods/agent-chat/icons/search.svg",
  tool: "mods/agent-chat/icons/tool.svg",
  arrowDown: "mods/agent-chat/icons/arrow-down.svg",
  copy: "mods/agent-chat/icons/copy.svg",
  spinner: "mods/agent-chat/icons/spinner.svg",
  plus: "mods/agent-chat/icons/plus.svg",
  close: "mods/agent-chat/icons/close.svg",
};

const WATCH_DEBOUNCE_MS = 120;
const WORKING_POLL_MS = 750;
const IDLE_POLL_MS = 2500;
const RELOCATE_COOLDOWN_MS = 4000;
const PASTE_ACTION = "foundry_chat_paste";
const PASTE_CONTEXT = "FoundryChatComposer";
let pasteKeysBound = false;

function bindComposerPasteKeys(cx) {
  if (pasteKeysBound || typeof cx?.bind_keys !== "function") return;
  try {
    cx.bind_keys([
      { keystroke: "secondary-v", action: PASTE_ACTION, context: `${PASTE_CONTEXT} > Input` },
      { keystroke: "ctrl-shift-v", action: PASTE_ACTION, context: `${PASTE_CONTEXT} > Input` },
    ]);
    pasteKeysBound = true;
  } catch {}
}

function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const hit = findLayoutNode(c, id);
    if (hit) return hit;
  }
  return null;
}

function isMainChatVisible() {
  try {
    const stack = findLayoutNode(layout(), "main-stack");
    if (!stack) return true;
    return stack.active === "main-chat";
  } catch {
    return true;
  }
}

function safeSharedObj(key) {
  try {
    const v = shared(key);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function dirnameOf(p) {
  const s = String(p || "").replace(/\\/g, "/");
  const idx = s.lastIndexOf("/");
  return idx > 0 ? s.slice(0, idx) : "";
}

function toolCategoryIcon(category) {
  if (category === "edit") return ICON.edit;
  if (category === "file") return ICON.file;
  if (category === "terminal") return ICON.terminal;
  if (category === "search") return ICON.search;
  return ICON.tool;
}

export default class AgentChat extends View {
  init(_props, cx) {
    this.logger = createModLogger("agent-chat");
    this.scrollHandle = VirtualListScrollHandle.new();
    this.composer = TextareaState.new({
      placeholder: "Reply to agent… (Enter to send, Shift+Enter for newline, / for commands)",
      rows: 1,
    });
    this.composer.set_soft_wrap?.(true);
    this.composer.set_auto_grow?.(1, 3);
    this.typed = ["", ""];
    this.composer.on("change", (_e, cx) => {
      const v = this.composer?.value?.() ?? "";
      // If a file manager pasted raw file:// URI(s) as plain text, promote them to attachment chips
      const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 0 && lines.every((l) => /^file:\/\//i.test(l))) {
        const uris = parseClipboardFileUris(v);
        if (uris.length > 0) {
          this.addAttachedFiles(uris, cx);
          this.composer.set_value(this.typed[1] || "");
          this.syncSlashState();
          cx.notify();
          return;
        }
      }
      if (v !== this.typed[1]) this.typed = [this.typed[1], v];
      this.syncSlashState();
      cx.notify();
    });
    this.composer.on("submit", (e, cx) => {
      if (e?.shift) return;
      cx.spawn((cx) => this.sendComposerMessage(cx, { fromSubmit: true }));
    });
    this.composer.on("paste_other", (_e, cx) => {
      cx.spawn((spawnCx) => this.handleComposerPaste(spawnCx, ""));
    });
    bindComposerPasteKeys(cx);

    this.attachedFiles = [];

    this.activeAgentKey = null;
    this.activeAgent = null;
    this.activeTabId = null;
    this.activeSpaceFolder = "";

    this.sessionPath = null;
    this.sessionSource = null;
    this.lastLocateAt = 0;
    this.parserState = null;
    this.groupedItems = [];
    this.visibleRows = [];
    this.rowHeights = [];
    this.heightCache = new WeakMap();
    this.visibleLimit = DEFAULT_INITIAL_WINDOW;
    this.contentWidth = 720;

    this.expandedIds = new Set();
    this.allToolsExpanded = false;
    this.blockedCard = null;
    this.slashOutputs = [];
    this.slashCaptureTasks = [];
    this.activeQuickMenu = null; // null | "model" | "usage" | "resume"
    this.recentSessions = [];
    this.loadingSessions = false;
    this.planModels = [];
    this.planModelsFetchedAt = 0;
    this.loadingModels = false;
    this.accountQuota = [];
    this.loadingQuota = false;
    this.slashOpen = false;
    this.slashQuery = "";
    this.slashIndex = 0;
    this.sending = false;
    this.awaitingReplyUntil = 0;
    this.workingStartedAt = 0;
    this.workingPulse = 0;
    this.breathPhase = 0;
    this.copiedId = null;
    this.userScrolledUp = false;
    this.pendingScrollToBottom = false;

    this.requestSeq = 0;
    this.watcher = null;
    this.watchedDir = null;
    this.watchDebounceTask = null;
    this.pendingSwitchTask = null;
    this.resizeTask = null;
    this.copiedResetTask = null;
    this.pollCounter = 0;
    this.wasVisible = false;

    this.pollTask = cx.timer.every(WORKING_POLL_MS, (cx) => this.onPollTick(cx));
    this.breathTask = cx.timer.every(60, (cx) => this.onBreathTick(cx));
  }

  close() {
    try { this.logger?.dispose?.(); } catch {}
    try { this.pollTask?.cancel(); } catch {}
    try { this.breathTask?.cancel(); } catch {}
    try { this.watchDebounceTask?.cancel(); } catch {}
    try { this.pendingSwitchTask?.cancel(); } catch {}
    try { this.resizeTask?.cancel(); } catch {}
    try { this.copiedResetTask?.cancel(); } catch {}
    this.cancelSlashCaptureTasks();
    this.stopWatcher();
    try { this.composer?.release(); } catch {}
    try { this.scrollHandle?.release(); } catch {}
  }

  stopWatcher() {
    if (this.watcher) {
      try { this.watcher.stop?.(); } catch {}
      try { this.watcher.close?.(); } catch {}
      this.watcher = null;
    }
    this.watchedDir = null;
  }

  ensureWatcher(dirPath, cx) {
    if (!dirPath || this.watchedDir === dirPath) return;
    this.stopWatcher();
    this.watchedDir = dirPath;
    try {
      this.watcher = watchFolder(dirPath, () => {
        if (!isMainChatVisible()) return;
        try { this.watchDebounceTask?.cancel(); } catch {}
        this.watchDebounceTask = cx.timer.after(WATCH_DEBOUNCE_MS, (cx) => {
          this.watchDebounceTask = null;
          this.refreshTranscript(cx, { forceLocate: false });
        });
      });
    } catch {
      this.watcher = null;
      this.watchedDir = null;
    }
  }

  syncSlashState() {
    const val = this.composer?.value?.() ?? "";
    if (val.startsWith("/") && !val.includes("\n") && !val.includes(" ")) {
      this.slashOpen = true;
      this.slashQuery = val;
      this.slashIndex = 0;
    } else {
      this.slashOpen = false;
      this.slashQuery = "";
    }
  }

  resolveCurrentContext() {
    const allSpaces = spaces() ?? [];
    const space = allSpaces.find((s) => s.active) || allSpaces[0] || null;
    const activeTab = space?.tabs?.find((t) => t.active) || null;
    const allPanes = panes() ?? [];
    const allAgents = agents() ?? [];
    const allTerminals = terminals() ?? [];
    const overrides = safeSharedObj(CHAT_VIEW_KEY);
    const resolved = resolveMainStackTarget({
      activeTab,
      panes: allPanes,
      agents: allAgents,
      terminals: allTerminals,
      chatViewOverrides: overrides,
    });
    const pane = resolved.agent
      ? allPanes.find((p) => p.terminal === resolved.agent.address || p.pane === resolved.agent.pane)
      : null;
    return {
      space,
      activeTab,
      agent: resolved.agent,
      pane,
      resolved,
    };
  }

  onBreathTick(cx) {
    if (!isMainChatVisible()) return;
    const isThinking =
      this.activeAgent?.status === "working" ||
      this.sending ||
      Date.now() < this.awaitingReplyUntil;
    if (!isThinking) return;
    this.breathPhase = (this.breathPhase + 0.16) % (Math.PI * 200);
    cx.notify();
  }

  onPollTick(cx) {
    if (!isMainChatVisible()) return;
    const { agent } = this.resolveCurrentContext();
    if (!agent) return;
    this.pollCounter += 1;
    const isActive =
      agent.status === "working" ||
      agent.status === "blocked" ||
      this.sending ||
      Date.now() < this.awaitingReplyUntil;
    if (isActive) {
      this.workingPulse = (this.workingPulse + 1) % 3;
    }
    if (!isActive && this.pollCounter % Math.max(1, Math.round(IDLE_POLL_MS / WORKING_POLL_MS)) !== 0) {
      return;
    }
    this.refreshTranscript(cx, { forceLocate: !this.sessionPath });
  }

  scheduleAgentSwitch(agent, tabId, spaceFolder, cx) {
    const nextKey = agent ? `${tabId || ""}::${agent.address}` : null;
    if (nextKey === this.activeAgentKey) return;
    this.activeAgentKey = nextKey;
    this.activeAgent = agent;
    this.activeTabId = tabId;
    this.activeSpaceFolder = spaceFolder || "";
    try { this.pendingSwitchTask?.cancel(); } catch {}
    this.pendingSwitchTask = cx.timer.after(0, (cx) => {
      this.pendingSwitchTask = null;
      this.sessionPath = null;
      this.sessionSource = null;
      this.lastLocateAt = 0;
      this.parserState = null;
      this.groupedItems = [];
      this.visibleRows = [];
      this.rowHeights = [];
      this.blockedCard = null;
      this.slashOutputs = [];
      this.cancelSlashCaptureTasks();
      this.activeQuickMenu = null;
      this.recentSessions = [];
      this.visibleLimit = DEFAULT_INITIAL_WINDOW;
      this.userScrolledUp = false;
      this.pendingScrollToBottom = true;
      this.stopWatcher();
      if (this.activeAgent) {
        this.refreshTranscript(cx, { forceLocate: true });
      } else {
        cx.notify();
      }
    });
  }

  async refreshTranscript(cx, { forceLocate = false } = {}) {
    if (!isMainChatVisible()) return;
    const { agent, pane, space } = this.resolveCurrentContext();
    if (!agent?.address) return;
    this.activeAgent = agent;
    const seq = ++this.requestSeq;
    const kind = detectAgentKind(agent);
    const cwd = pane?.cwd || space?.folder || "";

    try {
      // 1. Update blocked approval/question card when agent is waiting
      if (agent.status === "blocked") {
        const card = await this.inspectBlockedCard(agent.address, kind);
        if (seq !== this.requestSeq) return;
        this.blockedCard = card;
      } else {
        this.blockedCard = null;
      }

      // 2. Locate session JSONL transcript if needed (or periodically for agy /new & /resume)
      const now = Date.now();
      const shouldRelocate =
        forceLocate ||
        !this.sessionPath ||
        (kind === "agy" && now - this.lastLocateAt > RELOCATE_COOLDOWN_MS);

      if (shouldRelocate && (kind === "claude" || kind === "agy")) {
        this.lastLocateAt = now;
        const located = await this.locateSession(agent.address, kind, cwd);
        if (seq !== this.requestSeq) return;
        if (located?.path && located.path !== this.sessionPath) {
          this.sessionPath = located.path;
          this.sessionSource = located.source;
          this.parserState = createParserState(kind);
          this.ensureWatcher(dirnameOf(located.path), cx);
        }
      }

      // 3. Incrementally read transcript file if located
      if (this.sessionPath) {
        const changed = await this.readIncrementalTranscript(this.sessionPath, kind);
        if (seq !== this.requestSeq) return;
        if (changed || this.groupedItems.length === 0) {
          this.rebuildVisibleRows();
        }
      } else if (kind === "claude" || kind === "agy") {
        // Brand-new Claude Code or Antigravity session with no transcript written yet:
        // show the clean empty ready state rather than dumping terminal startup/banner noise.
        if (this.groupedItems.length > 0) {
          this.groupedItems = [];
          this.rebuildVisibleRows();
        }
      } else {
        // Fallback for non-JSONL agents only: read terminal scrollback snapshot via hc read
        const res = await hc(["read", "--lines", "160", agent.address]);
        if (seq !== this.requestSeq) return;
        const raw = typeof res === "string" ? res : res?.stdout || "";
        const items = parseFallbackTerminalText(raw);
        this.groupedItems = items;
        this.rebuildVisibleRows();
      }

      if (this.pendingScrollToBottom && !this.userScrolledUp && this.visibleRows.length > 0) {
        this.pendingScrollToBottom = false;
        try {
          this.scrollHandle.scroll_to_item(this.visibleRows.length - 1);
        } catch {}
      }
      cx.notify();
    } catch (err) {
      this.logger?.error?.("refresh-transcript", err);
    }
  }

  async locateSession(address, kind, cwd) {
    let pids = [];
    let resolvedCwd = cwd;
    try {
      const info = await hc(["get", address, "--json"]);
      const raw = typeof info === "string" ? info : info?.stdout || "";
      const parsed = raw ? JSON.parse(raw) : info;
      pids = extractPidsFromHcGet(parsed);
      if (parsed?.foreground?.cwd) resolvedCwd = parsed.foreground.cwd;
      else if (parsed?.cwd) resolvedCwd = parsed.cwd;
    } catch {
      // ignore hc get failures
    }

    const userHome = typeof home === "function" ? home() : "";
    if (!userHome) return null;

    if (kind === "claude") {
      return resolveClaudeSessionFile({
        pids,
        cwd: resolvedCwd,
        claudeSessionsDir: `${userHome}/.claude/sessions`,
        claudeProjectsDir: `${userHome}/.claude/projects`,
        exists: (p) => fs.exists(p),
        readFile: (p, enc) => fs.readFile(p, enc),
        readdir: (p) => fs.readdir(p),
        listNewestJsonl: async (dirPath) => {
          try {
            const r = await exec("sh", ["-c", 'ls -t "$1"/*.jsonl 2>/dev/null | head -n 5', "sh", dirPath], { timeout: 2500 });
            return String(r?.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean);
          } catch {
            return [];
          }
        },
      });
    }

    if (kind === "agy") {
      return resolveAgySessionFile({
        pids,
        agyDir: `${userHome}/.gemini/antigravity-cli`,
        exists: (p) => fs.exists(p),
        readdir: (p) => fs.readdir(p),
        listOpenFiles: async (pid) => {
          try {
            const r = await exec(
              "sh",
              ["-c", 'for f in /proc/"$1"/fd/*; do readlink "$f" 2>/dev/null; done', "sh", String(pid)],
              { timeout: 2500 },
            );
            return String(r?.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean);
          } catch {
            return [];
          }
        },
      });
    }

    return null;
  }

  async readIncrementalTranscript(filePath, kind) {
    let full = "";
    try {
      full = await fs.readFile(filePath, "utf8");
    } catch {
      return false;
    }
    if (typeof full !== "string") return false;
    if (!this.parserState || full.length < this.parserState.byteOffset) {
      this.parserState = createParserState(kind);
    }
    if (full.length === this.parserState.byteOffset) return false;

    const chunk = full.slice(this.parserState.byteOffset);
    this.parserState.byteOffset = full.length;
    if (!chunk) return false;

    const prevCount = this.parserState.items.length;
    feedTranscriptChunk(this.parserState, chunk);
    this.groupedItems = groupChatItems(this.parserState.items);
    if (this.parserState.items.length > prevCount) {
      const lastItem = this.parserState.items[this.parserState.items.length - 1];
      if (lastItem?.kind === "assistant") {
        this.awaitingReplyUntil = 0;
      }
      if (!this.userScrolledUp) {
        this.pendingScrollToBottom = true;
      }
    }
    return true;
  }

  async inspectBlockedCard(address, kind) {
    try {
      if (typeof terminalRows === "function") {
        const snap = terminalRows(address, 0, 120);
        if (snap && Array.isArray(snap.rows) && snap.rows.length > 0) {
          const lines = snap.rows.map((r) => (r.cells || []).map((c) => c.text || "").join(""));
          const card = parseBlockedCard(lines, kind);
          if (card) return card;
        }
      }
    } catch {
      // fall through to hc read
    }
    try {
      const res = await hc(["read", "--lines", "0", address]);
      const raw = typeof res === "string" ? res : res?.stdout || "";
      return parseBlockedCard(raw, kind);
    } catch {
      return null;
    }
  }

  cancelSlashCaptureTasks() {
    for (const task of this.slashCaptureTasks || []) {
      try { task?.cancel?.(); } catch {}
    }
    this.slashCaptureTasks = [];
  }

  async readTerminalScreenLines(address) {
    if (!address) return [];
    try {
      if (typeof terminalRows === "function") {
        const snap = terminalRows(address, 0, 120);
        if (snap && Array.isArray(snap.rows) && snap.rows.length > 0) {
          return snap.rows.map((r) => (r.cells || []).map((c) => c.text || "").join(""));
        }
      }
    } catch {
      // fall through to hc read
    }
    try {
      const res = await hc(["read", "--lines", "120", address]);
      const raw = typeof res === "string" ? res : res?.stdout || "";
      return raw ? raw.split(/\r?\n/) : [];
    } catch {
      return [];
    }
  }

  async sendSlashTerminalKeys(address, keysList, entryId, beforeLines, command, cx) {
    if (!address || !Array.isArray(keysList) || keysList.length === 0) return;
    try {
      for (const k of keysList) {
        await hc(["keys", address, k]);
      }
      cx.timer.after(220, (c) => this.captureSlashCommandOutput(address, entryId, beforeLines, command, c));
      cx.timer.after(700, (c) => this.captureSlashCommandOutput(address, entryId, beforeLines, command, c));
    } catch (err) {
      this.logger?.error?.("slash-keys", err);
    }
  }

  async captureSlashCommandOutput(address, entryId, beforeLines, command, cx) {
    if (!address || !this.activeAgent || this.activeAgent.address !== address) return;
    const afterLines = await this.readTerminalScreenLines(address);
    const parsed = extractSlashCommandTerminalOutput(beforeLines, afterLines, command);
    const entry = (this.slashOutputs || []).find((o) => o.id === entryId);
    if (!entry) return;
    const changed =
      entry.pending ||
      entry.output !== parsed.output ||
      entry.isInteractiveMenu !== parsed.isInteractiveMenu;
    entry.pending = false;
    entry.output = parsed.output;
    entry.isInteractiveMenu = parsed.isInteractiveMenu;
    entry.menuOptions = parsed.menuOptions;
    entry.beforeLines = beforeLines;
    if (changed) {
      this.heightCache.delete(entry);
      this.rebuildVisibleRows();
      if (!this.userScrolledUp && this.visibleRows.length > 0) {
        try {
          this.scrollHandle.scroll_to_item(this.visibleRows.length - 1);
        } catch {}
      }
      cx.notify();
    }
  }

  rebuildVisibleRows() {
    const allBase = this.groupedItems || [];
    const extras = this.slashOutputs || [];
    const all = extras.length > 0 ? [...allBase, ...extras] : allBase;
    const sliceStart = Math.max(0, all.length - this.visibleLimit);
    this.visibleRows = sliceStart > 0 ? all.slice(sliceStart) : all;
    let latestToolGroupId = null;
    for (let i = this.visibleRows.length - 1; i >= 0; i -= 1) {
      if (this.visibleRows[i]?.kind === "tool_group") {
        latestToolGroupId = this.visibleRows[i].id;
        break;
      }
    }
    this.latestToolGroupId = latestToolGroupId;
    const { chatFontSize } = this.getLayoutSettings();
    const widthBucket = Math.round(this.contentWidth / 40) * 40;
    const heights = new Array(this.visibleRows.length);
    for (let i = 0; i < this.visibleRows.length; i += 1) {
      const item = this.visibleRows[i];
      const expanded = this.isItemExpanded(item);
      const isCompactGroup = item?.kind === "tool_group" && !expanded && item.id !== latestToolGroupId && !(item.calls || []).some((c) => c.status === "running");
      let cached = this.heightCache.get(item);
      if (!cached || cached.w !== widthBucket || cached.exp !== expanded || cached.cmp !== isCompactGroup || cached.fs !== chatFontSize) {
        const h = isCompactGroup
          ? 40
          : estimateChatRowHeight(
              item,
              this.contentWidth,
              expanded ? new Set([item.id]) : null,
              chatFontSize,
            );
        cached = { w: widthBucket, exp: expanded, cmp: isCompactGroup, fs: chatFontSize, h };
        this.heightCache.set(item, cached);
      }
      heights[i] = cached.h;
    }
    this.rowHeights = heights;
  }

  isItemExpanded(item) {
    if (!item?.id) return false;
    if (item.kind === "tool_group" && this.allToolsExpanded) return true;
    return this.expandedIds.has(item.id);
  }

  toggleItemExpanded(id, cx) {
    if (!id) return;
    if (this.expandedIds.has(id)) {
      this.expandedIds.delete(id);
    } else {
      this.expandedIds.add(id);
    }
    this.rebuildVisibleRows();
    cx.notify();
  }

  switchToTerminal(cx) {
    const { activeTab } = this.resolveCurrentContext();
    if (!activeTab?.id) return;
    const next = toggleTabChatMode(safeSharedObj(CHAT_VIEW_KEY), activeTab.id, "main-chat");
    setShared(CHAT_VIEW_KEY, next);
    run("layout.select", { stack: "main-stack", child: "main-terminal" });
    cx.notify();
  }

  addAttachedFiles(paths, cx) {
    const next = normalizeAttachedPaths(this.attachedFiles, paths);
    if (next.length !== this.attachedFiles.length) {
      this.attachedFiles = next;
      cx?.notify?.();
    }
  }

  removeAttachedFile(targetPath, cx) {
    this.attachedFiles = removeAttachedPath(this.attachedFiles, targetPath);
    cx?.notify?.();
  }

  async pickFilesToAttach(cx) {
    try {
      const plat = typeof window === "function" ? window()?.platform : "linux";
      let paths = [];
      if (plat === "macos") {
        const r = await exec(
          "osascript",
          ["-e", 'set fs to choose file with multiple selections allowed\nset out to ""\nrepeat with f in fs\nset out to out & POSIX path of f & linefeed\nend repeat\nreturn out'],
          { timeout: 60000 },
        );
        if (r?.code === 0 && r.stdout) {
          paths = r.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
        }
      } else {
        const r = await exec(
          "sh",
          [
            "-c",
            'if command -v zenity >/dev/null 2>&1; then zenity --file-selection --multiple --separator="\n" 2>/dev/null; elif command -v kdialog >/dev/null 2>&1; then kdialog --getopenfilename --multiple --separate-output 2>/dev/null; fi',
          ],
          { timeout: 60000 },
        );
        if (r?.code === 0 && r.stdout) {
          paths = r.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
        }
      }
      if (paths.length > 0) {
        this.addAttachedFiles(paths, cx);
      }
    } catch {}
  }

  async handleComposerPaste(cx, clipText = "") {
    try {
      // 1. Check clipboard for copied files (text/uri-list or x-special/gnome-copied-files)
      const uriRes = await exec(
        "sh",
        [
          "-c",
          'if command -v wl-paste >/dev/null 2>&1; then ' +
            'types=$(wl-paste --list-types 2>/dev/null); ' +
            'if printf "%s" "$types" | grep -q "^text/uri-list"; then wl-paste --type text/uri-list 2>/dev/null; ' +
            'elif printf "%s" "$types" | grep -q "^x-special/gnome-copied-files"; then wl-paste --type x-special/gnome-copied-files 2>/dev/null; fi; ' +
          'elif command -v xclip >/dev/null 2>&1; then ' +
            'targets=$(xclip -selection clipboard -t TARGETS -o 2>/dev/null); ' +
            'if printf "%s" "$targets" | grep -q "^text/uri-list"; then xclip -selection clipboard -t text/uri-list -o 2>/dev/null; ' +
            'elif printf "%s" "$targets" | grep -q "^x-special/gnome-copied-files"; then xclip -selection clipboard -t x-special/gnome-copied-files -o 2>/dev/null; fi; ' +
          'fi',
        ],
        { timeout: 3000 },
      );
      if (uriRes?.code === 0 && uriRes.stdout?.trim()) {
        const filePaths = parseClipboardFileUris(uriRes.stdout);
        if (filePaths.length > 0) {
          this.addAttachedFiles(filePaths, cx);
          return true;
        }
      }

      // 2. Check clipboard for image (image/png)
      const dir = `${appHome()}/foundry/attachments`;
      await fs.mkdir(dir, { recursive: true });
      const outPath = `${dir}/paste-${Date.now()}.png`;
      const imgRes = await exec(
        "sh",
        [
          "-c",
          'if command -v wl-paste >/dev/null 2>&1 && wl-paste --list-types 2>/dev/null | grep -q "^image/png"; then wl-paste --type image/png > "$1"; ' +
          'elif command -v xclip >/dev/null 2>&1 && xclip -selection clipboard -t TARGETS -o 2>/dev/null | grep -q "^image/png"; then xclip -selection clipboard -t image/png -o > "$1" 2>/dev/null; ' +
          'else exit 1; fi',
          "sh",
          outPath,
        ],
        { timeout: 4000 },
      );
      if (imgRes?.code === 0 && (await fs.exists(outPath))) {
        this.addAttachedFiles([outPath], cx);
        return true;
      }

      // 3. Plain text paste (either from cx.read_from_clipboard() or wl-paste/xclip fallback)
      let text = typeof clipText === "string" ? clipText : "";
      if (!text) {
        const txtRes = await exec(
          "sh",
          [
            "-c",
            'if command -v wl-paste >/dev/null 2>&1; then wl-paste --no-newline 2>/dev/null; ' +
            'elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -o 2>/dev/null; fi',
          ],
          { timeout: 2500 },
        );
        if (txtRes?.code === 0 && typeof txtRes.stdout === "string") {
          text = txtRes.stdout;
        }
      }
      if (text) {
        // If clipboard text itself is purely file:// URIs, attach as chips
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length > 0 && lines.every((l) => /^file:\/\//i.test(l))) {
          const uris = parseClipboardFileUris(text);
          if (uris.length > 0) {
            this.addAttachedFiles(uris, cx);
            return true;
          }
        }
        this.composer.replace(text);
        const v = this.composer.value();
        this.typed = [v, v];
        this.syncSlashState();
        cx.notify();
        return true;
      }
    } catch {}
    return false;
  }

  async sendComposerMessage(cx, { fromSubmit = false } = {}) {
    const raw = this.composer?.value?.() ?? "";
    const cleaned = fromSubmit ? stripSubmitNewline(raw, this.typed?.[0]) : raw;
    const text = formatMessageWithAttachments(cleaned, this.attachedFiles);
    if (!text || this.sending) {
      if (fromSubmit && !text && raw) {
        this.composer.set_value("");
        this.typed = ["", ""];
        cx.notify();
      }
      return;
    }
    const { agent } = this.resolveCurrentContext();
    if (!agent?.address) return;

    const isSlash = isSlashCommandMessage(text);
    const beforeSlashLines = isSlash ? await this.readTerminalScreenLines(agent.address) : null;
    let slashEntryId = null;

    this.sending = true;
    this.workingStartedAt = Date.now();
    this.awaitingReplyUntil = isSlash ? this.workingStartedAt + 2200 : this.workingStartedAt + 8000;
    this.slashOpen = false;
    this.attachedFiles = [];
    this.typed = ["", ""];
    this.composer.set_value("");
    this.userScrolledUp = false;
    this.pendingScrollToBottom = true;

    if (isSlash) {
      slashEntryId = `slash-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id: slashEntryId,
        kind: "slash_output",
        command: text,
        output: "",
        pending: true,
        isInteractiveMenu: false,
        menuOptions: [],
        beforeLines: beforeSlashLines || [],
        ts: Date.now(),
      };
      this.slashOutputs = [...(this.slashOutputs || []).slice(-11), entry];
      this.rebuildVisibleRows();
    }
    cx.notify();

    try {
      await hc(["send", "--force", "--json", agent.address, text]);
    } catch (err) {
      this.logger?.error?.("send-message", err);
    } finally {
      this.sending = false;
      const forceLocateSession =
        !this.sessionPath || /^\/(?:clear|new|resume)(?:\s|$)/i.test(text);
      cx.timer.after(200, (cx) => this.refreshTranscript(cx, { forceLocate: forceLocateSession }));
      cx.timer.after(900, (cx) => this.refreshTranscript(cx, { forceLocate: forceLocateSession }));
      if (isSlash && slashEntryId) {
        this.cancelSlashCaptureTasks();
        for (const delay of [260, 650, 1300, 2200]) {
          const tHandle = cx.timer.after(delay, (c) => {
            this.captureSlashCommandOutput(agent.address, slashEntryId, beforeSlashLines || [], text, c);
          });
          this.slashCaptureTasks.push(tHandle);
        }
      }
      cx.notify();
    }
  }

  async interruptAgent(cx) {
    const { agent } = this.resolveCurrentContext();
    if (!agent?.address) return;
    try {
      await hc(["keys", agent.address, "Ctrl+c"]);
    } catch (err) {
      this.logger?.error?.("interrupt-agent", err);
    }
    cx.notify();
  }

  async submitCardOption(option, cx) {
    const { agent } = this.resolveCurrentContext();
    if (!agent?.address || !option?.submitKeys?.length) return;
    try {
      for (const k of option.submitKeys) {
        await hc(["keys", agent.address, k]);
      }
      this.blockedCard = null;
      cx.timer.after(200, (cx) => this.refreshTranscript(cx, { forceLocate: false }));
    } catch (err) {
      this.logger?.error?.("submit-card-option", err);
    }
    cx.notify();
  }

  openToolFile(call, cx) {
    if (!call?.filePath) return;
    const root = this.activeSpaceFolder || "";
    if (call.category === "edit") {
      setShared("changes-review.focus", { path: call.filePath, ts: Date.now() });
      run("layout.select", { stack: "panel-body", child: "changes" });
      run("layout.show", { id: "panel" });
    } else {
      setShared("files-search.select", {
        root,
        path: call.filePath,
        line: null,
        ts: Date.now(),
      });
      run("layout.select", { stack: "panel-body", child: "files" });
      run("layout.show", { id: "panel" });
    }
    cx.notify();
  }

  copyText(id, text, cx) {
    try {
      cx.write_to_clipboard(String(text || ""));
      this.copiedId = id;
      try { this.copiedResetTask?.cancel(); } catch {}
      this.copiedResetTask = cx.timer.after(1500, (cx) => {
        this.copiedId = null;
        this.copiedResetTask = null;
        cx.notify();
      });
      cx.notify();
    } catch {}
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  renderBreathingDot(color, boxSize = 16) {
    const f = computeBreathingDotFrame(this.breathPhase, boxSize);
    return div()
      .relative()
      .flex()
      .items_center()
      .justify_center()
      .w(f.box)
      .h(f.box)
      .flex_none()
      .child(
        div()
          .absolute()
          .w(f.haloSize)
          .h(f.haloSize)
          .rounded_full()
          .bg(withHexAlpha(color, f.haloAlpha))
      )
      .child(
        div()
          .w(f.coreSize)
          .h(f.coreSize)
          .rounded_full()
          .bg(color)
      );
  }

  renderHeader(agent, t, mono, cx) {
    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());
    const kind = detectAgentKind(agent);
    const name = agentDisplayName(agent);
    const status = agent?.status || "idle";
    const isThinking =
      status === "working" || this.sending || Date.now() < this.awaitingReplyUntil;
    const statusLabel = isThinking
      ? "Synthesizing..."
      : status === "blocked"
        ? "Needs input"
        : status === "done"
          ? "Completed"
          : "Standby";

    const usage = this.parserState?.usage;
    const modelLabel = usage?.model || "";
    const tokenTotal = (usage?.inputTokens || 0) + (usage?.outputTokens || 0);

    return h_flex()
      .h(40)
      .px(16)
      .gap(10)
      .items_center()
      .justify_between()
      .flex_none()
      .bg(p.surface)
      .border_b(1)
      .border_color(p.borderHairline)
      .font_family(fonts.sans)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .min_w(0)
          .child(svg(ICON.chat).size(14).flex_none().text_color(isThinking ? p.accent : p.inkSecondary))
          .child(
            div()
              .font_family(fonts.serif)
              .text_size(15.5)
              .text_color(p.inkPrimary)
              .child(name)
          )
          .child(
            h_flex()
              .h(22)
              .px(9)
              .gap(5)
              .items_center()
              .rounded_full()
              .bg(isThinking ? p.accentSoft : p.elevated)
              .border_1()
              .border_color(isThinking ? p.accentBorder : p.borderHairline)
              .child(
                isThinking
                  ? this.renderBreathingDot(p.accent, 12)
                  : div()
                      .w(6)
                      .h(6)
                      .rounded_full()
                      .bg(status === "blocked" ? p.blocked : p.inkMuted)
              )
              .child(
                div()
                  .font_family(fonts.mono)
                  .text_size(10.5)
                  .text_color(isThinking ? p.accent : p.inkSecondary)
                  .child(statusLabel)
              )
          )
          .when(Boolean(modelLabel), (el) =>
            el.child(
              div()
                .text_size(10.5)
                .font_family(fonts.mono)
                .text_color(p.inkMuted)
                .truncate()
                .child(modelLabel)
            )
          )
          .when(tokenTotal > 0, (el) =>
            el.child(
              div()
                .px(6)
                .py(1)
                .rounded_full()
                .bg(p.elevated)
                .border_1()
                .border_color(p.borderHairline)
                .text_size(10)
                .font_family(fonts.mono)
                .text_color(p.inkMuted)
                .child(`${formatTokenCount(tokenTotal)} tok`)
            )
          )
          .when(kind === "other" && !this.sessionPath, (el) =>
            el.child(
              div()
                .font_family(fonts.mono)
                .text_size(10.5)
                .text_color(p.inkMuted)
                .child("(terminal transcript)")
            )
          )
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .flex_none()
          .child(
            h_flex()
              .id("agent-chat-toggle-tools")
              .h(26)
              .px(10)
              .items_center()
              .rounded_full()
              .border_1()
              .border_color(this.allToolsExpanded ? p.accentBorder : p.borderHairline)
              .bg(this.allToolsExpanded ? p.accentSoft : p.elevated)
              .cursor_pointer()
              .hover((s) => s.bg(p.hover).border_color(p.borderStrong))
              .on_click((_e, cx) => {
                this.allToolsExpanded = !this.allToolsExpanded;
                this.rebuildVisibleRows();
                cx.notify();
              })
              .child(
                div()
                  .font_family(fonts.mono)
                  .text_size(10.5)
                  .text_color(this.allToolsExpanded ? p.accent : p.inkSecondary)
                  .child(this.allToolsExpanded ? "Hide sources" : "Expand sources")
              )
          )
          .child(
            h_flex()
              .id("agent-chat-open-terminal")
              .h(26)
              .px(10)
              .gap(5)
              .items_center()
              .rounded_full()
              .border_1()
              .border_color(p.borderHairline)
              .bg(p.elevated)
              .cursor_pointer()
              .hover((s) => s.bg(p.hover).border_color(p.borderStrong))
              .tooltip("Switch to raw terminal view")
              .on_click((_e, cx) => this.switchToTerminal(cx))
              .child(svg(ICON.terminal).size(11).text_color(p.inkSecondary))
              .child(
                div()
                  .font_family(fonts.mono)
                  .text_size(10.5)
                  .font_medium()
                  .text_color(p.inkPrimary)
                  .child("Terminal")
              )
          )
      );
  }

  columnPad() {
    return Math.max(24, Math.floor((Math.max(320, this.contentWidth || 740) - 740) / 2));
  }

  getLayoutSettings() {
    let opts = {};
    try {
      const rawOpts = typeof layoutOptions === "function" ? layoutOptions() : null;
      if (rawOpts && typeof rawOpts === "object") opts = rawOpts;
    } catch {}
    const custom = safeSharedObj("foundry.layoutSettings");
    const previewFont = typeof props?.()?.previewChatFont === "string" ? props().previewChatFont.trim() : "";
    const customFont = typeof custom.chatFont === "string" ? custom.chatFont.trim() : "";
    const chatFont = previewFont || customFont;
    const SIZE_MAP = { small: 12, medium: 13.5, large: 15, xl: 17 };
    const optSizeKey = typeof opts.chat_font_size === "string" ? opts.chat_font_size.toLowerCase() : "";
    const chatFontSize = SIZE_MAP[optSizeKey] ?? 13.5;
    return { chatFont, uiFont: "", chatFontSize };
  }

  renderRow(item, rowHeight, t, mono, cx) {
    if (!item) return div().h(rowHeight).w_full();
    const pad = this.columnPad();
    const { chatFont, chatFontSize } = this.getLayoutSettings();
    return div()
      .h(rowHeight)
      .w_full()
      .pl(pad)
      .pr(pad)
      .py(5)
      .overflow_hidden()
      .when(Boolean(chatFont), (el) => el.font_family(chatFont))
      .text_size(chatFontSize)
      .text_color(t.foreground)
      .child(this.renderItemBody(item, t, mono, cx, chatFontSize));
  }

  renderItemBody(item, t, mono, cx, chatFontSize = 14) {
    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());

    if (item.kind === "user") {
      const titleSize = Math.max(20, Math.min(28, chatFontSize + 7));
      return v_flex()
        .w_full()
        .pt(12)
        .pb(6)
        .gap(5)
        .border_t(1)
        .border_color(p.borderHairline)
        .child(
          div()
            .font_family(fonts.mono)
            .text_size(10)
            .text_color(p.inkMuted)
            .child("QUERY")
        )
        .child(
          div()
            .w_full()
            .font_family(fonts.serif)
            .text_size(titleSize)
            .text_color(p.inkPrimary)
            .child(item.text)
        );
    }

    if (item.kind === "assistant") {
      const copied = this.copiedId === item.id;
      const { chatFont } = this.getLayoutSettings();
      const bodyFont = chatFont || fonts.sans;
      const blocks = parseChatMarkdownBlocks(item.markdown || "");
      const isLastRow = this.visibleRows?.[this.visibleRows.length - 1]?.id === item.id;
      const isStreaming = Boolean(
        isLastRow && (this.activeAgent?.status === "working" || this.sending)
      );

      return v_flex()
        .w_full()
        .min_w(0)
        .gap(10)
        .pt(4)
        .pb(6)
        .font_family(bodyFont)
        .child(
          h_flex()
            .items_center()
            .gap(8)
            .child(
              isStreaming
                ? this.renderBreathingDot(p.accent, 14)
                : div()
                    .w(7)
                    .h(7)
                    .rounded_full()
                    .bg(p.inkMuted)
            )
            .child(
              div()
                .font_family(fonts.mono)
                .text_size(11)
                .text_color(isStreaming ? p.accent : p.inkSecondary)
                .child(isStreaming ? "Synthesizing..." : "Answer")
            )
            .when(copied, (el) =>
              el.child(
                div()
                  .font_family(fonts.mono)
                  .text_size(10)
                  .text_color(p.accent)
                  .child("· Copied")
              )
            )
        )
        .child(
          v_flex()
            .w_full()
            .min_w(0)
            .gap(7)
            .children(blocks.map((b) => this.renderMarkdownBlock(b, t, mono, bodyFont, chatFontSize, fonts)))
        );
    }

    if (item.kind === "thinking") {
      const expanded = this.isItemExpanded(item);
      return v_flex()
        .w_full()
        .gap(5)
        .child(
          h_flex()
            .h(24)
            .px(6)
            .gap(6)
            .items_center()
            .rounded(6)
            .cursor_pointer()
            .hover((s) => s.bg(p.hover))
            .child(svg(expanded ? ICON.chevDown : ICON.chevRight).size(11).text_color(p.inkMuted))
            .child(
              div()
                .font_family(fonts.mono)
                .text_size(10.5)
                .text_color(p.inkSecondary)
                .child("REASONING")
            )
        )
        .when(expanded, (el) =>
          el.child(
            div()
              .px(12)
              .py(9)
              .rounded(10)
              .bg(p.surface)
              .border_1()
              .border_color(p.borderHairline)
              .text_size(12)
              .text_color(p.inkSecondary)
              .child(item.text)
          )
        );
    }

    if (item.kind === "tool_group") {
      const expanded = this.isItemExpanded(item);
      const calls = item.calls || [];
      const anyRunning = calls.some((c) => c.status === "running");
      const anyError = calls.some((c) => c.status === "error");
      const isFeatured = expanded || anyRunning || item.id === this.latestToolGroupId;

      if (!isFeatured) {
        const badgeCount = Math.min(3, calls.length);
        return h_flex()
          .w_full()
          .h(32)
          .px(11)
          .gap(8)
          .items_center()
          .rounded(10)
          .bg(p.surface)
          .border_1()
          .border_color(anyError ? p.error : p.borderHairline)
          .cursor_pointer()
          .hover((s) => s.bg(p.hover).border_color(p.borderStrong))
          .child(
            div()
              .font_family(fonts.mono)
              .text_size(10)
              .text_color(p.inkSecondary)
              .flex_none()
              .child("SOURCES")
          )
          .child(
            h_flex()
              .gap(3)
              .items_center()
              .flex_none()
              .children(
                Array.from({ length: badgeCount }, (_v, idx) =>
                  div()
                    .flex()
                    .items_center()
                    .justify_center()
                    .w(15)
                    .h(15)
                    .rounded(4)
                    .bg(p.elevated)
                    .border_1()
                    .border_color(p.borderStrong)
                    .font_family(fonts.mono)
                    .text_size(9.5)
                    .text_color(p.inkPrimary)
                    .child(String(idx + 1))
                )
              )
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .font_family(fonts.sans)
              .text_size(11.5)
              .text_color(p.inkSecondary)
              .child(item.summary || `${calls.length} sources`)
          )
          .child(svg(ICON.chevRight).size(11).flex_none().text_color(p.inkMuted));
      }

      const sourceCards = extractSourceCardsFromTools(
        calls.map((c) => ({
          name: c.toolName || c.category || "tool",
          target: c.filePath || c.summary || "",
          summary: c.summary || "",
          status: c.status || "done",
          path: c.filePath || "",
        })),
        3,
      );
      const extraCount = Math.max(0, calls.length - sourceCards.length);

      return v_flex()
        .w_full()
        .gap(8)
        .py(2)
        .child(
          renderEditorialSectionLabel({
            text: anyRunning ? "Inspecting sources" : "Sources & activity",
            count: calls.length,
            palette: p,
            monoFont: fonts.mono,
            rightEl: h_flex()
              .items_center()
              .gap(5)
              .cursor_pointer()
              .child(
                div()
                  .font_family(fonts.mono)
                  .text_size(10)
                  .text_color(p.inkMuted)
                  .child(extraCount > 0 && !expanded ? `+${extraCount} more` : expanded ? "Hide details" : "Details")
              )
              .child(svg(expanded ? ICON.chevDown : ICON.chevRight).size(11).text_color(p.inkMuted)),
          })
        )
        .when(sourceCards.length > 0, (el) =>
          el.child(
            h_flex()
              .w_full()
              .gap(10)
              .children(
                sourceCards.map((sc) =>
                  renderSourceCard({
                    index: sc.index,
                    title: sc.title,
                    domain: sc.domain,
                    status: sc.status,
                    palette: p,
                    sansFont: fonts.sans,
                    monoFont: fonts.mono,
                  })
                )
              )
          )
        )
        .when(expanded, (el) =>
          el.child(
            v_flex()
              .w_full()
              .gap(6)
              .pt(2)
              .children(calls.map((c) => this.renderToolDetail(c, t, mono)))
          )
        );
    }

    if (item.kind === "slash_output") {
      const addr = this.activeAgent?.address;
      const bodyText = item.pending
        ? "Running command in terminal…"
        : item.output || "(No terminal output — open Terminal to inspect)";
      const opts = Array.isArray(item.menuOptions) ? item.menuOptions : [];

      return v_flex()
        .w_full()
        .rounded(10)
        .bg(p.surface)
        .border_1()
        .border_color(item.isInteractiveMenu ? p.accentBorder : p.borderStrong)
        .overflow_hidden()
        .child(
          h_flex()
            .h(32)
            .px(12)
            .gap(8)
            .items_center()
            .justify_between()
            .bg(p.elevated)
            .border_b(1)
            .border_color(p.borderHairline)
            .child(
              h_flex()
                .gap(7)
                .items_center()
                .min_w(0)
                .child(svg(ICON.terminal).size(12).flex_none().text_color(p.accent))
                .child(
                  div()
                    .font_family(fonts.mono)
                    .text_size(11.5)
                    .font_semibold()
                    .text_color(p.accent)
                    .truncate()
                    .child(item.command || "/command")
                )
                .when(item.isInteractiveMenu, (el) =>
                  el.child(
                    div()
                      .px(6)
                      .py(0.5)
                      .rounded_full()
                      .bg(p.accentSoft)
                      .border_1()
                      .border_color(p.accentBorder)
                      .font_family(fonts.mono)
                      .text_size(9.5)
                      .text_color(p.accent)
                      .child("INTERACTIVE")
                  )
                )
            )
            .child(
              h_flex()
                .gap(5)
                .items_center()
                .flex_none()
                .child(
                  h_flex()
                    .id(`slash-open-term-${item.id}`)
                    .h(22)
                    .px(8)
                    .items_center()
                    .rounded_full()
                    .border_1()
                    .border_color(p.borderHairline)
                    .bg(p.surface)
                    .cursor_pointer()
                    .hover((s) => s.bg(p.hover).border_color(p.accent))
                    .on_click((_e, clickCx) => this.switchToTerminal(clickCx))
                    .child(div().font_family(fonts.mono).text_size(10).text_color(p.inkPrimary).child("Terminal"))
                )
                .child(
                  h_flex()
                    .id(`slash-dismiss-${item.id}`)
                    .w(20)
                    .h(20)
                    .items_center()
                    .justify_center()
                    .rounded_full()
                    .cursor_pointer()
                    .text_color(p.inkMuted)
                    .hover((s) => s.bg(p.hover).text_color(p.inkPrimary))
                    .on_click((_e, clickCx) => {
                      this.slashOutputs = (this.slashOutputs || []).filter((o) => o.id !== item.id);
                      this.rebuildVisibleRows();
                      clickCx.notify();
                    })
                    .child(svg(ICON.close).size(10))
                )
            )
        )
        .child(
          div()
            .w_full()
            .px(12)
            .py(10)
            .font_family(fonts.mono)
            .text_size(11.5)
            .text_color(item.pending || !item.output ? p.inkMuted : p.inkPrimary)
            .child(bodyText)
        )
        .when(item.isInteractiveMenu && Boolean(addr), (el) =>
          el.child(
            v_flex()
              .w_full()
              .px(12)
              .pb(10)
              .pt(6)
              .gap(6)
              .border_t(1)
              .border_color(p.borderHairline)
              .when(opts.length > 0, (wrap) =>
                wrap.child(
                  h_flex()
                    .gap(6)
                    .flex_wrap()
                    .children(
                      opts.map((opt, idx) =>
                        h_flex()
                          .id(`slash-opt-${item.id}-${idx}`)
                          .h(26)
                          .px(10)
                          .gap(5)
                          .items_center()
                          .rounded_full()
                          .border_1()
                          .border_color(opt.selected ? p.accentBorder : p.borderStrong)
                          .bg(opt.selected ? p.accentSoft : p.elevated)
                          .cursor_pointer()
                          .hover((s) => s.bg(p.hover).border_color(p.accent))
                          .on_click((_e, clickCx) => {
                            this.sendSlashTerminalKeys(addr, opt.submitKeys || ["Enter"], item.id, item.beforeLines || [], item.command, clickCx);
                          })
                          .child(div().font_family(fonts.mono).text_size(10).text_color(p.accent).child(String(opt.index)))
                          .child(div().text_size(11).text_color(p.inkPrimary).truncate().max_w(260).child(opt.label))
                      )
                    )
                )
              )
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .children(
                    [
                      { label: "↑", keys: ["Up"] },
                      { label: "↓", keys: ["Down"] },
                      { label: "Enter", keys: ["Enter"] },
                      { label: "Esc", keys: ["Escape"] },
                    ].map((ctl) =>
                      h_flex()
                        .id(`slash-key-${item.id}-${ctl.label}`)
                        .h(22)
                        .px(8)
                        .items_center()
                        .rounded_full()
                        .border_1()
                        .border_color(p.borderHairline)
                        .bg(p.elevated)
                        .cursor_pointer()
                        .hover((s) => s.bg(p.hover).border_color(p.borderStrong))
                        .on_click((_e, clickCx) => {
                          this.sendSlashTerminalKeys(addr, ctl.keys, item.id, item.beforeLines || [], item.command, clickCx);
                        })
                        .child(div().font_family(fonts.mono).text_size(10).text_color(p.inkSecondary).child(ctl.label))
                    )
                  )
              )
          )
        );
    }

    if (item.kind === "question") {
      const q = item.question;
      return v_flex()
        .w_full()
        .p(12)
        .gap(7)
        .rounded(10)
        .bg(p.surface)
        .border_1()
        .border_color(p.borderHairline)
        .child(
          div()
            .font_family(fonts.serif)
            .text_size(15)
            .text_color(p.inkPrimary)
            .child(q?.prompt || "Question")
        )
        .children(
          (q?.options || []).map((opt) =>
            div()
              .text_size(12)
              .text_color(opt.recommended ? p.accent : p.inkSecondary)
              .child(`${opt.index}. ${opt.label}`)
          )
        );
    }

    return div()
      .w_full()
      .py(2)
      .font_family(fonts.mono)
      .text_size(11)
      .text_color(p.inkMuted)
      .child(item.text || "");
  }

  renderMarkdownBlock(block, t, mono, chatFont, fontSize, fonts = null) {
    const p = resolveEditorialPalette(t);
    const f = fonts || resolveEditorialFonts(settings?.());
    const applyFont = (el) => (chatFont ? el.font_family(chatFont) : el);

    if (block.kind === "heading") {
      const sz = block.level === 1 ? fontSize + 5 : block.level === 2 ? fontSize + 3 : fontSize + 1;
      return div()
        .w_full()
        .pt(6)
        .font_family(block.level <= 2 ? f.serif : (chatFont || f.sans))
        .text_size(sz)
        .when(block.level > 2, (el) => el.font_semibold())
        .text_color(p.inkPrimary)
        .child(cleanInlineMarkdown(block.text));
    }

    if (block.kind === "code") {
      const codeFont = f.mono || mono;
      return v_flex()
        .w_full()
        .rounded(10)
        .bg(p.surface)
        .border_1()
        .border_color(p.borderHairline)
        .overflow_hidden()
        .when(Boolean(block.lang), (el) =>
          el.child(
            div()
              .px(12)
              .py(4)
              .bg(p.elevated)
              .border_b(1)
              .border_color(p.borderHairline)
              .font_family(codeFont)
              .text_size(Math.max(10, fontSize - 2.5))
              .text_color(p.inkMuted)
              .child(block.lang),
          ),
        )
        .child(
          div()
            .px(12)
            .py(10)
            .font_family(codeFont)
            .text_size(Math.max(11, fontSize - 1.5))
            .text_color(p.inkPrimary)
            .child(block.code || ""),
        );
    }

    if (block.kind === "quote") {
      return applyFont(
        div()
          .w_full()
          .pl(12)
          .py(3)
          .border_l(2)
          .border_color(p.accent)
          .text_size(fontSize)
          .text_color(p.inkSecondary)
          .child(cleanInlineMarkdown(block.text)),
      );
    }

    if (block.kind === "list") {
      return v_flex()
        .w_full()
        .gap(3)
        .children(
          (block.items || []).map((li) =>
            h_flex()
              .w_full()
              .gap(6)
              .pl(li.indent * 14)
              .child(
                applyFont(
                  div()
                    .flex_none()
                    .text_size(fontSize)
                    .text_color(t.muted)
                    .child(li.marker),
                ),
              )
              .child(
                applyFont(
                  div()
                    .flex_1()
                    .min_w(0)
                    .text_size(fontSize)
                    .text_color(t.foreground)
                    .child(cleanInlineMarkdown(li.text)),
                ),
              ),
          ),
        );
    }

    if (block.kind === "hr") {
      return div().w_full().h(1).my(4).bg(t.border);
    }

    return applyFont(
      div()
        .w_full()
        .text_size(fontSize)
        .text_color(t.foreground)
        .child(cleanInlineMarkdown(block.text || "")),
    );
  }

  renderToolDetail(call, t, mono) {
    const statusColor =
      call.status === "error"
        ? (t.ansi1 || t.foreground)
        : call.status === "denied"
          ? (t.ansi3 || t.muted)
          : call.status === "running"
            ? (t.accent || t.foreground)
            : (t.ansi2 || t.muted);

    return v_flex()
      .w_full()
      .p(8)
      .gap(4)
      .rounded(6)
      .bg(t.chrome || t.background)
      .border_1()
      .border_color(t.border)
      .child(
        h_flex()
          .justify_between()
          .items_center()
          .gap(8)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .min_w(0)
              .child(svg(toolCategoryIcon(call.category)).size(11).text_color(statusColor))
              .child(div().text_size(11.5).font_medium().text_color(t.foreground).truncate().child(call.summary || call.toolName))
              .child(div().text_size(10).text_color(statusColor).child(call.status))
          )
          .when(Boolean(call.filePath), (el) =>
            el.child(
              h_flex()
                .h(20)
                .px(7)
                .gap(4)
                .items_center()
                .rounded(4)
                .border_1()
                .border_color(t.border)
                .bg(t.raised || t.background)
                .child(
                  div()
                    .text_size(10)
                    .text_color(t.accent || t.foreground)
                    .child(call.category === "edit" ? `Diff ${basenameOf(call.filePath)} (right-click)` : `Open ${basenameOf(call.filePath)} (right-click)`)
                )
            )
          )
      )
      .when(Boolean(call.inputPreview), (el) =>
        el.child(
          div()
            .p(6)
            .rounded(4)
            .bg(t.background)
            .font_family(mono)
            .text_size(10.5)
            .text_color(t.muted)
            .child(call.inputPreview)
        )
      )
      .when(Boolean(call.outputPreview), (el) =>
        el.child(
          div()
            .p(6)
            .rounded(4)
            .bg(t.background)
            .font_family(mono)
            .text_size(10.5)
            .text_color(call.status === "error" ? (t.ansi1 || t.foreground) : t.dim || t.muted)
            .child(call.outputPreview)
        )
      );
  }

  handleRowClick(key, cx) {
    const item = (this.visibleRows || []).find((r) => r?.id === key);
    if (!item) return;
    if (item.kind === "thinking" || item.kind === "tool_group") {
      this.toggleItemExpanded(item.id, cx);
    }
  }

  handleRowSecondaryClick(key, _e, cx) {
    const item = (this.visibleRows || []).find((r) => r?.id === key);
    if (!item) return;
    if (item.kind === "assistant" && item.markdown) {
      this.copyText(item.id, item.markdown, cx);
      return;
    }
    if (item.kind === "user" && item.text) {
      this.copyText(item.id, item.text, cx);
      return;
    }
    if (item.kind === "tool_group") {
      const fileCall = (item.calls || []).find((c) => c?.filePath);
      if (fileCall) this.openToolFile(fileCall, cx);
    }
  }

  renderWorkingBanner(agent, t) {
    const activity = describeWorkingActivity({
      agent,
      groupedItems: this.groupedItems,
      sending: this.sending,
      awaitingReply: Date.now() < this.awaitingReplyUntil,
      startedAt: this.workingStartedAt,
    });
    if (!activity) return null;

    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());
    const pad = this.columnPad();
    const dimDot = p.borderStrong;

    return div()
      .w_full()
      .pl(pad)
      .pr(pad)
      .pb(8)
      .flex_none()
      .child(
        h_flex()
          .w_full()
          .h(34)
          .px(14)
          .gap(10)
          .items_center()
          .rounded(12)
          .bg(withHexAlpha(p.surface, "dd"))
          .border_1()
          .border_color(p.accentBorder)
          .child(this.renderBreathingDot(p.accent, 16))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .font_family(fonts.mono)
              .text_size(11.5)
              .text_color(p.accent)
              .child(activity.label),
          )
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .flex_none()
              .child(div().w(5).h(5).rounded_full().bg(this.workingPulse === 0 ? p.accent : dimDot))
              .child(div().w(5).h(5).rounded_full().bg(this.workingPulse === 1 ? p.accent : dimDot))
              .child(div().w(5).h(5).rounded_full().bg(this.workingPulse === 2 ? p.accent : dimDot)),
          )
          .when(activity.elapsedSec > 0, (el) =>
            el.child(
              div()
                .flex_none()
                .font_family(fonts.mono)
                .text_size(10.5)
                .text_color(p.inkMuted)
                .child(`${activity.elapsedSec}s`),
            ),
          ),
      );
  }

  renderBlockedCard(t, mono, cx) {
    const card = this.blockedCard;
    if (!card) return null;
    const pad = this.columnPad();

    return div()
      .w_full()
      .pl(pad)
      .pr(pad)
      .pb(8)
      .flex_none()
      .child(
        v_flex()
          .w_full()
          .p(12)
          .gap(8)
          .rounded(10)
          .bg(t.raised || t.chrome || t.background)
          .border_1()
          .border_color(t.ansi3 || t.accent || t.border)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(div().w(8).h(8).rounded_full().bg(t.ansi3 || t.accent))
              .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(card.title || "Action required"))
          )
          .when(Boolean(card.command || card.prompt), (el) =>
            el.child(
              div()
                .p(8)
                .rounded(6)
                .bg(t.background)
                .font_family(card.kind === "approval" ? mono : settings()?.ui_font || mono)
                .text_size(11.5)
                .text_color(t.foreground)
                .child(card.command || card.prompt)
            )
          )
          .child(
            h_flex()
              .gap(8)
              .flex_wrap()
              .children(
                (card.options || []).map((opt) => {
                  const isPrimary = opt.style === "primary" || opt.recommended;
                  const isDanger = opt.style === "danger";
                  return h_flex()
                    .id(`card-opt-${opt.index}`)
                    .h(28)
                    .px(10)
                    .gap(6)
                    .items_center()
                    .rounded(6)
                    .border_1()
                    .border_color(
                      isPrimary ? (t.accent || t.border) : isDanger ? (t.ansi1 || t.border) : t.border
                    )
                    .bg(isPrimary ? (t.selected || t.hover || t.background) : t.background)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => this.submitCardOption(opt, cx))
                    .child(div().text_size(11).font_semibold().text_color(t.muted).child(String(opt.index)))
                    .child(
                      div()
                        .text_size(11.5)
                        .font_medium()
                        .text_color(isDanger ? (t.ansi1 || t.foreground) : t.foreground)
                        .child(opt.label)
                    );
                })
              )
          )
      );
  }

  renderSlashPopover(agent, t, mono, cx) {
    if (!this.slashOpen) return null;
    const cmds = filterSlashCommands(detectAgentKind(agent), this.slashQuery);
    if (cmds.length === 0) return null;
    const metrics = computeDropdownMetrics(cmds.length, { rowHeight: 30, maxBodyHeight: 210 });

    return v_flex()
      .w_full()
      .rounded(8)
      .bg(t.chrome || t.raised || t.background)
      .border_1()
      .border_color(t.border)
      .py(4)
      .when(metrics.shouldScroll, (el) => el.h(metrics.bodyHeight).overflow_y_scrollbar())
      .children(
        cmds.map((cmd, idx) =>
          h_flex()
            .id(`slash-${cmd.name}`)
            .h(30)
            .px(10)
            .gap(10)
            .items_center()
            .cursor_pointer()
            .when(idx === this.slashIndex, (el) => el.bg(t.selected || t.hover))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.composer.set_value(`${cmd.name} `);
              this.slashOpen = false;
              this.composer.focus();
              cx.notify();
            })
            .child(div().font_family(mono).text_size(11.5).font_semibold().text_color(t.accent || t.foreground).child(cmd.name))
            .child(div().text_size(11).text_color(t.muted).truncate().child(cmd.desc))
        )
      );
  }

  async runCommandInTerminal(commandText, cx, { switchView = true } = {}) {
    const { agent } = this.resolveCurrentContext();
    if (!agent?.address || !commandText) return;
    this.activeQuickMenu = null;
    cx.notify();
    try {
      await hc(["send", "--force", "--json", agent.address, commandText]);
    } catch (err) {
      this.logger?.error?.("quick-cmd", err);
    }
    if (switchView) {
      this.switchToTerminal(cx);
    } else {
      const forceLocate = /^\/(?:resume|clear|new)(?:\s|$)/i.test(commandText);
      cx.timer.after(300, (c) => this.refreshTranscript(c, { forceLocate }));
      cx.timer.after(1100, (c) => this.refreshTranscript(c, { forceLocate }));
    }
  }

  async loadRecentSessionsForResume(agent, cx) {
    if (!agent) return;
    this.loadingSessions = true;
    cx.notify();
    const kind = detectAgentKind(agent);
    const userHome = typeof home === "function" ? home() : "";
    const out = [];
    try {
      if (kind === "agy" && userHome) {
        const brainDir = `${userHome}/.gemini/antigravity-cli/brain`;
        const entries = await fs.readdir(brainDir).catch(() => []);
        const candidates = [];
        for (const name of entries || []) {
          if (!name || name.startsWith(".")) continue;
          const tPath = `${brainDir}/${name}/.system_generated/logs/transcript.jsonl`;
          try {
            const st = await fs.stat(tPath);
            if (st && st.size > 0) {
              candidates.push({ id: name, path: tPath, mtimeMs: st.mtimeMs || 0 });
            }
          } catch {}
        }
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const cand of candidates.slice(0, 14)) {
          if (out.length >= 8) break;
          try {
            const raw = await fs.readFile(cand.path, "utf8");
            const title = extractFirstPromptFromTranscriptHead(raw.slice(0, 24000));
            if (!title) continue;
            out.push({
              id: cand.id,
              title,
              mtimeMs: cand.mtimeMs,
              isCurrent: Boolean(this.sessionPath && this.sessionPath.includes(cand.id)),
            });
          } catch {}
        }
      } else if (kind === "claude" && userHome) {
        const encoded = encodeClaudeProjectDir(this.activeSpaceFolder || "");
        const projDir = `${userHome}/.claude/projects/${encoded}`;
        const entries = await fs.readdir(projDir).catch(() => []);
        const candidates = [];
        for (const name of entries || []) {
          if (!name || !name.endsWith(".jsonl")) continue;
          const tPath = `${projDir}/${name}`;
          try {
            const st = await fs.stat(tPath);
            if (st && st.size > 0) {
              candidates.push({ id: name.replace(/\.jsonl$/, ""), path: tPath, mtimeMs: st.mtimeMs || 0 });
            }
          } catch {}
        }
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const cand of candidates.slice(0, 10)) {
          if (out.length >= 8) break;
          try {
            const raw = await fs.readFile(cand.path, "utf8");
            const title = extractFirstPromptFromTranscriptHead(raw.slice(0, 24000)) || cand.id.slice(0, 12);
            out.push({
              id: cand.id,
              title,
              mtimeMs: cand.mtimeMs,
              isCurrent: Boolean(this.sessionPath && this.sessionPath.includes(cand.id)),
            });
          } catch {}
        }
      }
    } catch (err) {
      this.logger?.error?.("load-sessions", err);
    } finally {
      this.recentSessions = out;
      this.loadingSessions = false;
      cx.notify();
    }
  }

  async loadPlanModels(agent, cx, { force = false } = {}) {
    const kind = detectAgentKind(agent);
    if (kind !== "agy") return;
    if (!force && this.planModels.length > 0 && Date.now() - this.planModelsFetchedAt < 60_000) {
      return;
    }
    this.loadingModels = true;
    cx.notify();
    try {
      const res = await exec("agy", ["models"], { timeout: 10000 });
      const parsed = parseAgyModelsOutput(res?.stdout || "");
      if (parsed.length > 0) {
        this.planModels = parsed;
        this.planModelsFetchedAt = Date.now();
      }
    } catch (err) {
      this.logger?.error?.("load-plan-models", err);
    } finally {
      this.loadingModels = false;
      cx.notify();
    }
  }

  async loadAccountQuota(agent, cx) {
    const kind = detectAgentKind(agent);
    if (kind !== "agy") return;
    this.loadingQuota = true;
    cx.notify();
    try {
      const res = await exec("agy", ["usage"], { timeout: 10000 });
      const parsed = parseAgyUsageOutput(res?.stdout || "");
      if (parsed.length > 0) {
        this.accountQuota = parsed;
      }
    } catch (err) {
      this.logger?.error?.("load-account-quota", err);
    } finally {
      this.loadingQuota = false;
      cx.notify();
    }
  }

  toggleQuickMenu(menuName, agent, cx) {
    if (menuName !== "model") return;
    if (this.activeQuickMenu === "model") {
      this.activeQuickMenu = null;
      cx.notify();
      return;
    }
    this.activeQuickMenu = "model";
    this.slashOpen = false;
    cx.notify();
    cx.spawn((sCx) => this.loadPlanModels(agent, sCx));
  }

  renderQuickActionPopover(agent, t, mono, cx) {
    const menu = this.activeQuickMenu;
    if (!menu) return null;
    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());
    const kind = detectAgentKind(agent);

    const headerRow = (title, terminalCmd, terminalLabel) =>
      h_flex()
        .h(32)
        .px(12)
        .gap(8)
        .items_center()
        .justify_between()
        .bg(p.surface)
        .border_b(1)
        .border_color(p.borderHairline)
        .child(div().font_family(fonts.mono).text_size(10.5).text_color(p.inkSecondary).child(title))
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(
              h_flex()
                .id(`quick-open-term-${menu}`)
                .h(22)
                .px(8)
                .gap(4)
                .items_center()
                .rounded_full()
                .bg(p.elevated)
                .border_1()
                .border_color(p.borderHairline)
                .cursor_pointer()
                .hover((s) => s.bg(p.hover).border_color(p.accent))
                .on_click((_e, clickCx) => this.runCommandInTerminal(terminalCmd, clickCx, { switchView: true }))
                .child(svg(ICON.terminal).size(10.5).text_color(p.accent))
                .child(div().font_family(fonts.mono).text_size(10).text_color(p.inkPrimary).child(terminalLabel))
            )
            .child(
              h_flex()
                .id(`quick-close-${menu}`)
                .w(20)
                .h(20)
                .items_center()
                .justify_center()
                .rounded_full()
                .cursor_pointer()
                .text_color(p.inkMuted)
                .hover((s) => s.bg(p.hover).text_color(p.inkPrimary))
                .on_click((_e, clickCx) => {
                  this.activeQuickMenu = null;
                  clickCx.notify();
                })
                .child(svg(ICON.close).size(10))
            )
        );

    if (menu === "model") {
      const presets =
        kind === "agy" && this.planModels.length > 0
          ? this.planModels
          : getModelPresetsForAgent(kind);
      const currentModel = String(this.parserState?.usage?.model || "").toLowerCase();
      return v_flex()
        .w_full()
        .rounded(12)
        .bg(p.elevated)
        .border_1()
        .border_color(p.borderStrong)
        .shadow_lg()
        .overflow_hidden()
        .child(
          headerRow(
            this.loadingModels
              ? "MODEL · LOADING PLAN MODELS…"
              : `MODELS (${presets.length})`,
            "/model",
            "Open /model",
          ),
        )
        .child(
          v_flex()
            .max_h(320)
            .overflow_y_scrollbar()
            .p(6)
            .gap(2)
            .children(
              presets.map((m) => {
                const isActive =
                  Boolean(currentModel) &&
                  (currentModel === m.id.toLowerCase() || currentModel.includes(m.id.toLowerCase()));
                return h_flex()
                  .id(`quick-model-${m.id}`)
                  .h(30)
                  .px(10)
                  .gap(8)
                  .flex_none()
                  .items_center()
                  .justify_between()
                  .rounded(8)
                  .cursor_pointer()
                  .bg(isActive ? p.accentSoft : p.elevated)
                  .hover((s) => s.bg(p.hover))
                  .on_click((_e, clickCx) =>
                    this.runCommandInTerminal(`/model ${m.id}`, clickCx, { switchView: false })
                  )
                  .child(
                    h_flex()
                      .gap(8)
                      .items_center()
                      .min_w(0)
                      .child(
                        div()
                          .font_family(fonts.sans)
                          .text_size(12)
                          .font_medium()
                          .text_color(isActive ? p.accent : p.inkPrimary)
                          .child(m.label)
                      )
                      .child(
                        div()
                          .font_family(fonts.mono)
                          .text_size(10)
                          .text_color(p.inkMuted)
                          .truncate()
                          .child(m.desc)
                      )
                  )
                  .when(isActive, (el) =>
                    el.child(div().font_family(fonts.mono).text_size(10).text_color(p.accent).child("Active"))
                  );
              })
            )
        );
    }

    if (menu === "usage") {
      const stats = summarizeSessionUsage(this.parserState, this.groupedItems);
      const usageCmd = kind === "claude" ? "/cost" : "/usage";
      const quotaRows = this.accountQuota || [];
      const metricCard = (label, value, accentVal = false) =>
        v_flex()
          .flex_1()
          .min_w(0)
          .px(10)
          .py(8)
          .gap(3)
          .rounded(8)
          .bg(p.surface)
          .border_1()
          .border_color(p.borderHairline)
          .child(div().font_family(fonts.mono).text_size(9.5).text_color(p.inkMuted).child(label))
          .child(
            div()
              .font_family(fonts.mono)
              .text_size(13)
              .font_semibold()
              .text_color(accentVal ? p.accent : p.inkPrimary)
              .truncate()
              .child(value)
          );

      return v_flex()
        .w_full()
        .rounded(12)
        .bg(p.elevated)
        .border_1()
        .border_color(p.borderStrong)
        .shadow_lg()
        .overflow_hidden()
        .child(headerRow(this.loadingQuota ? "USAGE · FETCHING QUOTA…" : "USAGE & PLAN QUOTA", usageCmd, `Run ${usageCmd}`))
        .child(
          v_flex()
            .p(10)
            .gap(8)
            .when(quotaRows.length > 0, (el) =>
              el.child(
                v_flex()
                  .w_full()
                  .gap(6)
                  .pb(6)
                  .border_b(1)
                  .border_color(p.borderHairline)
                  .children(
                    quotaRows.map((q) =>
                      v_flex()
                        .w_full()
                        .gap(4)
                        .px(10)
                        .py(7)
                        .rounded(8)
                        .bg(p.surface)
                        .border_1()
                        .border_color(p.borderHairline)
                        .child(
                          h_flex()
                            .w_full()
                            .justify_between()
                            .items_center()
                            .gap(8)
                            .child(
                              h_flex()
                                .gap(6)
                                .items_center()
                                .min_w(0)
                                .child(div().font_family(fonts.sans).text_size(11.5).font_medium().text_color(p.inkPrimary).child(q.group))
                                .child(div().font_family(fonts.mono).text_size(10).text_color(p.inkMuted).truncate().child(q.window))
                            )
                            .child(
                              h_flex()
                                .gap(8)
                                .items_center()
                                .flex_none()
                                .when(Boolean(q.resetAt), (r) =>
                                  r.child(div().font_family(fonts.mono).text_size(9.5).text_color(p.inkMuted).child(`Resets ${q.resetAt}`))
                                )
                                .child(
                                  div()
                                    .font_family(fonts.mono)
                                    .text_size(11)
                                    .font_semibold()
                                    .text_color(q.remainingPct <= 20 ? p.blocked : p.accent)
                                    .child(`${q.remainingPct}%`)
                                )
                            )
                        )
                        .child(
                          div()
                            .w_full()
                            .h(4)
                            .rounded_full()
                            .bg(p.elevated)
                            .overflow_hidden()
                            .child(
                              div()
                                .h_full()
                                .w(Math.max(4, Math.round((q.remainingPct / 100) * 660)))
                                .rounded_full()
                                .bg(q.remainingPct <= 20 ? p.blocked : p.accent)
                            )
                        )
                    )
                  )
              )
            )
            .child(
              h_flex()
                .w_full()
                .gap(8)
                .child(metricCard("TOTAL TOKENS", stats.totalTokens > 0 ? formatTokenCount(stats.totalTokens) : "—", true))
                .child(metricCard("INPUT", stats.inputTokens > 0 ? formatTokenCount(stats.inputTokens) : "—"))
                .child(metricCard("OUTPUT", stats.outputTokens > 0 ? formatTokenCount(stats.outputTokens) : "—"))
            )
            .child(
              h_flex()
                .w_full()
                .gap(8)
                .child(metricCard("MODEL", stats.model))
                .child(metricCard("TURNS", String(stats.userTurns)))
                .child(metricCard("TOOL CALLS", String(stats.toolCalls)))
            )
        );
    }

    if (menu === "resume") {
      const list = this.recentSessions || [];
      return v_flex()
        .w_full()
        .rounded(12)
        .bg(p.elevated)
        .border_1()
        .border_color(p.borderStrong)
        .shadow_lg()
        .overflow_hidden()
        .child(headerRow("RESUME SESSION", "/resume", "Open /resume"))
        .child(
          v_flex()
            .p(6)
            .gap(2)
            .when(this.loadingSessions, (el) =>
              el.child(div().px(10).py(10).font_family(fonts.mono).text_size(11).text_color(p.inkMuted).child("Loading recent sessions…"))
            )
            .when(!this.loadingSessions && list.length === 0, (el) =>
              el.child(
                div()
                  .px(10)
                  .py(10)
                  .font_family(fonts.sans)
                  .text_size(11.5)
                  .text_color(p.inkMuted)
                  .child("No local sessions found. Click Open /resume to browse in Terminal.")
              )
            )
            .when(!this.loadingSessions && list.length > 0, (el) =>
              el.children(
                list.map((s) =>
                  h_flex()
                    .id(`quick-resume-${s.id}`)
                    .h(32)
                    .px(10)
                    .gap(8)
                    .items_center()
                    .justify_between()
                    .rounded(8)
                    .cursor_pointer()
                    .bg(s.isCurrent ? p.accentSoft : p.elevated)
                    .hover((st) => st.bg(p.hover))
                    .on_click((_e, clickCx) =>
                      this.runCommandInTerminal(`/resume ${s.id}`, clickCx, { switchView: false })
                    )
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .truncate()
                        .font_family(fonts.sans)
                        .text_size(12)
                        .text_color(s.isCurrent ? p.accent : p.inkPrimary)
                        .child(s.title)
                    )
                    .child(
                      div()
                        .flex_none()
                        .font_family(fonts.mono)
                        .text_size(10)
                        .text_color(s.isCurrent ? p.accent : p.inkMuted)
                        .child(s.isCurrent ? "Current" : formatRelativeAge(s.mtimeMs))
                    )
                )
              )
            )
        );
    }

    return null;
  }

  renderComposer(agent, pane, t, mono, cx) {
    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());
    const rawVal = this.composer?.value?.() ?? "";
    const val = rawVal.trim();
    const attached = this.attachedFiles || [];
    const canSend = (val.length > 0 || attached.length > 0) && !this.sending;
    const isWorking = agent?.status === "working";
    const cwdLabel = basenameOf(pane?.cwd || this.activeSpaceFolder || "");
    const branchLabel = pane?.branch || "";
    const pad = this.columnPad();
    const { chatFont, chatFontSize } = this.getLayoutSettings();
    const bodyFont = chatFont || fonts.sans;
    const slashPopover = this.slashOpen ? this.renderSlashPopover(agent, t, mono, cx) : null;
    const quickPopover = this.activeQuickMenu ? this.renderQuickActionPopover(agent, t, mono, cx) : null;
    const usage = this.parserState?.usage;
    const modelShort = usage?.model ? String(usage.model) : "Model";
    const totalTok = (usage?.inputTokens || 0) + (usage?.outputTokens || 0);

    const quickPill = (id, menuName, label) => {
      const on = this.activeQuickMenu === menuName;
      return h_flex()
        .id(id)
        .h(24)
        .px(9)
        .gap(4)
        .items_center()
        .rounded_full()
        .border_1()
        .border_color(on ? p.accentBorder : p.borderHairline)
        .bg(on ? p.accentSoft : p.surface)
        .cursor_pointer()
        .hover((s) => s.bg(on ? p.accentSoft : p.hover).border_color(on ? p.accent : p.borderStrong))
        .on_click((_e, clickCx) => this.toggleQuickMenu(menuName, agent, clickCx))
        .child(
          div()
            .font_family(fonts.mono)
            .text_size(10.5)
            .text_color(on ? p.accent : p.inkSecondary)
            .truncate()
            .max_w(160)
            .child(label)
        );
    };

    return div()
      .w_full()
      .pl(pad)
      .pr(pad)
      .pt(6)
      .pb(16)
      .flex_none()
      .bg(p.canvas)
      .key_context(PASTE_CONTEXT)
      .on_action(PASTE_ACTION, (_e, actionCx) => {
        const clipText = actionCx.read_from_clipboard?.() ?? "";
        actionCx.spawn((spawnCx) => this.handleComposerPaste(spawnCx, clipText));
      })
      .font_family(bodyFont)
      .child(
        v_flex()
          .w_full()
          .gap(6)
          .when(Boolean(quickPopover), (el) => el.child(quickPopover))
          .when(Boolean(slashPopover), (el) => el.child(slashPopover))
          .child(
            h_flex()
              .px(8)
              .gap(8)
              .items_center()
              .justify_between()
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .min_w(0)
                  .when(Boolean(cwdLabel), (el) =>
                    el.child(div().text_size(10).font_family(fonts.mono).text_color(p.inkMuted).child(cwdLabel))
                  )
                  .when(Boolean(branchLabel), (el) =>
                    el.child(div().text_size(10).font_family(fonts.mono).text_color(p.accent).child(`⎇ ${branchLabel}`))
                  )
              )
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .flex_none()
                  .child(quickPill("agent-quick-model", "model", `${modelShort} ▾`))
              )
          )
          .child(
            v_flex()
              .w_full()
              .px(12)
              .py(8)
              .gap(6)
              .rounded(attached.length > 0 ? 18 : 26)
              .bg(p.elevated)
              .border_1()
              .border_color(p.borderStrong)
              .shadow_md()
              .on_drop((e, dropCx) => this.addAttachedFiles(e?.paths, dropCx))
              .when(attached.length > 0, (el) =>
                el.child(
                  h_flex()
                    .w_full()
                    .gap(6)
                    .flex_wrap()
                    .pb(6)
                    .border_b(1)
                    .border_color(p.borderHairline)
                    .children(
                      attached.map((filePath) =>
                        h_flex()
                          .id(`attach-chip-${filePath}`)
                          .h(24)
                          .px(8)
                          .gap(5)
                          .items_center()
                          .rounded_full()
                          .bg(p.surface)
                          .border_1()
                          .border_color(p.borderHairline)
                          .tooltip(filePath)
                          .child(svg(ICON.file).size(11).flex_none().text_color(p.accent))
                          .child(
                            div()
                              .max_w(180)
                              .truncate()
                              .font_family(fonts.mono)
                              .text_size(10.5)
                              .text_color(p.inkPrimary)
                              .child(basenameOf(filePath) || filePath),
                          )
                          .child(
                            h_flex()
                              .id(`attach-rm-${filePath}`)
                              .size(16)
                              .items_center()
                              .justify_center()
                              .rounded_full()
                              .cursor_pointer()
                              .text_color(p.inkMuted)
                              .hover((s) => s.bg(p.hover).text_color(p.inkPrimary))
                              .on_click((_e, rmCx) => this.removeAttachedFile(filePath, rmCx))
                              .child(svg(ICON.close).size(9)),
                          ),
                      ),
                    ),
                ),
              )
              .child(
                h_flex()
                  .w_full()
                  .gap(10)
                  .items_center()
                  .on_key_down((e, cx) => {
                    if (e.key === "escape" && this.slashOpen) {
                      this.slashOpen = false;
                      cx.notify();
                    }
                  })
                  .child(
                    h_flex()
                      .id("agent-chat-attach")
                      .w(30)
                      .h(30)
                      .flex_none()
                      .items_center()
                      .justify_center()
                      .rounded_full()
                      .cursor_pointer()
                      .text_color(p.inkSecondary)
                      .tooltip("Attach files (or drag & drop files / paste image)")
                      .hover((s) => s.bg(p.hover).text_color(p.accent))
                      .on_click((_e, pickCx) => pickCx.spawn((sCx) => this.pickFilesToAttach(sCx)))
                      .child(svg(ICON.plus).size(14)),
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .child(
                        Textarea.new(this.composer)
                          .w_full()
                          .min_w(0)
                          .font_family(bodyFont)
                          .text_size(chatFontSize)
                          .text_color(p.inkPrimary)
                      )
                  )
                  .child(
                    h_flex()
                      .id("agent-chat-send")
                      .w(34)
                      .h(34)
                      .flex_none()
                      .items_center()
                      .justify_center()
                      .rounded_full()
                      .bg(canSend ? p.accent : isWorking ? p.error : p.surface)
                      .border_1()
                      .border_color(canSend ? p.accent : isWorking ? p.error : p.borderHairline)
                      .cursor_pointer()
                      .tooltip(canSend ? "Send message (Enter)" : isWorking ? "Interrupt agent (Ctrl+C)" : "Type a message")
                      .on_click((_e, cx) => {
                        if (canSend) this.sendComposerMessage(cx);
                        else if (isWorking) this.interruptAgent(cx);
                      })
                      .child(
                        svg(canSend ? ICON.send : isWorking ? ICON.stop : ICON.send)
                          .size(14)
                          .text_color(canSend || isWorking ? p.accentForeground : p.inkMuted)
                      )
                  ),
              ),
          )
      );
  }

  render(cx) {
    // Zero per-frame allocations when #main-chat is hidden behind #main-terminal
    if (!isMainChatVisible()) {
      this.wasVisible = false;
      return div().size_full();
    }

    const becameVisible = !this.wasVisible;
    this.wasVisible = true;

    const t = theme();
    const { chatFont, chatFontSize } = this.getLayoutSettings();
    const mono = chatFont || settings()?.font_family || "monospace";

    try {
      const { activeTab, agent, pane, space } = this.resolveCurrentContext();
      const prevKey = this.activeAgentKey;
      this.scheduleAgentSwitch(agent, activeTab?.id || null, space?.folder || "", cx);
      if (becameVisible && agent && prevKey === this.activeAgentKey && !this.pendingSwitchTask) {
        this.pendingSwitchTask = cx.timer.after(0, (cx) => {
          this.pendingSwitchTask = null;
          this.refreshTranscript(cx, { forceLocate: !this.sessionPath });
        });
      }

      if (!agent) {
        const p = resolveEditorialPalette(t);
        const fonts = resolveEditorialFonts(settings?.());
        return v_flex()
          .size_full()
          .bg(p.canvas)
          .child(
            renderEditorialEmptyState({
              modName: "agent-chat",
              title: "No active agent in this tab",
              subtitle: "Start an AI agent or switch to the terminal view.",
              tick: this.petTick,
              state: "idle",
              palette: p,
              serifFont: fonts.serif,
              sansFont: fonts.sans,
              actionEl: h_flex()
                .id("agent-chat-empty-term")
                .h(30)
                .px(14)
                .items_center()
                .rounded_full()
                .border_1()
                .border_color(p.borderStrong)
                .bg(p.elevated)
                .cursor_pointer()
                .hover((s) => s.bg(p.hover).border_color(p.accent))
                .on_click((_e, cx) => this.switchToTerminal(cx))
                .child(div().font_family(fonts.mono).text_size(11).text_color(p.inkPrimary).child("Show Terminal")),
            })
          );
      }

      const hasEarlier = (this.groupedItems?.length || 0) > (this.visibleRows?.length || 0);
      const workingBannerEl = this.renderWorkingBanner(agent, t);
      const blockedCardEl = this.blockedCard ? this.renderBlockedCard(t, mono, cx) : null;

      return v_flex()
        .size_full()
        .min_w(0)
        .bg(t.background)
        .on_drop((e, dropCx) => this.addAttachedFiles(e?.paths, dropCx))
        .child(this.renderHeader(agent, t, mono, cx))
        .when(hasEarlier, (el) =>
          el.child(
            h_flex()
              .w_full()
              .py(6)
              .justify_center()
              .flex_none()
              .child(
                h_flex()
                  .id("agent-chat-load-earlier")
                  .h(24)
                  .px(10)
                  .items_center()
                  .rounded_full()
                  .border_1()
                  .border_color(t.border)
                  .bg(t.raised || t.background)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => {
                    this.visibleLimit += 200;
                    this.rebuildVisibleRows();
                    cx.notify();
                  })
                  .child(
                    div()
                      .text_size(11)
                      .text_color(t.muted)
                      .child(`Load earlier messages (${this.groupedItems.length - this.visibleRows.length} more)`)
                  )
              )
          )
        )
        .child(
          v_flex()
            .flex_1()
            .min_h(0)
            .w_full()
            .relative()
            .on_scroll_wheel((e, cx) => {
              if (e?.delta?.y > 0 && !this.userScrolledUp) {
                this.userScrolledUp = true;
                cx.notify();
              }
            })
            .on_size_change((size, cx) => {
              const nextW = Math.round(size?.width || 720);
              if (Math.abs(nextW - this.contentWidth) >= 24) {
                try { this.resizeTask?.cancel(); } catch {}
                this.resizeTask = cx.timer.after(16, (cx) => {
                  this.resizeTask = null;
                  this.contentWidth = nextW;
                  this.rebuildVisibleRows();
                  cx.notify();
                });
              }
            })
            .when(this.visibleRows.length === 0, (el) => {
              const p = resolveEditorialPalette(t);
              const fonts = resolveEditorialFonts(settings?.());
              return el.child(
                renderEditorialEmptyState({
                  modName: "agent-chat",
                  title: `${agentDisplayName(agent)} is ready`,
                  subtitle: "Ask a follow-up question below or switch to Terminal anytime.",
                  tick: this.petTick,
                  state: agent?.status === "working" ? "thinking" : "idle",
                  palette: p,
                  serifFont: fonts.serif,
                  sansFont: fonts.sans,
                })
              );
            })
            .when(this.visibleRows.length > 0, (el) =>
              el
                .child(
                  v_virtual_list(
                    "agent-chat-list",
                    this.visibleRows.length,
                    this.rowHeights,
                    (index) => this.visibleRows[index]?.id || `chat-row-${index}`,
                    (range) => {
                      if (range.end >= this.visibleRows.length && this.userScrolledUp) {
                        this.userScrolledUp = false;
                      }
                      const out = [];
                      for (let i = range.start; i < range.end; i += 1) {
                        out.push(this.renderRow(this.visibleRows[i], this.rowHeights[i] || 44, t, mono, cx));
                      }
                      return out;
                    },
                  )
                    .size_full()
                    .track_scroll(this.scrollHandle)
                    .on_item_click((key, cx) => this.handleRowClick(key, cx))
                    .on_item_secondary_click((key, e, cx) => this.handleRowSecondaryClick(key, e, cx))
                )
                .child(Scrollbar.vertical("agent-chat-list").absolute().inset_0())
            )
            .when(this.userScrolledUp && this.visibleRows.length > 0, (el) =>
              el.child(
                h_flex()
                  .id("agent-chat-scroll-bottom")
                  .absolute()
                  .bottom(12)
                  .right(24)
                  .h(30)
                  .px(10)
                  .gap(5)
                  .items_center()
                  .rounded_full()
                  .bg(t.raised || t.chrome || t.background)
                  .border_1()
                  .border_color(t.border)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => {
                    this.userScrolledUp = false;
                    try { this.scrollHandle.scroll_to_item(this.visibleRows.length - 1); } catch {}
                    cx.notify();
                  })
                  .child(svg(ICON.arrowDown).size(12).text_color(t.foreground))
                  .child(div().text_size(11).text_color(t.foreground).child("Latest"))
              )
            )
        )
        .when(Boolean(workingBannerEl), (el) => el.child(workingBannerEl))
        .when(Boolean(blockedCardEl), (el) => el.child(blockedCardEl))
        .child(this.renderComposer(agent, pane, t, mono, cx));
    } catch (err) {
      const ser = this.logger?.recordRenderError?.(err, { agent: this.activeAgentKey || null }, cx);
      const summary = ser ? `${ser.name}: ${ser.message}` : String(err?.message || err);
      return renderErrorFallbackCard({
        modName: "agent-chat",
        errorSummary: summary,
        t,
        onRetry: (retryCx) => retryCx.notify(),
      });
    }
  }
}
