---
id: module-layouts
type: module-design
status: active
title: Herdr Cognivisor Layout Definition (layouts/cognivisor.json)
parent: architecture
references: [module-mods, submodule-mod-changes-review, submodule-mod-pr-review, submodule-mod-files-search, submodule-mod-git-history, submodule-mod-agent-chat, submodule-mod-cognivisor-tabs, submodule-mod-cognivisor-status, submodule-mod-cognivisor-sidebar, submodule-mod-cognivisor-modals, spec-lifecycle]
covers: [layout-tree, panel-stack, workspace-blocks, status-bar]
tags: [layout, herdr, ui-shell, lifecycle, warp]
---

## Responsibility

The `module-layouts` defines the declarative user interface tree for Herdr in `layouts/cognivisor.json`. It coordinates an edge-to-edge, Warp-inspired desktop workspace partitioned solely by crisp `1px` `border` hairlines: a full-width top tab bar (`#tabs`), a middle workspace row combining the collapsible Warp Drive-style left sidebar (`#sidebar`), primary terminal execution canvas (`#main`), and collapsible multi-service side-panel stack (`#panel`), plus a full-width slim telemetry status bar (`#status`).

In the `cognivisor` layout, the shell chrome, root modal hooks (`terminal_menu`, `toast`), and side-panel stack bind natively to the 8 active workspace mods (`[[module-mods]]`, `[[spec-lifecycle]]`): `cognivisor-tabs`, `cognivisor-sidebar`, `cognivisor-modals`, `files-search`, `changes-review`, `pr-review`, `git-history`, and `cognivisor-status`. Pane split, zoom, and close actions are consolidated in `cognivisor-tabs`'s right-click tab context menu rather than an in-pane header overlay.

## Boundary

- **Owns:**
  - Layout schema file: `layouts/cognivisor.json`.
  - Spatial topology and hierarchy of rows, columns, stacks, and leaf blocks.
  - Declarative bindings between layout block IDs and cognivisor mod identifiers.
- **Public surface:**
  - Layout name: `cognivisor` (activated via `herdr-app do layout.switch '{"name":"cognivisor"}'`).
  - Controllable element IDs:
    - `#tabs`: Full-width `36px` top workspace tab strip (`mod: "cognivisor-tabs"`).
    - `#workspace`: Middle horizontal row housing `#sidebar` and `#work-body`.
    - `#sidebar`: Collapsible `244px` left navigation drawer (`mod: "cognivisor-sidebar"`).
    - `#main-stack`: Mutually exclusive primary workspace stack switching between `#main-terminal` (headerless active terminal/viewer pane container with `gap: 1`, `radius: 0`, `veil: 0.25`) and `#main-chat` (`mod: "agent-chat"`, auto-selected for single-pane AI agent tabs).
    - `#panel`: Collapsible flush right-hand auxiliary drawer.
    - `#panel-body`: Mutually exclusive view stack housing `#files`, `#changes`, `#pr`, and `#git`.
    - `#status`: Full-width `26px` bottom telemetry bar (`mod: "cognivisor-status"`).
  - Command targets:
    - `layout.show --id sidebar` / `layout.hide --id sidebar` / `layout.resize --id sidebar`
    - `layout.show --id panel` / `layout.hide --id panel`
    - `layout.select --stack main-stack --child main-terminal|main-chat`
    - `layout.select --stack panel-body --child files`
    - `layout.select --stack panel-body --child changes`
    - `layout.select --stack panel-body --child pr`
    - `layout.select --stack panel-body --child git`
- **Allowed deps:**
  - Active Cognivisor extension mods (`[[module-mods]]`): `[[submodule-mod-cognivisor-tabs]]`, `[[submodule-mod-cognivisor-sidebar]]`, `[[submodule-mod-cognivisor-modals]]`, `[[submodule-mod-files-search]]`, `[[submodule-mod-changes-review]]`, `[[submodule-mod-pr-review]]`, `[[submodule-mod-git-history]]`, `[[submodule-mod-cognivisor-status]]`.
  - Root-level Herdr overlay hooks: `"terminal_menu": "cognivisor-modals"` and `"toast": "cognivisor-modals"`.
  - Remaining Herdr built-in dialogs invoked for specialized flows (`worktree`, `machine-add`).
- **Forbidden:**
  - Renaming child block IDs inside `#panel-body` away from `"files"`, `"changes"`, and `"git"` (breaks `cognivisor-tabs` drawer toggles and backwards compatibility with Herdr's core `"files"`/`"changes"` toggle handlers).
  - Removing `"window_drag": true` from `#brand` or `#tabs` (breaks window moving on frameless window managers).
  - Mutating Herdr's shipped immutable layouts (`main.json`, `terminals.json`, `win98.json`).
  - Hardcoding absolute window coordinates or hex colors that bypass dynamic `theme()` inheritance.

## Block Hierarchy

The layout tree forms a strict edge-to-edge nested structure:

```text
root (column, resizable: false, divider: 1px border)
├── tabs (block, height: 36px, mod: "cognivisor-tabs", window_drag)
├── workspace (row, flex)
│   ├── sidebar (column, width: 244px, min: 44px, max: 420px, chrome background, resizable: false)
│   │   ├── brand (block, height: 56px, mod: "cognivisor-sidebar", props: { role: "header" }, window_drag)
│   │   ├── sidebar-lists (column, flex)
│   │   │   ├── spaces (block, weight: 1, min: 90px, mod: "cognivisor-sidebar", props: { role: "spaces" })
│   │   │   └── agents (block, weight: 1, min: 90px, mod: "cognivisor-sidebar", props: { role: "agents" })
│   │   └── sidebar-footer (block, height: 36px, mod: "cognivisor-sidebar", props: { role: "footer" })
│   └── work-body (row, flex, padding: 0, gap: 0)
│       ├── main-stack (stack, active: "main-terminal" | "main-chat")
│       │   ├── main-terminal (block, flex, tab: active, background: border, pane gap: 1px, radius: 0, veil: 0.25, headerless)
│       │   └── main-chat (block, flex, mod: "agent-chat")
│       └── panel (column, width: 420px, min: 300px, max: 960px, hidden: true)
│           └── panel-body (stack, active: "files")
│               ├── files (block, mod: "files-search")
│               ├── changes (block, mod: "changes-review")
│               ├── pr (block, mod: "pr-review")
│               └── git (block, mod: "git-history")
├── status (block, height: 26px, mod: "cognivisor-status")
└── files-indexer (block, height: 0px, mod: "files-search", props: { role: "indexer" })
```

### Detailed Component Roles

| Block ID | Container Type | Dimensions | Attached Mod / Role |
| :--- | :--- | :--- | :--- |
| `root` | `column` | Full window | Top-level frameless container (`titlebar: "none"`, `traffic_lights: [12, 12]`, `divider: 1px border`) |
| `tabs` | `block` | `px: 36` | `cognivisor-tabs` — full-width Warp top bar with sidebar toggle, quick picker, flush hairline-separated tabs, `+ ▾`, `Files`/`Review`/`Git` toggles, and window drag |
| `workspace` | `row` | Flex remaining | Middle horizontal split containing `#sidebar` and `#work-body` |
| `sidebar` | `column` | `px: 244` (44-420 bounds) | Collapsible left drawer hosting `cognivisor-sidebar` roles |
| `brand` | `block` | `px: 56` | `cognivisor-sidebar` (`role: "header"`) — micro-icon strip, sidebar close `×`, title, and window drag |
| `spaces` | `block` | `weight: 1`, `min: 90` | `cognivisor-sidebar` (`role: "spaces"`) — uppercase `SPACES` section, worktrees, multi-machine switcher |
| `agents` | `block` | `weight: 1`, `min: 90` | `cognivisor-sidebar` (`role: "agents"`) — uppercase `AGENTS` section, priority/grouped roster, sub-agents |
| `sidebar-footer` | `block` | `px: 36` | `cognivisor-sidebar` (`role: "footer"`) — compact Settings and Add Machine controls |
| `work-body` | `row` | Flex remaining (`padding: 0`, `gap: 0`) | Edge-to-edge split containing primary terminal canvas and flush right drawer |
| `main` | `block` | Flex 1 | Headerless primary active terminal and split panes (`radius: 0`, `gap: 1`, `veil: 0.25`; split/zoom/close via tab right-click menu) |
| `panel` | `column` | `px: 420` (300-960 bounds) | Collapsible flush side panel drawer (defaults to `hidden: true`) |
| `panel-body` | `stack` | 100% of panel | Mutually exclusive stack switching between `#files`, `#changes`, `#pr`, and `#git` |
| `files` | `block` | Stack item | Renders `files-search` in flush docked file-tree mode |
| `changes` | `block` | Stack item | Renders `changes-review` per-service diff, checklist, and commit drawer |
| `pr` | `block` | Stack item | Renders `pr-review` single-repo zero-checkout PR branch-vs-base diff reviewer |
| `git` | `block` | Stack item | Renders `git-history` topological commit graph and per-commit modified files inspector |
| `status` | `block` | `px: 26` | Full-width bottom telemetry bar rendering `cognivisor-status` micro-chips |
| `files-indexer` | `block` | `px: 0` | Headless `files-search` (`props.role = "indexer"`) agent-gated workspace file+directory indexer |

## Invariants

1. **Stack Child ID Preservation:**
   The child blocks within `#panel-body` MUST maintain exact IDs `"files"`, `"changes"`, and `"git"`. Preserving `"files"`, `"changes"`, and `"git"` guarantees backwards compatibility with Herdr's core `tabs` toggle contract and `cognivisor-tabs` panel buttons.
2. **Stack Mutual Exclusion:**
   `#panel-body` MUST remain `type: "stack"`. Only one child view is mounted and rendered at any given moment, conserving rendering cycles and GPU resources.
3. **Zero-Height Headless Indexer Slot:**
   `#files-indexer` (`px: 0`, `mod: "files-search"`, `props: { role: "indexer" }`) MUST stay visible in layout terms (`hidden` omitted) so the agent-gated workspace indexer runs even while `#panel` starts collapsed (`hidden: true`).
4. **Headerless Edge-to-Edge Pane Frame Contract:**
   The `#main` block MUST declare `lone: true`, `radius: 0`, `gap: 1`, `veil: 0.25`, and omit `pane.header` so both terminal/agent panes and file/diff viewer tabs remain completely unobstructed edge-to-edge while pane split, zoom, and close actions are accessed consistently from `cognivisor-tabs`'s right-click tab context menu.
5. **Frameless Drag Compliance:**
   `titlebar: "none"` requires that `#brand` and `#tabs` specify `"window_drag": true`, ensuring smooth window movement across Linux/Wayland, X11, Windows, and macOS compositors without native decoration borders.
