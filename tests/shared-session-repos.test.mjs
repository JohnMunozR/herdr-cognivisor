import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  selectVisibleSessionRepoRoots,
  selectSnapshotCandidateRepos,
  selectRelevantDeferredRepos,
  resolveSessionWorktreeBindings,
  normalizeTranscriptForMatching,
  MAX_TRANSCRIPT_MATCH_CHARS,
  WORKTREE_MAIN_OVERRIDE,
} from "../shared/session-repos-logic.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("shared session-repos-logic & cross-mod sync parity", () => {
  test("shared/session-repos-logic.js stays byte-identical across consuming mods and free of host imports", () => {
    const canonical = readFileSync(resolve(ROOT, "shared/session-repos-logic.js"), "utf8");
    assert.equal(/\bfrom\s+["'](?:gpui-kit|gpui-base|herdr)["']/.test(canonical), false);
    for (const target of [
      "mods/files-search/session-repos-logic.js",
      "mods/changes-review/session-repos-logic.js",
      "mods/git-history/session-repos-logic.js",
    ]) {
      const copy = readFileSync(resolve(ROOT, target), "utf8");
      assert.equal(copy, canonical, `${target} must match shared/session-repos-logic.js verbatim`);
    }
  });

  test("selectVisibleSessionRepoRoots returns only current repo + session-modified repos (never unrelated siblings)", () => {
    const ws = "C:\\Dev\\Global66\\ms-company";
    const discovered = [
      "C:/Dev/Global66/ms-company",
      "C:/Dev/Global66/ms-beneficiary",
      "C:/Dev/Global66/ms-card",
      "C:/Dev/Global66/ms-wallet",
      "C:/Dev/Global66/ms-multi-transaction",
      "C:/Dev/Global66/pg-bmb4500-prod",
    ];

    // Case 1: No sibling repos modified in this session -> ONLY current repo
    const onlyCurrent = selectVisibleSessionRepoRoots({
      workspaceRoot: ws,
      discoveredRoots: discovered,
      paneCwds: [ws],
      sessionServices: [],
      sessionRepos: [],
      isWindows: true,
    });
    assert.deepEqual(onlyCurrent, ["C:/Dev/Global66/ms-company"]);

    // Case 2: One sibling repo (`ms-card`) modified in this session -> current repo + ms-card only
    const withSessionMod = selectVisibleSessionRepoRoots({
      workspaceRoot: ws,
      discoveredRoots: discovered,
      paneCwds: [ws],
      sessionServices: [{ root: "C:/Dev/Global66/ms-card", workingCount: 2 }],
      sessionRepos: ["C:/Dev/Global66/ms-card"],
      isWindows: true,
    });
    assert.deepEqual(withSessionMod, [
      "C:/Dev/Global66/ms-company",
      "C:/Dev/Global66/ms-card",
    ]);
  });

  test("selectVisibleSessionRepoRoots respects worktree shadowing and replaces main repo with active worktree", () => {
    const mainWin = "C:/Dev/Global66/ms-company";
    const wtWin = "C:/Dev/Global66/ms-company-BMB-4570";
    const cardWin = "C:/Dev/Global66/ms-card";

    const wtRes = resolveSessionWorktreeBindings({
      workspaceRoot: mainWin,
      paneCwds: [mainWin],
      linkedWorktreesByMain: new Map([
        [mainWin.toLowerCase(), [{ root: wtWin, name: "ms-company-BMB-4570", mainRepoRoot: mainWin }]],
      ]),
      persistedBindings: { [mainWin]: { root: wtWin, mode: "auto" } },
      isWindows: true,
    });

    const visible = selectVisibleSessionRepoRoots({
      workspaceRoot: mainWin,
      discoveredRoots: [mainWin, cardWin],
      paneCwds: [mainWin],
      sessionServices: [{ root: cardWin, workingCount: 1 }],
      sessionRepos: [mainWin, wtWin, cardWin],
      activeWorktreeRoots: wtRes.activeWorktreeRoots,
      shadowedMainRoots: wtRes.shadowedMainRoots,
      isWindows: true,
    });

    assert.deepEqual(visible, [wtWin, cardWin]);
    assert.equal(visible.includes(mainWin), false, "shadowed main repo must never appear in visible roots");
  });

  test("selectVisibleSessionRepoRoots supports multi-repo container workspace without leaking external siblings", () => {
    const container = "/ws/platform";
    const visible = selectVisibleSessionRepoRoots({
      workspaceRoot: container,
      discoveredRoots: [
        "/ws/platform/svc-a",
        "/ws/platform/svc-b",
        "/ws/other-unrelated",
      ],
      paneCwds: [container],
      sessionServices: [],
      sessionRepos: [],
      isWindows: false,
    });
    assert.deepEqual(visible, ["/ws/platform/svc-a", "/ws/platform/svc-b"]);
  });

  test("regression: files-search and git-history enforce shared session scoping without sibling dumps", () => {
    const filesCtrl = readFileSync(resolve(ROOT, "mods/files-search/panel-controller.js"), "utf8");
    assert.match(filesCtrl, /from\s+["']\.\/session-repos-logic\.js["']/);
    assert.match(filesCtrl, /selectSnapshotCandidateRepos\(/);
    assert.match(filesCtrl, /resolveSessionWorktreeBindings\(/);

    const gitMain = readFileSync(resolve(ROOT, "mods/git-history/main.js"), "utf8");
    assert.match(gitMain, /from\s+["']\.\/session-repos-logic\.js["']/);
    assert.match(gitMain, /selectVisibleSessionRepoRoots\(/);
    assert.equal(gitMain.includes("freshBus.candidates"), false, "git-history must not dump all bus.candidates siblings into repo picker");
    assert.equal(gitMain.includes("scanRoot(parentDir"), false, "git-history must not scan parentDir for unrelated sibling repos");

    // Sanity check manual override constant exported cleanly
    assert.equal(WORKTREE_MAIN_OVERRIDE, "__main__");
    const emptyPart = selectSnapshotCandidateRepos([]);
    assert.deepEqual(emptyPart, { primary: [], corePrimary: [], secondaryPrimary: [], deferred: [] });
  });

  test("regression: normalizeTranscriptForMatching clamps oversized transcripts and selectRelevantDeferredRepos scales across 100 siblings without RegExp churn", () => {
    const hugePrefix = "x".repeat(250_000) + "\n";
    const tail = "Edited C:\\Dev\\Global66\\ms-card\\src\\CardService.java\n";
    const hugeTranscript = hugePrefix + tail;
    const norm = normalizeTranscriptForMatching(hugeTranscript, true);
    assert.equal(norm.length, MAX_TRANSCRIPT_MATCH_CHARS);
    assert.equal(norm.includes("c:/dev/global66/ms-card/src/cardservice.java"), true);

    const siblings = Array.from({ length: 100 }, (_, i) => ({
      id: `../svc-${i}`,
      name: i === 42 ? "ms-card" : `svc-${i}`,
      relPath: i === 42 ? "../ms-card" : `../svc-${i}`,
      root: i === 42 ? "C:/Dev/Global66/ms-card" : `C:/Dev/Global66/svc-${i}`,
      isSibling: true,
    }));

    const t0 = Date.now();
    const matched = selectRelevantDeferredRepos(siblings, {
      transcript: hugeTranscript,
      activeFeatureBranches: new Set(["feat/demo"]),
      probedBranches: new Map(),
      isWindows: true,
    });
    const elapsedMs = Date.now() - t0;
    assert.deepEqual(matched.map((s) => s.name), ["ms-card"]);
    assert.ok(elapsedMs < 500, `Expected 100-sibling scan to finish quickly, took ${elapsedMs}ms`);
  });
});
