# Tasks: PR Review Mod (`mods/pr-review`)

## Phase 1: Specs & Contracts
- [x] Create `openspec/changes/pr-review-mod/{proposal,design,tasks}.md`
- [ ] Create `mods/pr-review/SPEC.md` (`submodule-mod-pr-review`)
- [ ] Update `mods/SPEC.md`, `layouts/SPEC.md`, `mods/cognivisor-tabs/SPEC.md`, and `AGENTS.md`

## Phase 2: Pure Logic & Unit Tests
- [ ] Implement `mods/pr-review/pr-logic.js` (branch parsing, base auto-detection, diff/numstat/hunk parsing, syntax/wrap layout helpers, context expansion, review checklist & fingerprints, inline notes & Markdown formatter, file-type icon resolution)
- [ ] Add `tests/pr-review-logic.test.mjs` covering all pure helpers and edge cases

## Phase 3: GPUI Mod Implementation & Assets
- [ ] Create `mods/pr-review/mod.json`, `jsconfig.json`, `gpui-kit.d.ts`, and self-contained icons (`icons/*.svg`, `icons/file-types/*.svg`)
- [ ] Implement `mods/pr-review/main.js` (dual-mode docked `#pr` panel + reusable `#main` PR Review tab with branch dropdowns, fetch, virtualized diff viewer, Markdown preview, Approve/Approved, inline notes, Copy MD, Send to agent)

## Phase 4: Integration & Sync
- [ ] Register `mods/pr-review/*` in `scripts/sync-shared.mjs` and run `node scripts/sync-shared.mjs`
- [ ] Add `pr` block to `layouts/cognivisor.json`
- [ ] Add `PR` panel toggle and `pr-review` viewer tab classification to `mods/cognivisor-tabs/{main.js,tab-logic.js,icons/pr.svg}` + update `tests/cognivisor-tabs-logic.test.mjs`
- [ ] Update `install.sh` (`MODS` array and shared-file sync conditionals)

## Phase 5: Verification
- [ ] `npm test`
- [ ] `for d in mods/*/; do herdr-app check "$d" || exit 1; done`
- [ ] `node scripts/sync-shared.mjs --check`
- [ ] `for f in mods/*/*.js shared/*.js; do node --check "$f" || exit 1; done`
- [ ] `bash -n install.sh`
- [ ] JSON structure integrity check on `package.json`, `layouts/cognivisor.json`, `keys.json`
