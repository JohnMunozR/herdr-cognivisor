# Proposal: Agent Chat View Mod (`mods/agent-chat`)

## Summary

Add a dedicated, native GPUI **Agent Chat View** (`mods/agent-chat`) to Herdr Cognivisor that automatically transforms single-pane AI agent tabs into a clean, readable, chat-style conversation interface—inspired by `flockbook/herdr-app`—while preserving instant one-click / keyboard-shortcut switching back to the raw underlying terminal and full compatibility with Cognivisor's multi-service workflow (`files-search`, `changes-review`, `pr-review`, `git-history`).

Phase 1 + Phase 2 are scoped together as a complete specification:
- **Automatic Chat ↔ Terminal switching** inside `#main` via a layout stack (`#main-stack`), defaulting to Chat whenever a supported single-pane AI agent is active in the current tab, with an explicit per-tab toggle button in `#tabs` and keyboard shortcut to swap in-place to the raw terminal.
- **First-class structured transcript readers (pure JS, zero Rust sidecar)** for **Claude Code** (`~/.claude/sessions/<pid>.json` → `~/.claude/projects/.../*.jsonl`) and **Antigravity CLI (`agy`)** (`~/.gemini/antigravity-cli/presence/<id>.lock` → `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`), with graceful fallback for other detected agents.
- **Readable virtualized conversation UI**: right-aligned user bubbles, full-width Markdown assistant replies with syntax-highlighted copyable code blocks, collapsible grouped tool-call chips (with clickable links into `#files` and `#changes`), live working spinner, scroll-to-bottom button, and a multi-line reply composer (`hc send` / `hc keys`).
- **Interactive Approval & Question Cards** rendered above the composer when `agent.status === "blocked"`, plus a `/` slash-command autocomplete dropdown.

## Motivation

Interacting with AI coding agents (especially Claude Code and Antigravity CLI) inside a raw terminal produces high visual noise: ANSI redraws, wrapped diff dumps, verbose tool payloads, hard-to-scan Markdown/tables, and cramped input lines. Developers spend unnecessary cognitive effort finding what the agent actually said, what files it touched, or what permission it is waiting on.

A native chat surface inside Herdr Cognivisor eliminates terminal noise while keeping the real terminal one toggle away and unlocking Cognivisor-specific synergies—such as clicking a `Read` or `Edit` tool chip in the conversation to immediately open that file in `files-search` or jump to its diff in `changes-review`.

## Impact Analysis

- **Layout blocks (`layouts/cognivisor.json`):**
  - Replaces the single `#main` leaf block inside `#work-body` with a `type: "stack"` node (`id: "main-stack"`, `active: "main-terminal"`) containing two children:
    - `main-terminal`: the existing `{ "tab": "active", "pane": { "gap": 1, "radius": 0, "background": "background", "lone": true, "veil": 0.25 } }` block.
    - `main-chat`: `{ "mod": "agent-chat" }`.
  - All other zones (`#tabs`, `#sidebar`, `#panel` / `#panel-body`, `#status`, `#files-indexer`) remain structurally unchanged.
- **Top tab bar (`mods/cognivisor-tabs`):**
  - Adds a compact `Chat` / `Term` toggle pill (visible when the active tab hosts a single-pane AI agent) that toggles the tab's view mode between `"chat"` and `"terminal"` via `cognivisor.chatView` and `run("layout.select", { stack: "main-stack", child })`.
  - Runs the auto-switch reconciliation whenever the active tab, pane count, viewer-tab state, or agent roster changes, ensuring `role: "viewer"` tabs (`files-search`, `changes-review`, `pr-review`, `git-history`) and multi-pane split tabs always select `main-terminal`.
- **Keyboard shortcuts (`keys.json`):**
  - Adds a layout/global shortcut (e.g., `ctrl-\``) mapped to toggle between `main-chat` and `main-terminal` for the active agent tab (preserving existing `ctrl-p` and `alt-f` bindings).
- **Shared state keys (`cognivisor.*` and `agent-chat.*`):**
  - Introduces `cognivisor.chatView`: `Record<tabId, { mode: "auto" | "chat" | "terminal", updatedAt: number }>` so `cognivisor-tabs` and `agent-chat` agree on per-tab manual overrides without `localStorage`.
  - Introduces mod-private `agent-chat.state` (if needed for lightweight UI preferences like collapsed thinking blocks).
  - Consumes existing `cognivisor.flows` (`leadTerminal`) and emits existing `files-search.select` / `changes-review.focus` bus events when a user clicks file paths inside tool-call chips.
- **Shared modules (`shared/`, `scripts/sync-shared.mjs`, `install.sh`):**
  - Reuses canonical `markdown-view.js`, `markdown-view-logic.js`, `markdown-syntax.js`, `code-syntax.js`, `code-wrap.js`, `dropdown.js`, `dropdown-logic.js`, `diagnostics.js`, and `diagnostics-logic.js` via `SHARED_TARGETS` and `install.sh`.
  - Registers `agent-chat` in `install.sh` (`MODS` array) and `scripts/sync-shared.mjs`.
- **Backwards compatibility:**
  - Fully backwards-compatible with Herdr's immutable default layouts (`main.json`, `terminals.json`, `win98.json`) and existing `keys.json` bindings.
  - Non-agent shell tabs, split-pane tabs (`tab.panes > 1`), and all `role: "viewer"` tabs continue rendering in `main-terminal` with zero visual regression.
  - No compiled native binaries or unmanaged background daemons are introduced; all parsing runs via pure JS and standard Herdr APIs (`fs/promises`, `readTextFile`, `watchFolder`, `hc`, `exec`, `terminalRows`).
