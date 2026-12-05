import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  READ_GIT_FLAGS,
  normalizeGitPath,
  basenamePath,
  dirnamePath,
  isHomeDirectoryRoot,
  findLayoutNode,
  isPrPanelVisible,
  resolveSessionAgentTabId,
  resolveWorkspaceFolder,
  resolveWorkspaceCandidates,
  stripRemotePrefix,
  isBaseBranchName,
  parseForEachRefOutput,
  inferBranchBaseHintRefs,
  inferPrBaseBranch,
  pickDefaultPrBranch,
  buildBranchDropdownItems,
  parseNameStatusZ,
  parseNumstatZ,
  mergePrDiffFiles,
  summarizePrDiffStats,
  parseUnifiedDiffLines,
  diffRows,
  annotateDiffGaps,
  expandDiffGapInRows,
  buildVariableRowLayout,
  computeVariableWindowSlice,
  computeDiffScrollOffsetForRow,
  computeDiffScrollbarMetrics,
  resolveDiffWheelDeltaPx,
  buildPrPairKey,
  computePrFileFingerprint,
  reconcilePrReviewedFiles,
  applyPrFileReviewToggle,
  pickNextUnreviewedPrFile,
  countPrReviewedFiles,
  buildPrCommentKey,
  upsertPrNote,
  removePrNote,
  getPrNotesForFile,
  formatPrReviewMarkdown,
  computePrViewerLoadedKey,
  formatPrReviewTabTitle,
  resolvePrMarkdownSourceSpec,
  findActiveAgentFromList,
  resolvePrFileIconSpec,
} from "../mods/pr-review/pr-logic.js";

describe("pr-review: lock-free flags & path helpers", () => {
  it("exports lock-free read flags", () => {
    assert.deepEqual(READ_GIT_FLAGS, [
      "--no-optional-locks",
      "-c", "core.fsmonitor=false",
      "-c", "diff.autoRefreshIndex=false",
    ]);
  });

  it("normalizes git paths and splits basename/dirname", () => {
    assert.equal(normalizeGitPath("src\\auth\\jwt.ts/"), "src/auth/jwt.ts");
    assert.equal(basenamePath("src/auth/jwt.ts"), "jwt.ts");
    assert.equal(dirnamePath("src/auth/jwt.ts"), "src/auth");
    assert.equal(dirnamePath("README.md"), "");
  });

  it("detects home directory roots and resolves workspace folder", () => {
    assert.equal(isHomeDirectoryRoot("/home/nmr"), true);
    assert.equal(isHomeDirectoryRoot("/Users/alice"), true);
    assert.equal(isHomeDirectoryRoot("/home/nmr/Projects/app"), false);

    const space = { id: "s1", folder: "/home/nmr", active: "t1", tabs: [{ id: "t1" }] };
    const panes = [{ id: "p1", tab: "t1", cwd: "/home/nmr/Projects/api" }];
    assert.equal(resolveWorkspaceFolder(space, panes, {}), "/home/nmr/Projects/api");

    const projectSpace = { id: "s2", folder: "/home/nmr/Projects/api", active: "t1", tabs: [{ id: "t1" }] };
    assert.equal(resolveWorkspaceFolder(projectSpace, panes, {}), "/home/nmr/Projects/api");

    const parentSpace = { id: "s3", folder: "/home/nmr/Projects", active: "t1", tabs: [{ id: "t1" }] };
    const candidates = resolveWorkspaceCandidates(parentSpace, panes, {}, "p1");
    assert.deepEqual(candidates, ["/home/nmr/Projects/api", "/home/nmr/Projects"]);
  });

  it("preserves session agent tab id while non-terminal PR review tab is active", () => {
    const space = { id: "s1", active: "t-pr", tabs: [{ id: "t-agent" }, { id: "t-pr" }] };
    const panes = [
      { id: "p1", tab: "t-agent" },
      { id: "p2", tab: "t-pr", mod: "pr-review" },
    ];
    assert.equal(resolveSessionAgentTabId(space, panes, { s1: "t-agent" }), "t-agent");
  });

  it("regression: isPrPanelVisible traverses recursive layout() tree for #panel and #panel-body", () => {
    const tree = {
      id: "root",
      children: [
        {
          id: "workspace",
          children: [
            {
              id: "panel",
              hidden: false,
              children: [
                {
                  id: "panel-body",
                  active: "pr",
                  children: [{ id: "files" }, { id: "changes" }, { id: "pr" }, { id: "git" }],
                },
              ],
            },
          ],
        },
      ],
    };
    assert.equal(findLayoutNode(tree, "panel-body")?.active, "pr");
    assert.equal(isPrPanelVisible(tree), true);

    tree.children[0].children[0].hidden = true;
    assert.equal(isPrPanelVisible(tree), false);

    tree.children[0].children[0].hidden = false;
    tree.children[0].children[0].children[0].active = "changes";
    assert.equal(isPrPanelVisible(tree), false);
  });
});

describe("pr-review: branch parsing & base auto-detection", () => {
  const sampleRefs = [
    "feat/login-flow\trefs/heads/feat/login-flow\ta1b2c3d\t2 hours ago\tAdd OAuth login",
    "main\trefs/heads/main\t1111111\t1 day ago\tRelease v1.0",
    "origin/HEAD\trefs/remotes/origin/HEAD\t1111111\t1 day ago\tRelease v1.0",
    "origin/main\trefs/remotes/origin/main\t1111111\t1 day ago\tRelease v1.0",
    "origin/development\trefs/remotes/origin/development\t2222222\t3 hours ago\tDev head",
    "origin/feat/pr-42\trefs/remotes/origin/feat/pr-42\t3333333\t10 minutes ago\tFix billing edge case",
    "hotfix/urgent-fix\trefs/heads/hotfix/urgent-fix\t4444444\t5 minutes ago\tHotfix crash",
  ].join("\n");

  it("parses for-each-ref output and filters symbolic origin/HEAD", () => {
    const branches = parseForEachRefOutput(sampleRefs);
    assert.equal(branches.length, 6);
    assert.equal(branches.some((b) => b.name === "origin/HEAD"), false);
    const remoteFeat = branches.find((b) => b.name === "origin/feat/pr-42");
    assert.equal(remoteFeat.isRemote, true);
    assert.equal(remoteFeat.remoteName, "origin");
    assert.equal(remoteFeat.shortName, "feat/pr-42");
    assert.equal(remoteFeat.isBase, false);
    assert.equal(stripRemotePrefix("origin/feat/pr-42"), "feat/pr-42");
    assert.equal(isBaseBranchName("origin/development"), true);
    assert.equal(isBaseBranchName("feat/login-flow"), false);
  });

  it("auto-detects base branch using Gitflow hints, origin/HEAD, and priority fallback", () => {
    const branches = parseForEachRefOutput(sampleRefs);
    assert.deepEqual(inferBranchBaseHintRefs("hotfix/urgent-fix").slice(0, 2), ["origin/main", "origin/master"]);
    assert.equal(inferPrBaseBranch(branches, "hotfix/urgent-fix", "origin/development"), "origin/main");
    assert.equal(inferPrBaseBranch(branches, "origin/feat/pr-42", "origin/main"), "origin/development");

    const mainOnly = branches.filter((b) => b.name !== "origin/development");
    assert.equal(inferPrBaseBranch(mainOnly, "origin/feat/pr-42", "origin/main"), "origin/main");
  });

  it("picks default PR branch only when current branch is a non-base branch", () => {
    const branches = parseForEachRefOutput(sampleRefs);
    assert.equal(pickDefaultPrBranch(branches, "feat/login-flow", "origin/development"), "feat/login-flow");
    assert.equal(pickDefaultPrBranch(branches, "main", "origin/main"), "");
  });

  it("builds grouped dropdown items for PR and Base roles", () => {
    const branches = parseForEachRefOutput(sampleRefs);
    const prItems = buildBranchDropdownItems(branches, {
      role: "pr",
      selectedRef: "origin/feat/pr-42",
      otherRef: "origin/development",
      currentBranch: "feat/login-flow",
    });
    assert.equal(prItems[0].type, "section");
    assert.equal(prItems[0].label, "Local Branches");
    const selectedOpt = prItems.find((i) => i.value === "origin/feat/pr-42");
    assert.equal(selectedOpt.selected, true);

    const baseItems = buildBranchDropdownItems(branches, {
      role: "base",
      selectedRef: "origin/development",
      otherRef: "origin/feat/pr-42",
    });
    assert.equal(baseItems[0].label, "Base Branches");
  });
});

describe("pr-review: diff parsing, gaps & virtualization", () => {
  it("parses name-status -z and numstat -z and merges descriptors", () => {
    const ns = parseNameStatusZ("M\x00src/app.ts\x00A\x00src/new.md\x00D\x00old.txt\x00");
    const num = parseNumstatZ("12\t3\tsrc/app.ts\x0020\t0\tsrc/new.md\x00-\t-\told.txt\x00");
    const files = mergePrDiffFiles(ns, num, {
      mergeBase: "aaa111",
      prHash: "bbb222",
      baseRef: "origin/main",
      prRef: "origin/feat/x",
    });
    assert.equal(files.length, 3);
    assert.equal(files[0].path, "old.txt");
    assert.equal(files[0].binary, true);
    assert.equal(files[1].path, "src/app.ts");
    assert.equal(files[1].add, 12);
    assert.equal(files[1].del, 3);
    assert.deepEqual(summarizePrDiffStats(files), { count: 3, add: 32, del: 3 });
  });

  it("parses unified diff rows with syntax tokens and expands context gaps", () => {
    const raw = [
      "diff --git a/src/a.js b/src/a.js",
      "index 111..222 100644",
      "--- a/src/a.js",
      "+++ b/src/a.js",
      "@@ -5,3 +5,4 @@ function test() {",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      "+const z = x + y;",
    ].join("\n");
    const rows = diffRows(parseUnifiedDiffLines(raw), "src/a.js");
    assert.equal(rows[0].kind, "hdr");
    assert.equal(rows[1].kind, "ctx");
    assert.equal(rows[2].kind, "del");
    assert.equal(rows[2].oldLine, 6);
    assert.equal(rows[3].kind, "add");
    assert.equal(rows[3].newLine, 6);
    assert.ok(Array.isArray(rows[3].tokens));

    const withGaps = annotateDiffGaps(rows, 10);
    assert.equal(withGaps[0].kind, "gap");
    assert.equal(withGaps[0].fromNew, 1);
    assert.equal(withGaps[0].toNew, 4);
    assert.equal(withGaps[withGaps.length - 1].kind, "gap");

    const sourceLines = Array.from({ length: 10 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    const expanded = expandDiffGapInRows(withGaps, withGaps[0].gapId, sourceLines, "src/a.js");
    assert.equal(expanded[0].kind, "ctx");
    assert.equal(expanded[0].newLine, 1);
    assert.equal(expanded[3].newLine, 4);
  });

  it("computes variable-height layout slices and scrollbar metrics", () => {
    const layout = buildVariableRowLayout([20, 40, 20, 20, 60]);
    assert.equal(layout.totalHeight, 160);
    const slice = computeVariableWindowSlice(layout, 25, 60, 1);
    assert.equal(slice.start, 0);
    assert.ok(slice.end >= 4);
    assert.equal(computeDiffScrollOffsetForRow(layout, 4, 60), 85);
    const sb = computeDiffScrollbarMetrics(1000, 200, 400);
    assert.equal(sb.visible, true);
    assert.ok(sb.thumbTop > 0);
    assert.equal(resolveDiffWheelDeltaPx({ delta_y: -3, delta_mode: "lines" }, 24), 72);
  });
});

describe("pr-review: checklist, inline notes, markdown export & helpers", () => {
  const files = [
    { path: "a.ts", status: "M", add: 5, del: 1, binary: false, mergeBase: "m1", prHash: "p1" },
    { path: "b.md", status: "A", add: 10, del: 0, binary: false, mergeBase: "m1", prHash: "p1" },
    { path: "c.ts", status: "D", add: 0, del: 8, binary: false, mergeBase: "m1", prHash: "p1" },
  ];

  it("tracks file approvals, invalidates on fingerprint change, and picks next unreviewed", () => {
    const pairKey = buildPrPairKey("/repo", "origin/main", "origin/feat/1");
    assert.equal(pairKey, "/repo::origin/main::origin/feat/1");

    let rev = applyPrFileReviewToggle({}, files[0], true, 1000);
    assert.equal(rev["a.ts"].reviewed, true);
    assert.equal(rev["a.ts"].fp, computePrFileFingerprint(files[0]));
    assert.deepEqual(countPrReviewedFiles(files, rev), { reviewed: 1, total: 3 });

    const next = pickNextUnreviewedPrFile(files, "a.ts", rev);
    assert.equal(next.path, "b.md");

    // Simulate new PR commit changing a.ts
    const updatedFiles = [
      { ...files[0], prHash: "p2", add: 9 },
      files[1],
      files[2],
    ];
    const reconciled = reconcilePrReviewedFiles(rev, updatedFiles);
    assert.equal(reconciled.changed, true);
    assert.equal(reconciled.reviewed["a.ts"], undefined);
  });

  it("upserts, removes, and formats side-aware inline PR review notes to Markdown", () => {
    let notes = upsertPrNote([], {
      file: "src/auth.ts",
      line: 14,
      side: "old",
      text: "Was this token check intentionally removed?",
      snippet: "if (!token) return false;",
      ts: 100,
    });
    notes = upsertPrNote(notes, {
      file: "src/auth.ts",
      line: 14,
      side: "new",
      text: "Handle null user here",
      snippet: "const id = user.id;",
      ts: 200,
    });
    assert.equal(getPrNotesForFile(notes, "src/auth.ts").length, 2);

    const md = formatPrReviewMarkdown({
      repoName: "auth-api",
      prRef: "origin/feat/oauth",
      baseRef: "origin/main",
      mergeBase: "a1b2c3d4e5",
      notes,
    });
    assert.match(md, /## PR Review: `origin\/feat\/oauth` → `origin\/main` \(auth-api\)/);
    assert.match(md, /Merge-base: `a1b2c3d`/);
    assert.match(md, /Line 14 \(removed line\)/);
    assert.match(md, /Handle null user here/);

    notes = removePrNote(notes, buildPrCommentKey("src/auth.ts", 14, "old"));
    assert.equal(notes.length, 1);
  });

  it("resolves viewer loaded key, tab title, markdown preview spec, agent priority, and icons", () => {
    assert.equal(
      computePrViewerLoadedKey({ requestSeq: 2, openFileKey: "a.ts", mergeBase: "m1", prHash: "p1", expanded: false }),
      "2|a.ts|m1|p1|0"
    );
    assert.equal(formatPrReviewTabTitle({ path: "src/jwt.ts" }, "origin/feat/auth"), "PR: jwt.ts");

    const mdNew = resolvePrMarkdownSourceSpec({ path: "README.md", status: "M" }, "m1", "origin/feat/docs");
    assert.equal(mdNew.available, true);
    assert.equal(mdNew.gitSpec, "origin/feat/docs:README.md");

    const mdDel = resolvePrMarkdownSourceSpec({ path: "OLD.md", status: "D" }, "m1", "origin/feat/docs");
    assert.equal(mdDel.available, true);
    assert.equal(mdDel.gitSpec, "m1:OLD.md");
    assert.ok(mdDel.noticeBanner.length > 0);

    const agent = findActiveAgentFromList({
      sessionTabId: "t1",
      flows: { t1: { leadTerminal: "agent-lead" } },
      allAgents: [
        { address: "agent-runner", labels: { foundryRunner: "true" } },
        { address: "agent-lead", labels: {} },
      ],
    });
    assert.equal(agent.address, "agent-lead");

    const tsIcon = resolvePrFileIconSpec("src/index.ts");
    assert.equal(tsIcon.path, "mods/pr-review/icons/file-types/typescript.svg");
    assert.equal(tsIcon.colorKey, "accent");
  });
});
