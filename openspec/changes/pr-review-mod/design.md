# Design: PR Review Mod (`mods/pr-review`)

## Architecture Overview

`mods/pr-review` follows the established dual-mode GPUI component pattern (`[[submodule-mod-changes-review]]`, `[[submodule-mod-git-history]]`):

1. **Docked Sidebar Panel (`#pr`, `props()?.role !== "viewer"`):**
   - Anchors to the active Space's single Git repository via `resolveRepoRoot` (`git rev-parse --show-toplevel` on `pane.cwd || space.folder`).
   - Lists local and remote branches via lock-free `git for-each-ref --sort=-committerdate --format=%(refname:short)%09%(refname)%09%(objectname:short) refs/heads refs/remotes`.
   - Provides two searchable adaptive dropdowns (via shared `dropdown.js` / `dropdown-logic.js`):
     - **PR branch (`prRef`)**: defaults to the current branch if it is a non-base feature branch, otherwise lets the user select any local or remote branch.
     - **Base branch (`baseRef`)**: auto-detected via `inferPrBaseBranch` (Gitflow hints -> `origin/HEAD` -> priority base refs `origin/{main,master,development,develop,release,ci}` -> local base refs), overridable at any time.
   - Provides a non-blocking **Fetch** button (`git fetch --prune`) to update remote refs without touching the working tree.
   - Computes the PR diff strictly read-only without checkout:
     - `git merge-base <baseRef> <prRef>` -> `mergeBase`
     - `git rev-parse <prRef>` -> `prHash`
     - `git rev-list --count <mergeBase>..<prRef>` -> `commitCount`
     - `git diff --name-status -z --no-renames <mergeBase> <prRef>` + `git diff --numstat -z --no-renames <mergeBase> <prRef>`
   - Renders the changed files list with per-file `Approve` checkboxes, status badges, file-type icons, line stats, and note badges.
   - Renders a bottom **Review Notes** drawer with `Copy MD` (`cx.write_to_clipboard`) and `Send to agent` (`hc send` to `leadTerminal`).

2. **Reusable `#main` PR Review Tab (`props()?.role === "viewer"`):**
   - Single reusable tab per Space (`findPrReviewTabInSpace`), opened or reused via `tab.new` / `tab.rename` / `tab.select`.
   - Top review bar: status badge, file-type icon, file path, `+add`/`-del`, `<prRef> vs <baseRef>` badge, `←`/`→` prev/next navigation, `M/N ✓` progress, Markdown preview toggle (for `.md`/`.mdx`), `↻` reload, and `Approve` / `Approved ✓` (auto-advancing to the next unreviewed file).
   - Virtualized soft-wrapped unified diff viewport (`#pr-diff-viewport`, `#pr-diff-lines`) using `code-wrap.js`, `code-syntax.js`, `markdown-syntax.js`, variable-height windowed slicing, and lazy per-block context expansion (`git show <prRef>:<path>`).
   - Docked side-aware (`old` / `new`) inline comment composer persisting to `shared("pr-review.notes")`.

## Shared State Bus Contracts

- `pr-review.activeDiff`: `Record<spaceId, PrActiveDiffState>`
- `pr-review.selection`: `Record<spaceId, { repoRoot, baseRef, prRef, ts }>`
- `pr-review.reviewed`: `Record<pairKey, Record<filePath, { reviewed: true, fp, reviewedAt }>>`
- `pr-review.notes`: `Record<pairKey, Array<PrReviewNote>>`
- `cognivisor.spaceAgentTabs`: read & deferred-write to preserve active terminal tab identity.

## Lock-Free Git & Performance Safeguards

- Every read-only `git` command prepends `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false` and runs with a bounded timeout (`10000ms`; `30000ms` for explicit user-triggered `git fetch --prune`).
- Zero per-frame allocations when `#pr` panel is hidden (`!visible` short-circuit) or dropdowns are closed (`.when(isOpen, ...)`).
- Never calls `cx.notify()`, `setShared()`, or `set_value()` synchronously inside `render()`.
- All pure logic lives in `mods/pr-review/pr-logic.js` with zero GPUI/Herdr imports so `node --test` verifies it directly.
