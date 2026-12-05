---
id: submodule-mod-foundry-modals
type: submodule-design
status: active
title: Foundry Modals Mod (mods/foundry-modals)
parent: module-mods
references: [module-layouts]
covers: [warp-modal-suite, confirm-dialog, prompt-dialog, toast-notifications, terminal-context-menu, space-context-menu, new-agent-menu, workspace-picker]
tags: [mod, modals, overlays, popups, menus, picker, toast]
---

## Responsibility

The `submodule-mod-foundry-modals` implements a unified Warp-styled overlay suite for `layouts/foundry.json` (`[[module-layouts]]`, `[[module-mods]]`), replacing Herdr's shipped `confirm`, `prompt`, `toast`, `menu` (`terminal_menu` and `space-menu`), `new-menu`, and `picker` overlays while preserving 100% of their command contracts, keyboard navigation, and edge cases across seven roles:

1. **`confirm`:** Compact confirmation dialog (`width: 380`) with uppercase eyebrow, destructive tinting (`t.blocked`) when `destructive: true` or `command.name.endsWith(".close")`, scrollable detail, and `Esc` / `↵` actions.
2. **`prompt`:** Compact single-line text prompt (`width: 380`) with focused pre-selected `Input`, optional hint, trimmed value submission into `command.args[field || "name"]`, and `Esc` / `↵` actions.
3. **`toast`:** Notification card for Herdr's `toast` layout hook (`{ title, body, level, icon, action, timeout, fitHeight, overlay }`) with left `3px` level accent bar, optional action button, machine-login clipboard copy helper, dismiss button, and auto-close timeout cleanup.
4. **`terminal-menu`:** Right-click pane context menu for Herdr's `terminal_menu` hook (`{ tab: "pane", target: { pane, terminal }, overlay }`) offering `Rename` (opening Foundry's `prompt` role), `Split right`, `Split down`, `Zoom pane`/`Restore pane`, right-click routing toggle (`terminal.right_click`), sub-agent parking (`terminal.park`), and `Close pane`.
5. **`space-menu`:** Right-click space context menu (`{ tab: "space", target: { id }, overlay }`) with lock-free Git checkout inspection (`main` vs `linked`), offering `Rename` (opening Foundry's `prompt`), `New worktree`, `Open worktree`, `Remove worktree` (linked worktrees only), and `Close space` (opening Foundry's destructive `confirm`).
6. **`new-menu`:** Agent and workspace creation popup listing `knownAgents()` under `AGENTS` (with `1`-`9` quick-launch and cached results under `foundry-modals.agents`) plus `New terminal`, `New space`, `New worktree…`, and `Open worktree…` under `WORKSPACE`.
7. **`picker`:** Workspace quick-switcher (`Go to`) with live filtering across busy spaces, collapsible quiet spaces (`Earlier`), active actions (`New tab`, `New space`, `Settings`), and connected remote machines (`hc(["machine", "ls", "--json"])`), with `↑`/`↓`/`Enter`/`Esc` and `Ctrl+D` tab-close navigation.

## Boundary

- **Owns:**
  - Manifest: `mods/foundry-modals/mod.json` (`{ "place": "none", "title": "Foundry Modals" }`).
  - View implementation: `mods/foundry-modals/main.js` (`FoundryModals` view).
  - Pure logic helpers: `mods/foundry-modals/modals-logic.js` (zero GPUI/Herdr imports).
  - Self-contained monochrome SVG icon assets: `mods/foundry-modals/icons/*.svg` (`x.svg`, `plus.svg`, `search.svg`, `rename.svg`, `split-right.svg`, `split-down.svg`, `zoom.svg`, `unzoom.svg`, `branch.svg`, `terminal.svg`, `layers.svg`, `alert.svg`, `check.svg`, `info.svg`, `settings.svg`, `server.svg`, `spinner.svg`).
- **Public surface:**
  - Registered mod identifier: `foundry-modals`.
  - Root layout hooks (`layouts/foundry.json`): `"terminal_menu": "foundry-modals"` and `"toast": "foundry-modals"`.
  - Role resolution (`detectModalRole`):
    - Explicit `props().role` in `"confirm" | "prompt" | "toast" | "terminal-menu" | "space-menu" | "new-menu" | "picker"`.
    - Automatic hook detection: `tab === "pane"` -> `"terminal-menu"`, `tab === "space"` -> `"space-menu"`, `typeof title === "string" && ("level" in p || "body" in p || "timeout" in p)` -> `"toast"`, default fallback -> `"picker"`.
  - Shared state channels:
    - Reads/writes `foundry-modals.agents`: `Record<machineKey, KnownAgent[]>` cache for `new-menu`.
    - Reads `space.colors` (read-only) for space badge token resolution in `picker`.
  - Herdr command invocations: `pane.rename`, `pane.split`, `pane.zoom`, `pane.close`, `terminal.right_click`, `terminal.park`, `space.rename`, `space.close`, `space.new`, `tab.new`, `tab.select`, `tab.close`, `app.settings`, plus dynamic `command` / `action` payloads passed to `confirm`, `prompt`, and `toast`.
- **Allowed deps:**
  - `gpui-kit`: `View`, `div`, `svg`, `image`.
  - `gpui-base`: `v_flex`, `h_flex`, `InputState`, `Input`, `ScrollHandle`.
  - `herdr`: `spaces`, `panes`, `terminals`, `agents`, `knownAgents`, `run`, `exec`, `hc`, `openOverlay`, `closeOverlay`, `props`, `keys`, `theme`, `window`, `shared`, `setShared`, `checking`.
- **Forbidden:**
  - Any reference to browser `localStorage` or `window.localStorage` (`[[architecture]]`).
  - Hardcoded hex color literals outside dynamic `theme()` tokens.
  - Using `v_virtual_list` for interactive rows with click/hover handlers (must use `v_flex().overflow_y_scrollbar().track_scroll(ScrollHandle.new())`).
  - Read-only `git` executions without `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`.
  - Synchronous `cx.notify()`, `setShared()`, or `set_value()` calls inside `render()`.
  - Background probes or timers executing when `checking()` is true.
  - Cross-mod `../` relative imports or unprefixed shared state keys.

## Verification

- `node --check mods/foundry-modals/modals-logic.js && node --check mods/foundry-modals/main.js`
- `node --test tests/foundry-modals.test.mjs`
- `herdr-app check mods/foundry-modals`
