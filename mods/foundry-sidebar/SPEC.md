---
id: submodule-mod-foundry-sidebar
type: submodule-design
status: active
title: Foundry Sidebar Mod (mods/foundry-sidebar)
parent: module-mods
references: [module-layouts]
covers: [warp-drive-sidebar, spaces-worktree-tree, multi-machine-grouping, agent-urgency-dashboard, zero-localstorage-sidebar-persistence]
tags: [mod, sidebar, spaces, agents, navigation]
---

## Responsibility

The `submodule-mod-foundry-sidebar` replaces Herdr's built-in `workspace-chrome`, `spaces`, and `agents` views with a cohesive Warp Drive-inspired sidebar for `layouts/foundry.json` (`[[module-layouts]]`, `[[module-mods]]`). A single mod (`foundry-sidebar`) serves all four sidebar layout slots via `props.role` plus the agents sort popup via `props.sortMenu`:

1. **Header (`role: "header"`, `#brand`, `56px`, `window_drag: true`):** Compact two-row brand/toolbar with Quick Search (`files-search`), Command Picker (`picker`), New Space (`space.new`), collapse-to-rail toggle (`layout.resize`), hide sidebar (`layout.hide`), workspace title (`Foundry`), and active space count; collapses to a centered expand button in narrow rail mode (`< 160px`).
2. **Spaces (`role: "spaces"`, `#spaces`, `weight: 1`, `min: 90`):** Virtualized (`v_virtual_list`) Warp-dense space navigator with foldable `"SPACES"` header, balanced 6-token semantic avatars (`ansi6..ansi1`), lock-free Git inspection (`branch`, `↑`/`↓` ahead/behind), linked worktree nesting (`├─`/`└─`) with host order sync (`space.move`), drag-to-reorder, right-click context menu, multi-machine grouping/fold/reconnect/login guidance, and narrow rail numbered rows.
3. **Agents (`role: "agents"`, `#agents`, `weight: 1`, `min: 90`) & Sort Popup (`sortMenu: true`):** Virtualized (`v_virtual_list`) agent urgency list supporting Priority (`blocked > done > working > idle`) and Grouped-by-space sorting, sub-agent urgency inheritance and foldable trees (`pane.focus` / `terminal.peek`), Pinned section with hover pin toggles (`terminal.pin`), elapsed state-change timers, remote machine prefixes, deferred `setAgentOrder(...)` synchronization, and narrow rail mode with bottom expand control.
4. **Footer (`role: "footer"`, `#sidebar-footer`, `36px`):** Compact single-row horizontal footer with Settings (`app.settings`, plus `t.accent` update indicator dot when `updates().app.ready`) and Add Machine (`mod.open: machine-add`), collapsing to icon-only tooltipped controls in narrow rail mode.

## Boundary

- **Owns:**
  - Manifest: `mods/foundry-sidebar/mod.json` (`{ "place": "none", "title": "Foundry Sidebar" }`).
  - View implementation: `mods/foundry-sidebar/main.js` (`FoundrySidebar` view).
  - Pure logic helpers: `mods/foundry-sidebar/sidebar-logic.js` (zero GPUI/Herdr imports).
  - Self-contained SVG icons: `mods/foundry-sidebar/icons/*.svg` (`search.svg`, `command.svg`, `plus.svg`, `x.svg`, `sidebar.svg`, `settings.svg`, `chevron-right.svg`, `chevron-down.svg`, `branch.svg`, `monitor.svg`, `server.svg`, `clock.svg`, `layers.svg`, `check.svg`, `pin.svg`, `pin-off.svg`, `spinner.svg`).
- **Public surface:**
  - Registered mod identifier: `foundry-sidebar`.
  - Layout slots in `layouts/foundry.json`: `#brand` (`role: "header"`), `#spaces` (`role: "spaces"`), `#agents` (`role: "agents"`), `#sidebar-footer` (`role: "footer"`), plus popup overlay (`sortMenu: true`).
  - Shared state channels:
    - Reads/writes `foundry.sidebar`: `{ spacesFolded, foldedMachines, reconnecting }`.
    - Reads/writes `foundry.agentsState`: `{ sort, changed, foldedGroups }`.
    - Reads/writes `agents.sort`: `"priority" | "grouped"` (synchronized with `foundry.agentsState.sort`).
    - Reads/writes `space.colors`: `Record<spaceId, "ansi6" | "ansi3" | "ansi4" | "ansi5" | "ansi2" | "ansi1">`.
    - Reads/writes `sidebar.width` and `sidebar.collapsed` during explicit user rail toggles.
  - Herdr commands: `mod.open`, `space.new`, `space.select`, `space.move`, `layout.resize`, `layout.hide`, `pane.focus`, `terminal.peek`, `terminal.pin`, `app.settings`.
- **Allowed deps:**
  - `gpui-kit`: `View`, `div`, `image`, `svg`.
  - `gpui-base`: `v_flex`, `h_flex`, `ScrollHandle`.
  - `herdr`: `spaces`, `machines`, `panes`, `agents`, `terminals`, `focused`, `run`, `openOverlay`, `closeOverlay`, `exec`, `hc`, `theme`, `shared`, `setShared`, `setAgentOrder`, `watchFolder`, `window`, `layout`, `props`, `updates`, `checking`.
- **Forbidden:**
  - Any reference to browser `localStorage` (`[[architecture]]`).
  - Any hardcoded hex color strings (all colors derive dynamically from `theme()` tokens).
  - Any read-only Git execution missing `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`.
  - Synchronous `setShared()`, `run()`, `setAgentOrder()`, or `cx.notify()` calls inside `render()` (all render-derived state/host synchronizations defer via `cx.timer.after(0, ...)`).
  - Cross-mod `../` relative imports or external icon paths (except dynamic `program.icon` paths supplied by Herdr core).

## Invariants

1. **100% Dynamic Theme Tokens:** Space avatars, status indicators, borders, and surfaces resolve exclusively through `theme()` tokens (`t.chrome`, `t.border`, `t.selected`, `t.hover`, `t.foreground`, `t.muted`, `t.dim`, `t.accent`, `t.working`, `t.blocked`, `t.done`, `t.idle`, `t.unknown`, `t.ansi1..t.ansi6`).
2. **Deferred Render Purity:** Color assignments (`space.colors`), worktree order moves (`space.move`), active-row scroll reveals (`scroll_to_item`), agent timestamp persistence (`foundry.agentsState`), and navigation order sync (`setAgentOrder`) are always scheduled through `cx.timer.after(0, ...)` and cancelled in `close()`.
3. **Lock-Free Git Probes:** Every `git` call uses `buildGitTopLevelArgs()`, `buildGitCommonDirArgs()`, `buildGitSymbolicRefArgs()`, or `buildGitRevListCountArgs()` with concurrency capped at `6` places at once.
4. **Interactive Scroll Surfaces:** Both `#spaces` and `#agents` render through `v_flex().overflow_y_scrollbar().track_scroll(ScrollHandle)` with precomputed flat descriptor arrays so per-row interactive handlers (drag-reorder, right-click context menu, hover pin, fold toggles, and machine actions) remain active without violating `v_virtual_list`'s handler-free renderer constraint.
5. **Safe Check Mode & Teardown:** Background timers and `hc` probes skip execution when `checking()` is true, and `close()` releases scroll handles, cancels pending timers, and cancels active `watchFolder` handles.
