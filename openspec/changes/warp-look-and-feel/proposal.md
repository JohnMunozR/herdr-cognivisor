---
id: change-warp-look-and-feel
type: task-spec
status: active
title: Warp-Style Full-Window Visual Redesign for Cognivisor
parent: architecture
references: [module-layouts, module-mods, module-shared]
covers: [layout-topology, warp-ui-chrome, custom-sidebar-mod, custom-pane-mod, dynamic-theme-tokens]
tags: [openspec, ui, warp, layout, mods]
---

# Proposal: Warp-Style Full-Window Visual Redesign

## Summary

Redesign the entire Herdr Cognivisor window (`layouts/cognivisor.json`, all 5 existing mods, `shared/dropdown.js`, and 2 new custom mods replacing Herdr's built-in sidebar and pane header mods) to achieve a crisp, edge-to-edge Warp-inspired look and feel while preserving 100% of existing Cognivisor and Herdr workspace functionality and adapting dynamically to any active Herdr `theme()`.

## Motivation

The current `cognivisor` layout inherits Herdr's default card-and-gutter aesthetic (`padding: 8`, `gap: 8`, `radius: 10`, bulky `42px` pill tab bar starting after the sidebar, `30px` always-visible pane headers, `69px` sidebar footer, and built-in `workspace-chrome`/`spaces`/`agents`/`pane` mods). Moving to a full-width `36px` flush tab bar, zero-gutter edge-to-edge workspace with `1px` `border` hairlines, compact Warp Drive-inspired left sidebar, hover-revealed `26px` pane overlay bars with unfocused `veil` dimming, flush right-side inspector drawers, and a `26px` micro-chip status bar maximizes terminal real estate and creates a cohesive Warp-like visual hierarchy.

## Impact Analysis

### Layout Blocks (`layouts/cognivisor.json`)
- **`#root`**: Switches from `type: "row"` to `type: "column"` (`resizable: false`, `background: "background"`, `divider: { width: 1, color: "border" }`) so `#tabs` (`36px`) and `#status` (`26px`) span the full window width.
- **`#workspace` (new middle `row`)**: Contains `#sidebar` (`244px`, `min: 44`, `max: 420`, `background: "chrome"`) and `#work-body` (`padding: 0`, `gap: 0`).
- **`#sidebar`**: Replaces built-in `workspace-chrome`, `spaces`, and `agents` with `cognivisor-sidebar` (`props.role: "header" | "spaces" | "agents" | "footer"`). Preserves `#brand` (`window_drag: true`), `#spaces`, `#agents`, and `#sidebar-footer`.
- **`#main`**: Retains `lone: true`, switches to headerless edge-to-edge split frames (`gap: 1`, `radius: 0`, `veil: 0.25`, `background: "border"` on `#main` for single-pixel split dividers). Pane split, zoom, and close actions are consolidated into `cognivisor-tabs`'s right-click tab context menu (`tabMenu: true`) across all views so no pane overlay ever obstructs terminal output or viewer toolbars.
- **`#panel` / `#panel-body`**: Preserves exact child IDs `"files"`, `"changes"`, `"git"` and `type: "stack"` mutual exclusion; docked panels drop floating `rounded(10)` card borders for flush edge-to-edge docking.
- **`#files-indexer`**: Preserved unchanged (`px: 0`, unhidden).

### Shared-State Bus Keys
- **Preserved unchanged:** `cognivisor.services`, `cognivisor.activeService`, `cognivisor.flows`, `cognivisor.spacePanels`, `cognivisor.spaceAgentTabs`, `cognivisor.openFileTabs`, `cognivisor.reviewNotes`, `cognivisor.diagnostics`, `files-search.*`, `changes-review.*`, `git-history.*`.
- **New/migrated keys (zero `localStorage`):**
  - `cognivisor.sidebar`: `{ foldedMachines?: Record<string, boolean>, reconnectingMachines?: Record<string, number>, width?: number }` (replaces built-in `spaces` `localStorage` keys).
  - `cognivisor.agentsState`: `{ sort?: "priority" | "grouped", changed?: Record<string, number> }` (replaces built-in `agents` `localStorage` keys while reading `shared("agents.sort")` as fallback).
  - `space.colors` (read/written deferred outside `render()` for palette continuity with Herdr).

### Backwards Compatibility
- Herdr's shipped immutable layouts (`main.json`, `terminals.json`, `win98.json`) and shipped mods under `~/.config/herdr-app/mods/` remain untouched.
- `keys.json` shortcuts (`ctrl-p`, `alt-f` → `mod.open:files-search`) remain identical.
- `#panel-body` stack child IDs (`files`, `changes`, `git`) and `layout.show`/`layout.hide`/`layout.select` command targets remain 100% backwards-compatible.
- All UI colors derive exclusively from `theme()` tokens (zero hardcoded hex values).
