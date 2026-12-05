# Design: Agent Chat View Mod (`mods/agent-chat`)

## Architecture Overview

`mods/agent-chat` provides a native GPUI chat view hosted inside `#main-stack` alongside `#main-terminal` (`[[module-layouts]]`). All session discovery, incremental JSONL parsing, tool-call grouping, card parsing, and layout math live in zero-UI pure JS modules so `node --test` verifies them deterministically without mocking GPUI widgets.

```text
layouts/cognivisor.json
└── #work-body (row)
    ├── #main-stack (stack, active: "main-terminal" | "main-chat")
    │   ├── #main-terminal (block -> { tab: "active", pane: ... })
    │   └── #main-chat     (block -> { mod: "agent-chat" })
    └── #panel (collapsible right stack: files | changes | pr | git)
```

---

## 1. Auto-Switch & Override State Machine

Auto-switching is evaluated deterministically by pure helper `resolveMainStackTarget({ activeTab, panes, agents, chatViewOverrides })` (shared logic in `mods/cognivisor-tabs/tab-logic.js` and/or `mods/agent-chat/chat-logic.js`):

1. If `!activeTab` → `"main-terminal"`.
2. If `classifyViewerTab(activeTab, panes)` is non-null (`files-search`, `changes-review`, `pr-review`, `git-history`) → `"main-terminal"`.
3. If `(activeTab.panes ?? 1) > 1` (split terminal tab) → `"main-terminal"`.
4. Let `tabAgents = agents.filter(a => a.tab === activeTab.id && !isRunner(a))`. If `tabAgents.length === 0` → `"main-terminal"`.
5. Check `override = chatViewOverrides?.[activeTab.id]?.mode ?? "auto"`:
   - If `override === "terminal"` → `"main-terminal"`.
   - If `override === "chat"` or `override === "auto"` → `"main-chat"`.

**Reconciliation & Pure Render Invariant:**
- Never call `run("layout.select", ...)` or `setShared(...)` synchronously inside `render()`.
- Detect target changes during `render()` against `this.lastStackTarget` and schedule `cx.timer.after(0, () => run("layout.select", { stack: "main-stack", child: nextTarget }))`.
- Toggle button in `#tabs` (and `ctrl-\`` shortcut) flips `cognivisor.chatView[tabId].mode` between `"terminal"` and `"chat"` (defaulting `"auto"` → `"terminal"` on first click so the user immediately sees the raw terminal).

---

## 2. Agent Session Locator (`mods/agent-chat/session-locator.js`)

Resolves the active `AgentInfo` (`address`, `app`, `pane`, `tab`, `cwd`) to its structured transcript file on disk, caching resolved bindings by `{ address, pid, sessionId }` and re-validating on `/new`, `/resume`, or PID changes:

### A. Claude Code (`app === "claude-code"` or executable `claude`)
1. Inspect `hc(["get", address, "--json"])` for foreground/child PIDs and `cwd`.
2. Primary lookup: scan `~/.claude/sessions/<pid>.json` for matching PIDs to extract `sessionId` and `cwd`.
3. Locate transcript JSONL at `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl` (where `<encoded-cwd>` normalizes path separators to `-` per Claude Code's project-dir convention).
4. Fallback (if PID file absent): find the most recently modified `.jsonl` in `~/.claude/projects/<encoded-cwd>/` whose mtime is recent and not claimed by another open tab.

### B. Antigravity CLI (`app === "agy"` / `"antigravity"` or executable `agy`)
1. Inspect `hc(["get", address, "--json"])` for foreground/child PIDs and `cwd`.
2. Primary lookup: resolve open presence lock `~/.gemini/antigravity-cli/presence/<conversationId>.lock` for the process (on Linux, fast pure-JS `/proc/<pid>/fd` readlink scan via `fs/promises`—no external subprocess; on macOS, bounded `lsof` fallback).
3. Locate transcript at `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl` (falling back to `transcript.jsonl`).
4. Note: `/new` and `/resume` in `agy` swap the presence lock inside the same process, so re-check the lock path when the file goes idle or on explicit refresh.

### C. Generic Fallback (Other Agents)
- If an agent is detected by `agents()` (`codex`, `opencode`, `gemini`, `pi`, etc.) without a matched JSONL transcript, fall back to a read-only ANSI-stripped snapshot from `hc(["read", "--lines", "200", address])` with a banner offering one-click switch to Terminal.

---

## 3. Incremental Transcript Parsers (`mods/agent-chat/transcript-parser.js`)

All parsers emit a **unified normalized conversation model** (`ChatItem[]`):

```ts
type ChatItem =
  | { id: string; kind: "user"; text: string; ts: number; attachments?: string[] }
  | { id: string; kind: "assistant"; markdown: string; ts: number; model?: string }
  | { id: string; kind: "thinking"; text: string; ts: number }
  | { id: string; kind: "tool_group"; calls: ToolCallItem[]; ts: number }
  | { id: string; kind: "question"; question: QuestionModel; ts: number }
  | { id: string; kind: "status"; text: string; ts: number };

type ToolCallItem = {
  id: string;
  toolName: string;          // e.g. "Read", "Edit", "Bash", "Search", "Tool"
  category: "file" | "edit" | "terminal" | "search" | "other";
  summary: string;           // e.g. "src/main.js" or "npm test"
  filePath?: string;         // normalized path for clickable Files/Review jump
  inputPreview: string;      // bounded preview (capped at 4000 chars)
  outputPreview?: string;    // bounded preview (capped at 4000 chars)
  status: "running" | "done" | "error" | "denied";
};
```

### Parser Rules
- **Incremental byte-offset tailing:** Track `{ path, byteOffset, partialLine, parserState }`. On `watchFolder` change (debounced `120ms`) or active-working poll (`750ms` while `agent.status === "working"`), read only newly appended bytes via `fs/promises` (`open` + `read` from `byteOffset`). If file shrinks/rotates (`stat.size < byteOffset`), reset to `0` and re-parse cleanly.
- **Claude Code JSONL adapter:**
  - `type === "user"`: extract string or `text` blocks → `user` item; extract `tool_result` blocks → close matching `tool_use.id` in open tool calls.
  - `type === "assistant"`: extract `thinking` blocks → collapsible `thinking` item; `text` blocks → `assistant` Markdown item; `tool_use` blocks → open `ToolCallItem` (recording `file_path`/`path` for `Read`/`Edit`/`Write`/`MultiEdit`).
  - Extract `model` and token usage (`input_tokens`, `output_tokens`, `cache_read_input_tokens`) for the composer status strip.
- **Antigravity CLI (`agy`) JSONL adapter:**
  - `type === "USER_INPUT"`: extract prompt body inside `<USER_REQUEST>...</USER_REQUEST>` → `user` item; close any unfulfilled prior calls as `"denied"`.
  - `type === "PLANNER_RESPONSE"`: extract `thinking` (if present), `content` → `assistant` Markdown item, and `tool_calls[]` (`{ name, args }`) indexed by `step_index` slots (`step + 1 + i`, skipping injected `SYSTEM_MESSAGE`/`CHECKPOINT` steps). Map `ask_question` calls to `question` items.
  - `type === "GENERIC"`: pair tool result to its open call slot by `step_index` (supporting out-of-order lines via an `earlyResults` map).
- **Consecutive Tool-Call Grouping (`chat-logic.js`):**
  - Adjacent tool calls between text turns fold into a single `tool_group` row rendered as compact chips (e.g., `Read 3 files ▾`, `Ran 2 commands ▾`, `Edited 1 file ▾`).
  - Clicking a chip toggles expansion in `expandedTools` (`Set<string>`) to inspect input/output; clicking a `filePath` badge dispatches `files-search.select` or `changes-review.focus` (for `edit` calls) so the developer jumps straight to the file or diff in Cognivisor's right panel.

---

## 4. Interactive Approval & Question Cards (`mods/agent-chat/card-parser.js`)

When `agent.status === "blocked"` (or an open `ask_question` exists in the transcript):
1. Read the live active viewport via `terminalRows(address, 0, 128)` (fast synchronous read) or `hc(["read", "--lines", "0", address])` fallback, stripping ANSI escapes.
2. Parse known prompt patterns for **Claude Code** and **Antigravity CLI**:
   - **Approval Card:** tool/command title, scrollable command/action preview (monospaced, capped height), and action buttons:
     - `1 Allow once` (accent) → sends `"1"` + `Enter` (or `"y"` + `Enter` per matched prompt) via `hc(["keys", address, ...])`.
     - `2 Allow session` (when offered by prompt) → sends corresponding option key.
     - `3 Deny` → sends deny key / `Escape`.
   - **Question Card:** question title, numbered selectable options (`1`–`9`), optional `"Other / custom answer"` text input, and **Send answer** button dispatching the exact key sequence via `hc(["keys", ...])` / `hc(["send", ...])`.
3. **Safety Invariant:** Keystrokes are ONLY sent on explicit user button click or keyboard confirmation—never automatically on timers or render frames.

---

## 5. GPUI-Kit View Hierarchy (`mods/agent-chat/main.js`)

```text
v_flex().size_full().bg(t.background)           // Short-circuits completely when #main-chat is inactive!
├── ChatHeaderBar (h: 34px, border_b: 1px)
│   ├── Left: Agent badge (Claude Code / Antigravity) + status dot/spinner + session title
│   └── Right: Model/context pill + "Expand/Collapse tools" + "Terminal (Ctrl+`)" button
├── ChatViewport (flex_1, relative)
│   ├── v_virtual_list(scrollHandle, rowCount, rowHeights, renderRow)
│   │   ├── UserBubbleRow       (right-aligned rounded card, max 78% of 780px reading column)
│   │   ├── AssistantMarkdownRow (centered <= 780px, shared/markdown-view.js + copyable code blocks)
│   │   ├── ThinkingRow         (compact collapsible "Thought for ..." pill)
│   │   └── ToolGroupRow        (wrap row of 28px rounded chips + expandable detail drawer + Open File/Diff link)
│   ├── Scrollbar (vertical, bound to scrollHandle)
│   └── Floating "↓ Latest" button (shown only when scrolled up from bottom)
├── BlockedCardSlot (.when(activeCard != null))
│   └── ApprovalCard or QuestionCard (max 780px, raised bg, accent dot, action buttons)
└── ComposerDock (max 780px centered, border_t: 1px)
    ├── SlashCommandPopover (.when(slashMenuOpen), shared/dropdown.js)
    ├── StatusChipRow (agent, model, cwd/branch, status)
    └── InputBox (rounded raised container)
        ├── Textarea(composerState) (Enter sends, Shift+Enter newline, `/` opens slash menu)
        └── SendButton (accent when non-empty; Stop/Interrupt `Ctrl+C` button when working & empty)
```

---

## 6. Shared State Bus Contracts

| Bus Key | Producer | Consumer | Payload Format |
|---|---|---|---|
| `cognivisor.chatView` | `cognivisor-tabs`, `agent-chat` | `cognivisor-tabs`, `agent-chat` | `Record<tabId, { mode: "auto" \| "chat" \| "terminal", updatedAt: number }>` |
| `files-search.select` *(existing)* | `agent-chat` (on file-chip click) | `files-search` | `{ root: string, path: string, line: number \| null, ts: number }` |
| `changes-review.focus` *(existing)* | `agent-chat` (on edit-chip click) | `changes-review` | `{ path: string, line?: number }` |

---

## 7. Performance, Concurrency & Safety Safeguards

- **Zero Idle Allocations:** `agent-chat` inspects `layout()` (whether `#main-chat` is the active child of `#main-stack`) and short-circuits `render()` with an empty `div()` and pauses polling/watching whenever `#main-chat` is hidden.
- **Virtualized Variable-Height List:** Precomputes and caches estimated row heights (`WeakMap` keyed by immutable `ChatItem` + `contentWidth` bucket) outside `v_virtual_list` render callbacks; coalesces resize reflows with `cx.timer.after(16, ...)`.
- **Single-Pass Bounded Parsing:** Caps individual tool input/output previews (`4000` chars) and initial window load (last `200` items with `"Load earlier messages"` button) so multi-megabyte JSONL transcripts stay instant at 60fps.
- **Watcher Debouncing:** Coalesces `watchFolder` events on the active transcript directory with a `120ms` debounce timer and drops stale async reads via monotonic `requestSeq`.
- **Zero Lock Contention & Zero `localStorage`:** No Git commands are run by `agent-chat` (branch/cwd come from `panes()` / `hc get`), and all persistence flows through `shared()` / `setShared()`.
- **Pure Render Invariant:** Zero synchronous `cx.notify()`, `setShared()`, `set_value()`, or `run("layout.select", ...)` inside `render()`.
