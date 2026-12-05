---
id: architecture
type: architecture-design
status: active
title: Herdr Cognivisor — Top-level Architecture
parent: goal-and-requirements
references: [module-layouts, module-mods, module-shared, spec-lifecycle]
covers: [layout-topology, mod-lifecycle, shared-state-bus, multi-repo-discovery, lock-free-git, session-scoped-repo-attribution, zero-localstorage]
tags: [architecture, herdr, gpui-kit, layout, mods]
---

## Drivers

The architecture of Herdr Cognivisor is governed by requirements for multi-service agent agility, organic terminal-first workflows, non-blocking cross-platform performance, and strict spec-driven modularity (`[[spec-lifecycle]]`):

1. **Session-Scoped Multi-Service Workflows:** Engineering features routinely span multiple microservice repositories or lead an agent from one microservice into a sibling repo. `files-search` and `changes-review` attribute touched repositories per tab session (`sessionRepos`) so developers see only relevant repos without `/Projects` clutter.
2. **Native GPUI-Kit High-Performance UI:** All UI views run in Herdr's embedded GPUI JavaScript engine (`gpui-shell 0.7.x`) using native builders (`div()`, `h_flex()`, `v_flex()`, `svg()`, `list()`), keeping `render()` pure (deferring sync actions via `cx.timer.after(0, ...)`) and clean teardown in `close()`.
3. **Lock-Free Filesystem & Cross-Platform Performance:** Background repository discovery (`fs/promises` locally, SSH shell remotely, cached 60s), git status (`--untracked-files=normal`), debounced `watchFolder` (ignoring `node_modules`, `target`, `.git` internal locks), hidden-panel throttling, and `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false` eliminate Windows PowerShell storms and `.git/index.lock` contention.
4. **Decoupled Shared State Bus & Zero `localStorage`:** Mods coordinate strictly through Herdr's reactive bus (`shared()`, `setShared()`) using `cognivisor.*` and mod-prefixed namespaces; browser `localStorage` is strictly prohibited.

---

## Topology

The root UI topology is defined by `layouts/cognivisor.json` (`[[module-layouts]]`), partitioning the desktop window edge-to-edge with `1px` `border` hairlines into full-width `#tabs` (`36px`), `#workspace` (`#sidebar` + `#work-body` with `#main` and collapsible `#panel` stack), full-width `#status` (`26px`), and the floating `files-search-win` overlay.

```text
+------------------------------------------------------------------------------------------------------------+
| #tabs (36px full-width, mod: cognivisor-tabs — [|] [::] | flush tabs + ▾ | Search Files Review Git)        |
+------------------+---------------------------------------------------------+-------------------------------+
| #sidebar (244px) | #main (Edge-to-Edge Active Agent & Terminal Panes)      | #panel-body    #panel         |
| cognivisor-      | (headerless, radius: 0, 1px split hairlines, veil: 0.25)| [stack active] (Collapsible)  |
| sidebar          | (split/zoom/close via right-click tab context menu)     | - files-search                |
| - Header + ×     |                                                         | - changes-review              |
| - SPACES ▾  +    |   $ claude "Implement PROJ-412..."                      | - git-history                 |
| - AGENTS ▾  sort |   +-------------------------------------------+         |                               |
| - Footer (36px)  |   | files-search-win (Ctrl+P / Alt+F)         |         |                               |
|                  |   +-------------------------------------------+         |                               |
+------------------+---------------------------------------------------------+-------------------------------+
| #status (26px full-width, mod: cognivisor-status — micro-chips: machine, services, files, path, git, logs) |
+------------------------------------------------------------------------------------------------------------+
```

### Zone Breakdown

- **`#tabs` (`36px` full-width, `cognivisor-tabs`):** Warp-style top bar with `[|]` sidebar toggle, `[::]` quick picker, flush hairline-separated tabs with organic auto-naming (Jira key + prompt/branch summary), double-click inline rename, drag reorder, `cognivisor.spacePanels` per-space panel memory, and drawer toggles (`files`, `changes`, `git`).
- **`#sidebar` (`244px`, `cognivisor-sidebar`):** Warp Drive-inspired collapsible left drawer hosting header micro-actions, uppercase `SPACES` (worktrees, git ahead/behind, multi-machine grouping), uppercase `AGENTS` (pinned/priority/grouped roster + sub-agents), and a `36px` footer (`Settings`, `+ Machine`).
- **`#main`:** Headerless edge-to-edge primary terminal workspace (`radius: 0`, `gap: 1px` split dividers, `veil: 0.25` unfocused dimming) hosting feature agents and reusable single-tab `role: "viewer"` tabs (`files-search`, `changes-review`, `git-history`), with pane split/zoom/close controls centralized in `cognivisor-tabs`'s right-click tab menu.
- **`#panel` / `#panel-body`:** Collapsible flush right-hand mutually exclusive stack hosting:
  - `#files` (`[[submodule-mod-files-search]]`): Session-scoped multi-repo file tree with git status decorators and Search Everywhere overlay (`files-search-win`).
  - `#changes` (`[[submodule-mod-changes-review]]`): Unified origin-branch session diff across only session-touched repositories (distinguished by per-file `[serviceName]` badges without commit pickers or repo filter bars), side-aware inline review notes, commit-resilient per-file `Approve` / `Approved ✓` tracking, and safe dirty-only batch commits.
  - `#git` (`[[submodule-mod-git-history]]`): All-repo (clean + dirty) commit graph, branch/text filters, and modified files driving a reusable `#main` Before/After comparison tab.
- **`#status` (`26px` full-width, `cognivisor-status`):** Slim bottom micro-chip telemetry bar displaying active host, service/dirty counts, quick `Files` toggle, active folder/branch, agent summary, diagnostics export, and palette shortcut.

---

## Module Catalog

```text
herdr-cognivisor/
├── package.json           <- Zero-dependency test runner entrypoint (`npm test`)
├── tests/                 <- Native `node --test` unit/regression suites (`*.test.mjs` + `helpers/herdr-mock.mjs`)
├── layouts/               <- [[module-layouts]]: Layout recipe (layouts/cognivisor.json) & SPEC.md
├── shared/                <- [[module-shared]]: Canonical pure engines (`code-wrap.js`, `code-syntax.js`, `code-nav-*.js`, `dropdown-logic.js`, `markdown-syntax.js`, `markdown-view-logic.js`), UI adapters (`dropdown.js`, `markdown-view.js`), & `scripts/sync-shared.mjs`
├── openspec/specs/        <- [[spec-lifecycle]]: Agent Workspace domain specification
└── mods/                  <- [[module-mods]]: Independent GPUI-kit mod extensions
    ├── SPEC.md
    ├── files-search/      <- [[submodule-mod-files-search]]: Search Everywhere, interactive File Viewer (`indexer.js`, `symbol-index.js`, `code-viewer.js`, `search-logic.js`, `tree-logic.js`, `session-baseline.js`, synced `shared/` modules)
    ├── changes-review/    <- [[submodule-mod-changes-review]]: Unified origin-branch session diff review & approval (`review-logic.js`, `code-wrap.js`, `code-syntax.js`, `markdown-syntax.js`, `markdown-view-logic.js`, `markdown-view.js`)
    ├── git-history/       <- [[submodule-mod-git-history]]: Topological commit graph & Before/After diff viewer (`graph-logic.js`, `diff-logic.js`, `repo-logic.js`, `code-wrap.js`, `markdown-syntax.js`, `dropdown-logic.js`, `dropdown.js`)
    ├── agent-chat/        <- [[submodule-mod-agent-chat]]: Auto-switching native GPUI Agent Chat View for Claude Code & Antigravity CLI (`chat-logic.js`, `session-locator.js`, `transcript-parser.js`, `card-parser.js`, synced `shared/` modules)
    ├── cognivisor-tabs/    <- [[submodule-mod-cognivisor-tabs]]: Full-width Warp tab bar, sidebar toggle, right-click tab/pane context menu, auto-naming, `cognivisor.spacePanels` (`tab-logic.js`)
    ├── cognivisor-status/  <- [[submodule-mod-cognivisor-status]]: Full-width `26px` micro-chip telemetry status bar
    ├── cognivisor-sidebar/ <- [[submodule-mod-cognivisor-sidebar]]: Warp Drive-style left sidebar replacing `workspace-chrome`, `spaces`, and `agents` (`sidebar-logic.js`)
    └── cognivisor-modals/  <- [[submodule-mod-cognivisor-modals]]: Unified Warp modal, menu, picker, and toast suite (`modals-logic.js`, layout hooks `terminal_menu` & `toast`)
```

*(Legacy `mods/cognivisor-flow/` remains unused by `layouts/cognivisor.json` and is removed from `$HERDR_APP_HOME/mods/` during installation alongside obsolete `cognivisor-test` and `cognivisor-ship` directories.)*

---

## Multi-Repository Workspace Discovery & Review Architecture

1. **Workspace Root Anchoring (`location`):**
   - Anchored to `space.folder` whenever `pane.cwd` equals or lies inside `space.folder`; falls back to `pane.cwd` only when `space.folder` is absent or `pane.cwd` is outside `space.folder`.
   - Component cache identity `key()` derives from `{ cwd, on, spaceId }` so focusing auxiliary panes never resets review state.
2. **Fast Lock-Free Multi-Repository Discovery & Attribution:**
   - Scans `workspaceRoot` up to depth 2 (`$root/*`, `$root/*/*`), plus parent siblings (`depth 1`) when `workspaceRoot` is itself a repo and extra tab `pane.cwd` paths, pruning `DISCOVER_SKIP_DIRS` and caching candidates (`REPO_CACHE_TTL_MS = 60000`).
   - Filters discovered dirty/ahead repos through `attributeSessionServices` / `attributeSessionRepos`, matching active-tab `pane.cwd`, transcript activity (`hc read`), and previously recorded `cognivisor.flows[tabId].sessionRepos` so unrelated repos stay hidden.
3. **Loop-Free Shared Bus Synchronization (`cognivisor.services`):**
   - `files-search` runs git status once (`--untracked-files=normal`) and publishes `cognivisor.services` with a canonical `sig` and 45s heartbeat; `changes-review` consumes `cognivisor.services` (`BUS_MAX_AGE_MS = 90000`) when fresh instead of re-scanning the filesystem, waking only when `bus.sig` changes.
   - `files-search` and `git-history` synchronize `cognivisor.activeService` with monotonic timestamp checks (`ts > lastActiveServiceTs`); `changes-review` renders all session-touched repositories in one unified list without filtering by `cognivisor.activeService`.
4. **Composite File Disambiguation (`${serviceId}::${path}`):**
   - Prevents path collisions across microservices for file selection, hunk expansion (`git diff <baseHash>`), and side-aware inline review comments (`buildCommentKey(fileKey, line, side)`).
5. **Tab-Scoped Lead Agent & Review Dispatch (`findActiveAgent`):**
   - Resolves target agent with `cognivisor.flows[tabId].leadTerminal` first, then focused agent, tab primary agent, and global `agents()[0]` fallback.
6. **Commit-Resilient Per-File Review Tracking:**
   - Tracks per-file review records (`{ reviewed: true, fp, reviewedAt }`) in `cognivisor.flows[tabId].reviewedFiles` under `session::<serviceId>::<path>` using `computeFileReviewFingerprint` (`status|add|del|binary|baseHash|sig`), preserving `Approved ✓` across `git commit` when net content is unchanged and automatically invalidating via `reconcileReviewedFiles` when content or `baseHash` changes or the file leaves the unified diff.

---

## Cross-Module Shared State Contract

Communication between mods occurs exclusively over Herdr's persisted reactive bus (`shared(key)` / `setShared(key, value)`):

| Bus Key | Producer | Consumer | Payload Format | Description |
|---|---|---|---|---|
| `cognivisor.services` | `files-search`, `changes-review` | `files-search`, `changes-review`, `git-history`, `cognivisor-status` | `{ tabId, workspaceRoot, on, services, candidates, sig, ts }` | Session-attributed touched repositories and candidate cache metadata. |
| `cognivisor.activeService` | `files-search`, `git-history` | `files-search`, `git-history` | `{ workspaceRoot, serviceId, ts }` | Synchronized active service filter (`"all"` or specific `serviceId`; `git-history` updates only for repos present in `cognivisor.services`). |
| `cognivisor.flows` | `cognivisor-tabs`, `changes-review`, `files-search` | `cognivisor-tabs`, `changes-review`, `files-search` | `Record<tabId, { tabId?, ticket?, derivedTitle?, autoNamed?, manualTitle?, leadTerminal?, reviewedFiles?, sessionRepos?, worktreeBindings?, sessionStartedAt?, baselineRev?, updatedAt }>` | Tab-scoped metadata: naming state, `leadTerminal`, per-file review checklist (`reviewedFiles`), baseline revision (`baselineRev`), per-tab linked-worktree isolation (`worktreeBindings`), and attributed session repos. |
| `cognivisor.spacePanels` | `cognivisor-tabs` | `cognivisor-tabs` | `Record<spaceId, "files" \| "changes" \| "git" \| null>` | Persisted active `#panel-body` selection per space (replaces `localStorage`). |
| `cognivisor.spaceAgentTabs` | `files-search`, `changes-review`, `git-history` | `files-search`, `changes-review`, `git-history` | `Record<spaceId, tabId>` | Preserves each space's active terminal-bearing tab ID while non-terminal `role: "viewer"` tabs are focused. |
| `files-search.select` | `files-search` | `files-search` | `{ root: string, path: string, line: number\|null, ts: number }` | Triggers tree expansion and file preview jump from Search Everywhere. |
| `files-search.customSize` | `files-search` | `files-search` | `{ w: number, h: number }` | Persisted custom dimensions for Search Everywhere overlay. |
| `changes-review.focus` | `changes-review` | `changes-review` | `{ path: string, line?: number }` | Jumps to a modified line in the diff viewer. |
| `git-history.activeDiff` | `git-history` | `git-history` | `Record<spaceId, GitDiffViewerState>` | Coordinates the space's single `#main` `git-history` comparison tab (`commitHash`, `openFileKey`, `files`, `diffMode`, `expanded`, `requestSeq`, `ts`). |
| `git-history.selectedRepo` | `git-history` | `git-history` | `Record<spaceId, { repoRoot: string, ts: number }>` | Persists the selected repository (clean or dirty) per space in `#git`. |
| `cognivisor.diagnostics` | All active mods | `cognivisor-status` | `{ errorCount: number, lastErrorAt?: number, lastErrorMod?: string, lastErrorEvent?: string, lastErrorSummary?: string, lastExportPath?: string, lastExportAt?: number, ts: number }` | Tracks unread diagnostic errors across mods and last exported JSON report path for one-click status-bar export. |
| `cognivisor.sidebar` | `cognivisor-sidebar` | `cognivisor-sidebar` | `{ foldedMachines?: Record<string, boolean>, reconnectingMachines?: Record<string, number>, width?: number }` | Persisted sidebar fold/width state replacing `localStorage` in built-in `spaces` / `workspace-chrome`. |
| `cognivisor.agentsState` | `cognivisor-sidebar` | `cognivisor-sidebar` | `{ sort?: "priority" \| "grouped", changed?: Record<string, number> }` | Persisted agent sort preference and state-transition timestamps replacing `localStorage` in built-in `agents`. |
| `cognivisor.chatView` | `cognivisor-tabs`, `agent-chat` | `cognivisor-tabs`, `agent-chat` | `Record<tabId, { mode: "auto" \| "chat" \| "terminal", updatedAt: number }>` | Per-tab `#main-stack` view override (`main-chat` vs `main-terminal`) without `localStorage`. |
| `cognivisor.layoutSettings` | `cognivisor-modals` | `agent-chat`, `cognivisor-tabs`, `cognivisor-modals` | `{ chatFont: string, chatFontSize: number, autoSwitchChat: boolean }` | User-selected system font family, font size, and auto-switch preference for Cognivisor Layout Settings. |

All bus keys outside mod-private namespaces MUST carry the `cognivisor.*` prefix.

---

## Invariants

1. **Lock-Free Git Invariant:**
   All read-only Git executions (`git rev-parse`, `git status`, `git diff`, `git diff-tree`, `git show`, `git ls-files`, `git log`, `git grep`, `git for-each-ref`, `git rev-list`) invoked by any mod MUST include:
   ```bash
   --no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false
   ```
2. **Zero Browser DOM, Zero `localStorage` & Pure Render Invariant:**
   All view components MUST be pure GPUI-kit constructs without `localStorage`, DOM APIs, or synchronous `cx.notify()` / `setShared()` / widget `set_value()` inside `render()`. Persisted UI state uses `shared()` / `setShared()`.
3. **Layout Cloning Invariant:**
   Herdr shipped layouts (`main.json`, `terminals.json`, `win98.json`) and core shipped mods are immutable. Customizations reside exclusively in `layouts/cognivisor.json` and `mods/*`.
4. **Theme Color Inheritance:**
   All UI colors MUST derive dynamically from `theme()`, `settings().colors`, or `layout().colors`. Hardcoded hex color codes are strictly prohibited.
5. **Spec Consistency:**
   Every structural change to directories, layouts, interfaces, or bus keys MUST be reflected in the owning `SPEC.md` and `openspec/specs/` before or alongside code changes.
6. **Pure Logic Decoupling & Mandatory Unit Tests:**
   Testable business logic (indexing, watch filtering, query scoring, Git/diff parsing, tab naming) MUST reside in zero-UI intra-mod helper modules (`indexer.js`, `*-logic.js`) covered by native `node --test` suites under `tests/*.test.mjs` (`npm test`) whenever developed or fixed.
7. **Shared Reusable Components & `shared/` Registry (`[[module-shared]]`):**
   Developers and AI agents MUST inspect `shared/` first and extend/reuse canonical shared engines (`code-wrap.js`, `code-syntax.js`, `code-nav-logic.js`, `code-nav-js.js`, `code-nav-python.js`, `code-nav-java.js`, `dropdown-logic.js`, `markdown-syntax.js`, `markdown-view-logic.js`) and GPUI UI adapters (`dropdown.js`, `markdown-view.js`) registered in `scripts/sync-shared.mjs` and `install.sh` rather than duplicating widgets, wrappers, dropdowns, navigation analyzers, or syntax tokenizers inside individual mods.
8. **Performance & Rendering Optimization Invariant:**
   Scrollable lists and diff panes MUST use `v_virtual_list` + `VirtualListScrollHandle` with precomputed/memoized row heights; closed overlays, dropdown menus, and hidden panels MUST produce zero per-frame UI allocations; floating popovers MUST size adaptively via `computeDropdownMetrics` without empty overflow scrollboxes; scanners and syntax tokenizers MUST run single-pass `O(n)` without catastrophic backtracking regexes; caches MUST be bounded (`WeakMap` or capped LRU maps); resize reflows MUST coalesce through `16ms` timers (`timer.after(16, ...)`); and background Git refreshes MUST combine lock-free flags with `git show-ref --head` signature skipping.
