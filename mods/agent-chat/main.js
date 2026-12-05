// Native GPUI Agent Chat View for Herdr Cognivisor (Claude Code & Antigravity CLI first-class, generic fallback).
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
  describeWorkingActivity,
  detectAgentKind,
  estimateChatRowHeight,
  filterSlashCommands,
  formatMessageWithAttachments,
  formatTokenCount,
  groupChatItems,
  normalizeAttachedPaths,
  parseChatMarkdownBlocks,
  parseClipboardFileUris,
  removeAttachedPath,
  resolveMainStackTarget,
  stripSubmitNewline,
  toggleTabChatMode,
} from "./chat-logic.js";
import {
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
const PASTE_ACTION = "cognivisor_chat_paste";
const PASTE_CONTEXT = "CognivisorChatComposer";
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
      rows: 2,
    });
    this.composer.set_auto_grow?.(1, 6);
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
    this.slashOpen = false;
    this.slashQuery = "";
    this.slashIndex = 0;
    this.sending = false;
    this.awaitingReplyUntil = 0;
    this.workingStartedAt = 0;
    this.workingPulse = 0;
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
  }

  close() {
    try { this.logger?.dispose?.(); } catch {}
    try { this.pollTask?.cancel(); } catch {}
    try { this.watchDebounceTask?.cancel(); } catch {}
    try { this.pendingSwitchTask?.cancel(); } catch {}
    try { this.resizeTask?.cancel(); } catch {}
    try { this.copiedResetTask?.cancel(); } catch {}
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

  rebuildVisibleRows() {
    const all = this.groupedItems || [];
    const sliceStart = Math.max(0, all.length - this.visibleLimit);
    this.visibleRows = sliceStart > 0 ? all.slice(sliceStart) : all;
    const widthBucket = Math.round(this.contentWidth / 40) * 40;
    const heights = new Array(this.visibleRows.length);
    for (let i = 0; i < this.visibleRows.length; i += 1) {
      const item = this.visibleRows[i];
      const expanded = this.isItemExpanded(item);
      let cached = this.heightCache.get(item);
      if (!cached || cached.w !== widthBucket || cached.exp !== expanded) {
        const h = estimateChatRowHeight(
          item,
          this.contentWidth,
          expanded ? new Set([item.id]) : null,
        );
        cached = { w: widthBucket, exp: expanded, h };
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
      const dir = `${appHome()}/cognivisor/attachments`;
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

    this.sending = true;
    this.workingStartedAt = Date.now();
    this.awaitingReplyUntil = this.workingStartedAt + 8000;
    this.slashOpen = false;
    this.attachedFiles = [];
    this.typed = ["", ""];
    this.composer.set_value("");
    this.userScrolledUp = false;
    this.pendingScrollToBottom = true;
    cx.notify();

    try {
      await hc(["send", "--json", agent.address, text]);
      await hc(["keys", agent.address, "Enter"]);
    } catch (err) {
      this.logger?.error?.("send-message", err);
    } finally {
      this.sending = false;
      cx.timer.after(200, (cx) => this.refreshTranscript(cx, { forceLocate: !this.sessionPath }));
      cx.timer.after(900, (cx) => this.refreshTranscript(cx, { forceLocate: !this.sessionPath }));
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

  renderHeader(agent, t, mono, cx) {
    const kind = detectAgentKind(agent);
    const name = agentDisplayName(agent);
    const status = agent?.status || "idle";
    const statusColor =
      status === "working"
        ? (t.accent || t.ansi4)
        : status === "blocked"
          ? (t.ansi3 || t.accent)
          : status === "done"
            ? (t.ansi2 || t.foreground)
            : t.muted;
    const statusLabel =
      status === "working"
        ? "Working"
        : status === "blocked"
          ? "Needs input"
          : status === "done"
            ? "Done"
            : "Idle";

    const usage = this.parserState?.usage;
    const modelLabel = usage?.model || "";
    const tokenTotal = (usage?.inputTokens || 0) + (usage?.outputTokens || 0);

    const { uiFont } = this.getLayoutSettings();

    return h_flex()
      .h(34)
      .px(12)
      .gap(8)
      .items_center()
      .justify_between()
      .flex_none()
      .bg(t.chrome || t.background)
      .border_b(1)
      .border_color(t.border)
      .when(Boolean(uiFont), (el) => el.font_family(uiFont))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .min_w(0)
          .child(svg(ICON.chat).size(13).flex_none().text_color(t.accent || t.foreground))
          .child(
            div()
              .text_size(12)
              .font_semibold()
              .text_color(t.foreground)
              .child(name)
          )
          .child(
            h_flex()
              .h(20)
              .px(7)
              .gap(5)
              .items_center()
              .rounded_full()
              .bg(t.raised || t.background)
              .border_1()
              .border_color(t.border)
              .child(
                status === "working" || this.sending || Date.now() < this.awaitingReplyUntil
                  ? svg(ICON.spinner).size(11).flex_none().text_color(t.accent || t.working || statusColor).spin(900)
                  : div().w(6).h(6).rounded_full().bg(statusColor),
              )
              .child(
                div()
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(
                    status === "working" || this.sending || Date.now() < this.awaitingReplyUntil
                      ? "Working"
                      : statusLabel,
                  ),
              )
          )
          .when(Boolean(modelLabel), (el) =>
            el.child(
              div()
                .text_size(10.5)
                .font_family(mono)
                .text_color(t.dim || t.muted)
                .truncate()
                .child(modelLabel)
            )
          )
          .when(tokenTotal > 0, (el) =>
            el.child(
              div()
                .text_size(10.5)
                .font_family(mono)
                .text_color(t.dim || t.muted)
                .child(`${formatTokenCount(tokenTotal)} tok`)
            )
          )
          .when(kind === "other" && !this.sessionPath, (el) =>
            el.child(
              div()
                .text_size(10.5)
                .text_color(t.dim || t.muted)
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
              .h(22)
              .px(8)
              .items_center()
              .rounded(4)
              .border_1()
              .border_color(t.border)
              .bg(t.raised || t.background)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                this.allToolsExpanded = !this.allToolsExpanded;
                this.rebuildVisibleRows();
                cx.notify();
              })
              .child(
                div()
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(this.allToolsExpanded ? "Collapse tools" : "Expand tools")
              )
          )
          .child(
            h_flex()
              .id("agent-chat-open-terminal")
              .h(22)
              .px(8)
              .gap(5)
              .items_center()
              .rounded(4)
              .border_1()
              .border_color(t.border)
              .bg(t.raised || t.background)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip("Switch to raw terminal view")
              .on_click((_e, cx) => this.switchToTerminal(cx))
              .child(svg(ICON.terminal).size(11).text_color(t.muted))
              .child(div().text_size(10.5).font_medium().text_color(t.foreground).child("Terminal"))
          )
      );
  }

  columnPad() {
    return Math.max(20, Math.floor((Math.max(320, this.contentWidth || 720) - 760) / 2));
  }

  getLayoutSettings() {
    let opts = {};
    try {
      const rawOpts = typeof layoutOptions === "function" ? layoutOptions() : null;
      if (rawOpts && typeof rawOpts === "object") opts = rawOpts;
    } catch {}
    const custom = safeSharedObj("cognivisor.layoutSettings");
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

  renderItemBody(item, t, mono, cx, chatFontSize = 13) {
    if (item.kind === "user") {
      const { chatFont } = this.getLayoutSettings();
      return h_flex()
        .w_full()
        .child(div().flex_1())
        .child(
          div()
            .max_w(580)
            .px(13)
            .py(9)
            .rounded(12)
            .bg(t.raised || t.chrome || t.background)
            .border_1()
            .border_color(t.border)
            .when(Boolean(chatFont), (el) => el.font_family(chatFont))
            .text_size(chatFontSize)
            .text_color(t.foreground)
            .child(item.text)
        );
    }

    if (item.kind === "assistant") {
      const copied = this.copiedId === item.id;
      const { chatFont } = this.getLayoutSettings();
      const blocks = parseChatMarkdownBlocks(item.markdown || "");
      return v_flex()
        .w_full()
        .min_w(0)
        .gap(6)
        .when(Boolean(chatFont), (el) => el.font_family(chatFont))
        .children(blocks.map((b) => this.renderMarkdownBlock(b, t, mono, chatFont, chatFontSize)))
        .when(copied, (el) =>
          el.child(
            h_flex()
              .w_full()
              .child(div().flex_1())
              .child(div().text_size(10).text_color(t.accent || t.muted).child("Copied to clipboard"))
          )
        );
    }

    if (item.kind === "thinking") {
      const expanded = this.isItemExpanded(item);
      return v_flex()
        .w_full()
        .gap(4)
        .child(
          h_flex()
            .h(24)
            .px(8)
            .gap(5)
            .items_center()
            .rounded(6)
            .cursor_pointer()
            .child(svg(expanded ? ICON.chevDown : ICON.chevRight).size(11).text_color(t.dim || t.muted))
            .child(div().text_size(11).text_color(t.dim || t.muted).child("Thinking"))
        )
        .when(expanded, (el) =>
          el.child(
            div()
              .px(10)
              .py(7)
              .rounded(6)
              .bg(t.chrome || t.raised || t.background)
              .border_1()
              .border_color(t.border)
              .text_size(11.5)
              .text_color(t.muted)
              .child(item.text)
          )
        );
    }

    if (item.kind === "tool_group") {
      const expanded = this.isItemExpanded(item);
      const calls = item.calls || [];
      const anyRunning = calls.some((c) => c.status === "running");
      const anyError = calls.some((c) => c.status === "error");

      return v_flex()
        .w_full()
        .gap(6)
        .child(
          h_flex()
            .h(28)
            .px(10)
            .gap(6)
            .items_center()
            .rounded_full()
            .bg(t.raised || t.chrome || t.background)
            .border_1()
            .border_color(anyRunning ? (t.accent || t.border) : anyError ? (t.ansi1 || t.border) : t.border)
            .cursor_pointer()
            .child(
              svg(toolCategoryIcon(calls[0]?.category))
                .size(12)
                .flex_none()
                .text_color(anyRunning ? (t.accent || t.foreground) : anyError ? (t.ansi1 || t.foreground) : t.muted)
            )
            .child(
              div()
                .text_size(11.5)
                .text_color(t.foreground)
                .truncate()
                .child(anyRunning ? `Running · ${item.summary}` : item.summary)
            )
            .child(svg(expanded ? ICON.chevDown : ICON.chevRight).size(11).flex_none().text_color(t.muted))
        )
        .when(expanded, (el) =>
          el.child(
            v_flex()
              .w_full()
              .gap(6)
              .pl(12)
              .children(calls.map((c) => this.renderToolDetail(c, t, mono)))
          )
        );
    }

    if (item.kind === "question") {
      const q = item.question;
      return v_flex()
        .w_full()
        .p(10)
        .gap(6)
        .rounded(8)
        .bg(t.raised || t.chrome || t.background)
        .border_1()
        .border_color(t.border)
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(q?.prompt || "Question"))
        .children(
          (q?.options || []).map((opt) =>
            div()
              .text_size(11.5)
              .text_color(opt.recommended ? (t.accent || t.foreground) : t.muted)
              .child(`${opt.index}. ${opt.label}`)
          )
        );
    }

    return div()
      .w_full()
      .py(2)
      .text_size(11)
      .text_color(t.dim || t.muted)
      .child(item.text || "");
  }

  renderMarkdownBlock(block, t, mono, chatFont, fontSize) {
    const applyFont = (el) => (chatFont ? el.font_family(chatFont) : el);

    if (block.kind === "heading") {
      const sz = block.level === 1 ? fontSize + 4 : block.level === 2 ? fontSize + 2.5 : fontSize + 1;
      return applyFont(
        div()
          .w_full()
          .pt(4)
          .text_size(sz)
          .font_semibold()
          .text_color(t.foreground)
          .child(cleanInlineMarkdown(block.text)),
      );
    }

    if (block.kind === "code") {
      const codeFont = chatFont || mono;
      return v_flex()
        .w_full()
        .rounded(8)
        .bg(t.raised || t.chrome || t.background)
        .border_1()
        .border_color(t.border)
        .overflow_hidden()
        .when(Boolean(block.lang), (el) =>
          el.child(
            div()
              .px(10)
              .py(3)
              .bg(t.chrome || t.background)
              .border_b(1)
              .border_color(t.border)
              .font_family(codeFont)
              .text_size(Math.max(10, fontSize - 2))
              .text_color(t.dim || t.muted)
              .child(block.lang),
          ),
        )
        .child(
          div()
            .px(10)
            .py(8)
            .font_family(codeFont)
            .text_size(Math.max(11, fontSize - 1))
            .text_color(t.foreground)
            .child(block.code || ""),
        );
    }

    if (block.kind === "quote") {
      return applyFont(
        div()
          .w_full()
          .pl(10)
          .py(2)
          .border_l(2)
          .border_color(t.accent || t.border)
          .text_size(fontSize)
          .text_color(t.muted)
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

    const pad = this.columnPad();
    const { chatFont, chatFontSize } = this.getLayoutSettings();
    const accent = t.accent || t.working || t.foreground;
    const dimDot = t.border || t.dim || t.muted;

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
          .px(12)
          .gap(9)
          .items_center()
          .rounded(10)
          .bg(t.raised || t.chrome || t.background)
          .border_1()
          .border_color(t.border)
          .when(Boolean(chatFont), (el) => el.font_family(chatFont))
          .child(svg(ICON.spinner).size(14).flex_none().text_color(accent).spin(900))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(Math.max(11.5, chatFontSize - 1))
              .text_color(t.foreground)
              .child(activity.label),
          )
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .flex_none()
              .child(div().w(5).h(5).rounded_full().bg(this.workingPulse === 0 ? accent : dimDot))
              .child(div().w(5).h(5).rounded_full().bg(this.workingPulse === 1 ? accent : dimDot))
              .child(div().w(5).h(5).rounded_full().bg(this.workingPulse === 2 ? accent : dimDot)),
          )
          .when(activity.elapsedSec > 0, (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(10.5)
                .text_color(t.dim || t.muted)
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

  renderComposer(agent, pane, t, mono, cx) {
    const val = (this.composer?.value?.() ?? "").trim();
    const attached = this.attachedFiles || [];
    const canSend = (val.length > 0 || attached.length > 0) && !this.sending;
    const isWorking = agent?.status === "working";
    const cwdLabel = basenameOf(pane?.cwd || this.activeSpaceFolder || "");
    const branchLabel = pane?.branch || "";
    const pad = this.columnPad();
    const { chatFont } = this.getLayoutSettings();
    const slashPopover = this.slashOpen ? this.renderSlashPopover(agent, t, mono, cx) : null;

    return div()
      .w_full()
      .pl(pad)
      .pr(pad)
      .py(10)
      .flex_none()
      .border_t(1)
      .border_color(t.border)
      .bg(t.background)
      .key_context(PASTE_CONTEXT)
      .on_action(PASTE_ACTION, (_e, actionCx) => {
        const clipText = actionCx.read_from_clipboard?.() ?? "";
        actionCx.spawn((spawnCx) => this.handleComposerPaste(spawnCx, clipText));
      })
      .when(Boolean(chatFont), (el) => el.font_family(chatFont))
      .child(
        v_flex()
          .w_full()
          .gap(6)
          .when(Boolean(slashPopover), (el) => el.child(slashPopover))
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .when(Boolean(cwdLabel), (el) =>
                el.child(div().text_size(10.5).font_family(mono).text_color(t.dim || t.muted).child(cwdLabel))
              )
              .when(Boolean(branchLabel), (el) =>
                el.child(div().text_size(10.5).font_family(mono).text_color(t.muted).child(`⎇ ${branchLabel}`))
              )
          )
          .child(
            v_flex()
              .w_full()
              .p(8)
              .gap(6)
              .rounded(12)
              .bg(t.raised || t.chrome || t.background)
              .border_1()
              .border_color(t.border)
              .on_drop((e, dropCx) => this.addAttachedFiles(e?.paths, dropCx))
              .when(attached.length > 0, (el) =>
                el.child(
                  h_flex()
                    .w_full()
                    .gap(6)
                    .flex_wrap()
                    .pb(4)
                    .border_b(1)
                    .border_color(t.border)
                    .children(
                      attached.map((filePath) =>
                        h_flex()
                          .id(`attach-chip-${filePath}`)
                          .h(24)
                          .px(8)
                          .gap(5)
                          .items_center()
                          .rounded(6)
                          .bg(t.chrome || t.background)
                          .border_1()
                          .border_color(t.border)
                          .tooltip(filePath)
                          .child(svg(ICON.file).size(11).flex_none().text_color(t.accent || t.muted))
                          .child(
                            div()
                              .max_w(180)
                              .truncate()
                              .text_size(11)
                              .text_color(t.foreground)
                              .child(basenameOf(filePath) || filePath),
                          )
                          .child(
                            h_flex()
                              .id(`attach-rm-${filePath}`)
                              .size(16)
                              .items_center()
                              .justify_center()
                              .rounded(3)
                              .cursor_pointer()
                              .text_color(t.muted)
                              .hover((s) => s.bg(t.hover).text_color(t.foreground))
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
                  .gap(8)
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
                      .w(26)
                      .h(26)
                      .flex_none()
                      .items_center()
                      .justify_center()
                      .rounded(6)
                      .cursor_pointer()
                      .text_color(t.muted)
                      .tooltip("Attach files (or drag & drop files / paste image)")
                      .hover((s) => s.bg(t.hover).text_color(t.foreground))
                      .on_click((_e, pickCx) => pickCx.spawn((sCx) => this.pickFilesToAttach(sCx)))
                      .child(svg(ICON.plus).size(13)),
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .child(
                        Textarea.new(this.composer)
                          .w_full()
                          .min_w(0)
                          .h(52)
                          .when(Boolean(chatFont), (el) => el.font_family(chatFont))
                          .text_size(this.getLayoutSettings().chatFontSize)
                          .text_color(t.foreground)
                      )
                  )
                  .child(
                    h_flex()
                      .id("agent-chat-send")
                      .w(28)
                      .h(28)
                      .flex_none()
                      .items_center()
                      .justify_center()
                      .rounded_full()
                      .bg(canSend ? (t.accent || t.foreground) : isWorking ? (t.ansi1 || t.hover) : t.hover)
                      .cursor_pointer()
                      .tooltip(canSend ? "Send message (Enter)" : isWorking ? "Interrupt agent (Ctrl+C)" : "Type a message")
                      .on_click((_e, cx) => {
                        if (canSend) this.sendComposerMessage(cx);
                        else if (isWorking) this.interruptAgent(cx);
                      })
                      .child(
                        svg(canSend ? ICON.send : isWorking ? ICON.stop : ICON.send)
                          .size(13)
                          .text_color(canSend || isWorking ? t.background : t.dim || t.muted)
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
        return v_flex()
          .size_full()
          .items_center()
          .justify_center()
          .gap(8)
          .bg(t.background)
          .child(div().text_size(13).text_color(t.muted).child("No active AI agent in this tab."))
          .child(
            h_flex()
              .id("agent-chat-empty-term")
              .h(28)
              .px(12)
              .items_center()
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .bg(t.raised || t.background)
              .cursor_pointer()
              .on_click((_e, cx) => this.switchToTerminal(cx))
              .child(div().text_size(11.5).text_color(t.foreground).child("Show Terminal"))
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
            .when(this.visibleRows.length === 0, (el) =>
              el.child(
                v_flex()
                  .flex_1()
                  .size_full()
                  .items_center()
                  .justify_center()
                  .gap(6)
                  .child(div().text_size(13).text_color(t.muted).child(`${agentDisplayName(agent)} is ready`))
                  .child(div().text_size(11.5).text_color(t.dim || t.muted).child("Send a message below or switch to Terminal anytime."))
              )
            )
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
