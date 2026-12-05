# Tasks: Agent Chat View Mod (`mods/agent-chat`)

## Phase 1: Specs & Fractal Spec-Graph Contracts
- [x] Create `openspec/changes/agent-chat-view/{proposal,design,tasks}.md`
- [x] Create `mods/agent-chat/SPEC.md` (`submodule-mod-agent-chat`) with full YAML frontmatter and `[[id]]` links
- [x] Update `layouts/SPEC.md`, `mods/SPEC.md`, `mods/cognivisor-tabs/SPEC.md`, `architecture.md`, and `AGENTS.md` to document `#main-stack`, `mods/agent-chat`, and `cognivisor.chatView`

## Phase 2: Pure Logic & Unit Tests (Phase 1 + Phase 2 Logic)
- [x] Implement `mods/agent-chat/chat-logic.js` (auto-switch resolver `resolveMainStackTarget`, tool-call grouping, row-height estimation & cache keys, slash-command filtering, file-path extraction for Files/Review links)
- [x] Implement `mods/agent-chat/session-locator.js` (Claude Code PID/project-dir JSONL resolution, Antigravity CLI `/proc/<pid>/fd` + `presence/*.lock` → `brain/<id>/.../transcript_full.jsonl` resolution, generic fallback)
- [x] Implement `mods/agent-chat/transcript-parser.js` (incremental byte-offset JSONL parser with Claude Code adapter, Antigravity CLI `step_index` slot adapter, and ANSI-stripped fallback)
- [x] Implement `mods/agent-chat/card-parser.js` (Claude Code & Antigravity CLI approval/permission prompt parser and numbered question card parser from viewport lines)
- [x] Add `tests/agent-chat-logic.test.mjs` covering auto-switch rules (agent tab, shell tab, split tab, viewer tab, manual override), Claude Code JSONL parsing, Antigravity CLI JSONL parsing (including out-of-order steps, injected steps, `ask_question`, denied calls), tool grouping, and approval/question card parsing

## Phase 3: GPUI Mod Implementation (`mods/agent-chat`)
- [x] Create `mods/agent-chat/mod.json`, `jsconfig.json`, `gpui-kit.d.ts`, and self-contained SVG icons (`icons/*.svg`)
- [x] Implement `mods/agent-chat/main.js` Phase 1 core:
  - Active-screen visibility gate (zero allocations & paused watchers when hidden)
  - Incremental transcript loader (`watchFolder` debounced `120ms` + working poll + monotonic `requestSeq`)
  - Virtualized chat list (`v_virtual_list` + `VirtualListScrollHandle` + `Scrollbar` + floating `↓` button + `"Load earlier messages"`)
  - User bubbles, assistant Markdown replies (`shared/markdown-view.js` + `shared/code-syntax.js` with Copy Code), collapsible thinking pills, and grouped tool-call chips
  - Bottom reply composer (`TextareaState`, Enter send / Shift+Enter newline, `hc send` + `hc keys`, Stop/Interrupt when working)
- [x] Implement `mods/agent-chat/main.js` Phase 2 interactive features:
  - Approval & Question Cards above composer when `agent.status === "blocked"`
  - `/` slash-command autocomplete popover using `shared/dropdown.js`
  - Clickable file/diff badges on tool-call chips dispatching `files-search.select` / `changes-review.focus` and opening `#panel` when needed

## Phase 4: Layout, Tabs, Keybindings & Sync Integration
- [x] Wrap `#main` in `#main-stack` (`main-terminal` + `main-chat`) in `layouts/cognivisor.json`
- [x] Update `mods/cognivisor-tabs/{main.js,tab-logic.js}` to reconcile `#main-stack` automatically on tab/agent/pane changes and render the `Chat / Term` toggle button for single-pane agent tabs
- [x] Add `tests/cognivisor-tabs-logic.test.mjs` regression cases for `#main-stack` auto-switch and viewer-tab precedence
- [x] Register `mods/agent-chat` in `scripts/sync-shared.mjs` (`SHARED_TARGETS`) and `install.sh` (`MODS` array + shared-file sync), then run `node scripts/sync-shared.mjs`

## Phase 5: Verification Gate
- [x] `npm test`
- [x] `for d in mods/*/; do herdr-app check "$d" || exit 1; done`
- [x] `node scripts/sync-shared.mjs --check`
- [x] `for f in mods/*/*.js shared/*.js; do node --check "$f" || exit 1; done`
- [x] `bash -n install.sh`
- [x] `node -e 'for (const p of ["package.json", "layouts/cognivisor.json", "keys.json"]) JSON.parse(require("fs").readFileSync(p, "utf8"))'`
