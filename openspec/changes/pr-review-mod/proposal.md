# Proposal: PR Review Mod (`mods/pr-review`)

## Summary

Add a dedicated single-repository Pull Request branch-comparison module (`mods/pr-review`) to Herdr Cognivisor. Developers reviewing a PR select the PR branch (local or remote) and base branch (auto-detected with manual override) inside the active workspace repository, optionally run `git fetch --prune`, and inspect all PR changes using the same full-width soft-wrapped diff viewer, file-level `Approve` / `Approved ✓` checklist, Markdown preview toggle, and side-aware inline review notes experience as `changes-review`—without ever switching branches or touching the working tree.

## Motivation

Reviewing someone else's PR currently requires either switching branches (`git checkout`), inspecting diffs in a web browser, or manually running `git diff base...branch` in a terminal. `changes-review` is intentionally scoped to the developer's active multi-repo session work. A dedicated single-repo `pr-review` module lets developers stay on their current branch while reviewing any local or remote PR branch with structured inline notes that can be copied as Markdown (for GitHub/GitLab/Bitbucket) or dispatched directly to the active AI agent (`hc send`).

## Impact Analysis

- **Layout blocks (`layouts/cognivisor.json`):**
  - Adds a 4th leaf block `{ "id": "pr", "type": "block", "content": { "mod": "pr-review" } }` inside `#panel-body` (`type: "stack"`).
  - Existing blocks (`files`, `changes`, `git`) and default `active: "files"` remain unchanged.
- **Top tab bar (`mods/cognivisor-tabs`):**
  - Adds `{ id: "pr", label: "PR", icon: "mods/cognivisor-tabs/icons/pr.svg" }` to `PANEL_DEFS` (`Files | Review | PR | Git`).
  - Extends `classifyViewerTab` in `tab-logic.js` to recognize `mod === "pr-review"` tabs with `pr.svg` and accent tint.
  - `cognivisor.spacePanels` automatically supports `"pr"` via `resolveSpacePanelTarget(stored, enabled)`.
- **Shared state keys:**
  - Introduces strictly namespaced mod-private keys: `pr-review.activeDiff`, `pr-review.selection`, `pr-review.reviewed`, `pr-review.notes`.
  - Reads/defers updates to `cognivisor.spaceAgentTabs` (preserving lead agent tab resolution while viewing the non-terminal PR Review tab).
  - Zero changes to existing `changes-review.*`, `git-history.*`, or `files-search.*` schemas.
- **Shared modules (`shared/`, `scripts/sync-shared.mjs`, `install.sh`):**
  - Reuses canonical `code-wrap.js`, `code-syntax.js`, `markdown-syntax.js`, `markdown-view-logic.js`, `markdown-view.js`, `dropdown-logic.js`, `dropdown.js`, `diagnostics-logic.js`, and `diagnostics.js` via `SHARED_TARGETS` and `install.sh`.
- **Backwards compatibility:**
  - Fully backwards-compatible; existing layouts, keybindings, and persisted `cognivisor.spacePanels` values continue working unchanged.
