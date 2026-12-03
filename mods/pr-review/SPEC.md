---
id: submodule-mod-pr-review
type: submodule-design
status: active
title: PR Review Mod (mods/pr-review)
parent: module-mods
references: [module-layouts, module-shared]
covers: [pr-branch-diff-viewer, zero-checkout-comparison, branch-dropdown-selectors, base-branch-auto-detection, per-file-review-checklist, inline-pr-review-notes, clipboard-markdown-export, lead-terminal-dispatch, markdown-rendered-preview]
tags: [mod, git, pr-review, code-review, diff-viewer, cognivisor]
---

## Responsibility

The `submodule-mod-pr-review` provides a single-repository Pull Request branch-vs-base diff reviewer scoped to the active project folder (`space.folder` / `pane.cwd`). Operating in two synchronized view modes sharing the same component—the docked `#pr` sidebar in the Herdr `#panel-body` stack and a single reusable non-terminal **PR Review tab** (`props.role === "viewer"`) opened in `#main`—it lets developers pick any local or remote PR branch and compare it against an auto-detected (or manually selected) base branch without checking out branches or mutating the working tree (`git merge-base <baseRef> <prRef>` + lock-free `git diff <mergeBase> <prRef>`), optionally fetch remote refs (`git fetch --prune`), inspect full-width soft-wrapped diffs with syntax highlighting, per-block context expansion, and Markdown preview, approve files via `Approve` / `Approved ✓` with automatic advancement to the next unreviewed file, and collect side-aware inline review notes that can be copied as Markdown to the clipboard or dispatched directly to the active AI agent (`leadTerminal`).

## Boundary

- **Owns:**
  - Manifest file: `mods/pr-review/mod.json` (`{ "place": "none", "title": "PR Review" }`).
  - Dual-mode component: `mods/pr-review/main.js` (`renderPanel` for `#pr` sidebar, `renderViewer` for `role: "viewer"` PR Review tab in `#main`).
  - Pure branch-parsing, base-branch auto-detection, diff/hunk parsing, variable-height virtualization math, context expansion, review checklist/fingerprinting, inline note/Markdown formatting, & file-type icon helpers: `mods/pr-review/pr-logic.js`.
  - Synced shared modules (`[[module-shared]]`):
    - `mods/pr-review/code-wrap.js`
    - `mods/pr-review/code-syntax.js`
    - `mods/pr-review/markdown-syntax.js`
    - `mods/pr-review/markdown-view-logic.js`
    - `mods/pr-review/markdown-view.js`
    - `mods/pr-review/dropdown-logic.js`
    - `mods/pr-review/dropdown.js`
    - `mods/pr-review/diagnostics-logic.js` & `mods/pr-review/diagnostics.js`
  - Icon assets: `mods/pr-review/icons/*.svg` and `mods/pr-review/icons/file-types/*.svg`.
  - Type definitions and compiler configuration: `gpui-kit.d.ts`, `jsconfig.json`.
- **Public surface:**
  - Registered mod identifier: `pr-review` (docked panel when `props()?.role !== "viewer"`; full-pane PR Review tab when created with `props: { role: "viewer", spaceId, sourceTabId }`).
  - Layout slot: `#panel-body` child `pr` in `layouts/cognivisor.json`; `#main` tab via `run("tab.new" | "tab.rename" | "tab.select")`.
  - Host IPC: Outbound review notes dispatched through `hc(["send", "--json", agent.address, message])` or copied to clipboard via `cx.write_to_clipboard(markdown)`.
  - Shared state bus:
    - `pr-review.activeDiff`: `Record<spaceId, PrActiveDiffState>` coordinating the single reusable `#main` PR Review tab per Space.
    - `pr-review.selection`: `Record<spaceId, { repoRoot, baseRef, prRef, ts }>` remembering selected branches per Space.
    - `pr-review.reviewed`: `Record<pairKey, Record<filePath, { reviewed: true, fp, reviewedAt }>>` storing per-file approvals for `(repoRoot, baseRef, prRef)`.
    - `pr-review.notes`: `Record<pairKey, Array<PrReviewNote>>` synchronizing side-aware (`old` | `new`) inline notes between the PR Review tab and `#pr`.
    - Reads and defers updates to `cognivisor.spaceAgentTabs` (`Record<spaceId, tabId>`) so switching to the non-terminal PR Review tab preserves lead-agent resolution.
- **Allowed deps:**
  - `gpui-kit`: `View`, `div`, `svg`.
  - `gpui-base`: `v_flex`, `h_flex`, `InputState`, `Input`, `TextareaState`, `Textarea`, `TextView` (via `markdown-view.js`), `Scrollbar`, `ScrollHandle`.
  - `herdr`: `props`, `run`, `spaces`, `panes`, `focused`, `agents`, `terminals`, `exec`, `theme`, `settings`, `notify`, `hc`, `layout`, `shared`, `setShared`, `window`.
- **Forbidden:**
  - Any usage of `localStorage` or browser DOM APIs.
  - Calling `cx.notify()`, `setShared()`, or mutating inputs synchronously inside `render()`.
  - Executing checkout, merge, rebase, reset, stash, or any working-tree-mutating Git command (only read-only lock-free Git commands and explicit user-triggered `git fetch --prune` are permitted).
  - Executing read-only Git commands without `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`.
  - Spawning duplicate PR Review tabs in the same Space (`findPrReviewTabInSpace` reuses the existing tab via `tab.rename` + `tab.select`).
  - Hardcoded color hex values ignoring `theme()`, `settings()`, or `layout()`.
  - Multi-service scanning across sibling repositories outside the active project repository.

## Architecture & Interaction Flow

```text
Docked Sidebar (#pr, role !== "viewer")               Main PR Review Tab (#pr-review-tab-viewer, role === "viewer")
+--------------------------------------------+       +--------------------------------------------------------------------+
| PR Review [repo] [N files] [M/N ✓] [Fetch] |       | [M] file.svg  path/to/file.ext +12 -3 [feat/x vs origin/main]      |
+--------------------------------------------+       | [<-][2/7][->] [3/7 ✓] [MD] [↻] [Approve] (or [Approved ✓])         |
| PR:   [origin/feat/auth-flow           ▾ ] |       +--------------------------------------------------------------------+
| Base: [origin/main                     ▾ ] |       | Virtualized Wrapped Unified Diff Viewer (#pr-diff-lines)           |
| 4 commits · merge-base a1b2c3d      +84 -19|       |   Line 14  - console.log(prev);   [old side comment]               |
+--------------------------------------------+       |   Line 14  + logger.info(next);   [new side comment]               |
| Changed Files List (#pr-files-list)        | ----> |   +--------------------------------------------------------------+ |
|   [✓] M  src/jwt.ts                 +12 -3 | click |   | Docked Comment Composer -> shared("pr-review.notes")           | |
|   [ ] A  src/LoginModal.ts          +45 -0 |       |   +--------------------------------------------------------------+ |
+--------------------------------------------+       +--------------------------------------------------------------------+
| Notes (N)                                  | <---- synced via pr-review.notes[pairKey]
|   • jwt.ts:14 Verify log level          ×  |
|   [Clear]       [Copy MD] [Send to agent]  |
+--------------------------------------------+
```

## Invariants

1. **Zero-Checkout & Lock-Free Reads:** Every read-only Git command prepends `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false` and uses a bounded `10000ms` timeout. Working-tree files and `HEAD` are never modified.
2. **Adaptive Searchable Dropdowns:** Both PR branch and Base branch selectors reuse `shared/dropdown.js` + `shared/dropdown-logic.js` (`computeDropdownMetrics`, `filterDropdownItems`) with zero allocations when closed.
3. **Virtualized Soft-Wrapped Diff & Markdown Preview:** Diff rows are pre-tokenized once using `code-syntax.js` and `markdown-syntax.js`, soft-wrapped with `code-wrap.js` (`WeakMap` cached, `16ms` resize coalesce), sliced via variable-height virtualization, and support lazy per-block context expansion and on-demand rendered Markdown preview (`git show <prRef>:<path>` or `<mergeBase>:<oldPath>` for deleted files).
4. **Zero `localStorage`, Zero Hidden Allocations & Non-Reentrant Renders:** Short-circuit `renderPanel()` when `!visible`; defer all refreshes, `spaceAgentTabs` updates, and viewer diff loads via `cx.timer.after(0, ...)`.
