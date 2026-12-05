---
id: submodule-mod-agent-chat
type: submodule-design
status: active
title: Agent Chat View Mod (mods/agent-chat)
parent: module-mods
covers: [agent-chat-view, auto-chat-switch, claude-code-transcript, antigravity-transcript, blocked-approval-cards, slash-commands]
tags: [mod, agent-chat, gpui-kit, claude-code, antigravity]
---

## Responsibility

`mods/agent-chat` transforms single-pane AI coding agent tabs inside `#main-stack` (`[[module-layouts]]`) into a clean, readable, chat-style conversation interface—with first-class structured JSONL transcript support for **Claude Code** and **Antigravity CLI (`agy`)**, interactive Approval & Question Cards when an agent is `blocked`, `/` slash-command autocomplete, and clickable tool-chip links into `#files` (`[[submodule-mod-files-search]]`) and `#changes` (`[[submodule-mod-changes-review]]`).

## Exported Surface

- **GPUI View (`main.js`):** Default export `AgentChat extends View` mounted inside `#main-chat` (`layouts/cognivisor.json`).
- **Pure Logic Modules (zero GPUI/Herdr imports, tested via `tests/agent-chat-logic.test.mjs`):**
  - `chat-logic.js`: `resolveMainStackTarget`, `toggleTabChatMode`, `detectAgentKind`, `groupChatItems`, `estimateChatRowHeight`, `filterSlashCommands`, `extractToolFilePath`, `formatTokenCount`.
  - `session-locator.js`: `encodeClaudeProjectDir`, `parseClaudePidSession`, `extractAgyConversationIdFromPath`, `resolveClaudeSessionFile`, `resolveAgySessionFile`.
  - `transcript-parser.js`: `createParserState`, `feedTranscriptChunk`, `extractAgyUserRequest`, `parseFallbackTerminalText`.
  - `card-parser.js`: `parseBlockedCard`.

## Shared State Keys

- **Reads & Writes:** `cognivisor.chatView` (`Record<tabId, { mode: "auto" | "chat" | "terminal", updatedAt: number }>`).
- **Emits:** `files-search.select` (clicking a read/file tool chip) and `changes-review.focus` (clicking an edit tool chip).

## Invariants & Forbidden Reaches

- MUST short-circuit `render()` with zero per-frame allocations and pause polling/watching whenever `#main-chat` is not the active child of `#main-stack`.
- MUST NEVER send approval or question keystrokes (`hc keys`) automatically on timers or render frames; keystrokes dispatch ONLY on explicit user action.
- MUST NOT run Git commands or depend on compiled native sidecars or `localStorage`.
- MUST reuse canonical `shared/` modules (`markdown-view.js`, `markdown-view-logic.js`, `markdown-syntax.js`, `code-syntax.js`, `code-wrap.js`, `dropdown.js`, `dropdown-logic.js`, `diagnostics.js`, `diagnostics-logic.js`) via `scripts/sync-shared.mjs`.
