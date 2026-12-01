---
id: submodule-mod-cognivisor-status
type: submodule-design
status: active
title: Cognivisor Status Bar Mod (mods/cognivisor-status)
parent: module-mods
references: [module-layouts]
covers: [workspace-status-bar, agent-counters]
tags: [mod, status-bar, telemetry]
---

## Responsibility

The `submodule-mod-cognivisor-status` provides the bottom `26px` Warp-style workspace telemetry bar (`#status`) in `layouts/cognivisor.json` (`[[module-layouts]]`). Rendering compact `18px` micro-chips (`bg(t.raised)`, dynamic `theme()` tokens), it surfaces host identity, clickable multi-service dirty counts, a quick `Files` panel toggle, active workspace folder / active service scope, Git branch navigation, live agent counters, diagnostic JSON log export, and the command palette trigger.

## Boundary

- **Owns:**
  - Manifest file: `mods/cognivisor-status/mod.json` (`{ "place": "none", "title": "Cognivisor Status" }`).
  - Main view component: `mods/cognivisor-status/main.js` (`CognivisorStatus` extending `View`).
  - Synced shared diagnostics modules (`[[module-shared]]`): `mods/cognivisor-status/diagnostics-logic.js`, `mods/cognivisor-status/diagnostics.js`.
  - Self-contained SVG icon assets: `mods/cognivisor-status/icons/{server,monitor,branch,layers}.svg`.
- **Public surface:**
  - Registered mod identifier: `cognivisor-status`.
  - Layout slot: `#status` (`26px` height) in `layouts/cognivisor.json`.
  - Reactive read-only shared bus consumers (during `render()`):
    - `shared("cognivisor.services")`: Multi-microservice topology and dirty summary.
    - `shared("cognivisor.activeService")`: Active microservice filter for right-cluster scope display.
    - `shared("cognivisor.diagnostics")`: Unread error counter and diagnostic metadata for the `Logs` export chip.
  - Host command dispatches:
    - Services / dirty chip click -> `run("layout.select", { stack: "panel-body", child: "changes" })` + `run("layout.show", { id: "panel" })`.
    - Quick `Files` chip click -> toggles `#files` panel via `layout.hide` or `layout.select` + `layout.show`.
    - Branch chip click -> `run("layout.select", { stack: "panel-body", child: "git" })` + `run("layout.show", { id: "panel" })`.
    - Palette chip click -> `run("app.palette")`.
- **Allowed deps:**
  - `gpui-kit`: `View`, `div`, `svg`.
  - `gpui-base`: `h_flex`, `v_flex`.
  - `herdr`: `spaces`, `agents`, `theme`, `shared`, `run`, `window`, `keys`, `layout`.
- **Forbidden:**
  - Any reference to `localStorage`, browser DOM globals, or non-GPUI elements.
  - Hardcoded hex color literals outside dynamic `theme()` tokens.
  - Mutating `cognivisor.*` shared state or spawning subprocesses (`exec`, `hc`) during status bar rendering.
  - Reading or mutating internal closures of sibling mods.

## Architecture & Interaction Flow

```text
+---------------------------------------------------------------------------------------------------------------+
| [^ Machine] [● 3 services · 2 dirty] [Files]     [folder] [branch main] [● 3 agents · 1 working] [Logs] [Palette Ctrl+P] |
+---------------------------------------------------------------------------------------------------------------+
```

### Telemetry Micro-Chips (`h(18) px(6) gap(4) rounded(4) bg(t.raised)`)

1. **Left Cluster:**
   - **Host / Machine (`#status-machine`):** Displays a `^` indicator in `t.accent` paired with `space?.machine ?? "This computer"`.
   - **Services & Dirty Summary (`#status-services`):** Shown when `shared("cognivisor.services")` matches the active space folder and contains at least one service (`services.length > 0`). Renders a `6px` semantic dot (`t.working` when dirty, `t.done` when clean) with `${services.length} service(s)` (appending `· ${dirtyCount} dirty` when dirty); clicking opens the `#changes` Review drawer.
   - **Quick Files Toggle (`#status-files`):** Toggles the `#files` panel in `#panel-body`, highlighting with `bg(t.selected)` and `t.foreground` when active.
2. **Right Cluster (`ml_auto() gap(5)`):**
   - **Active Workspace Folder / Service (`#status-folder`):** Displays the active scoped service name from `shared("cognivisor.activeService")` (when matching the active space and not `"all"`) or the basename of `space?.folder`.
   - **Active Git Branch (`#status-branch`):** Displays `space?.branch` with `branch.svg`; clicking opens the `#git` history drawer.
   - **Agent Counters (`#status-agents`):** Displays `${agents().length} agent(s)` with a `6px` semantic dot (`t.blocked`, `t.working`, or `t.dim`), appending `· ${workingCount} working` (`t.working`) and `· ${blockedCount} blocked` (`t.blocked`) when nonzero.
   - **Diagnostic Log Export (`#status-diagnostics`):** Preserves `diagnostics.js` JSON export behavior, displaying `"Logs"`, `"Exporting…"`, or an unread error badge (`⚠ N error(s) · Export` in `t.blocked`).
   - **Command Palette (`#palette`):** Displays `"Palette"` alongside the bound global `app.palette` shortcut from `keys()` formatted for `window().platform` (`⌘`/`⌃`/`⇧`/`⌥` on macOS, `Ctrl+`/`Shift+`/`Alt+` on Linux/Windows) and invokes `run("app.palette")` on click.

## Shared Bus Contracts

| Key | Role | Expected Shape |
| :--- | :--- | :--- |
| `cognivisor.services` | Consumer | `{ workspaceRoot?: string, services: Array<{ id, name, relPath, root, workingCount?, dirty? }> }` |
| `cognivisor.activeService` | Consumer | `{ workspaceRoot?: string, serviceId: string, ts: number }` |
| `cognivisor.diagnostics` | Consumer / Reset on Export | `{ errorCount: number, lastErrorMod?: string, lastErrorEvent?: string, lastExportPath?: string, ts: number }` |

## Invariants

1. **Zero `localStorage` Invariant:**
   `mods/cognivisor-status` contains zero `localStorage` references and persists no local state.
2. **Pure GPUI-Kit & Dynamic Theme Tokens:**
   All visual nodes use `gpui-kit` / `gpui-base` primitives (`View`, `div`, `svg`, `h_flex`, `v_flex`) and derive all colors exclusively from `theme()` tokens without hardcoded hex literals.
3. **Read-Only Non-Blocking Telemetry:**
   `CognivisorStatus.render()` performs zero subprocess executions, zero filesystem I/O, and zero `setShared()` mutations, ensuring deterministic frame rendering.
4. **Workspace Isolation:**
   `cognivisor.services` and `cognivisor.activeService` entries are gated against the active space folder (normalized across platforms) when present to prevent cross-workspace leakage.
