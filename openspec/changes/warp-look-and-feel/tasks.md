# Tasks: Warp-Style Full-Window Visual Redesign

## Phase 1: Layout & Governance Foundation
- [x] 1.1 Create OpenSpec proposal (`openspec/changes/warp-look-and-feel/proposal.md` and `tasks.md`)
- [x] 1.2 Redesign `layouts/cognivisor.json` with full-width `#tabs` (36px), `#workspace` row (`#sidebar` + edge-to-edge `#work-body`), hover-revealed `#main` pane headers with `veil`, and full-width `#status` (26px)

## Phase 2: New Custom Chrome Mods
- [x] 2.1 Build `mods/cognivisor-sidebar` (`mod.json`, `sidebar-logic.js`, `main.js`, `SPEC.md`) replacing `workspace-chrome`, `spaces`, and `agents` with Warp Drive header, uppercase `SPACES`/`AGENTS` sections, dense `26px` rows, `v_virtual_list`, lock-free git, zero `localStorage`, and compact `36px` footer
- [x] 2.2 Centralize pane split/zoom/close actions in `cognivisor-tabs` right-click tab context menu (`tabMenu: true`) and remove in-pane header overlays from `#main` across all views

## Phase 3: Top Bar, Bottom Bar & Shared Dropdown Redesign
- [x] 3.1 Redesign `mods/cognivisor-tabs/main.js` as a full-width `36px` Warp top bar (`[|]` sidebar toggle, `[::]` picker, flush hairline-separated flat tabs, `+ ▾`, compact right-side Search/`Files`/`Review`/`Git` toggles)
- [x] 3.2 Redesign `mods/cognivisor-status/main.js` as a full-width `26px` Warp bottom bar with micro-chips (`bg(t.raised)`, `rounded(4)`)
- [x] 3.3 Refine `shared/dropdown.js` to Warp-density flat triggers and compact popovers, and sync via `scripts/sync-shared.mjs`

## Phase 4: Right-Side Inspector Panels & Viewer Tabs
- [x] 4.1 Restyle `mods/files-search` (`panel-controller.js`, `viewer-controller.js`, `overlay-controller.js`) for flush docked docking, edge-to-edge code viewer, and tighter command-palette overlay
- [x] 4.2 Restyle `mods/changes-review/main.js` for flush docked review drawer and edge-to-edge diff viewer
- [x] 4.3 Restyle `mods/git-history/main.js` for flush docked commit graph and edge-to-edge commit diff viewer

## Phase 5: Specs, Installer, Tests & Verification
- [x] 5.1 Update `scripts/sync-shared.mjs`, `install.sh`, `layouts/SPEC.md`, `mods/SPEC.md`, and `architecture.md`
- [x] 5.2 Add unit tests (`tests/cognivisor-sidebar.test.mjs`, `tests/cognivisor-pane.test.mjs`) and verify all existing tests
- [x] 5.3 Run full verification gate (`npm test`, `herdr-app check` on all 7 mods, `sync-shared.mjs --check`, `node --check`, `bash -n install.sh`, JSON integrity)
