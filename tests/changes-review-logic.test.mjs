import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getFileExt,
  tokenizeDiffLine,
  diffRows,
  getDiffSyntaxPalette,
  diffSyntaxTokenColor,
  normPathStr,
  normCmpStr,
  resolveDiffFileIconSpec,
  resolveDiffFileIcon,
  expandCodeTabs,
  computeDiffContentWidth,
  MAX_DIFF_SYNTAX_LINE_CHARS,
  isSameOrChildPath,
  isIgnoredWatchPath,
  hasRelevantWatchChange,
  isRelevantWorktreeGitDirChange,
  parsePorcelainHeader,
  getParentDir,
  formatReviewTabTitle,
  getSessionNotesKey,
  resolveSessionAgentTabId,
  pickNextUnreviewedFile,
  sortServicesDirtyFirst,
  normalizeCommentSide,
  buildCommentKey,
  buildReviewedFileKey,
  computeFileReviewFingerprint,
  parseReviewedFileRecord,
  reconcileReviewedFiles,
  filterSessionWorkingEntries,
  partitionSessionWorkingEntries,
  partitionSessionUnifiedEntries,
  collectActiveFeatureBranches,
  isMatchingFeatureBranch,
  changedFilesMatchTranscript,
  evaluateRepoSessionActivity,
  findBaselineRepoEntry,
  normalizeGitStatusMark,
  statFileEntry,
  readDiskSessionBaseline,
  writeDiskSessionBaseline,
  resolveSessionStartTime,
  buildFreshSessionBaseline,
  createResetSessionBaseline,
  countBaselineDirtyFiles,
  compactFlowsMap,
  extractResumeKeyFromTranscript,
  filterUnbaselinedRepoEntries,
  isHomeDirectoryRoot,
  resolveWorkspaceRoot,
  READ_GIT_FLAGS,
  DEFAULT_GIT_EXEC_TIMEOUT_MS,
  DEFAULT_HC_READ_TIMEOUT_MS,
  DEFAULT_REFRESH_WATCHDOG_MS,
  WINDOWS_REFRESH_WATCHDOG_MS,
  SMALL_WORKSPACE_REPO_CAP,
  MAX_SIBLING_HEAD_PROBES,
  WORKTREE_MAIN_OVERRIDE,
  parseGitHeadBranch,
  resolveGitDirPath,
  readLocalGitHeadBranch,
  resolveNormalizedPath,
  parseWorktreeMainRepoFromGitDir,
  inspectLocalGitWorktreeMeta,
  readLocalLinkedWorktrees,
  parseGitWorktreeListPorcelain,
  extractWorktreeAddTargetsFromTranscript,
  resolveSessionWorktreeBindings,
  runWithConcurrency,
  serviceMentionedInTranscript,
  selectSnapshotCandidateRepos,
  selectRelevantDeferredRepos,
  raceWithTimeout,
  wrapBoundedExec,
  computeRefreshTimeoutBackoffMs,
  formatRefreshTimeoutError,
  mergeBusCandidateServices,
  countUntrackedFileLines,
  parseNameStatusZ,
  parseNumstatZ,
  inferBranchBaseHintRefs,
  resolveRepoBaseRefWithExec,
  collectServiceSessionSnapshot,
  resolveReviewMarkdownSourceSpec,
  computeViewerMarkdownFileId,
  computeReviewMarkdownLoadToken,
  buildReviewMarkdownCacheKey,
  validateMarkdownTextContent,
  formatGitShowMarkdownError,
  buildVariableRowLayout,
  computeVariableWindowSlice,
  computeDiffScrollOffsetForRow,
  computeDiffScrollbarMetrics,
  resolveDiffWheelDeltaPx,
  resolveDiffScrollbarDragPx,
  DEFAULT_CONTEXT_EXPAND_STEP,
  splitSourceFileLines,
  annotateDiffGaps,
  syncBottomGapWithTotalLines,
  expandDiffGapInRows,
  computeAnchorPreservedScrollPx,
  formatReviewAgentMessage,
  parseHcJsonOutput,
  formatHcErrorMessage,
  resolveAgentSubmitKey,
  screenLooksBlockedOrPrompting,
  detectUnsubmittedReviewInScreen,
  decideSendSubmitAction,
  computeReviewCommentWrapCols,
  extractHcReadText,
  selectPathsToStageForCommit,
} from "../mods/changes-review/review-logic.js";
import {
  statFileEntry as filesSearchStatFileEntry,
  normalizeGitStatusMark as filesSearchNormalizeStatus,
  resolveWorkspaceRoot as filesSearchResolveWorkspaceRoot,
} from "../mods/files-search/session-baseline.js";

describe("changes-review review-logic", () => {
  test("getFileExt resolves extensionless Dockerfiles, Makefiles, dotfiles, and standard extensions", () => {
    assert.equal(getFileExt("services/auth/Dockerfile"), "dockerfile");
    assert.equal(getFileExt("Makefile"), "makefile");
    assert.equal(getFileExt(".env.local"), "env");
    assert.equal(getFileExt("C:\\repo\\src\\Button.TSX"), "tsx");
  });

  test("tokenizeDiffLine highlights keywords, strings, comments, numbers, functions, JSON keys, and Rust lifetimes", () => {
    const jsTokens = tokenizeDiffLine('const count = compute("abc", 42); // ok', "js");
    assert.ok(jsTokens.some(([k, v]) => k === "keyword" && v === "const"));
    assert.ok(jsTokens.some(([k, v]) => k === "function" && v === "compute"));
    assert.ok(jsTokens.some(([k, v]) => k === "string" && v === '"abc"'));
    assert.ok(jsTokens.some(([k, v]) => k === "number" && v === "42"));
    assert.ok(jsTokens.some(([k, v]) => k === "comment" && v === "// ok"));

    const jsonTokens = tokenizeDiffLine('  "scripts": "node --test"', "json");
    assert.ok(jsonTokens.some(([k, v]) => k === "function" && v === '"scripts"'));
    assert.ok(jsonTokens.some(([k, v]) => k === "string" && v === '"node --test"'));

    const rustTokens = tokenizeDiffLine("fn parse<'a>(input: &'a str) -> char { 'x' }", "rs");
    assert.ok(rustTokens.some(([k, v]) => k === "keyword" && v === "fn"));
    assert.ok(rustTokens.some(([k, v]) => k === "string" && v === "'x'"));
    assert.ok(!rustTokens.some(([k, v]) => k === "string" && v.includes("input")), "Rust lifetimes must not parse as strings");

    assert.equal(rustTokens.map(([, v]) => v).join(""), "fn parse<'a>(input: &'a str) -> char { 'x' }");
    assert.ok(Array.isArray(tokenizeDiffLine(`const longIdent = "${"a".repeat(1000)}";`, "js")), "1000-char source lines should still tokenize");
    assert.equal(
      tokenizeDiffLine("x".repeat(MAX_DIFF_SYNTAX_LINE_CHARS + 1), "js"),
      null,
      "lines above MAX_DIFF_SYNTAX_LINE_CHARS should bypass tokenization cleanly",
    );
  });

  test("tokenizeDiffLine separates Spring annotations, operators, self/this, Python f-strings, and properties", () => {
    const springTokens = tokenizeDiffLine('@RestController public sealed class Api permits V1 {}', "java");
    assert.ok(springTokens.some(([k, v]) => k === "annotation" && v === "@RestController"));
    assert.ok(!springTokens.some(([k, v]) => k === "type" && v === "@RestController"), "Spring annotations must not share type token kind");
    assert.ok(springTokens.some(([k, v]) => k === "keyword" && v === "sealed"));
    assert.ok(springTokens.some(([k, v]) => k === "keyword" && v === "permits"));

    const streamTokens = tokenizeDiffLine("items.stream().map(UserDto::from).map(u -> this.format(u));", "java");
    assert.ok(streamTokens.some(([k, v]) => k === "type" && v === "UserDto"));
    assert.ok(streamTokens.some(([k, v]) => k === "operator" && v === "::"));
    assert.ok(streamTokens.some(([k, v]) => k === "function" && v === "from"));
    assert.ok(streamTokens.some(([k, v]) => k === "operator" && v === "->"));
    assert.ok(streamTokens.some(([k, v]) => k === "variable" && v === "this"));

    const pyTokens = tokenizeDiffLine('@dataclass class User: pass  # self check: f"{cls.name}"', "py");
    assert.ok(pyTokens.some(([k, v]) => k === "annotation" && v === "@dataclass"));
    assert.ok(pyTokens.some(([k, v]) => k === "keyword" && v === "pass"));
    const pyStr = tokenizeDiffLine('return f"hello {self.name}" if True else None', "py");
    assert.ok(pyStr.some(([k, v]) => k === "string.escape" && v === "{self.name}"));
    assert.ok(pyStr.some(([k, v]) => k === "boolean" && v === "True"));
    assert.ok(pyStr.some(([k, v]) => k === "constant" && v === "None"));

    const propTokens = tokenizeDiffLine("server.port=8080", "properties");
    assert.ok(propTokens.some(([k, v]) => k === "function" && v === "server.port"));
    assert.ok(propTokens.some(([k, v]) => k === "operator" && v === "="));
    assert.ok(propTokens.some(([k, v]) => k === "number" && v === "8080"));

    const darkTheme = { is_dark: true, ansi1: "#e06c75", ansi3: "#e5c07b" };
    assert.notEqual(diffSyntaxTokenColor("number", darkTheme), "#e06c75");
    assert.notEqual(diffSyntaxTokenColor("annotation", darkTheme), diffSyntaxTokenColor("type", darkTheme));
    assert.equal(getDiffSyntaxPalette({ is_dark: false, ansi3: "#ffff00" }).type, "#9a6700");
  });

  test("diffRows tracks old/new line numbers and strips Windows CRLF", () => {
    const rows = diffRows(
      [
        "@@ -10,3 +20,4 @@\r",
        " context();\r",
        "-const a = 1;\r",
        "+const b = 2;\r",
        "+// note\r",
      ],
      "src/app.js",
    );
    assert.equal(rows[0].kind, "@");
    assert.deepEqual([rows[1].kind, rows[1].number], [" ", 20]);
    assert.deepEqual([rows[2].kind, rows[2].number], ["-", 11]);
    assert.deepEqual([rows[3].kind, rows[3].number], ["+", 21]);
    assert.deepEqual([rows[4].kind, rows[4].number], ["+", 22]);
    assert.ok(rows[3].tokens.some(([k, v]) => k === "keyword" && v === "const"));
  });

  test("watch filters ignore build/lock churn while catching source and git ref events cross-platform", () => {
    assert.equal(isIgnoredWatchPath("C:\\repo\\target\\classes\\Main.class", "C:\\Repo"), true);
    assert.equal(isIgnoredWatchPath("/repo/node_modules/pkg/index.js", "/repo"), true);
    assert.equal(isIgnoredWatchPath("/repo/.git/index.lock", "/repo"), true);
    assert.equal(isIgnoredWatchPath("/repo/.git/HEAD", "/repo"), false);
    assert.equal(isIgnoredWatchPath("/repo/.git/refs/heads/main", "/repo"), false);
    assert.equal(isIgnoredWatchPath("C:\\repo\\src\\index.ts", "C:\\Repo"), false);

    assert.equal(hasRelevantWatchChange(["/repo/target/a.o", "/repo/.git/objects/aa/bb"], "/repo"), false);
    assert.equal(hasRelevantWatchChange(["/repo/target/a.o", "/repo/src/lib.rs"], "/repo"), true);
    assert.equal(normCmpStr("C:\\Repo\\Sub\\", true), "c:/repo/sub");
    assert.equal(isSameOrChildPath("C:\\Repo\\Sub\\a.js", "c:/repo", true), true);
  });

  test("parsePorcelainHeader and getParentDir behave cleanly", () => {
    assert.deepEqual(parsePorcelainHeader("## main...origin/main [ahead 2, behind 1]"), {
      branch: "main",
      hasUpstream: true,
      ahead: 2,
    });
    assert.equal(getParentDir("/projects/org/repo"), "/projects/org");
    assert.equal(getParentDir("/repo"), null);
  });

  test("resolveDiffFileIconSpec matches Spring, Java, Python, JS/TS, config, and generic files", () => {
    const cases = [
      ["src/main/java/OrderService.java", "java"],
      ["src/main/resources/application-dev.yml", "spring"],
      ["src/main/resources/application.properties", "spring"],
      ["pom.xml", "build"],
      ["worker/tasks.py", "python"],
      ["ui/App.js", "javascript"],
      ["ui/Panel.tsx", "react"],
      ["api/schema.sql", "database"],
      ["Dockerfile.prod", "docker"],
      [".gitignore", "git"],
      ["yarn.lock", "lock"],
      ["docs/guide.md", "markdown"],
      ["unknown.bin", "file"],
    ];
    for (const [filePath, kind] of cases) {
      const spec = resolveDiffFileIconSpec(filePath);
      assert.equal(spec.kind, kind, `${filePath} should map to ${kind}, got ${spec.kind}`);
      assert.ok(typeof spec.tone === "string" && spec.tone.length > 0);
    }
  });

  test("resolveDiffFileIcon resolves valid SVG assets in changes-review for dark and light themes", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const iconDir = path.join(repoRoot, "mods/changes-review/icons/file-types");

    const sampleFiles = [
      "src/OrderService.java",
      "src/main/resources/application.yml",
      "worker/tasks.py",
      "ui/App.js",
      "package.json",
      "notes.txt",
    ];
    for (const t of [{ is_dark: true, text_muted: "#7f848e" }, { is_dark: false }]) {
      for (const filePath of sampleFiles) {
        const icon = resolveDiffFileIcon(filePath, t);
        assert.match(icon.path, /^mods\/changes-review\/icons\/file-types\/[a-z-]+\.svg$/);
        assert.ok(typeof icon.color === "string" && icon.color.startsWith("#"));
        assert.ok(fs.existsSync(path.join(repoRoot, icon.path)), `missing SVG asset: ${icon.path}`);
      }
    }

    const expectedKinds = [
      "java", "spring", "python", "javascript", "typescript", "react", "kotlin",
      "json", "yaml", "settings", "html", "css", "database", "markdown",
      "shell", "docker", "git", "build", "lock", "image", "code", "file",
    ];
    for (const kind of expectedKinds) {
      assert.ok(fs.existsSync(path.join(iconDir, `${kind}.svg`)), `missing icon file: ${kind}.svg`);
    }
  });

  test("diffRows, expandCodeTabs, and computeDiffContentWidth preserve long lines and tab spacing for horizontal scrolling", () => {
    const longExpr = `${"service.execute(" + "\"arg\",".repeat(150)}"end")`;
    assert.ok(longExpr.length > 900 && longExpr.length < 1600);
    const rows = diffRows([
      "@@ -10,2 +10,2 @@ public void processLongChain()",
      `-\t${longExpr}`,
      `+\t${longExpr} // updated`,
    ], "src/Service.java");

    assert.equal(rows[1].text, `    ${longExpr}`);
    assert.ok(Array.isArray(rows[1].tokens) && rows[1].tokens.length > 0);
    assert.equal(rows[2].tokens.map(([, txt]) => txt).join(""), `    ${longExpr} // updated`);

    const width = computeDiffContentWidth(rows, { minWidth: 300, charPx: 7.8, gutterPx: 96 });
    assert.ok(width > 7000, `expected wide diff width for horizontal scroll, got ${width}`);
    assert.equal(computeDiffContentWidth([{ text: "x" }], { minWidth: 300, charPx: 7.8, gutterPx: 96 }), 300);

    // Ensure stack-safe iteration on large diffs
    const manyRows = Array.from({ length: 12000 }, () => ({ text: "ok" }));
    assert.equal(computeDiffContentWidth(manyRows, { minWidth: 300 }), 300);
  });

  test("formatReviewTabTitle and getSessionNotesKey format deterministic labels and keys", () => {
    assert.equal(formatReviewTabTitle(null), "Review");
    assert.equal(formatReviewTabTitle({}), "Review");
    assert.equal(formatReviewTabTitle({ path: "src/components/LoginModal.tsx" }), "Review · LoginModal.tsx");
    assert.equal(
      formatReviewTabTitle({ displayPath: "auth-api/src/jwt.ts", path: "src/jwt.ts" }),
      "Review · jwt.ts",
    );
    assert.equal(formatReviewTabTitle("README.md"), "Review · README.md");

    assert.equal(getSessionNotesKey("space-1", "tab-9"), "space-1::tab-9");
    assert.equal(getSessionNotesKey("space-1", null), "space-1::global");
    assert.equal(getSessionNotesKey("", ""), "default::global");
  });

  test("resolveSessionAgentTabId preserves agent tab while viewing non-terminal Review tab", () => {
    const space = {
      id: "sp-1",
      tabs: [
        { id: "tab-agent-1", active: false },
        { id: "tab-agent-2", active: false },
        { id: "tab-review", active: true },
      ],
    };
    const allPanes = [
      { id: "p-1", tab: "tab-agent-1", terminal: "term-1" },
      { id: "p-2", tab: "tab-agent-2", terminal: "term-2" },
      { id: "p-3", tab: "tab-review", terminal: null, mod: "changes-review" },
    ];

    // Stored agent tab still has a terminal -> resolve it over non-terminal Review tab
    assert.equal(
      resolveSessionAgentTabId(space, allPanes, { "sp-1": "tab-agent-2" }),
      "tab-agent-2",
    );

    // Stale or missing stored tab -> fall back to first tab with a terminal in the space
    assert.equal(
      resolveSessionAgentTabId(space, allPanes, { "sp-1": "tab-deleted" }),
      "tab-agent-1",
    );

    // If the active tab itself has a terminal, it wins immediately over stored tab
    const terminalActiveSpace = {
      id: "sp-1",
      tabs: [
        { id: "tab-agent-1", active: true },
        { id: "tab-agent-2", active: false },
      ],
    };
    assert.equal(
      resolveSessionAgentTabId(terminalActiveSpace, allPanes, { "sp-1": "tab-agent-2" }),
      "tab-agent-1",
    );

    // Space without any terminal panes falls back to active tab id, or null when empty
    assert.equal(
      resolveSessionAgentTabId({ id: "sp-2", tabs: [{ id: "tab-review", active: true }] }, [], {}),
      "tab-review",
    );
    assert.equal(resolveSessionAgentTabId(null, allPanes, {}), null);
  });

  test("pickNextUnreviewedFile wraps around files skipping current and reviewed items", () => {
    const files = [
      { key: "svc::a.js" },
      { key: "svc::b.js" },
      { key: "svc::c.js" },
    ];
    const reviewed = new Set(["svc::b.js"]);

    // Starting at a.js skips already-reviewed b.js and lands on c.js
    assert.equal(
      pickNextUnreviewedFile(files, "svc::a.js", (f) => reviewed.has(f.key))?.key,
      "svc::c.js",
    );

    // Starting at c.js wraps back to unreviewed a.js
    assert.equal(
      pickNextUnreviewedFile(files, "svc::c.js", (f) => reviewed.has(f.key))?.key,
      "svc::a.js",
    );

    // Null/absent currentKey selects the first unreviewed entry from index 0
    assert.equal(
      pickNextUnreviewedFile(files, null, (f) => f.key === "svc::a.js")?.key,
      "svc::b.js",
    );

    // Returns null when every remaining file is already reviewed (or single file only)
    assert.equal(
      pickNextUnreviewedFile(files, "svc::c.js", (f) => f.key !== "svc::c.js"),
      null,
    );
    assert.equal(pickNextUnreviewedFile([{ key: "svc::only.js" }], "svc::only.js", () => false), null);
    assert.equal(pickNextUnreviewedFile([], null, () => false), null);
  });

  test("sortServicesDirtyFirst orders dirty services first and then alphabetically by name", () => {
    const sorted = sortServicesDirtyFirst([
      { id: "web", name: "web-client", workingCount: 0 },
      { id: "billing", name: "billing-api", workingCount: 2 },
      { id: "auth", name: "auth-api", workingCount: 5 },
      { id: "docs", name: "docs", workingCount: 0 },
    ]);
    assert.deepEqual(sorted.map((s) => s.id), ["auth", "billing", "docs", "web"]);
    assert.deepEqual(sortServicesDirtyFirst(null), []);
  });

  test("normalizeCommentSide and buildCommentKey disambiguate deleted vs added lines sharing a line number", () => {
    assert.equal(normalizeCommentSide("old"), "old");
    assert.equal(normalizeCommentSide("new"), "new");
    assert.equal(normalizeCommentSide(undefined), "new");
    assert.equal(normalizeCommentSide("other"), "new");

    const oldKey = buildCommentKey("auth::src/a.ts", 14, "old");
    const newKey = buildCommentKey("auth::src/a.ts", 14, "new");
    assert.notEqual(oldKey, newKey);
    assert.equal(oldKey, "auth::src/a.ts::old::14");
    assert.equal(newKey, "auth::src/a.ts::new::14");
    assert.equal(buildCommentKey("auth::src/a.ts", 14), newKey);
  });

  test("filterSessionWorkingEntries excludes unchanged baseline files, detects re-edits, and blocks deleted-file mtimeMs=0 leaks", () => {
    const startedAt = 1700000100000;
    const baselineRepo = {
      dirtyFiles: {
        "src/unchanged.js": { status: "M", sig: "120:1700000050000" },
        "src/re-edited.js": { status: "M", sig: "200:1700000050000" },
        "src/status-changed.js": { status: "A", sig: "50:1700000050000" },
        "src/old-deleted.js": { status: "D", sig: "deleted" },
      },
    };

    const entries = [
      { relFile: "src/unchanged.js", status: "M", sig: "120:1700000050000", mtimeMs: 1700000050000 },
      { relFile: "src/re-edited.js", status: "M", sig: "245:1700000200000", mtimeMs: 1700000200000 },
      { relFile: "src/status-changed.js", status: "M", sig: "50:1700000050000", mtimeMs: 1700000050000 },
      { relFile: "src/old-deleted.js", status: "D", sig: "deleted:D", mtimeMs: 0 },
      { relFile: "src/new-session.js", status: "A", sig: "99:1700000150000", mtimeMs: 1700000150000 },
    ];

    assert.deepEqual(
      filterSessionWorkingEntries(entries, baselineRepo, startedAt).map((e) => e.relFile),
      ["src/re-edited.js", "src/status-changed.js", "src/new-session.js"],
    );

    // When baselineRepo is missing and sessionStartedAt > 0, mtimeMs === 0 (e.g. pre-existing deleted file) MUST stay hidden
    const fallbackEntries = [
      { relFile: "old.js", status: "M", sig: "10:1700000000000", mtimeMs: 1700000000000 },
      { relFile: "fresh.js", status: "M", sig: "10:1700000100000", mtimeMs: 1700000100000 },
      { relFile: "preexisting-deleted.js", status: "D", sig: "deleted:D", mtimeMs: 0 },
    ];
    assert.deepEqual(
      filterSessionWorkingEntries(fallbackEntries, null, startedAt).map((e) => e.relFile),
      ["fresh.js"],
    );
  });

  test("statFileEntry and normalizeGitStatusMark match files-search identically across stat, no-stat QuickJS, binary, dir, and SSH", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "herdr-parity-"));
    try {
      const textFile = path.join(dir, "main.ts");
      await fs.writeFile(textFile, "export const saludo = 'hola ñ';\n", "utf8");
      const binFile = path.join(dir, "mypass.zip");
      await fs.writeFile(binFile, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xfe, 0xed]));
      const subDir = path.join(dir, ".agent");
      await fs.mkdir(subDir);

      // 1. Standard Node stat mode
      assert.deepEqual(
        await statFileEntry(textFile, "M", null),
        await filesSearchStatFileEntry(textFile, "M", null),
      );
      assert.deepEqual(
        await statFileEntry(binFile, "A", null),
        await filesSearchStatFileEntry(binFile, "A", null),
      );
      assert.deepEqual(
        await statFileEntry(subDir, "A", null),
        await filesSearchStatFileEntry(subDir, "A", null),
      );

      // 2. QuickJS no-stat fallback mode (exists + raw readFile Uint8Array)
      const noStatFs = {
        exists: async (p) => {
          try { await fs.access(p); return true; } catch { return false; }
        },
        readFile: (p) => fs.readFile(p),
      };
      const crText = await statFileEntry(textFile, "M", null, noStatFs);
      const fsText = await filesSearchStatFileEntry(textFile, "M", null, noStatFs);
      assert.deepEqual(crText, fsText);
      assert.match(crText.sig, /^\d+:b[0-9a-f]{8}$/);

      const crBin = await statFileEntry(binFile, "A", null, noStatFs);
      const fsBin = await filesSearchStatFileEntry(binFile, "A", null, noStatFs);
      assert.deepEqual(crBin, fsBin);
      assert.equal(crBin.sig.startsWith("6:b"), true);

      const crDir = await statFileEntry(subDir, "A", null, noStatFs);
      const fsDir = await filesSearchStatFileEntry(subDir, "A", null, noStatFs);
      assert.deepEqual(crDir, fsDir);
      assert.equal(crDir.sig, "dir:A");

      const crMissing = await statFileEntry(path.join(dir, "nope.txt"), "D", null, noStatFs);
      const fsMissing = await filesSearchStatFileEntry(path.join(dir, "nope.txt"), "D", null, noStatFs);
      assert.equal(crMissing.sig, "deleted:D");
      assert.equal(fsMissing.sig, "deleted");

      // 3. SSH remote mode (and diffStat-backed signature detection for SSH re-edits)
      assert.deepEqual(
        await statFileEntry(textFile, "M", "dev@host"),
        await filesSearchStatFileEntry(textFile, "M", "dev@host"),
      );
      const sshStatA = await statFileEntry(textFile, "M", "dev@host", noStatFs, { diffStat: { add: 3, del: 1, binary: false } });
      const sshStatB = await statFileEntry(textFile, "M", "dev@host", noStatFs, { diffStat: { add: 8, del: 1, binary: false } });
      assert.notEqual(sshStatA.sig, sshStatB.sig);

      // 4. Git status normalization parity
      for (const xy of ["??", " M", "M ", "MM", "A ", "AD", "UD", "UU", "AA", "DD", " D"]) {
        assert.equal(normalizeGitStatusMark(xy), filesSearchNormalizeStatus(xy), `mismatch for ${xy}`);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("resolveSessionAgentTabId does not steal prior tab baseline when a brand-new tab has no panes yet", () => {
    const space = {
      id: "sp-1",
      tabs: [
        { id: "tab-old", active: false },
        { id: "tab-new", active: true },
      ],
    };
    const panesBeforeSpawn = [
      { id: "p-1", tab: "tab-old", terminal: "term-1" },
    ];
    assert.equal(
      resolveSessionAgentTabId(space, panesBeforeSpawn, { "sp-1": "tab-old" }),
      "tab-new",
    );

    // Non-terminal File Viewer tab DOES preserve stored agent tab
    const spaceViewingFile = {
      id: "sp-1",
      tabs: [
        { id: "tab-old", active: false },
        { id: "tab-file-viewer", active: true },
      ],
    };
    const panesWithViewer = [
      { id: "p-1", tab: "tab-old", terminal: "term-1" },
      { id: "p-2", tab: "tab-file-viewer", terminal: null, mod: "files-search" },
    ];
    assert.equal(
      resolveSessionAgentTabId(spaceViewingFile, panesWithViewer, { "sp-1": "tab-old" }),
      "tab-old",
    );
  });

  test("filterUnbaselinedRepoEntries blocks un-attributed mtimeMs=0 sibling leaks and pre-existing deleted files", () => {
    const entries = [
      { relFile: "manifest.json", status: "M", sig: "100:b1234567", mtimeMs: 0 },
      { relFile: ".agent/SKILL.md", status: "A", sig: "200:babcdef0", mtimeMs: 0 },
    ];

    // Un-attributed sibling repo (e.g. mypass/scaffold) with mtimeMs=0 -> 0 session changes, backfilled
    const unattr = filterUnbaselinedRepoEntries(entries, 1700000000000, { isAttributed: false });
    assert.equal(unattr.sessionFiles.length, 0);
    assert.deepEqual(Object.keys(unattr.backfillDirtyFiles).sort(), [".agent/SKILL.md", "manifest.json"]);

    // Attributed repo (active-tab pane cwd / transcript / sessionRepos) -> surfaces entries
    const attr = filterUnbaselinedRepoEntries(entries, 1700000000000, { isAttributed: true });
    assert.equal(attr.sessionFiles.length, 2);

    // Regression: when some entries have real mtimeMs, deleted file (mtimeMs=0) MUST be backfilled, not leaked
    const mixedEntries = [
      { relFile: "src/fresh.ts", status: "M", sig: "50:1700000005000", mtimeMs: 1700000005000 },
      { relFile: "src/old-deleted.ts", status: "D", sig: "deleted:D", mtimeMs: 0 },
    ];
    const mixed = filterUnbaselinedRepoEntries(mixedEntries, 1700000001000, { isAttributed: false });
    assert.deepEqual(mixed.sessionFiles.map((e) => e.relFile), ["src/fresh.ts"]);
    assert.deepEqual(Object.keys(mixed.backfillDirtyFiles), ["src/old-deleted.ts"]);
  });

  test("extractResumeKeyFromTranscript and readDiskSessionBaseline preserve rev/startHead and prevent cross-workspace collisions", async () => {
    assert.equal(extractResumeKeyFromTranscript("/home/nmr/.config/herdr-app/cognivisor/sessions/resume", "/ws"), "");
    assert.equal(extractResumeKeyFromTranscript("Use /resume to restore a session\n  /resume   Resume chat", "/ws"), "");
    assert.equal(extractResumeKeyFromTranscript("\x1b[36m❯\x1b[0m /resume sess-42", "/ws"), "resume:sess-42");
    assert.equal(extractResumeKeyFromTranscript("user@dev:~/herdr-cognivisor$ claude --resume", "/ws"), "resume:/ws");

    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const appHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "herdr-cr-baseline-"));
    try {
      const ws = "/home/nmr/Projects/herdr-cognivisor";
      const baseline = {
        version: 1,
        rev: 2,
        startedAt: 1700000000000,
        workspaceRoot: ws,
        repos: {
          "/home/nmr/Projects/mypass": {
            startHead: "1111111111111111111111111111111111111111",
            startBranch: "feat/pay",
            dirtyFiles: { "manifest.json": { status: "M", sig: "10:b01020304" } },
          },
        },
      };
      await writeDiskSessionBaseline(appHomeDir, "tab-1", ws, "main", baseline);

      const loadedSameWs = await readDiskSessionBaseline(appHomeDir, "tab-1", ws, ["main"], false);
      assert.deepEqual(loadedSameWs, baseline);

      const loadedWrongWs = await readDiskSessionBaseline(appHomeDir, "tab-1", "/home/nmr/Projects/other", ["main"], false);
      assert.equal(loadedWrongWs, null);
    } finally {
      await fs.rm(appHomeDir, { recursive: true, force: true });
    }
  });

  test("resolveWorkspaceRoot defers to paneCwd when spaceFolder is $HOME and matches files-search", () => {
    const appHomeDir = "/home/nmr/.config/herdr-app";
    const cases = [
      { spaceFolder: "/home/nmr", paneCwd: "/home/nmr/Projects/herdr-cognivisor", appHomeDir },
      { spaceFolder: "/home/nmr", paneCwd: "/home/nmr", appHomeDir },
      { spaceFolder: "/home/nmr", paneCwd: null, appHomeDir },
      { spaceFolder: "/home/nmr/Projects", paneCwd: "/home/nmr/Projects/herdr-cognivisor", appHomeDir },
      { spaceFolder: "/home/nmr/Projects/herdr-cognivisor", paneCwd: "/home/nmr/Projects/herdr-cognivisor/mods", appHomeDir },
      { spaceFolder: "/home/nmr/Projects/herdr-cognivisor", paneCwd: "/tmp/scratch", appHomeDir },
      { spaceFolder: "C:\\Users\\nmr", paneCwd: "C:\\Users\\nmr\\work\\app", isWindows: true, appHomeDir: "C:\\Users\\nmr\\AppData\\Roaming\\herdr-app" },
    ];
    for (const c of cases) {
      assert.equal(resolveWorkspaceRoot(c), filesSearchResolveWorkspaceRoot(c));
    }
    assert.equal(isHomeDirectoryRoot("/home/nmr", null, appHomeDir), true);
    assert.equal(resolveWorkspaceRoot(cases[0]), "/home/nmr/Projects/herdr-cognivisor");
    assert.equal(resolveWorkspaceRoot(cases[3]), "/home/nmr/Projects");
    assert.equal(resolveWorkspaceRoot(cases[4]), "/home/nmr/Projects/herdr-cognivisor");
    assert.equal(resolveWorkspaceRoot(cases[5]), "/tmp/scratch");
    assert.equal(resolveWorkspaceRoot(cases[6]), "C:\\Users\\nmr\\work\\app");
  });

  test("mergeBusCandidateServices, parseNameStatusZ, and parseNumstatZ parse lock-free git outputs cleanly", () => {
    const candidates = [
      { id: ".", name: "herdr-cognivisor", relPath: "", root: "/ws/herdr-cognivisor", isSibling: false, branch: "" },
      { id: "../mypass", name: "mypass", relPath: "", root: "/ws/mypass", isSibling: true, branch: "dev" },
    ];
    const busServices = [
      { id: "../mypass", name: "mypass", root: "/ws/mypass", branch: "dev", workingCount: 2, aheadCount: 1 },
      { id: "extra", name: "extra", root: "/ws/extra", branch: "feat/x", workingCount: 1, aheadCount: 0 },
    ];
    const merged = mergeBusCandidateServices(candidates, busServices, false);
    assert.deepEqual(
      merged.map((s) => ({ root: s.root, workingCount: s.workingCount ?? 0, branch: s.branch })),
      [
        { root: "/ws/herdr-cognivisor", workingCount: 0, branch: "" },
        { root: "/ws/mypass", workingCount: 2, branch: "dev" },
        { root: "/ws/extra", workingCount: 1, branch: "feat/x" },
      ],
    );

    const statusMap = parseNameStatusZ("M\0src/a.ts\0A\0src/new.ts\0D\0src/old.ts\0T\0src/link.ts\0");
    assert.deepEqual(Object.fromEntries(statusMap), {
      "src/a.ts": "M",
      "src/new.ts": "A",
      "src/old.ts": "D",
      "src/link.ts": "M",
    });

    const numMap = parseNumstatZ("12\t3\tsrc/a.ts\0-\t-\tassets/logo.png\0");
    assert.deepEqual(numMap.get("src/a.ts"), { add: 12, del: 3, binary: false });
    assert.deepEqual(numMap.get("assets/logo.png"), { add: 0, del: 0, binary: true });
  });

  test("resolveRepoBaseRefWithExec anchors feature branches to origin base and falls back to startHead on base branches", async () => {
    const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const BASE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const START = "cccccccccccccccccccccccccccccccccccccccc";

    // 1. Feature branch with origin/HEAD -> origin/main returns merge-base hash (never origin/<feature>)
    const featureExec = async (_cmd, args) => {
      assert.ok(READ_GIT_FLAGS.every((f) => args.includes(f)));
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/main\nmain\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/main")) return { code: 0, stdout: `${BASE}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const featRes = await resolveRepoBaseRefWithExec("/ws/auth", "feat/PROJ-412", HEAD, null, featureExec);
    assert.deepEqual(featRes, { hasHead: true, baseRef: "origin/main", baseHash: BASE, baseSource: "base" });

    // 2. Working directly on `main` after pushing (merge-base === HEAD) falls back to session `startHead`
    const pushedMainExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/main\nmain\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("--is-ancestor") && args.includes(START)) {
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args.includes("merge-base")) return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const pushedMainRes = await resolveRepoBaseRefWithExec("/ws/auth", "main", HEAD, null, pushedMainExec, { startHead: START });
    assert.deepEqual(pushedMainRes, { hasHead: true, baseRef: "session start", baseHash: START, baseSource: "session" });

    // 3. Local-only repo without remotes falls back to local `development`
    const localOnlyExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 1, stdout: "", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "development\nmain\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("development")) return { code: 0, stdout: `${BASE}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const localRes = await resolveRepoBaseRefWithExec("/ws/auth", "feat/x", HEAD, null, localOnlyExec);
    assert.deepEqual(localRes, { hasHead: true, baseRef: "development", baseHash: BASE, baseSource: "base" });

    // 4. Unborn repo (empty headHash)
    const unbornRes = await resolveRepoBaseRefWithExec("/ws/new", "main", "", null, localOnlyExec);
    assert.deepEqual(unbornRes, { hasHead: false, baseRef: "", baseHash: "", baseSource: "unborn" });
  });

  test("collectServiceSessionSnapshot merges committed + working-tree edits into one deduplicated list and counts untracked lines", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "herdr-unified-snap-"));
    try {
      await fs.mkdir(path.join(tmpRepo, "src"), { recursive: true });
      await fs.writeFile(path.join(tmpRepo, "src/shared.ts"), "export const v = 2;\n", "utf8");
      await fs.writeFile(path.join(tmpRepo, "src/new-untracked.ts"), "line 1\nline 2\nline 3\n", "utf8");
      await fs.writeFile(path.join(tmpRepo, "src/blob.bin"), new Uint8Array([0x00, 0x01, 0x02, 0x03]));

      const BASE = "1111111111111111111111111111111111111111";
      const HEAD = "2222222222222222222222222222222222222222";
      const calls = [];
      const mockExec = async (_cmd, args) => {
        calls.push(args);
        if (args.includes("status")) {
          return { code: 0, stdout: "## feat/unified...origin/feat/unified\0 M src/shared.ts\0?? src/new-untracked.ts\0?? src/blob.bin\0", stderr: "" };
        }
        if (args.includes("rev-parse")) return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
        if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
        if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/main\n", stderr: "" };
        if (args.includes("merge-base")) return { code: 0, stdout: `${BASE}\n`, stderr: "" };
        if (args.includes("diff") && args.includes("--name-status")) {
          return { code: 0, stdout: "M\0src/shared.ts\0D\0src/removed-in-commit.ts\0", stderr: "" };
        }
        if (args.includes("diff") && args.includes("--numstat")) {
          return { code: 0, stdout: "15\t4\tsrc/shared.ts\x000\t20\tsrc/removed-in-commit.ts\x00", stderr: "" };
        }
        if (args.includes("diff") && args.includes("--name-only")) {
          return { code: 0, stdout: "src/shared.ts\0src/removed-in-commit.ts\0", stderr: "" };
        }
        throw new Error(`Unexpected git args: ${args.join(" ")}`);
      };

      const service = { id: "auth", name: "auth-api", relPath: "auth", root: tmpRepo, isSibling: false };
      const snap = await collectServiceSessionSnapshot(
        { ...service },
        null,
        { baselineRepo: { startHead: BASE, dirtyFiles: { "src/shared.ts": { status: "M", sig: "old" } } } },
        { exec: mockExec, fsPromises: fs },
      );

      assert.ok(calls.every((a) => READ_GIT_FLAGS.every((flag) => a.includes(flag))));
      assert.equal(snap.baseRef, "origin/main");
      assert.equal(snap.baseHash, BASE);
      assert.equal(snap.headHash, HEAD);
      assert.equal(snap.committedPaths.has("src/shared.ts"), true);
      assert.equal(snap.committedPaths.has("src/removed-in-commit.ts"), true);

      // Deduplicated unified files: src/shared.ts appears ONCE combining commits + working tree!
      assert.deepEqual(snap.files.map((f) => f.path), [
        "src/blob.bin",
        "src/new-untracked.ts",
        "src/removed-in-commit.ts",
        "src/shared.ts",
      ]);

      const untrackedText = snap.files.find((f) => f.path === "src/new-untracked.ts");
      assert.equal(untrackedText.add, 3, "untracked text file must count real lines instead of +0");
      assert.equal(untrackedText.binary, false);
      assert.equal(untrackedText.fresh, true);

      const untrackedBin = snap.files.find((f) => f.path === "src/blob.bin");
      assert.equal(untrackedBin.binary, true);
      assert.equal(untrackedBin.add, 0);

      const deletedCommitFile = snap.files.find((f) => f.path === "src/removed-in-commit.ts");
      assert.equal(deletedCommitFile.status, "D");
      assert.equal(deletedCommitFile.sig, "deleted:D");
      assert.equal(deletedCommitFile.inWorkingTree, false);
      assert.equal(deletedCommitFile.baseHash, BASE);

      // Untracked line counter handles no-trailing-LF and empty files cleanly
      const noLfPath = path.join(tmpRepo, "src/no-lf.txt");
      await fs.writeFile(noLfPath, "a\nb", "utf8");
      assert.deepEqual(await countUntrackedFileLines(noLfPath, null, fs), { add: 2, del: 0, binary: false });
    } finally {
      await fs.rm(tmpRepo, { recursive: true, force: true });
    }
  });

  test("partitionSessionUnifiedEntries & evaluateRepoSessionActivity exclude untouched sibling repos while preserving committed branch changes", () => {
    const baselineRepo = {
      startHead: "1111",
      dirtyFiles: {
        "src/preexisting-dirty.ts": { status: "M", sig: "50:1000" },
        "src/in-both-commit-and-dirty.ts": { status: "M", sig: "80:1000" },
      },
    };
    const unifiedFiles = [
      { path: "src/preexisting-dirty.ts", status: "M", workingStatus: "M", inWorkingTree: true, sig: "50:1000", mtimeMs: 1000 },
      { path: "src/in-both-commit-and-dirty.ts", status: "M", workingStatus: "M", inWorkingTree: true, sig: "80:1000", mtimeMs: 1000 },
      { path: "src/committed-only.ts", status: "A", workingStatus: "", inWorkingTree: false, sig: "90:2000", mtimeMs: 2000 },
    ];
    const committedPaths = new Set(["src/in-both-commit-and-dirty.ts", "src/committed-only.ts"]);

    const part = partitionSessionUnifiedEntries(unifiedFiles, baselineRepo, committedPaths, 1500);
    assert.deepEqual(part.visible.map((f) => f.path), ["src/in-both-commit-and-dirty.ts", "src/committed-only.ts"]);
    assert.deepEqual(part.hidden.map((f) => f.path), ["src/preexisting-dirty.ts"]);

    // Untouched sibling repo on old feature branch -> excluded (false)
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: false,
      }),
      false,
    );
    // Active chat repo on existing feature branch -> included (true)
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: true,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: false,
      }),
      true,
    );
    // Sibling repo committed by another unrelated terminal (no transcript match) -> excluded (false)
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "bbbb",
        repoMatchesTranscript: false,
      }),
      false,
    );
    // Sibling repo committed by THIS session's agent (transcript match) -> included (true)
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "bbbb",
        repoMatchesTranscript: true,
      }),
      true,
    );
  });

  test("computeFileReviewFingerprint and reconcileReviewedFiles survive git commit unchanged and invalidate on edit or baseHash move", () => {
    assert.equal(computeFileReviewFingerprint(null), "");
    assert.equal(computeFileReviewFingerprint(undefined), "");
    assert.equal(buildReviewedFileKey({ key: "auth::src/jwt.ts" }), "session::auth::src/jwt.ts");

    const untrackedBeforeCommit = {
      key: "auth::src/jwt.ts",
      status: "A",
      add: 12,
      del: 0,
      fresh: true,
      binary: false,
      baseHash: "base111",
      sig: "420:1700000000123",
      mtimeMs: 1700000000123,
    };
    const trackedAfterCommit = {
      ...untrackedBeforeCommit,
      fresh: false,
    };
    const fpBefore = computeFileReviewFingerprint(untrackedBeforeCommit);
    const fpAfter = computeFileReviewFingerprint(trackedAfterCommit);
    assert.equal(fpBefore, fpAfter, "approving an added file must survive git add + git commit unchanged");

    // Edits or baseHash changes MUST invalidate the fingerprint
    assert.notEqual(computeFileReviewFingerprint({ ...trackedAfterCommit, add: 13 }), fpAfter);
    assert.notEqual(computeFileReviewFingerprint({ ...trackedAfterCommit, sig: "425:1700000009999" }), fpAfter);
    assert.notEqual(computeFileReviewFingerprint({ ...trackedAfterCommit, baseHash: "base222" }), fpAfter);
    assert.notEqual(computeFileReviewFingerprint({ ...trackedAfterCommit, binary: true }), fpAfter);

    const fileB = {
      key: "auth::src/b.js",
      status: "D",
      add: 0,
      del: 5,
      fresh: false,
      binary: false,
      baseHash: "base111",
      sig: "deleted:D",
      mtimeMs: 0,
    };
    const fpB = computeFileReviewFingerprint(fileB);

    // 1. Retains unchanged session:: checks across commit and drops legacy working::/commit: keys
    const prevMap = {
      "session::auth::src/jwt.ts": { reviewed: true, fp: fpBefore, reviewedAt: 1700000200000 },
      "session::auth::src/b.js": { reviewed: true, fp: fpB, reviewedAt: 1700000200000 },
      "working::auth::src/old.js": { reviewed: true, fp: "legacy", reviewedAt: 1700000200000 },
      "commit:c1::auth::src/c.js": { reviewed: true, fp: "legacy", reviewedAt: 1700000200000 },
    };
    const reconciled = reconcileReviewedFiles(prevMap, { sessionFiles: [trackedAfterCommit, fileB] });
    assert.equal(reconciled.changed, true);
    assert.deepEqual(Object.keys(reconciled.nextMap).sort(), [
      "session::auth::src/b.js",
      "session::auth::src/jwt.ts",
    ]);

    // 2. Clean steady-state has changed === false
    const steady = reconcileReviewedFiles(reconciled.nextMap, { sessionFiles: [trackedAfterCommit, fileB] });
    assert.equal(steady.changed, false);

    // 3. Editing a file invalidates ONLY that file
    const editedJwt = { ...trackedAfterCommit, sig: "430:1700000999999" };
    const afterEdit = reconcileReviewedFiles(reconciled.nextMap, { sessionFiles: [editedJwt, fileB] });
    assert.equal(afterEdit.changed, true);
    assert.deepEqual(Object.keys(afterEdit.nextMap), ["session::auth::src/b.js"]);

    // 4. Preserves checks for services in erroredServiceIds
    const withErrored = {
      "session::billing::src/pay.js": { reviewed: true, fp: "M|1|1|0|b1|10:1", reviewedAt: 1700000200000 },
      "session::auth::src/b.js": { reviewed: true, fp: fpB, reviewedAt: 1700000200000 },
    };
    const errRes = reconcileReviewedFiles(withErrored, {
      sessionFiles: [fileB],
      erroredServiceIds: new Set(["billing"]),
    });
    assert.equal(errRes.changed, false);
    assert.deepEqual(errRes.nextMap, withErrored);

    assert.deepEqual(parseReviewedFileRecord(true), { reviewed: true, fp: "", reviewedAt: 0 });
    assert.equal(parseReviewedFileRecord(false), null);
    assert.equal(parseReviewedFileRecord(null), null);
  });

  test("mods/changes-review synced shared modules match shared/ verbatim and dropdown files are removed", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const { resolve, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

    for (const file of ["code-wrap.js", "code-syntax.js", "markdown-syntax.js", "markdown-view-logic.js", "markdown-view.js"]) {
      const canonical = readFileSync(resolve(repoRoot, "shared", file), "utf8");
      const modCopy = readFileSync(resolve(repoRoot, "mods/changes-review", file), "utf8");
      assert.equal(modCopy, canonical, `mods/changes-review/${file} must match shared/${file} verbatim`);
    }
    assert.equal(existsSync(resolve(repoRoot, "mods/changes-review/dropdown.js")), false);
    assert.equal(existsSync(resolve(repoRoot, "mods/changes-review/dropdown-logic.js")), false);
  });

  test("tokenizeDiffLine delegates md and mdx prose to shared markdown syntax without code-keyword rainbow noise", () => {
    const prose = 'Use `const x = 1` when **bold** and or is in "quoted" text -> @user.';
    for (const ext of ["md", "mdx", "MD"]) {
      const toks = tokenizeDiffLine(prose, ext);
      assert.ok(Array.isArray(toks));
      assert.equal(toks.map(([, v]) => v).join(""), prose);
      assert.deepEqual(toks, [
        ["plain", "Use "],
        ["string", "`const x = 1`"],
        ["plain", ' when **bold** and or is in "quoted" text -> @user.'],
      ]);
      for (const [kind] of toks) {
        assert.notEqual(kind, "keyword");
        assert.notEqual(kind, "operator");
        assert.notEqual(kind, "annotation");
        assert.notEqual(kind, "number");
      }
    }

    assert.deepEqual(tokenizeDiffLine("## Heading and or is", "md"), [
      ["keyword", "##"],
      ["plain", " "],
      ["function", "Heading and or is"],
    ]);

    assert.deepEqual(tokenizeDiffLine('- list item with `code` and "quotes"', "md"), [
      ["comment", "-"],
      ["plain", " list item with "],
      ["string", "`code`"],
      ["plain", ' and "quotes"'],
    ]);

    assert.deepEqual(tokenizeDiffLine("- [x] shipped and or is", "mdx"), [
      ["comment", "-"],
      ["plain", " "],
      ["constant", "[x]"],
      ["plain", " shipped and or is"],
    ]);
  });

  test("diffRows maintains per-side Markdown frontmatter/fence state and isolates deletions from active additions", () => {
    const fmRows = diffRows([
      "@@ -0,0 +1,5 @@",
      "+---",
      '+title: "Guide"',
      "+---",
      "+## Intro",
      '+Prose with and or is "quoted" **bold**.',
    ], "docs/guide.md");

    assert.deepEqual(fmRows[1].tokens, [["comment", "---"]]);
    assert.deepEqual(fmRows[2].tokens, [
      ["type", "title"],
      ["comment", ":"],
      ["plain", ' "Guide"'],
    ]);
    assert.deepEqual(fmRows[3].tokens, [["comment", "---"]]);
    assert.deepEqual(fmRows[4].tokens, [
      ["keyword", "##"],
      ["plain", " "],
      ["function", "Intro"],
    ]);
    assert.deepEqual(fmRows[5].tokens, [
      ["plain", 'Prose with and or is "quoted" **bold**.'],
    ]);

    // Later hunk keeps per-side fence state: `-` deletions must not corrupt `+` fence or leak fences into `+` prose,
    // and non-contiguous `@` hunks reset unclosed fences cleanly.
    const mdDiffRows = diffRows([
      "@@ -10,4 +10,7 @@",
      " ---",
      "-Old prose with and or is - list item",
      "+```js",
      "-```",
      "+const total = 42;",
      "+```",
      "+After fence with and or is **bold** and `inline()`.",
      "@@ -25,2 +28,2 @@",
      "-```python",
      "+Replacement prose after deleted python fence: def and or is 1.",
      "@@ -40,2 +45,2 @@",
      " ```ts",
      "-const a: string = 'old';",
      "+const a: string = 'new';",
      "@@ -80,1 +85,1 @@",
      "+This and or is outside any unclosed fence from earlier hunks.",
    ], "notes/README.mdx");

    // Line 10 context "---" is a horizontal rule (not frontmatter)
    assert.deepEqual(mdDiffRows[1].tokens, [["comment", "---"]]);
    // Deleted prose line stays plain
    assert.deepEqual(mdDiffRows[2].tokens, [["plain", "Old prose with and or is - list item"]]);
    // Opening ```js fence on + side
    assert.deepEqual(mdDiffRows[3].tokens, [["comment", "```"], ["type", "js"]]);
    // Deleted ``` does NOT close active + fence, and stays comment on old side
    assert.deepEqual(mdDiffRows[4].tokens, [["comment", "```"]]);
    // Inside + js fence: JS syntax tokens active!
    assert.ok(mdDiffRows[5].tokens.some(([k, v]) => k === "keyword" && v === "const"));
    assert.ok(mdDiffRows[5].tokens.some(([k, v]) => k === "number" && v === "42"));
    // Closing ``` on + side
    assert.deepEqual(mdDiffRows[6].tokens, [["comment", "```"]]);
    // Back to calm Markdown prose + inline code
    assert.deepEqual(mdDiffRows[7].tokens, [
      ["plain", "After fence with and or is **bold** and "],
      ["string", "`inline()`"],
      ["plain", "."],
    ]);
    // Deleted ```python opens fence on old side only; subsequent + prose stays strictly plain!
    assert.deepEqual(mdDiffRows[9].tokens, [["comment", "```"], ["type", "python"]]);
    assert.deepEqual(mdDiffRows[10].tokens, [
      ["plain", "Replacement prose after deleted python fence: def and or is 1."],
    ]);
    // Context ```ts advances both old and new fence state cleanly for - and + lines inside hunk 3
    assert.ok(mdDiffRows[13].tokens.some(([k, v]) => k === "keyword" && v === "const"));
    assert.ok(mdDiffRows[14].tokens.some(([k, v]) => k === "keyword" && v === "const"));
    // Non-contiguous hunk 4 resets unclosed ```ts fence from hunk 3 cleanly
    assert.deepEqual(mdDiffRows[16].tokens, [
      ["plain", "This and or is outside any unclosed fence from earlier hunks."],
    ]);
  });

  test("resolveReviewMarkdownSourceSpec resolves unified working reads, baseHash deletions, untracked ??, and lock-free git flags", () => {
    // 1. Modified/added/untracked/renamed -> fast readTextFile path with no deleted notice
    const modSpec = resolveReviewMarkdownSourceSpec(
      { repoRoot: "/ws/repo/", path: "docs/README.md", status: "M", hasHead: true, baseHash: "base111" },
    );
    assert.equal(modSpec.kind, "file");
    assert.equal(modSpec.mode, "after");
    assert.equal(modSpec.isDeleted, false);
    assert.equal(modSpec.notice, "");
    assert.equal(modSpec.absPath, "/ws/repo/docs/README.md");

    const untrackedSpec = resolveReviewMarkdownSourceSpec(
      { repoRoot: "/ws/repo", path: "notes/TODO.mdx", status: "??", fresh: true, hasHead: false },
    );
    assert.equal(untrackedSpec.kind, "file");
    assert.equal(untrackedSpec.isDeleted, false);
    assert.equal(untrackedSpec.absPath, "/ws/repo/notes/TODO.mdx");

    // 2. Deleted file (including committed deletions!) -> lock-free git show <baseHash>:<oldPath || path>
    const deletedAtBase = resolveReviewMarkdownSourceSpec(
      { repoRoot: "/ws/repo", path: "docs/removed.md", oldPath: "docs/prev-removed.md", status: "D", hasHead: true, baseHash: "base999" },
      { on: "dev@host" },
    );
    assert.equal(deletedAtBase.kind, "git");
    assert.equal(deletedAtBase.mode, "before");
    assert.equal(deletedAtBase.isDeleted, true);
    assert.equal(deletedAtBase.notice, "Deleted in this change — showing previous version");
    assert.equal(deletedAtBase.refSpec, "base999:docs/prev-removed.md");
    assert.equal(deletedAtBase.on, "dev@host");
    assert.deepEqual(deletedAtBase.args, [...READ_GIT_FLAGS, "show", "base999:docs/prev-removed.md"]);

    const deletedFallbackHead = resolveReviewMarkdownSourceSpec(
      { repoRoot: "/ws/repo", path: "CHANGELOG.md", status: "D" },
    );
    assert.equal(deletedFallbackHead.kind, "git");
    assert.equal(deletedFallbackHead.refSpec, "HEAD:CHANGELOG.md");

    // Deleted when untracked / repo has no HEAD -> clear unavailable spec
    const deletedNoHead = resolveReviewMarkdownSourceSpec(
      { repoRoot: "/ws/repo", path: "draft.md", status: "D", hasHead: false },
    );
    assert.equal(deletedNoHead.kind, "unavailable");
    assert.equal(deletedNoHead.isDeleted, true);
    assert.match(deletedNoHead.error, /untracked|HEAD/i);

    // Guards: binary flag, missing file
    assert.equal(
      resolveReviewMarkdownSourceSpec({ repoRoot: "/ws/repo", path: "docs/bin.md", status: "M", binary: true }).kind,
      "unavailable",
    );
    assert.equal(resolveReviewMarkdownSourceSpec(null).kind, "unavailable");
  });

  test("Markdown cache keying, binary NUL guard, and git-show error formatting handle baseHash changes cleanly", () => {
    const file = {
      key: "svc::docs/guide.md",
      repoRoot: "/ws/repo",
      path: "docs/guide.md",
      status: "M",
      baseHash: "base111",
      fresh: false,
      sig: "120:1700000000000",
      mtimeMs: 1700000000000,
      add: 4,
      del: 1,
    };

    const id1 = computeViewerMarkdownFileId(file);
    const id2 = computeViewerMarkdownFileId({ ...file, baseHash: "base222" });
    assert.notEqual(id1, id2);
    assert.equal(computeViewerMarkdownFileId(null), "");

    const tok0 = computeReviewMarkdownLoadToken(file, { reloadNonce: 0 });
    const tok1 = computeReviewMarkdownLoadToken(file, { reloadNonce: 1 });
    const tokEdited = computeReviewMarkdownLoadToken(
      { ...file, sig: "140:1700000005000", mtimeMs: 1700000005000 },
      { reloadNonce: 0 },
    );
    assert.notEqual(tok0, tok1);
    assert.notEqual(tok0, tokEdited);

    const k0 = buildReviewMarkdownCacheKey(file, { loadToken: tok0 });
    const k1 = buildReviewMarkdownCacheKey(file, { loadToken: tok1 });
    const kOtherBase = buildReviewMarkdownCacheKey({ ...file, baseHash: "base222" }, { loadToken: tok0 });
    assert.notEqual(k0, k1);
    assert.notEqual(k0, kOtherBase);

    // Binary content NUL byte guard
    assert.deepEqual(validateMarkdownTextContent("# Hello\n"), { ok: true, text: "# Hello\n" });
    const binRes = validateMarkdownTextContent("abc\0def");
    assert.equal(binRes.ok, false);
    assert.match(binRes.error, /binary/i);
    assert.equal(validateMarkdownTextContent(null, "Missing file").error, "Missing file");

    // Git show error translation for missing deleted file at comparison base
    assert.match(
      formatGitShowMarkdownError("fatal: path 'docs/new.md' exists on disk, but not in 'base111'", { isDeleted: true, refSpec: "base111:docs/new.md" }),
      /comparison base|untracked/i,
    );
  });

  test("isIgnoredWatchPath filters .git internals, node_modules, and logs while computeDiffContentWidth guards tabs and charPx", () => {
    const repoRoot = "/workspace/repo-a";
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/objects/aa/bb", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/index.lock", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/logs/HEAD", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/COMMIT_EDITMSG", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/index", repoRoot), false);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git/HEAD", repoRoot), false);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.git//refs/heads/main", repoRoot), false);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/packages/api/node_modules/pkg/index.js", repoRoot), true);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/logs/output.log", repoRoot), true);

    assert.equal(isIgnoredWatchPath("/workspace/repo-a/.gitignore", repoRoot), false);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/src/.gitkeep", repoRoot), false);
    assert.equal(isIgnoredWatchPath("/workspace/repo-a/src/app.js", repoRoot), false);
    assert.equal(isIgnoredWatchPath("/workspace/other/.git/objects/00/11", repoRoot), true);

    const noTabWidth = computeDiffContentWidth([{ type: "line", content: "alpha    beta" }]);
    const tabWidth = computeDiffContentWidth([{ type: "line", content: "alpha\tbeta" }]);
    assert.ok(tabWidth > 0 && noTabWidth > 0);
    assert.equal(computeDiffContentWidth([{ type: "line", content: "abc" }], { minWidth: 300, charPx: 0 }), 300);
    assert.equal(computeDiffContentWidth([{ type: "line", content: "abc" }], { minWidth: 300, charPx: Number.NaN }), 300);
    assert.equal(computeDiffContentWidth([{ type: "line", content: "abc" }], { minWidth: 300, charPx: -4 }), 300);
  });

  test("regression: resolveSessionStartTime ignores tab-naming updatedAt and fresh baseline preserves startHead + workingFiles only", () => {
    const t0900 = 1795442400000;
    const t1205 = 1795453500000;
    const t1211 = 1795453860000;
    const t1215 = 1795454100000;
    const t1221 = 1795454460000;

    // `updatedAt` written by cognivisor-tabs must NOT falsely anchor session start backward
    assert.deepEqual(resolveSessionStartTime({ updatedAt: t1205 }, t1221), { startedAt: t1221, anchored: false });

    // Explicit `sessionStartedAt` DOES anchor session start so agent edits before Review opens remain visible
    const startInfo = resolveSessionStartTime({ sessionStartedAt: t1205 }, t1221);
    assert.equal(startInfo.startedAt, t1205);
    assert.equal(startInfo.anchored, true);

    const workingFiles = [
      { relFile: "src/PreExisting.java", status: "M", sig: "50:1795442400000", mtimeMs: t0900 },
      { relFile: "src/CardB2bApi.java", status: "M", sig: "120:1795453860000", mtimeMs: t1211 },
      { relFile: "src/CardRepository.java", status: "M", sig: "240:1795454100000", mtimeMs: t1215 },
    ];

    const baseline = buildFreshSessionBaseline(
      [{ service: { root: "/ws/ms-card" }, headHash: "deadbeef", branch: "feat/card", workingFiles }],
      { workspaceRoot: "/ws/ms-card", startedAt: startInfo.startedAt, anchored: startInfo.anchored },
    );

    assert.equal(baseline.repos["/ws/ms-card"].startHead, "deadbeef");
    assert.equal(baseline.repos["/ws/ms-card"].startBranch, "feat/card");
    assert.deepEqual(Object.keys(baseline.repos["/ws/ms-card"].dirtyFiles), ["src/PreExisting.java"]);

    const part = partitionSessionWorkingEntries(workingFiles, baseline.repos["/ws/ms-card"], baseline.startedAt);
    assert.deepEqual(part.visible.map((f) => f.relFile), ["src/CardB2bApi.java", "src/CardRepository.java"]);
    assert.deepEqual(part.hidden.map((f) => f.relFile), ["src/PreExisting.java"]);
  });

  test("createResetSessionBaseline increments rev, preserves startHead/startBranch, and clears dirtyFiles", () => {
    const existing = {
      version: 1,
      rev: 1,
      startedAt: 1795454466000,
      workspaceRoot: "/ws/ms-card",
      repos: {
        "/ws/ms-card": {
          startHead: "aaaa1111",
          startBranch: "feat/card",
          dirtyFiles: {
            "src/CardB2bApi.java": { status: "M", sig: "120:1795453860000" },
            "src/CardRepository.java": { status: "M", sig: "240:1795454100000" },
          },
        },
      },
    };
    assert.equal(countBaselineDirtyFiles(existing), 2);

    const reset = createResetSessionBaseline(existing, ["/ws/ms-card", "/ws/ms-wallet"], "/ws/ms-card");
    assert.equal(reset.startedAt, existing.startedAt);
    assert.equal(reset.rev, 2);
    assert.equal(countBaselineDirtyFiles(reset), 0);
    assert.deepEqual(reset.repos["/ws/ms-card"], {
      startHead: "aaaa1111",
      startBranch: "feat/card",
      dirtyFiles: {},
    });
    assert.deepEqual(reset.repos["/ws/ms-wallet"], { dirtyFiles: {} });

    const files = [
      { relFile: "src/CardB2bApi.java", status: "M", sig: "120:1795453860000", mtimeMs: 1795453860000 },
      { relFile: "src/CardRepository.java", status: "M", sig: "240:1795454100000", mtimeMs: 1795454100000 },
    ];
    const afterReset = partitionSessionWorkingEntries(files, reset.repos["/ws/ms-card"], reset.startedAt);
    assert.equal(afterReset.hidden.length, 0);
    assert.deepEqual(afterReset.visible.map((f) => f.relFile), ["src/CardB2bApi.java", "src/CardRepository.java"]);
  });

  test("regression: compactFlowsMap strips bulky sessionBaseline and prunes expired closed tabs to prevent QuickJS OOM", () => {
    const now = 1795474000000;
    const day = 24 * 60 * 60 * 1000;
    const flows = {
      live_tab: {
        ticket: "PROJ-1",
        sessionStartedAt: now - 1000,
        sessionBaseline: { version: 1, startedAt: now - 1000, repos: { "/ws/a": { dirtyFiles: { "x.js": { status: "M", sig: "1:1" } } } } },
        updatedAt: now - 1000,
      },
      recent_closed: {
        sessionStartedAt: now - day,
        sessionBaseline: { version: 1, startedAt: now - day, repos: {} },
        updatedAt: now - day,
      },
      ancient_closed: {
        sessionStartedAt: now - 30 * day,
        sessionBaseline: { version: 1, startedAt: now - 30 * day, repos: {} },
        updatedAt: now - 30 * day,
      },
    };
    const compacted = compactFlowsMap(flows, new Set(["live_tab"]), { maxClosedTabs: 10, maxAgeMs: 7 * day, now });
    assert.deepEqual(Object.keys(compacted).sort(), ["live_tab", "recent_closed"]);
    assert.equal(compacted.live_tab.sessionBaseline, undefined);
    assert.equal(compacted.live_tab.ticket, "PROJ-1");
    assert.equal(compacted.recent_closed.sessionBaseline, undefined);
  });

  test("buildVariableRowLayout and computeVariableWindowSlice virtualize variable-height diff rows accurately", () => {
    const layout = buildVariableRowLayout([22, 20, 40, 20, 61, 20, 20, 20]);
    assert.deepEqual(layout.offsets, [0, 22, 42, 82, 102, 163, 183, 203]);
    assert.equal(layout.totalHeight, 223);

    const topSlice = computeVariableWindowSlice(layout, 0, 80, 1);
    assert.equal(topSlice.start, 0);
    assert.equal(topSlice.end, 4);
    assert.equal(topSlice.scrollPx, 0);
    assert.equal(topSlice.maxScrollPx, 143);
    assert.equal(topSlice.topOffsetPx, 0);

    // Mid-row pixel scroll should keep exact negative topOffsetPx for smooth scrolling
    const midSlice = computeVariableWindowSlice(layout, 50, 80, 1);
    assert.equal(midSlice.start, 1);
    assert.equal(midSlice.end, 6);
    assert.equal(midSlice.topOffsetPx, 22 - 50);

    // Overscrolling clamps cleanly to maxScrollPx
    const endSlice = computeVariableWindowSlice(layout, 9999, 80, 0);
    assert.equal(endSlice.scrollPx, 143);
    assert.equal(endSlice.start, 4);
    assert.equal(endSlice.end, 8);
    assert.equal(endSlice.topOffsetPx, 102 - 143);

    // Empty layout stays safe
    const empty = computeVariableWindowSlice(buildVariableRowLayout([]), 100, 400, 2);
    assert.equal(empty.start, 0);
    assert.equal(empty.end, 0);
    assert.equal(empty.topOffsetPx, 0);
  });

  test("computeDiffScrollOffsetForRow supports top, center, and nearest visibility clamping", () => {
    const layout = buildVariableRowLayout(Array.from({ length: 30 }, () => 20)); // total 600px
    assert.equal(computeDiffScrollOffsetForRow(layout, 10, 200, "top"), 200);
    assert.equal(computeDiffScrollOffsetForRow(layout, 10, 200, "center"), 130);
    assert.equal(computeDiffScrollOffsetForRow(layout, 29, 200, "top"), 400);

    // Already visible row stays put under "nearest"
    assert.equal(computeDiffScrollOffsetForRow(layout, 12, 200, "nearest", 200), 200);
    // Row below viewport scrolls just enough to reveal bottom edge
    assert.equal(computeDiffScrollOffsetForRow(layout, 15, 200, "nearest", 100), 120);
    // Row above viewport scrolls up to row top
    assert.equal(computeDiffScrollOffsetForRow(layout, 2, 200, "nearest", 200), 40);
  });

  test("computeDiffScrollbarMetrics, resolveDiffWheelDeltaPx, and resolveDiffScrollbarDragPx behave deterministically", () => {
    const hidden = computeDiffScrollbarMetrics(200, 0, 400, 392);
    assert.equal(hidden.visible, false);
    assert.equal(hidden.maxScrollPx, 0);

    const shown = computeDiffScrollbarMetrics(1000, 300, 400, 400);
    assert.equal(shown.visible, true);
    assert.equal(shown.maxScrollPx, 600);
    assert.equal(shown.thumbHeight, 160);
    assert.equal(shown.thumbTop, 120);

    // Drag back from thumbTop=120 recovers scrollPx=300
    assert.equal(resolveDiffScrollbarDragPx(120, 400, 160, 600), 300);
    assert.equal(resolveDiffScrollbarDragPx(-50, 400, 160, 600), 0);
    assert.equal(resolveDiffScrollbarDragPx(999, 400, 160, 600), 600);

    // GPUI scroll convention: positive delta scrolls UP (negative scrollPx delta)
    assert.equal(resolveDiffWheelDeltaPx(0, 1, 20), -60);
    assert.equal(resolveDiffWheelDeltaPx(0, -1, 20), 60);
    assert.equal(resolveDiffWheelDeltaPx(24, 0, 20), -24);
    assert.equal(resolveDiffWheelDeltaPx(-24, 0, 20), 24);
    assert.equal(resolveDiffWheelDeltaPx(0, 0, 20), 0);
  });

  test("annotateDiffGaps identifies independent top, between, and bottom gaps while skipping line-1 hunks and truncation banners", () => {
    const rawDiff = [
      "@@ -40,3 +40,4 @@ function first() {",
      " line40",
      "-old41",
      "+new41",
      "+new42",
      " line43",
      "@@ -120,2 +121,3 @@ function second() {",
      " line121",
      "+added122",
      " line123",
    ];
    const annotated = annotateDiffGaps(diffRows(rawDiff, "src/app.js"), { canExpandBottom: true });
    assert.deepEqual(annotated[0].gap, { id: "gap-top", position: "top", startLine: 1, endLine: 39, oldDelta: 0 });
    assert.deepEqual(annotated[6].gap, { id: "gap-between-1", position: "between", startLine: 44, endLine: 120, oldDelta: -1 });
    assert.deepEqual(annotated[annotated.length - 1].gap, {
      id: "gap-bottom",
      position: "bottom",
      startLine: 124,
      endLine: null,
      oldDelta: -2,
    });

    // Hunk starting at line 1 should NOT show a top expand gap, and truncation banner must not produce a gap
    const topZeroDiff = [
      "@@ -1,2 +1,2 @@",
      " line1",
      "+line2",
      "@@ -0,0 +0,0 @@ [Diff preview truncated: showing first 500 lines. 10 more lines hidden.]",
    ];
    const topZeroAnnotated = annotateDiffGaps(diffRows(topZeroDiff, "src/app.js"), { canExpandBottom: true });
    assert.equal(topZeroAnnotated[0].gap, null);
    assert.equal(topZeroAnnotated[3].gap, null);
    assert.equal(topZeroAnnotated.length, 4, "truncated diff must not append a trailing bottom gap");

    // syncBottomGapWithTotalLines resolves endLine or prunes bottom gap at EOF
    const synced = syncBottomGapWithTotalLines(annotated, 150);
    assert.equal(synced[synced.length - 1].gap.endLine, 150);
    const atEof = syncBottomGapWithTotalLines(annotated, 123);
    assert.equal(atEof.length, annotated.length - 1);
  });

  test("expandDiffGapInRows expands ONLY the targeted block (up/down/all) and computeAnchorPreservedScrollPx keeps visual position intact", () => {
    const sourceLines = Array.from({ length: 160 }, (_, idx) => `const v${idx + 1} = ${idx + 1};`);
    const rawDiff = [
      "@@ -40,2 +40,3 @@ function first() {",
      " const v40 = 40;",
      "+const v41 = 41;",
      " const v42 = 42;",
      "@@ -120,6 +121,7 @@ function second() {",
      " const v121 = 121;",
      "+const v122 = 122;",
      " const v123 = 123;",
      " const v124 = 124;",
      " const v125 = 125;",
      " const v126 = 126;",
      " const v127 = 127;",
    ];
    const initialRows = annotateDiffGaps(diffRows(rawDiff, "src/app.js"), {
      canExpandBottom: true,
      totalFileLines: sourceLines.length,
    });
    const hunk2AnchorRowRef = initialRows[5]; // " const v121 = 121;"
    const topGapRowRef = initialRows[0];
    const bottomGapRowRef = initialRows[initialRows.length - 1];

    // 1. Expand ONLY between-hunk gap UPWARD by 20 lines (rows[4] is gap-between-1: lines 43..120)
    const oldLayout = buildVariableRowLayout(initialRows.map((r) => (r.kind === "@" ? 26 : 20)));
    const vpH = 140;
    const oldScrollPx = 40;
    const oldAnchorScreenY = oldLayout.offsets[5] - oldScrollPx; // screen Y of line 121 before expansion

    const upRes = expandDiffGapInRows(initialRows, 4, "up", sourceLines, {
      step: DEFAULT_CONTEXT_EXPAND_STEP,
      filePath: "src/app.js",
    });
    assert.equal(upRes.changed, true);
    assert.equal(upRes.insertedCount, 20);
    assert.equal(upRes.removedGap, false);
    // Sibling top and bottom gaps MUST remain untouched
    assert.equal(upRes.rows[0], topGapRowRef);
    assert.equal(upRes.rows[upRes.rows.length - 1], bottomGapRowRef);
    assert.deepEqual(upRes.rows[4].gap, { id: "gap-between-1", position: "between", startLine: 43, endLine: 100, oldDelta: -1 });
    assert.equal(upRes.rows[5].number, 101);
    assert.equal(upRes.rows[24].number, 120);
    assert.equal(upRes.rows[upRes.newAnchorIndex], hunk2AnchorRowRef);

    // Visual anchor pixel for line 121 MUST remain identical (zero downward jump!)
    const newLayout = buildVariableRowLayout(upRes.rows.map((r) => (r.kind === "@" ? 26 : 20)));
    const nextScrollPx = computeAnchorPreservedScrollPx(
      oldLayout,
      newLayout,
      oldScrollPx,
      upRes.oldAnchorIndex,
      upRes.newAnchorIndex,
      vpH,
    );
    assert.equal(newLayout.offsets[upRes.newAnchorIndex] - nextScrollPx, oldAnchorScreenY);

    // 2. Expand same between-hunk gap DOWNWARD by 20 lines: code ABOVE gap stays pinned (scrollPx unchanged!)
    const hunk1LastRowRef = upRes.rows[3]; // line 42
    const downRes = expandDiffGapInRows(upRes.rows, 4, "down", sourceLines, {
      step: DEFAULT_CONTEXT_EXPAND_STEP,
      filePath: "src/app.js",
    });
    assert.equal(downRes.insertedCount, 20);
    assert.equal(downRes.rows[3], hunk1LastRowRef);
    assert.equal(downRes.rows[4].number, 43);
    assert.equal(downRes.rows[23].number, 62);
    assert.deepEqual(downRes.rows[24].gap, { id: "gap-between-1", position: "between", startLine: 63, endLine: 100, oldDelta: -1 });
    assert.equal(downRes.oldAnchorIndex, 3);
    assert.equal(downRes.newAnchorIndex, 3);
    const downLayout = buildVariableRowLayout(downRes.rows.map((r) => (r.kind === "@" ? 26 : 20)));
    const downScrollPx = computeAnchorPreservedScrollPx(
      newLayout,
      downLayout,
      nextScrollPx,
      downRes.oldAnchorIndex,
      downRes.newAnchorIndex,
      vpH,
    );
    assert.equal(downScrollPx, nextScrollPx);

    // 3. Expand remaining between-hunk gap ("all") closes ONLY that gap bar seamlessly
    const closeRes = expandDiffGapInRows(downRes.rows, 24, "all", sourceLines, {
      step: DEFAULT_CONTEXT_EXPAND_STEP,
      filePath: "src/app.js",
      anchorPreference: "below",
    });
    assert.equal(closeRes.removedGap, true);
    assert.equal(closeRes.insertedCount, 38); // lines 63..100
    assert.equal(closeRes.rows.some((r) => r?.gap?.id === "gap-between-1"), false);
    // Top gap and bottom gap STILL collapsed and untouched!
    assert.deepEqual(closeRes.rows[0].gap, { id: "gap-top", position: "top", startLine: 1, endLine: 39, oldDelta: 0 });
    assert.deepEqual(closeRes.rows[closeRes.rows.length - 1].gap, { id: "gap-bottom", position: "bottom", startLine: 128, endLine: 160, oldDelta: -2 });
  });

  test("splitSourceFileLines strips CRLF, drops single trailing LF, rejects binary NUL, and bounds huge input", () => {
    assert.deepEqual(splitSourceFileLines("a\r\nb\r\nc\r\n"), ["a", "b", "c"]);
    assert.equal(splitSourceFileLines("abc\0def"), null);
    assert.equal(splitSourceFileLines("hello\nworld\n", 5).join("\n"), "hello");
  });

  test("formatReviewAgentMessage formats unified session notes with baseRef, removed-line side marker, and no trailing newline", () => {
    const msg = formatReviewAgentMessage(
      [
        {
          serviceId: "ms-card",
          serviceName: "ms-card",
          repoRoot: "C:\\Dev\\ms-card",
          baseRef: "origin/main",
          displayPath: "src/CardLimit.java",
          line: 22,
          side: "new",
          text: "Add unique index\r\nand verify rollback",
          snippet: "@Entity\npublic class CardLimit",
        },
        {
          serviceId: "ms-card",
          serviceName: "ms-card",
          repoRoot: "C:\\Dev\\ms-card",
          baseRef: "origin/main",
          displayPath: "src/CardLimit.java",
          line: 22,
          side: "old",
          text: "Why remove this constraint?",
          snippet: "@Column(unique = true)",
        },
      ],
    );
    assert.ok(msg.startsWith("Review comments on session changes:\n\n### Service: ms-card (C:\\Dev\\ms-card) [vs origin/main]"));
    assert.ok(msg.includes("- `src/CardLimit.java:22`:\n  Add unique index\n  and verify rollback\n  > @Entity public class CardLimit"));
    assert.ok(msg.includes("- `src/CardLimit.java:22` (removed line):\n  Why remove this constraint?\n  > @Column(unique = true)"));
    assert.equal(msg.endsWith("\n"), false, "message must not end with trailing blank newline");
    assert.equal(msg.includes("\r"), false, "message must normalize CRLF to LF");
  });

  test("parseHcJsonOutput, formatHcErrorMessage, and resolveAgentSubmitKey handle hc JSON responses cleanly", () => {
    assert.deepEqual(parseHcJsonOutput('{"turn":4,"status":"done","started":false}\n'), {
      turn: 4,
      status: "done",
      started: false,
    });
    assert.equal(
      formatHcErrorMessage({ code: 9, stderr: '{"error":{"kind":"blocked","message":"terminal is blocked"}}' }),
      "Agent is blocked waiting for input. Respond to its prompt first.",
    );
    assert.equal(
      formatHcErrorMessage({ code: 1, stderr: '{"error":{"kind":"unavailable","message":"offline","hint":"retry"}}' }),
      "offline (retry)",
    );
    assert.equal(resolveAgentSubmitKey({ submit: "ctrl+enter" }), "ctrl+enter");
    assert.equal(resolveAgentSubmitKey({ submit: null }), "enter");
  });

  test("decideSendSubmitAction nudges stuck multiline pastes safely and never submits on working/blocked/advanced turns", () => {
    const message = "Review comments on uncommitted changes:\n\n### Service: ms-card (/ws)\n- `A.java:10`:\n  Fix race";
    const preScreen = "Done.\n\n❯ ";
    const stuckChipScreen = "Done.\n\n❯ [Pasted text #1 +34 lines]\n";
    const stuckTextScreen = "Done.\n\n❯ Review comments on uncommitted changes:\n  Fix race";
    const blockedScreen = "Allow once\nDo you want to proceed? (y/n)";

    // 1. Agent already started working -> never nudge
    assert.equal(
      decideSendSubmitAction({
        sendResult: { turn: 5, status: "done", started: true },
        liveTerminal: { state: "live", status: "working", turn: 5 },
        preScreen,
        postScreen: stuckChipScreen,
        message,
      }).shouldNudge,
      false,
    );

    // 2. hc reported started: false and terminal is still idle/done at same turn -> nudge with submit key
    const nudge1 = decideSendSubmitAction({
      sendResult: { turn: 5, status: "done", started: false },
      liveTerminal: { state: "live", status: "done", turn: 5, submit: "enter" },
      preScreen,
      postScreen: stuckChipScreen,
      message,
    });
    assert.equal(nudge1.shouldNudge, true);
    assert.equal(nudge1.submitKey, "enter");

    // 3. Turn already advanced (fast completion) -> never double-submit
    assert.equal(
      decideSendSubmitAction({
        sendResult: { turn: 5, status: "done", started: false },
        liveTerminal: { state: "live", status: "done", turn: 6 },
        preScreen,
        postScreen: preScreen,
        message,
      }).shouldNudge,
      false,
    );

    // 4. Blocked status or permission dialog on screen -> NEVER press Enter
    assert.equal(screenLooksBlockedOrPrompting(blockedScreen), true);
    assert.equal(
      decideSendSubmitAction({
        sendResult: { turn: 5, status: "done", started: false },
        liveTerminal: { state: "live", status: "blocked", turn: 5 },
        preScreen,
        postScreen: stuckChipScreen,
        message,
      }).shouldNudge,
      false,
    );
    assert.equal(
      decideSendSubmitAction({
        sendResult: { turn: 5, status: "done", started: false },
        liveTerminal: { state: "live", status: "idle", turn: 5 },
        preScreen,
        postScreen: blockedScreen,
        message,
      }).shouldNudge,
      false,
    );

    // 5. Non-7501 agent (started: null) -> nudges ONLY when screen positively shows fresh unsubmitted paste
    assert.equal(detectUnsubmittedReviewInScreen(preScreen, stuckChipScreen, message), true);
    assert.equal(detectUnsubmittedReviewInScreen(preScreen, stuckTextScreen, message), true);
    assert.equal(detectUnsubmittedReviewInScreen(preScreen, preScreen, message), false);
    assert.equal(
      decideSendSubmitAction({
        sendResult: { turn: 0, status: null, started: null },
        liveTerminal: { state: "live", status: null, turn: 0 },
        preScreen,
        postScreen: stuckChipScreen,
        message,
      }).shouldNudge,
      true,
    );
    assert.equal(
      decideSendSubmitAction({
        sendResult: { turn: 0, status: null, started: null },
        liveTerminal: { state: "live", status: null, turn: 0 },
        preScreen,
        postScreen: "Agent replying now...\nWorking on CardLimit...",
        message,
      }).shouldNudge,
      false,
    );
  });

  test("regression: computeReviewCommentWrapCols scales to full review width without legacy 56-column cap", () => {
    // Wide Review tab (~1208px viewport -> ~153 code wrap cols) must not cap comments at 56 cols
    assert.equal(computeReviewCommentWrapCols(153), 147);
    assert.equal(computeReviewCommentWrapCols(111), 105);
    // Narrow split pane reserves chrome cleanly without overflowing
    assert.equal(computeReviewCommentWrapCols(33), 27);
    // Ultra-narrow viewport clamps safely to 12 columns
    assert.equal(computeReviewCommentWrapCols(14), 12);
    assert.equal(computeReviewCommentWrapCols(6), 12);
    // Missing/invalid wrapCols falls back cleanly to 74 columns (80 - 6)
    assert.equal(computeReviewCommentWrapCols(undefined), 74);
    assert.equal(computeReviewCommentWrapCols(0), 74);
    assert.equal(computeReviewCommentWrapCols(NaN), 74);
  });

  test("regression: review comment composer and saved inline comments span full width without fixed max_w cutoff", () => {
    const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    const mainSource = readFileSync(join(repoRoot, "mods/changes-review/main.js"), "utf8");

    const composerStart = mainSource.indexOf("renderCommentComposer(");
    const composerEnd = mainSource.indexOf("render(cx)", composerStart);
    assert.ok(composerStart > 0 && composerEnd > composerStart, "renderCommentComposer method must exist");
    const composerSrc = mainSource.slice(composerStart, composerEnd);

    // Must not artificially cut the composer to half-width with a fixed max_w(...) cap
    assert.equal(/\.max_w\(/.test(composerSrc), false, "renderCommentComposer must not constrain width via max_w(...)");
    assert.ok(composerSrc.includes('v_flex().id("review-comment-composer").w_full().min_w(0).flex_none()'));
    assert.ok(composerSrc.includes("Textarea.new(this.commentInput).w_full().min_w(0).h(62)"));
    assert.ok(composerSrc.includes('id("inline-cancel-btn")') && composerSrc.includes('id("inline-save-btn")'));
    assert.ok(composerSrc.includes("div().flex_1().min_w(0).truncate().text_size(10.5)"), "shortcut hint must truncate on narrow panes");
    assert.ok(composerSrc.includes("h_flex().flex_none().gap(6).items_center()"), "action buttons must remain flex_none()");

    // Inline saved comments in diffRow must also span full width without legacy max_w(460)
    const commentLinesStart = mainSource.indexOf("const commentLines = this.getWrappedCommentLines(");
    assert.ok(commentLinesStart > 0 && composerStart > commentLinesStart);
    const inlineSavedCommentSrc = mainSource.slice(commentLinesStart, composerStart);
    assert.equal(/\.max_w\(/.test(inlineSavedCommentSrc), false, "saved inline comment row must not constrain width via max_w(...)");
    assert.ok(mainSource.includes("computeReviewCommentWrapCols(wrapCols)"), "getWrappedCommentLines must use computeReviewCommentWrapCols");
  });

  test("regression: expandDiffGapInRows preserves Markdown fenced code state inside expanded gaps", () => {
    const sourceLines = [
      "# Guide",
      "```js",
      "const inside = 42;",
      "const alsoInside = true;",
      "```",
      "Trailing prose with and or is.",
    ];
    const rows = annotateDiffGaps(
      diffRows(["@@ -6,1 +6,1 @@", "+Trailing prose with and or is."], "docs/guide.md"),
      { canExpandBottom: false },
    );
    // Gap at index 0 covers lines 1..5; expanding lines 3..5 upward starts inside open ```js fence at line 2!
    const expanded = expandDiffGapInRows(rows, 0, "up", sourceLines, {
      step: 3,
      filePath: "docs/guide.md",
    });
    const line3 = expanded.rows.find((r) => r.number === 3);
    assert.ok(line3 && Array.isArray(line3.tokens));
    assert.ok(line3.tokens.some(([k, v]) => k === "keyword" && v === "const"), "line 3 inside ```js fence must receive JS syntax tokens");
    assert.ok(line3.tokens.some(([k, v]) => k === "number" && v === "42"));
  });

  test("regression: changes-review/main.js removes commit dropdown & repo selector bars, short-circuits hidden panel, and avoids git add -A", () => {
    const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    const mainSource = readFileSync(join(repoRoot, "mods/changes-review/main.js"), "utf8");

    assert.equal(mainSource.includes("commit-selector-btn"), false, "commit selector button must be removed");
    assert.equal(mainSource.includes("commit-dropdown-floating"), false, "commit dropdown overlay must be removed");
    assert.equal(mainSource.includes("service-filter-bar"), false, "service filter pill bar must be removed");
    assert.equal(mainSource.includes("microservice-review-bar"), false, "sole repo bar must be removed");
    assert.equal(mainSource.includes("cognivisor.activeService"), false, "changes-review must not filter by activeService");
    assert.equal(mainSource.includes("./dropdown.js"), false, "changes-review must not import dropdown.js");
    assert.equal(mainSource.includes('["add", "-A"]'), false, "commit drawer must not run git add -A");
    assert.ok(mainSource.includes('["add", "--", ...slice]'), "commit drawer must stage only explicit visible dirty paths");
    assert.ok(mainSource.includes('if (!visible) {\n      return div().id("changes");\n    }'), "renderPanel must short-circuit when hidden");
    assert.ok(mainSource.includes("this.pendingRefresh = true"), "refresh must queue pending watch events during loading");
    assert.ok(mainSource.includes("this.pendingRefreshForce = true"), "refresh must preserve force flag on queued refreshes");
    assert.ok(mainSource.includes("reads.map(extractHcReadText)"), "hc read transcripts must extract ExecResult stdout cleanly");
    assert.ok(mainSource.includes("selectPathsToStageForCommit"), "commit drawer must omit already-staged git rm deletions from git add");
    assert.ok(mainSource.includes("sessionBaseline.rev = Math.max("), "baseline mutations must bump rev so files-search cache invalidates");
  });

  test("regression: extractHcReadText handles ExecResult objects, strings, and errors without [object Object]", () => {
    assert.equal(extractHcReadText({ code: 0, stdout: "edited apps/billing/a.ts\n", stderr: "" }), "edited apps/billing/a.ts\n");
    assert.equal(extractHcReadText({ code: 1, stdout: "ignored", stderr: "err" }), "");
    assert.equal(extractHcReadText("raw transcript"), "raw transcript");
    assert.equal(extractHcReadText(null), "");
    assert.equal(extractHcReadText(undefined), "");
  });

  test("regression: selectPathsToStageForCommit omits already-staged git rm deletions (xy === 'D ') while keeping unstaged deletes and edits", () => {
    const workingFiles = [
      { path: "gone-staged.ts", xy: "D ", stagedDeletion: true, status: "D" },
      { path: "gone-unstaged.ts", xy: " D", stagedDeletion: false, status: "D" },
      { path: "edited.ts", xy: " M", stagedDeletion: false, status: "M" },
      { path: "added.ts", xy: "??", stagedDeletion: false, status: "A" },
      { path: "staged-mod.ts", xy: "M ", stagedDeletion: false, status: "M" },
      { path: "edited.ts", xy: " M", stagedDeletion: false, status: "M" }, // duplicate
    ];
    assert.deepEqual(selectPathsToStageForCommit(workingFiles), [
      "gone-unstaged.ts",
      "edited.ts",
      "added.ts",
      "staged-mod.ts",
    ]);
    // Repo with ONLY a git-rm staged deletion still has dirtyPaths.length === 1, but stagePaths === []
    assert.deepEqual(selectPathsToStageForCommit([{ path: "only-rm.ts", xy: "D ", stagedDeletion: true }]), []);
  });

  test("regression: resolveRepoBaseRefWithExec anchors directly on origin/development before origin/HEAD (origin/main)", async () => {
    const devHead = "dddd2222";
    const startHead = "dddd1111";
    const mainHead = "mmmm0000";
    const fakeExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/development\norigin/main\ndevelopment\nmain\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/development")) return { code: 0, stdout: `${devHead}\n`, stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/main")) return { code: 0, stdout: `${mainHead}\n`, stderr: "" };
      if (args.includes("--is-ancestor") && args.includes(startHead)) return { code: 0, stdout: "", stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };

    // Synced with origin/development and no startHead -> must anchor at origin/development (HEAD), NOT origin/main!
    const synced = await resolveRepoBaseRefWithExec("/repo", "development", devHead, null, fakeExec);
    assert.equal(synced.baseRef, "origin/development");
    assert.equal(synced.baseHash, devHead);

    // Pushed commit on development (startHead != devHead) -> falls back to session startHead, NOT origin/main!
    const pushed = await resolveRepoBaseRefWithExec("/repo", "development", devHead, null, fakeExec, { startHead });
    assert.equal(pushed.baseRef, "session start");
    assert.equal(pushed.baseHash, startHead);
    assert.equal(pushed.baseSource, "session");

    // Local-only repo on main with a stale local development branch must anchor to main, not development
    const localOnlyExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 1, stdout: "", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "development\nmain\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("main")) return { code: 0, stdout: `${devHead}\n`, stderr: "" };
      if (args.includes("merge-base") && args.includes("development")) return { code: 0, stdout: `${mainHead}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const localMain = await resolveRepoBaseRefWithExec("/repo", "main", devHead, null, localOnlyExec);
    assert.equal(localMain.baseRef, "main");
    assert.equal(localMain.baseHash, devHead);
  });

  test("regression: collectServiceSessionSnapshot queries committedPaths on first unbaselined refresh, marks xy==='D ', and handles delete-commit-recreate untracked files", async () => {
    const fakeExec = async (_cmd, args) => {
      if (args.includes("status")) {
        return {
          code: 0,
          stdout: "## feat/overlap\x00 M both.ts\x00D  gone.ts\x00?? rec.ts\x00?? brand-new.ts\x00",
          stderr: "",
        };
      }
      if (args.includes("rev-parse")) return { code: 0, stdout: "head2222\n", stderr: "" };
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/main\n", stderr: "" };
      if (args.includes("merge-base")) return { code: 0, stdout: "base1111\n", stderr: "" };
      if (args.includes("--name-status")) {
        return { code: 0, stdout: "M\x00both.ts\x00D\x00gone.ts\x00M\x00rec.ts\x00", stderr: "" };
      }
      if (args.includes("--numstat")) {
        return { code: 0, stdout: "4\t1\tboth.ts\x000\t7\tgone.ts\x002\t5\trec.ts\x00", stderr: "" };
      }
      if (args.includes("--name-only")) {
        return { code: 0, stdout: "both.ts\x00rec.ts\x00", stderr: "" };
      }
      if (args.includes("rev-list")) return { code: 0, stdout: "1\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    const fakeFs = {
      stat: async (p) => {
        if (String(p).endsWith("gone.ts")) throw new Error("ENOENT");
        return { size: 42, mtimeMs: 1_700_000_000_000 };
      },
      readFile: async (p) => Buffer.from(String(p).endsWith("brand-new.ts") ? "l1\nl2\n" : "new1\nnew2\n"),
    };

    const snap = await collectServiceSessionSnapshot(
      { id: "svc", name: "svc", root: "/ws/svc", relPath: "", isSibling: false },
      null,
      { baselineRepo: null },
      { exec: fakeExec, fsPromises: fakeFs },
    );

    // 1) Even with baselineRepo === null, committedPaths was fetched so overlapping committed+dirty `both.ts` stays visible!
    assert.equal(snap.committedPaths.has("both.ts"), true);
    const baseline = buildFreshSessionBaseline([snap], { workspaceRoot: "/ws/svc", startedAt: 1_700_000_100_000, anchored: false });
    const part = partitionSessionUnifiedEntries(snap.files, baseline.repos["/ws/svc"], snap.committedPaths, 1_700_000_100_000);
    assert.equal(part.visible.some((f) => f.path === "both.ts"), true, "committed file with pre-existing dirty edit must remain visible on first refresh");
    assert.equal(part.hidden.some((f) => f.path === "brand-new.ts"), true, "pre-existing untracked file outside base..HEAD stays hidden");

    // 2) `gone.ts` carries xy === "D " and stagedDeletion === true so commit omits it from `git add --`
    const goneWorking = snap.workingFiles.find((w) => w.path === "gone.ts");
    assert.equal(goneWorking?.xy, "D ");
    assert.equal(goneWorking?.stagedDeletion, true);
    assert.equal(selectPathsToStageForCommit(snap.workingFiles).includes("gone.ts"), false);

    // 3) `rec.ts` existed at baseHash, deleted in HEAD, recreated untracked -> uses git diff <baseHash> stats (add:2, del:5), fresh: false!
    const recUnified = snap.files.find((f) => f.path === "rec.ts");
    assert.equal(recUnified?.fresh, false);
    assert.equal(recUnified?.status, "M");
    assert.equal(recUnified?.add, 2);
    assert.equal(recUnified?.del, 5);
    const brandNewUnified = snap.files.find((f) => f.path === "brand-new.ts");
    assert.equal(brandNewUnified?.fresh, true);
    assert.equal(brandNewUnified?.add, 2);
  });

  test("regression: Windows single-repo workspace attribution without pane.cwd, case-insensitive baseline lookup, and git-history tab preservation", async () => {
    // 1. Single-repo Space opened on C:\Dev\Global66\ms-beneficiary where Windows ConPTY reports no pane.cwd
    //    and all changes are committed (workingCount = 0) must still be attributed via inWorkspaceRoot.
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: true,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: false,
      }),
      true,
    );
    // Sibling / child repo without pane.cwd or edits remains strictly excluded.
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: false,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: false,
      }),
      false,
    );

    // 2. Case-insensitive baseline repo lookup and disk workspace matching on Windows drive paths
    const reposMap = {
      "C:/Dev/Global66/ms-beneficiary": { startHead: "abc123", dirtyFiles: { "a.java": { status: "M", sig: "10:1" } } },
    };
    assert.deepEqual(
      findBaselineRepoEntry(reposMap, "c:\\dev\\global66\\ms-beneficiary\\", true),
      reposMap["C:/Dev/Global66/ms-beneficiary"],
    );
    assert.equal(findBaselineRepoEntry(reposMap, "/ws/Other", false), null);

    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const appHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "herdr-win-case-baseline-"));
    try {
      const saved = {
        version: 1,
        rev: 1,
        startedAt: 1700000000000,
        workspaceRoot: "C:/Dev/Global66/ms-beneficiary",
        repos: reposMap,
      };
      await writeDiskSessionBaseline(appHomeDir, "tab-win", "C:\\Dev\\Global66\\ms-beneficiary", "master", saved, "", fs);
      const loaded = await readDiskSessionBaseline(appHomeDir, "tab-win", "c:\\dev\\global66\\ms-beneficiary", ["master"], false, fs);
      assert.ok(loaded, "Windows baseline load must tolerate drive/folder case differences");
      assert.equal(loaded.workspaceRoot, "C:/Dev/Global66/ms-beneficiary");
    } finally {
      await fs.rm(appHomeDir, { recursive: true, force: true });
    }

    // 3. Viewing a git-history tab preserves the space's agent terminal tab as sessionTabId
    const space = {
      id: "sp1",
      tabs: [
        { id: "tab-agent", active: false },
        { id: "tab-git", active: true },
      ],
    };
    const allPanes = [
      { tab: "tab-agent", terminal: "term-1" },
      { tab: "tab-git", mod: "git-history" },
    ];
    assert.equal(resolveSessionAgentTabId(space, allPanes, { sp1: "tab-agent" }), "tab-agent");
  });

  test("regression: resolveRepoBaseRefWithExec handles multi-base Gitflow branches (prod/dev/release) and closest merge-base without hiding commits", async () => {
    const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const MASTER_BASE = "1111111111111111111111111111111111111111";
    const DEV_BASE = "2222222222222222222222222222222222222222";
    const REL_BASE = "3333333333333333333333333333333333333333";

    assert.deepEqual(inferBranchBaseHintRefs("nmunoz/prod/BMB-4364-remove-duplicate-check"), ["origin/master", "origin/main", "master", "main"]);
    assert.deepEqual(inferBranchBaseHintRefs("nmunoz/dev/BMB-4277-card-limit"), ["origin/development", "origin/develop", "development", "develop"]);
    assert.deepEqual(inferBranchBaseHintRefs("nmunoz/release/v2.1"), ["origin/release", "release"]);
    assert.deepEqual(inferBranchBaseHintRefs("feat/PROJ-412"), []);

    // 1. Prod branch (`nmunoz/prod/...`) already merged into `origin/development` (merge-base === HEAD)
    //    but NOT yet merged into `origin/master` must still diff against `origin/master` (never return 0 files!)
    const prodExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/development\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/development\norigin/master\norigin/release\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/development")) return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/master")) return { code: 0, stdout: `${MASTER_BASE}\n`, stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/release")) return { code: 0, stdout: `${REL_BASE}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const prodRes = await resolveRepoBaseRefWithExec("/ws/ms-beneficiary", "nmunoz/prod/BMB-4364-remove-duplicate-check", HEAD, null, prodExec);
    assert.deepEqual(prodRes, { hasHead: true, baseRef: "origin/master", baseHash: MASTER_BASE, baseSource: "base" });

    // 2. Unhinted feature branch cut from `origin/development` (3 commits ahead) while `origin/HEAD` is `origin/master` (242 commits behind)
    //    picks the closest ancestor (`origin/development`) instead of flooding 242 commits from `origin/master`.
    const closestExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/master\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/development\norigin/master\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/master")) return { code: 0, stdout: `${MASTER_BASE}\n`, stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/development")) return { code: 0, stdout: `${DEV_BASE}\n`, stderr: "" };
      if (args.includes("rev-list") && args.includes(`${MASTER_BASE}..HEAD`)) return { code: 0, stdout: "242\n", stderr: "" };
      if (args.includes("rev-list") && args.includes(`${DEV_BASE}..HEAD`)) return { code: 0, stdout: "3\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const closestRes = await resolveRepoBaseRefWithExec("/ws/ms-company", "feat/IN-32672-risk-score", HEAD, null, closestExec);
    assert.deepEqual(closestRes, { hasHead: true, baseRef: "origin/development", baseHash: DEV_BASE, baseSource: "base" });

    // 3. Brand-new empty unhinted branch cut directly off `origin/development` (`merge-base === HEAD`)
    //    must NOT flood with 242 commits from `origin/master`; falls back cleanly to HEAD.
    const freshBranchExec = async (_cmd, args) => {
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/master\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/development\norigin/master\n", stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/development")) return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      if (args.includes("merge-base") && args.includes("origin/master")) return { code: 0, stdout: `${MASTER_BASE}\n`, stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const freshRes = await resolveRepoBaseRefWithExec("/ws/ms-company", "feat/brand-new", HEAD, null, freshBranchExec);
    assert.equal(freshRes.baseHash, HEAD);
  });

  test("regression: paired multi-microservice feature branch and strict changed-file transcript attribution include sibling repo without leaking unrelated siblings", () => {
    const walletRes = {
      service: { id: ".", name: "ms-wallet-extract-mirror", root: "C:/Dev/Global66/ms-wallet-extract-mirror", isSibling: false },
      branch: "nmunoz/dev/extract-accounts-with-mirror",
    };
    const gatewayRes = {
      service: { id: "../ms-product-gateway-extract-mirror", name: "ms-product-gateway-extract-mirror", root: "C:/Dev/Global66/ms-product-gateway-extract-mirror", isSibling: true },
      branch: "nmunoz/dev/extract-accounts-with-mirror",
    };
    const cardRes = {
      service: { id: "../ms-card", name: "ms-card", root: "C:/Dev/Global66/ms-card", isSibling: true },
      branch: "nmunoz/dev/BMB-4277-card-limit-duplicates",
    };
    const baseWalletRes = {
      service: { id: "../ms-wallet", name: "ms-wallet", root: "C:/Dev/Global66/ms-wallet", isSibling: true },
      branch: "master",
    };

    const activeBranches = collectActiveFeatureBranches(
      [walletRes, gatewayRes, cardRes, baseWalletRes],
      { workspaceRoot: "c:\\dev\\global66\\ms-wallet-extract-mirror", paneCwds: [], isWindows: true },
    );
    assert.deepEqual(Array.from(activeBranches), ["nmunoz/dev/extract-accounts-with-mirror"]);
    assert.equal(isMatchingFeatureBranch(gatewayRes.branch, activeBranches), true);
    assert.equal(isMatchingFeatureBranch(cardRes.branch, activeBranches), false);
    assert.equal(isMatchingFeatureBranch("master", activeBranches), false);

    // Base branches on active repo must NEVER populate activeFeatureBranches (no sibling leak when both sit on development/master)
    const onBaseBranches = collectActiveFeatureBranches(
      [{ service: { id: ".", name: "ms-wallet", root: "/ws/ms-wallet" }, branch: "development" }],
      { workspaceRoot: "/ws/ms-wallet" },
    );
    assert.equal(onBaseBranches.size, 0);
    assert.equal(isMatchingFeatureBranch("development", onBaseBranches), false);

    // Paired sibling repo gets attributed even when changes are already committed (hasNewWorkingEdit = false, headMoved = false)
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: false,
        sameFeatureBranch: true,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: false,
      }),
      true,
    );

    // Cross-repo edits on DIFFERENT branch names: attributed when transcript mentions BOTH repo name AND an actually changed file
    const gatewaySvc = { name: "ms-product-gateway", relPath: "", root: "C:/Dev/Global66/ms-product-gateway" };
    const gatewayFiles = [
      { path: "src/main/java/com/global/productgateway/service/AccountMirrorServiceImpl.java" },
    ];
    const cardSvc = { name: "ms-card", relPath: "", root: "C:/Dev/Global66/ms-card" };
    const cardOldFiles = [
      { path: "src/main/java/com/global/card/CardLimitServiceImpl.java" },
    ];
    const transcript = [
      "Read ../ms-card/pom.xml to check dependency version",
      "Updated ../ms-product-gateway/src/main/java/com/global/productgateway/service/AccountMirrorServiceImpl.java",
      "Committed mirror endpoint in ms-product-gateway",
    ].join("\n");

    assert.equal(changedFilesMatchTranscript(gatewaySvc, gatewayFiles, transcript, true), true);
    assert.equal(
      changedFilesMatchTranscript(cardSvc, cardOldFiles, transcript, true),
      false,
      "reading an unrelated file (pom.xml) in ms-card must NOT attribute ms-card's unrelated diff files",
    );
    // Generic filenames (pom.xml, README.md) alone don't trigger false basename matches when full path differs
    assert.equal(
      changedFilesMatchTranscript(cardSvc, [{ path: "sub/pom.xml" }], "Read ../ms-card/pom.xml", true),
      false,
    );
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: false,
        sameFeatureBranch: false,
        inSessionRepos: false,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: true,
        changedFileMatchesTranscript: true,
      }),
      true,
    );
  });

  test("regression: raceWithTimeout, formatRefreshTimeoutError, and git exec timeout prevent infinite Loading changes deadlocks", async () => {
    assert.ok(DEFAULT_GIT_EXEC_TIMEOUT_MS > 0);
    assert.ok(DEFAULT_HC_READ_TIMEOUT_MS > 0);
    assert.ok(DEFAULT_REFRESH_WATCHDOG_MS > DEFAULT_GIT_EXEC_TIMEOUT_MS);

    // 1. Fast promise resolves immediately and cancels timer
    let cancelled = false;
    const fakeTimer = {
      after(_ms, _cb) {
        return { cancel() { cancelled = true; } };
      },
    };
    const fast = await raceWithTimeout(Promise.resolve({ code: 0, stdout: "ok" }), 500, { fallback: null, timer: fakeTimer });
    assert.deepEqual(fast, { code: 0, stdout: "ok" });
    assert.equal(cancelled, true);

    // 2. Hung promise times out cleanly to fallback and fires onTimeout
    let timedOutCalled = false;
    const never = new Promise(() => {});
    const timed = await raceWithTimeout(never, 20, {
      fallback: "FALLBACK",
      onTimeout: () => { timedOutCalled = true; },
    });
    assert.equal(timed, "FALLBACK");
    assert.equal(timedOutCalled, true);

    // 3. Rejected promise resolves cleanly to fallback without throwing
    const rejected = await raceWithTimeout(Promise.reject(new Error("ipc dead")), 500, { fallback: null });
    assert.equal(rejected, null);

    // 4. Timeout error message names the stalled phase and seconds
    const errMsg = formatRefreshTimeoutError("transcript", 18000);
    assert.match(errMsg, /transcript/);
    assert.match(errMsg, /18s/);
    assert.match(errMsg, /Retry/);

    // 5. resolveRepoBaseRefWithExec and collectServiceSessionSnapshot pass explicit timeout to execFn
    const seenTimeouts = [];
    const mockExec = async (_cmd, args, opts) => {
      seenTimeouts.push(opts?.timeout);
      if (args.includes("status")) return { code: 0, stdout: "## main\0", stderr: "" };
      if (args.includes("rev-parse")) return { code: 0, stdout: "aaaa\n", stderr: "" };
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
      if (args.includes("for-each-ref")) return { code: 0, stdout: "origin/main\n", stderr: "" };
      if (args.includes("merge-base")) return { code: 0, stdout: "aaaa\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    await collectServiceSessionSnapshot(
      { id: ".", name: "svc", root: "/ws/svc", relPath: "", isSibling: false },
      null,
      {},
      { exec: mockExec },
    );
    assert.ok(seenTimeouts.length >= 4);
    assert.ok(seenTimeouts.every((t) => t === DEFAULT_GIT_EXEC_TIMEOUT_MS));
  });

  test("regression: parseGitHeadBranch, resolveGitDirPath, and readLocalGitHeadBranch read standard repos and linked worktrees without spawning git", async () => {
    assert.equal(parseGitHeadBranch("ref: refs/heads/nmunoz/dev/BMB-4500\n"), "nmunoz/dev/BMB-4500");
    assert.equal(parseGitHeadBranch("4f90a2b7e1234567890abcdef1234567890abcde\n"), "");
    assert.equal(
      resolveGitDirPath("C:/Dev/Global66/ms-company-BMB-4561", "gitdir: C:/Dev/Global66/ms-company/.git/worktrees/ms-company-BMB-4561\r\n"),
      "C:/Dev/Global66/ms-company/.git/worktrees/ms-company-BMB-4561",
    );
    assert.equal(
      resolveGitDirPath("/ws/ms-company-wt", "gitdir: ../ms-company/.git/worktrees/ms-company-wt\n"),
      join("/ws/ms-company-wt", "../ms-company/.git/worktrees/ms-company-wt"),
    );

    const fakeFs = {
      async readFile(targetPath) {
        const norm = String(targetPath).replace(/\\/g, "/");
        if (norm === "/ws/ms-beneficiary/.git/HEAD") {
          return "ref: refs/heads/nmunoz/dev/BMB-4500-extract\n";
        }
        if (norm === "/ws/ms-company-BMB-4561/.git") {
          return "gitdir: /ws/ms-company/.git/worktrees/ms-company-BMB-4561\n";
        }
        if (norm === "/ws/ms-company/.git/worktrees/ms-company-BMB-4561/HEAD") {
          return "ref: refs/heads/nmunoz/ci/BMB-4561-validate-webhook\n";
        }
        if (norm === "/ws/detached/.git/HEAD") {
          return "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n";
        }
        throw new Error("ENOENT");
      },
    };

    assert.equal(await readLocalGitHeadBranch("/ws/ms-beneficiary", fakeFs), "nmunoz/dev/BMB-4500-extract");
    assert.equal(await readLocalGitHeadBranch("/ws/ms-company-BMB-4561", fakeFs), "nmunoz/ci/BMB-4561-validate-webhook");
    assert.equal(await readLocalGitHeadBranch("/ws/detached", fakeFs), "");
    assert.equal(await readLocalGitHeadBranch("/ws/missing", fakeFs), "");
  });

  test("regression: two-phase selectSnapshotCandidateRepos and selectRelevantDeferredRepos skip hundreds of untouched siblings", () => {
    assert.ok(SMALL_WORKSPACE_REPO_CAP >= 4);
    assert.ok(MAX_SIBLING_HEAD_PROBES >= 100);

    const siblings = Array.from({ length: 120 }, (_, i) => ({
      id: `../ms-svc-${i}`,
      name: `ms-svc-${i}`,
      relPath: "",
      root: `C:/Dev/Global66/ms-svc-${i}`,
      isSibling: true,
    }));
    const candidates = [
      { id: ".", name: "ms-beneficiary", relPath: "", root: "C:/Dev/Global66/ms-beneficiary", isSibling: false },
      { id: "../ms-company", name: "ms-company", relPath: "", root: "C:/Dev/Global66/ms-company", isSibling: true },
      { id: "../ms-card", name: "ms-card", relPath: "", root: "C:/Dev/Global66/ms-card", isSibling: true },
      { id: "../ms-card-v2", name: "ms-card-v2", relPath: "", root: "C:/Dev/Global66/ms-card-v2", isSibling: true },
      ...siblings,
    ];

    const part = selectSnapshotCandidateRepos(candidates, {
      workspaceRoot: "C:\\Dev\\Global66\\ms-beneficiary",
      paneCwds: ["C:\\Dev\\Global66\\ms-beneficiary"],
      sessionRepos: ["C:/Dev/Global66/ms-svc-7"],
      isWindows: true,
    });
    assert.deepEqual(part.primary.map((s) => s.name), ["ms-beneficiary", "ms-svc-7"]);
    assert.equal(part.deferred.length, 122);

    const activeBranches = new Set(["nmunoz/dev/BMB-4500-extract"]);
    const probedBranches = new Map([
      ["c:/dev/global66/ms-company", "nmunoz/dev/BMB-4500-extract"],
      ["c:/dev/global66/ms-svc-0", "development"],
      ["c:/dev/global66/ms-svc-1", "nmunoz/dev/other-old-branch"],
    ]);
    const transcript = "Edited ../ms-card/src/CardService.java and ran tests in ms-beneficiary";

    assert.equal(serviceMentionedInTranscript(candidates[2], transcript, true), true);
    assert.equal(serviceMentionedInTranscript(candidates[3], transcript, true), false);

    const selectedDeferred = selectRelevantDeferredRepos(part.deferred, {
      transcript,
      activeFeatureBranches: activeBranches,
      probedBranches,
      isWindows: true,
    });
    assert.deepEqual(selectedDeferred.map((s) => s.name), ["ms-company", "ms-card"]);
    assert.equal(selectedDeferred[0].branch, "nmunoz/dev/BMB-4500-extract");

    // Large non-git parent folder (50 child repos) must NOT snapshot all children upfront.
    const bigParentRepos = Array.from({ length: 50 }, (_, i) => ({
      id: `ms-svc-${i}`,
      name: `ms-svc-${i}`,
      relPath: `ms-svc-${i}`,
      root: `C:/Dev/Global66/ms-svc-${i}`,
      isSibling: false,
    }));
    const bigParentPart = selectSnapshotCandidateRepos(bigParentRepos, {
      workspaceRoot: "C:\\Dev\\Global66",
      paneCwds: ["C:\\Dev\\Global66"],
      sessionRepos: ["C:/Dev/Global66/ms-svc-3"],
      isWindows: true,
    });
    assert.deepEqual(bigParentPart.primary.map((s) => s.name), ["ms-svc-3"]);
    assert.equal(bigParentPart.deferred.length, 49);

    // Small non-git multi-repo container (<= cap) still includes its child repos directly.
    const smallPart = selectSnapshotCandidateRepos(bigParentRepos.slice(0, 3), {
      workspaceRoot: "C:\\Dev\\Global66",
      paneCwds: ["C:\\Dev\\Global66"],
      sessionRepos: [],
      isWindows: true,
    });
    assert.equal(smallPart.primary.length, 3);
    assert.equal(smallPart.deferred.length, 0);
  });

  test("regression: Gitflow hint short-circuit, baseRefCache, clean-repo diff skip, isStale, and runWithConcurrency cut git spawns dramatically", async () => {
    const HEAD = "1111111111111111111111111111111111111111";
    const BASE = "2222222222222222222222222222222222222222";
    const mergeBaseTargets = [];
    let execCount = 0;

    const gitflowExec = async (_cmd, args) => {
      execCount += 1;
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/remotes/origin/master\n", stderr: "" };
      if (args.includes("for-each-ref")) {
        return {
          code: 0,
          stdout: [
            "origin/development",
            "origin/develop",
            "origin/main",
            "origin/master",
            "origin/release",
            "origin/ci",
          ].join("\n"),
          stderr: "",
        };
      }
      if (args.includes("merge-base")) {
        const target = args[args.length - 1];
        mergeBaseTargets.push(target);
        if (target === "origin/development") return { code: 0, stdout: `${BASE}\n`, stderr: "" };
        return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };

    const baseRefCache = new Map();
    const res1 = await resolveRepoBaseRefWithExec(
      "/ws/ms-beneficiary",
      "nmunoz/dev/BMB-4500-extract",
      HEAD,
      null,
      gitflowExec,
      { baseRefCache },
    );
    assert.equal(res1.baseRef, "origin/development");
    assert.equal(res1.baseHash, BASE);
    // Only hinted base refs (`origin/development`, `origin/develop`) should be queried, never all 6.
    assert.deepEqual(mergeBaseTargets.sort(), ["origin/develop", "origin/development"]);

    // Second call with identical headHash hits baseRefCache with 0 exec spawns.
    const countAfterFirst = execCount;
    const res2 = await resolveRepoBaseRefWithExec(
      "/ws/ms-beneficiary",
      "nmunoz/dev/BMB-4500-extract",
      HEAD,
      null,
      gitflowExec,
      { baseRefCache },
    );
    assert.equal(res2.baseHash, BASE);
    assert.equal(execCount, countAfterFirst);

    // Clean repo anchored at HEAD skips `git diff --name-status` and `git diff --numstat`.
    const cleanCmds = [];
    const cleanExec = async (_cmd, args) => {
      const sub = args.find((a) => !a.startsWith("-") && a !== "core.fsmonitor=false" && a !== "diff.autoRefreshIndex=false");
      cleanCmds.push(sub);
      if (sub === "status") return { code: 0, stdout: "## development...origin/development\0", stderr: "" };
      if (sub === "rev-parse") return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      if (sub === "symbolic-ref") return { code: 0, stdout: "refs/remotes/origin/development\n", stderr: "" };
      if (sub === "for-each-ref") return { code: 0, stdout: "origin/development\n", stderr: "" };
      if (sub === "merge-base") return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    const cleanSnap = await collectServiceSessionSnapshot(
      { id: ".", name: "ms-clean", root: "/ws/ms-clean", relPath: "", isSibling: false },
      null,
      { baseRefCache },
      { exec: cleanExec },
    );
    assert.equal(cleanSnap.files.length, 0);
    assert.equal(cleanCmds.includes("diff"), false, "clean repo at HEAD must skip git diff calls");

    // Stale callback aborts snapshot immediately without spawning git.
    let staleExecCalls = 0;
    const staleSnap = await collectServiceSessionSnapshot(
      { id: ".", name: "ms-stale", root: "/ws/ms-stale", relPath: "", isSibling: false },
      null,
      { isStale: () => true },
      { exec: async () => { staleExecCalls += 1; return { code: 0, stdout: "", stderr: "" }; } },
    );
    assert.equal(staleSnap.stale, true);
    assert.equal(staleExecCalls, 0);

    // runWithConcurrency respects bound, preserves order, and stops launching once stale.
    let active = 0;
    let peak = 0;
    let started = 0;
    let stopNow = false;
    const poolOut = await runWithConcurrency(
      [10, 20, 30, 40, 50, 60],
      2,
      async (v) => {
        started += 1;
        active += 1;
        if (active > peak) peak = active;
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        if (v === 20) stopNow = true;
        return v * 2;
      },
      () => stopNow,
    );
    assert.ok(peak <= 2);
    assert.equal(poolOut[0], 20);
    assert.equal(poolOut[1], 40);
    assert.ok(started < 6, "runWithConcurrency must stop launching remaining items once stale");
  });

  test("regression: snapshot timeout resilience (clean base fast-path, cleanSnapshotCache, wrapBoundedExec, wave budgets, backoff)", async () => {
    // 1. Windows watchdog exceeds POSIX watchdog and git exec timeout
    assert.ok(WINDOWS_REFRESH_WATCHDOG_MS > DEFAULT_REFRESH_WATCHDOG_MS);
    assert.ok(DEFAULT_REFRESH_WATCHDOG_MS > DEFAULT_GIT_EXEC_TIMEOUT_MS);

    // 2. Exponential timeout backoff prevents 30s retry/log storms
    assert.equal(computeRefreshTimeoutBackoffMs(0), 0);
    assert.equal(computeRefreshTimeoutBackoffMs(1), 15_000);
    assert.equal(computeRefreshTimeoutBackoffMs(2), 30_000);
    assert.equal(computeRefreshTimeoutBackoffMs(3), 60_000);
    assert.equal(computeRefreshTimeoutBackoffMs(4), 120_000);
    assert.equal(computeRefreshTimeoutBackoffMs(9), 120_000);

    // 3. wrapBoundedExec settles hung subprocesses cleanly with code 124
    const hungExec = () => new Promise(() => {});
    const boundedHung = wrapBoundedExec(hungExec, { timeoutMs: 25 });
    const timedOutRes = await boundedHung("git", [...READ_GIT_FLAGS, "status"], { cwd: "/repo" });
    assert.equal(timedOutRes.code, 124);
    assert.equal(timedOutRes.timedOut, true);
    assert.match(timedOutRes.stderr, /timed out/i);

    // 4. Synced clean base-branch fast-path skips resolveRepoBaseRefWithExec and git diff completely
    const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const baseFastCmds = [];
    const baseFastExec = async (_cmd, args) => {
      const sub = args.find((a) => !a.startsWith("-") && a !== "core.fsmonitor=false" && a !== "diff.autoRefreshIndex=false");
      baseFastCmds.push(sub);
      if (sub === "status") return { code: 0, stdout: "## development...origin/development\0", stderr: "" };
      if (sub === "rev-parse") return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      throw new Error(`unexpected extra git call: ${sub}`);
    };
    const fastSnap = await collectServiceSessionSnapshot(
      { id: "../ms-clean", name: "ms-clean", root: "C:/Dev/Global66/ms-clean", relPath: "", isSibling: true },
      null,
      {},
      { exec: baseFastExec },
    );
    assert.equal(fastSnap.error, undefined);
    assert.equal(fastSnap.files.length, 0);
    assert.equal(fastSnap.baseRef, "origin/development");
    assert.equal(fastSnap.baseHash, HEAD);
    assert.deepEqual(baseFastCmds.sort(), ["rev-parse", "status"]);

    // 5. Clean feature-branch snapshot reuses cleanSnapshotCache on second refresh (0 diff/rev-list calls)
    const BASE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const cleanSnapshotCache = new Map();
    const baseRefCache = new Map();
    let diffCalls = 0;
    const featCleanExec = async (_cmd, args) => {
      const sub = args.find((a) => !a.startsWith("-") && a !== "core.fsmonitor=false" && a !== "diff.autoRefreshIndex=false");
      if (sub === "status") return { code: 0, stdout: "## nmunoz/dev/BMB-4570...origin/nmunoz/dev/BMB-4570 [ahead 1]\0", stderr: "" };
      if (sub === "rev-parse") return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
      if (sub === "symbolic-ref") return { code: 0, stdout: "refs/remotes/origin/development\n", stderr: "" };
      if (sub === "for-each-ref") return { code: 0, stdout: "origin/development\n", stderr: "" };
      if (sub === "merge-base") return { code: 0, stdout: `${BASE}\n`, stderr: "" };
      if (sub === "diff") {
        diffCalls += 1;
        if (args.includes("--name-status")) return { code: 0, stdout: "M\0src/app.js\0", stderr: "" };
        if (args.includes("--numstat")) return { code: 0, stdout: "4\t1\tsrc/app.js\0", stderr: "" };
        return { code: 0, stdout: "src/app.js\0", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const svc = { id: ".", name: "ms-company", root: "/ws/ms-company", relPath: "", isSibling: false };
    const snap1 = await collectServiceSessionSnapshot(svc, null, { baseRefCache, cleanSnapshotCache }, { exec: featCleanExec });
    assert.equal(snap1.files.length, 1);
    assert.equal(diffCalls, 2);
    const snap2 = await collectServiceSessionSnapshot(svc, null, { baseRefCache, cleanSnapshotCache }, { exec: featCleanExec });
    assert.equal(snap2.files.length, 1);
    assert.equal(snap2.files[0].path, "src/app.js");
    assert.equal(diffCalls, 2, "second clean snapshot must reuse cleanSnapshotCache with 0 diff spawns");

    // 6. selectSnapshotCandidateRepos splits corePrimary vs secondaryPrimary and prioritizes dirty sessionRepos
    const part = selectSnapshotCandidateRepos(
      [
        { id: "../clean-sib", name: "clean-sib", root: "C:/Dev/Global66/clean-sib", isSibling: true, workingCount: 0, aheadCount: 0 },
        { id: ".", name: "ms-company", root: "C:/Dev/Global66/ms-company", isSibling: false, workingCount: 0, aheadCount: 0 },
        { id: "../dirty-sib", name: "dirty-sib", root: "C:/Dev/Global66/dirty-sib", isSibling: true, workingCount: 2, aheadCount: 0 },
        { id: "../untouched", name: "untouched", root: "C:/Dev/Global66/untouched", isSibling: true, workingCount: 0, aheadCount: 0 },
      ],
      {
        workspaceRoot: "C:\\Dev\\Global66\\ms-company",
        sessionRepos: ["C:/Dev/Global66/clean-sib", "C:/Dev/Global66/dirty-sib"],
        isWindows: true,
      },
    );
    assert.deepEqual(part.corePrimary.map((s) => s.name), ["ms-company"]);
    assert.deepEqual(part.secondaryPrimary.map((s) => s.name), ["dirty-sib", "clean-sib"]);
    assert.deepEqual(part.deferred.map((s) => s.name), ["untouched"]);

    // 7. runWithConcurrency respects budgetMs + minCompleted and returns partial results cleanly
    let fakeNow = 1000;
    const budgetedOut = await runWithConcurrency(
      ["a", "b", "c", "d"],
      1,
      async (item) => {
        fakeNow += 60;
        return item.toUpperCase();
      },
      null,
      { budgetMs: 100, minCompleted: 1, nowFn: () => fakeNow },
    );
    assert.equal(budgetedOut[0], "A");
    assert.equal(budgetedOut[1], "B");
    assert.equal(budgetedOut[2], undefined, "items past budgetMs must not launch");
    assert.equal(budgetedOut[3], undefined);
  });

  test("git worktree isolation: discovery, transcript detection, main-repo shadowing, and watch rules", async () => {
    // 1. Cross-platform path resolution & gitdir main-repo parsing
    assert.equal(
      resolveNormalizedPath("/repos/ms-company", "../ms-company-BMB-4570"),
      "/repos/ms-company-BMB-4570",
    );
    assert.equal(
      resolveNormalizedPath("C:\\Dev\\Global66\\ms-company", "..\\ms-company-BMB-4570\\.git"),
      "C:/Dev/Global66/ms-company-BMB-4570/.git",
    );
    const parsedStd = parseWorktreeMainRepoFromGitDir("C:/Dev/Global66/ms-company/.git/worktrees/ms-company-BMB-4570");
    assert.deepEqual(parsedStd, {
      isWorktree: true,
      mainRepoRoot: "C:/Dev/Global66/ms-company",
      worktreeName: "ms-company-BMB-4570",
      worktreeGitDir: "C:/Dev/Global66/ms-company/.git/worktrees/ms-company-BMB-4570",
    });
    assert.equal(
      parseWorktreeMainRepoFromGitDir("/repos/app/.git/modules/sub"),
      null,
      "submodules under .git/modules must not be treated as worktrees",
    );

    // 2. Zero-git local worktree inspection + discovery on real temp directories
    const tmp = await mkdtemp(join(tmpdir(), "cognivisor-wt-"));
    try {
      const mainRoot = join(tmp, "ms-company");
      const siblingWt = join(tmp, "ms-company-BMB-4570");
      const nestedWt = join(mainRoot, ".worktrees", "feat-nested");
      const staleWt = join(tmp, "ms-company-deleted");

      await mkdir(join(mainRoot, ".git", "worktrees", "wt-sib"), { recursive: true });
      await mkdir(join(mainRoot, ".git", "worktrees", "wt-nested"), { recursive: true });
      await mkdir(join(mainRoot, ".git", "worktrees", "wt-stale"), { recursive: true });
      await mkdir(siblingWt, { recursive: true });
      await mkdir(nestedWt, { recursive: true });

      await writeFile(join(mainRoot, ".git", "worktrees", "wt-sib", "gitdir"), `${siblingWt}/.git\n`, "utf8");
      await writeFile(join(mainRoot, ".git", "worktrees", "wt-sib", "HEAD"), "ref: refs/heads/nmunoz/dev/BMB-4570\n", "utf8");
      await writeFile(join(siblingWt, ".git"), `gitdir: ${mainRoot}/.git/worktrees/wt-sib\n`, "utf8");

      await writeFile(join(mainRoot, ".git", "worktrees", "wt-nested", "gitdir"), "../../../.worktrees/feat-nested/.git\n", "utf8");
      await writeFile(join(mainRoot, ".git", "worktrees", "wt-nested", "HEAD"), "ref: refs/heads/feat/nested\n", "utf8");
      await writeFile(join(nestedWt, ".git"), "gitdir: ../../.git/worktrees/wt-nested\n", "utf8");

      // Stale registration pointing to a directory that no longer exists
      await writeFile(join(mainRoot, ".git", "worktrees", "wt-stale", "gitdir"), `${staleWt}/.git\n`, "utf8");

      const mainMeta = await inspectLocalGitWorktreeMeta(mainRoot);
      assert.equal(mainMeta.isWorktree, false);

      const sibMeta = await inspectLocalGitWorktreeMeta(siblingWt);
      assert.equal(sibMeta.isWorktree, true);
      assert.equal(sibMeta.mainRepoRoot, normPathStr(mainRoot));

      const nestedMeta = await inspectLocalGitWorktreeMeta(nestedWt);
      assert.equal(nestedMeta.isWorktree, true);
      assert.equal(nestedMeta.mainRepoRoot, normPathStr(mainRoot));

      const discovered = await readLocalLinkedWorktrees(mainRoot);
      assert.equal(discovered.length, 2, "stale/deleted worktrees must be filtered out");
      const sibDisc = discovered.find((w) => w.worktreeName === "wt-sib");
      const nestedDisc = discovered.find((w) => w.worktreeName === "wt-nested");
      assert.equal(sibDisc?.root, normPathStr(siblingWt));
      assert.equal(sibDisc?.branch, "nmunoz/dev/BMB-4570");
      assert.equal(nestedDisc?.root, normPathStr(nestedWt));
      assert.equal(nestedDisc?.branch, "feat/nested");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }

    // 3. SSH fallback parser (`git worktree list --porcelain`)
    const porcelain = [
      "worktree /srv/repos/ms-company",
      "HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "branch refs/heads/development",
      "",
      "worktree /srv/repos/ms-company-wt1",
      "HEAD bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "branch refs/heads/feat/wt1",
      "",
      "worktree /srv/repos/ms-company-gone",
      "HEAD cccccccccccccccccccccccccccccccccccccccc",
      "prunable gitdir file points to non-existent location",
    ].join("\n");
    const parsedPorcelain = parseGitWorktreeListPorcelain(porcelain);
    assert.equal(parsedPorcelain.mainRepoRoot, "/srv/repos/ms-company");
    assert.equal(parsedPorcelain.worktrees.length, 1);
    assert.equal(parsedPorcelain.worktrees[0].root, "/srv/repos/ms-company-wt1");
    assert.equal(parsedPorcelain.worktrees[0].branch, "feat/wt1");

    // 4. Transcript `git worktree add` extraction
    const tr = [
      "$ \x1b[32mgit worktree add -b nmunoz/dev/BMB-4570 ../ms-company-BMB-4570 origin/development\x1b[0m",
      "Preparing worktree (new branch 'nmunoz/dev/BMB-4570')",
      "$ git -C C:\\Dev\\Global66\\ms-company worktree add --track -B fix \".worktrees/hot fix\" origin/main && cd .worktrees",
    ].join("\n");
    const targets = extractWorktreeAddTargetsFromTranscript(tr);
    assert.deepEqual(targets, [
      { path: "../ms-company-BMB-4570", gitCwd: "" },
      { path: ".worktrees/hot fix", gitCwd: "C:\\Dev\\Global66\\ms-company" },
    ]);

    // 5. resolveSessionWorktreeBindings: transcriptAdd binds worktree and shadows main repo
    const mainWin = "C:/Dev/Global66/ms-company";
    const wtWin = "C:/Dev/Global66/ms-company-BMB-4570";
    const nestedWin = "C:/Dev/Global66/ms-company/.worktrees/feat-nested";
    const wtMap = new Map([
      [
        mainWin.toLowerCase(),
        [
          { root: wtWin, name: "ms-company-BMB-4570", worktreeName: "wt-sib", mainRepoRoot: mainWin, branch: "nmunoz/dev/BMB-4570", createdAtMs: 5000 },
          { root: nestedWin, name: "feat-nested", worktreeName: "wt-nested", mainRepoRoot: mainWin, branch: "feat/nested", createdAtMs: 1000 },
        ],
      ],
    ]);

    const resTranscript = resolveSessionWorktreeBindings({
      workspaceRoot: "C:\\Dev\\Global66\\ms-company",
      paneCwds: ["C:\\Dev\\Global66\\ms-company"],
      transcript: "$ git worktree add -b nmunoz/dev/BMB-4570 ../ms-company-BMB-4570 origin/development",
      linkedWorktreesByMain: wtMap,
      isWindows: true,
    });
    assert.equal(resTranscript.shadowedMainRoots.has(mainWin.toLowerCase()), true, "main repo must be shadowed when worktree is active");
    assert.equal(resTranscript.activeWorktreeRoots.has(wtWin.toLowerCase()), true);
    assert.equal(resTranscript.activeBindings.get(mainWin.toLowerCase())?.source, "transcriptAdd");
    assert.deepEqual(resTranscript.nextPersistedBindings[mainWin], { root: wtWin, mode: "auto" });

    // 6. Nested worktree via paneCwd overrides main repo even though it's inside workspaceRoot
    const resNestedCwd = resolveSessionWorktreeBindings({
      workspaceRoot: mainWin,
      paneCwds: ["C:\\Dev\\Global66\\ms-company\\.worktrees\\feat-nested\\src"],
      transcript: "",
      linkedWorktreesByMain: wtMap,
      isWindows: true,
    });
    assert.equal(resNestedCwd.shadowedMainRoots.has(mainWin.toLowerCase()), true);
    assert.equal(resNestedCwd.activeWorktreeRoots.has(nestedWin.toLowerCase()), true);
    assert.equal(resNestedCwd.activeBindings.get(mainWin.toLowerCase())?.source, "paneCwd");

    // 7. Persisted auto binding survives transcript scrollback and auto-clears if worktree is deleted
    const resPersisted = resolveSessionWorktreeBindings({
      workspaceRoot: mainWin,
      paneCwds: [mainWin],
      transcript: "",
      linkedWorktreesByMain: wtMap,
      persistedBindings: resTranscript.nextPersistedBindings,
      isWindows: true,
    });
    assert.equal(resPersisted.shadowedMainRoots.has(mainWin.toLowerCase()), true);
    assert.equal(resPersisted.activeWorktreeRoots.has(wtWin.toLowerCase()), true);
    assert.equal(resPersisted.activeBindings.get(mainWin.toLowerCase())?.source, "persisted");

    const resDeleted = resolveSessionWorktreeBindings({
      workspaceRoot: mainWin,
      paneCwds: [mainWin],
      transcript: "",
      linkedWorktreesByMain: new Map([[mainWin.toLowerCase(), [wtMap.get(mainWin.toLowerCase())[1]]]]),
      persistedBindings: resTranscript.nextPersistedBindings,
      isWindows: true,
    });
    assert.equal(resDeleted.shadowedMainRoots.size, 0, "deleted worktree binding must fall back to main repo");
    assert.equal(Object.keys(resDeleted.nextPersistedBindings).length, 0);

    // 8. Manual override to main repo suppresses auto-binding
    const resManualMain = resolveSessionWorktreeBindings({
      workspaceRoot: mainWin,
      paneCwds: [nestedWin],
      transcript: "$ git worktree add ../ms-company-BMB-4570",
      linkedWorktreesByMain: wtMap,
      persistedBindings: { [mainWin]: { root: WORKTREE_MAIN_OVERRIDE, mode: "manual" } },
      isWindows: true,
    });
    assert.equal(resManualMain.shadowedMainRoots.size, 0);
    assert.equal(resManualMain.activeWorktreeRoots.size, 0);
    assert.deepEqual(resManualMain.nextPersistedBindings[mainWin], { root: WORKTREE_MAIN_OVERRIDE, mode: "manual" });

    // 9. Workspace opened directly inside linked worktree always shadows its main repo
    const resDirectWt = resolveSessionWorktreeBindings({
      workspaceRoot: wtWin,
      paneCwds: [wtWin],
      workspaceWorktreeMeta: { isWorktree: true, mainRepoRoot: mainWin, worktreeName: "wt-sib", worktreeGitDir: `${mainWin}/.git/worktrees/wt-sib` },
      isWindows: true,
    });
    assert.equal(resDirectWt.shadowedMainRoots.has(mainWin.toLowerCase()), true);
    assert.equal(resDirectWt.activeWorktreeRoots.has(wtWin.toLowerCase()), true);

    // 10. selectSnapshotCandidateRepos & collectActiveFeatureBranches enforce shadowing without affecting sibling microservices
    const part = selectSnapshotCandidateRepos(
      [
        { id: ".", name: "ms-company", root: mainWin, isSibling: false },
        { id: "../ms-company-BMB-4570", name: "ms-company-BMB-4570", root: wtWin, isSibling: true, isWorktree: true },
        { id: "../ms-card", name: "ms-card", root: "C:/Dev/Global66/ms-card", isSibling: true, workingCount: 1 },
      ],
      {
        workspaceRoot: mainWin,
        sessionRepos: [mainWin, "C:/Dev/Global66/ms-card"],
        activeWorktreeRoots: resTranscript.activeWorktreeRoots,
        shadowedMainRoots: resTranscript.shadowedMainRoots,
        isWindows: true,
      },
    );
    assert.deepEqual(part.corePrimary.map((s) => s.name), ["ms-company-BMB-4570"]);
    assert.deepEqual(part.secondaryPrimary.map((s) => s.name), ["ms-card"]);
    assert.equal(part.primary.some((s) => s.name === "ms-company"), false, "shadowed main repo must be excluded from primary");
    assert.equal(part.deferred.some((s) => s.name === "ms-company"), false, "shadowed main repo must be excluded from deferred");

    const activeBranches = collectActiveFeatureBranches(
      [
        { service: { root: wtWin }, branch: "nmunoz/dev/BMB-4570" },
        { service: { root: "C:/Dev/Global66/ms-card" }, branch: "unrelated/branch" },
      ],
      { workspaceRoot: mainWin, activeWorktreeRoots: resTranscript.activeWorktreeRoots, isWindows: true },
    );
    assert.equal(activeBranches.has("nmunoz/dev/BMB-4570"), true);
    assert.equal(activeBranches.has("unrelated/branch"), false);

    // 11. Watch rules allow `.git/worktrees/<name>` lifecycle/commit events while ignoring `.lock`
    assert.equal(isIgnoredWatchPath("/repos/ms-company/.git/worktrees/wt-sib/gitdir", "/repos/ms-company"), false);
    assert.equal(isIgnoredWatchPath("/repos/ms-company/.git/worktrees/wt-sib/HEAD", "/repos/ms-company"), false);
    assert.equal(isIgnoredWatchPath("/repos/ms-company/.git/worktrees/wt-sib/index", "/repos/ms-company"), false);
    assert.equal(isIgnoredWatchPath("/repos/ms-company/.git/worktrees/wt-sib/index.lock", "/repos/ms-company"), true);
    assert.equal(isIgnoredWatchPath("/repos/ms-company/.git/worktrees/wt-sib/logs/HEAD", "/repos/ms-company"), true);
    assert.equal(isRelevantWorktreeGitDirChange(["/repos/ms-company/.git/worktrees/wt-sib/HEAD"], "/repos/ms-company/.git/worktrees/wt-sib"), true);
    assert.equal(isRelevantWorktreeGitDirChange(["/repos/ms-company/.git/worktrees/wt-sib/index.lock"], "/repos/ms-company/.git/worktrees/wt-sib"), false);
  });

  test("regression: polluted sessionRepos entries do not keep untouched sibling repos visible or unbaselined-attributed", () => {
    // 1. Polluted sibling repo in sessionRepos with NO new working edit, NO HEAD movement,
    //    NO pane/workspace/branch/transcript match must evaluate to false so it gets pruned.
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: false,
        sameFeatureBranch: false,
        inSessionRepos: true,
        startHead: "aaaa",
        headHash: "aaaa",
        repoMatchesTranscript: false,
        changedFileMatchesTranscript: false,
      }),
      false,
    );

    // 2. Same sibling repo with NO startHead yet (unbaselined) must also evaluate to false.
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: false,
        sameFeatureBranch: false,
        inSessionRepos: true,
        startHead: "",
        headHash: "aaaa",
        repoMatchesTranscript: false,
        changedFileMatchesTranscript: false,
      }),
      false,
    );

    // 3. Legitimately session-committed sibling repo (HEAD moved since startHead) corroborated by
    //    inSessionRepos stays visible even after the terminal transcript scrolls past 180 lines.
    assert.equal(
      evaluateRepoSessionActivity({
        hasNewWorkingEdit: false,
        inPaneCwd: false,
        inWorkspaceRoot: false,
        sameFeatureBranch: false,
        inSessionRepos: true,
        startHead: "aaaa",
        headHash: "bbbb",
        repoMatchesTranscript: false,
        changedFileMatchesTranscript: false,
      }),
      true,
    );

    // 4. Verify mods/changes-review/main.js does not let inSessionRepos or loose matchedTranscript
    //    force unbaselined attribution, and does not re-persist unbaselined budgetDeferredSecondary repos.
    const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    const mainSrc = readFileSync(join(repoRoot, "mods/changes-review/main.js"), "utf8");
    const isAttrMatch = mainSrc.match(/const isAttributed = Boolean\(([\s\S]*?)\);/);
    assert.ok(isAttrMatch, "isAttributed block must exist in mods/changes-review/main.js");
    assert.equal(isAttrMatch[1].includes("inSessionRepos"), false, "inSessionRepos must not force unbaselined isAttributed");
    assert.equal(isAttrMatch[1].includes("matchedTranscript"), false, "loose matchedTranscript must not force unbaselined isAttributed");

    const repoMatchFn = mainSrc.match(/function repoMatchesTranscript\([\s\S]*?\n\}/);
    assert.ok(repoMatchFn, "repoMatchesTranscript must exist in mods/changes-review/main.js");
    assert.equal(repoMatchFn[0].includes("f.path.length >= 5"), false, "repoMatchesTranscript must not match bare filenames");

    const deferredLoop = mainSrc.match(/for \(const deferredSvc of budgetDeferredSecondary\) \{([\s\S]*?)\n\s*\}/);
    assert.ok(deferredLoop, "budgetDeferredSecondary loop must exist in mods/changes-review/main.js");
    assert.equal(
      deferredLoop[1].includes("findBaselineRepoEntry(sessionBaseline.repos"),
      true,
      "budgetDeferredSecondary must only preserve baselined repos",
    );
  });

  test("functional: real git worktree + polluted sibling sessionRepos prunes untouched siblings and isolates active worktree", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const fsPromises = await import("node:fs/promises");
    const execFileAsync = promisify(execFile);

    const runGit = async (cwd, args) => {
      const { stdout } = await execFileAsync("git", args, {
        cwd,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test User",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test User",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
      return stdout.trim();
    };

    const realExec = async (cmd, args, opts = {}) => {
      try {
        const { stdout, stderr } = await execFileAsync(cmd, args, {
          cwd: opts.cwd,
          maxBuffer: 10 * 1024 * 1024,
        });
        return { code: 0, stdout: String(stdout || ""), stderr: String(stderr || "") };
      } catch (err) {
        return {
          code: typeof err?.code === "number" ? err.code : 1,
          stdout: String(err?.stdout || ""),
          stderr: String(err?.stderr || err?.message || ""),
        };
      }
    };

    const tmp = await mkdtemp(join(tmpdir(), "cognivisor-func-"));
    try {
      const parentDir = join(tmp, "Global66");
      const mainCompany = join(parentDir, "ms-company");
      const wtCompany = join(parentDir, "ms-company-BMB-4561");
      const sibCharly = join(parentDir, "agent-charly");
      const sibBenef = join(parentDir, "ms-beneficiary");
      const sibCard = join(parentDir, "ms-card");

      const initRepoWithBase = async (dir, initialFiles) => {
        await mkdir(dir, { recursive: true });
        await runGit(dir, ["init", "-b", "master"]);
        for (const [rel, content] of Object.entries(initialFiles)) {
          const full = join(dir, rel);
          await mkdir(join(full, ".."), { recursive: true });
          await writeFile(full, content, "utf8");
        }
        await runGit(dir, ["add", "."]);
        await runGit(dir, ["commit", "-m", "init"]);
        const baseHash = await runGit(dir, ["rev-parse", "HEAD"]);
        await runGit(dir, ["update-ref", "refs/remotes/origin/master", baseHash]);
        return baseHash;
      };

      // 1. Main ms-company repo on another branch with its own commits + dirty file
      await initRepoWithBase(mainCompany, {
        "README.md": "# ms-company\n",
        "src/ApiNotificationServiceImpl.java": "class ApiNotificationServiceImpl {}\n",
      });
      await runGit(mainCompany, ["checkout", "-b", "nmunoz/dev/BMB-4570-user-info"]);
      await writeFile(join(mainCompany, "src/UserInfo.java"), "class UserInfo {}\n", "utf8");
      await runGit(mainCompany, ["add", "."]);
      await runGit(mainCompany, ["commit", "-m", "BMB-4570 user info"]);
      await writeFile(join(mainCompany, "README.md"), "# ms-company dirty on main checkout\n", "utf8");

      // 2. Linked worktree ms-company-BMB-4561 branched from origin/master
      await runGit(mainCompany, ["worktree", "add", "-b", "nmunoz/dev/BMB-4561-webhook", wtCompany, "origin/master"]);
      const wtStartHead = await runGit(wtCompany, ["rev-parse", "HEAD"]);

      // 3. Polluted sibling repo: agent-charly on old feature branch + pre-existing dirty .atl file
      await initRepoWithBase(sibCharly, { "index.py": "print('base')\n" });
      await runGit(sibCharly, ["checkout", "-b", "feat/old-charly"]);
      await writeFile(join(sibCharly, "index.py"), "print('old feature commit')\n", "utf8");
      await runGit(sibCharly, ["add", "."]);
      await runGit(sibCharly, ["commit", "-m", "old charly commit"]);
      const charlyStartHead = await runGit(sibCharly, ["rev-parse", "HEAD"]);
      await mkdir(join(sibCharly, ".atl"), { recursive: true });
      await writeFile(join(sibCharly, ".atl", "skill-registry.md"), "# cached\n", "utf8");

      // 4. Polluted sibling repo: ms-beneficiary on old feature branch + pre-existing dirty pom.xml (unbaselined)
      await initRepoWithBase(sibBenef, { "pom.xml": "<project/>\n" });
      await runGit(sibBenef, ["checkout", "-b", "feat/old-benef"]);
      await mkdir(join(sibBenef, "src"), { recursive: true });
      await writeFile(join(sibBenef, "src/Benef.java"), "class Benef {}\n", "utf8");
      await runGit(sibBenef, ["add", "."]);
      await runGit(sibBenef, ["commit", "-m", "old benef commit"]);
      await writeFile(join(sibBenef, "pom.xml"), "<project><version>2</version></project>\n", "utf8");

      // 5. Legitimately session-committed sibling repo: ms-card (HEAD moves after startHead)
      await initRepoWithBase(sibCard, { "Card.java": "class Card {}\n" });
      await runGit(sibCard, ["checkout", "-b", "feat/card-sync"]);
      const cardStartHead = await runGit(sibCard, ["rev-parse", "HEAD"]);

      // Backdate pre-existing dirty files to well before sessionStartedAt
      const oldSec = Math.floor((Date.now() - 600_000) / 1000);
      await fsPromises.utimes(join(sibCharly, ".atl", "skill-registry.md"), oldSec, oldSec);
      await fsPromises.utimes(join(sibBenef, "pom.xml"), oldSec, oldSec);
      const sessionStartedAt = Date.now() - 10_000;

      // Now perform actual session work:
      // - Working edits in ms-company-BMB-4561
      await writeFile(
        join(wtCompany, "src/ApiNotificationServiceImpl.java"),
        "class ApiNotificationServiceImpl { void validate() {} }\n",
        "utf8",
      );
      await writeFile(
        join(wtCompany, "src/WebhookEndpointValidatorUtil.java"),
        "class WebhookEndpointValidatorUtil {}\n",
        "utf8",
      );
      // - Session commit in ms-card (HEAD moves past cardStartHead)
      await writeFile(join(sibCard, "Card.java"), "class Card { int v = 2; }\n", "utf8");
      await runGit(sibCard, ["add", "."]);
      await runGit(sibCard, ["commit", "-m", "session card commit"]);

      const services = [
        { id: "ms-company", name: "ms-company", relPath: "ms-company", root: normPathStr(mainCompany), isSibling: false },
        { id: "ms-company-BMB-4561", name: "ms-company-BMB-4561", relPath: "ms-company-BMB-4561", root: normPathStr(wtCompany), isSibling: true },
        { id: "agent-charly", name: "agent-charly", relPath: "agent-charly", root: normPathStr(sibCharly), isSibling: true },
        { id: "ms-beneficiary", name: "ms-beneficiary", relPath: "ms-beneficiary", root: normPathStr(sibBenef), isSibling: true },
        { id: "ms-card", name: "ms-card", relPath: "ms-card", root: normPathStr(sibCard), isSibling: true },
      ];

      // Resolve worktree binding from paneCwd pointing to ms-company-BMB-4561
      const wtInfo = await inspectLocalGitWorktreeMeta(wtCompany);
      assert.equal(wtInfo.isWorktree, true);
      const linkedWorktrees = await readLocalLinkedWorktrees(mainCompany);
      const wtBindings = resolveSessionWorktreeBindings({
        workspaceRoot: normPathStr(mainCompany),
        paneCwds: [normPathStr(wtCompany)],
        linkedWorktreesByMain: new Map([[normPathStr(mainCompany), linkedWorktrees]]),
        isWindows: false,
      });
      assert.equal(wtBindings.activeWorktreeRoots.has(normCmpStr(wtCompany, false)), true);
      assert.equal(wtBindings.shadowedMainRoots.has(normCmpStr(mainCompany, false)), true);

      // Polluted sessionRepos containing ALL 5 repos (reproducing the bug!)
      const pollutedSessionRepos = services.map((s) => s.root);
      const selection = selectSnapshotCandidateRepos(services, {
        workspaceRoot: normPathStr(mainCompany),
        paneCwds: [normPathStr(wtCompany)],
        sessionRepos: pollutedSessionRepos,
        activeWorktreeRoots: wtBindings.activeWorktreeRoots,
        shadowedMainRoots: wtBindings.shadowedMainRoots,
        isWindows: false,
      });
      assert.equal(
        selection.primary.some((s) => s.root === normPathStr(mainCompany)),
        false,
        "shadowed main repo ms-company must be excluded from snapshot candidates",
      );

      const charlyAtlStat = await statFileEntry(join(sibCharly, ".atl", "skill-registry.md"), "A", null, fsPromises);
      const sessionBaseline = {
        startedAt: sessionStartedAt,
        repos: {
          [normPathStr(wtCompany)]: { startHead: wtStartHead, dirtyFiles: {} },
          [normPathStr(sibCharly)]: {
            startHead: charlyStartHead,
            dirtyFiles: { ".atl/skill-registry.md": { status: "A", sig: charlyAtlStat.sig } },
          },
          [normPathStr(sibCard)]: { startHead: cardStartHead, dirtyFiles: {} },
          // sibBenef is intentionally unbaselined (like legacy files-search pollution)
        },
      };

      const prevSessionReposSet = new Set(pollutedSessionRepos.map((r) => normCmpStr(r, false)));
      const touchedRepos = [];
      const filesByRepo = new Map();

      for (const svc of selection.primary) {
        const normRoot = normPathStr(svc.root);
        const cmpRoot = normCmpStr(normRoot, false);
        const existingBaseline = findBaselineRepoEntry(sessionBaseline.repos, normRoot, false);
        const res = await collectServiceSessionSnapshot(
          { ...svc },
          null,
          { baselineRepo: existingBaseline },
          { exec: realExec, fsPromises },
        );
        const inActiveWorktree = wtBindings.activeWorktreeRoots.has(cmpRoot);
        const inPaneCwd = isSameOrChildPath(normPathStr(wtCompany), normRoot, false);
        const inWorkspaceRoot = inActiveWorktree;
        const inSessionRepos = prevSessionReposSet.has(cmpRoot);

        let baselineRepo = existingBaseline;
        let sessionFiles = [];
        let visibleWorkingFiles = [];
        if (baselineRepo) {
          sessionFiles = partitionSessionUnifiedEntries(res.files, baselineRepo, res.committedPaths, sessionStartedAt).visible;
          visibleWorkingFiles = partitionSessionUnifiedEntries(res.workingFiles, baselineRepo, null, sessionStartedAt).visible;
        } else {
          const isAttributed = Boolean(inActiveWorktree || inPaneCwd || inWorkspaceRoot);
          const unbaselinedRes = filterUnbaselinedRepoEntries(res.workingFiles, sessionStartedAt, { isAttributed });
          visibleWorkingFiles = unbaselinedRes.sessionFiles;
          baselineRepo = {
            dirtyFiles: unbaselinedRes.backfillDirtyFiles,
            startHead: res.headHash,
          };
          sessionFiles = partitionSessionUnifiedEntries(res.files, baselineRepo, res.committedPaths, sessionStartedAt).visible;
        }

        const hasActivity = evaluateRepoSessionActivity({
          hasNewWorkingEdit: visibleWorkingFiles.length > 0,
          inPaneCwd,
          inWorkspaceRoot,
          sameFeatureBranch: false,
          inSessionRepos,
          startHead: baselineRepo.startHead || "",
          headHash: res.headHash || "",
          repoMatchesTranscript: false,
          changedFileMatchesTranscript: false,
        });

        if (hasActivity && sessionFiles.length > 0) {
          touchedRepos.push(svc.name);
          filesByRepo.set(svc.name, sessionFiles.map((f) => f.path).sort());
        }
      }

      assert.deepEqual(
        touchedRepos.sort(),
        ["ms-card", "ms-company-BMB-4561"],
        "untouched polluted sibling repos (agent-charly, ms-beneficiary) and shadowed ms-company must be pruned",
      );
      assert.deepEqual(
        filesByRepo.get("ms-company-BMB-4561"),
        ["src/ApiNotificationServiceImpl.java", "src/WebhookEndpointValidatorUtil.java"],
      );
      assert.deepEqual(filesByRepo.get("ms-card"), ["Card.java"]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("regression: fsScanRepos short-circuits on .git and watchFolder handles are cancelled across changes-review, git-history, and files-search", () => {
    const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    for (const rel of [
      "mods/changes-review/main.js",
      "mods/git-history/main.js",
      "mods/files-search/workspace-io.js",
    ]) {
      const src = readFileSync(join(repoRoot, rel), "utf8");
      const fnMatch = src.match(/async function fsScanRepos\([\s\S]*?return found;\n\}/);
      assert.ok(fnMatch, `fsScanRepos must exist in ${rel}`);
      assert.equal(
        fnMatch[0].includes('if (await safeExists(join(targetRoot, ".git"))) {\n    return [targetRoot];\n  }'),
        true,
        `${rel} fsScanRepos must short-circuit immediately when targetRoot/.git exists`,
      );
    }

    for (const rel of ["mods/changes-review/main.js", "mods/git-history/main.js"]) {
      const src = readFileSync(join(repoRoot, rel), "utf8");
      assert.equal(src.includes("handle?.cancel?.()"), true, `${rel} must cancel watchFolder handles on cleanup`);
      assert.equal(src.includes("trackWatchers"), true, `${rel} must report active watcher counts to diagnostics`);
    }
  });

  test("regression: cognivisor-tabs guards all shared() reads inside render and panel sync against NullException", () => {
    const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
    const tabsSrc = readFileSync(join(repoRoot, "mods/cognivisor-tabs/main.js"), "utf8");
    const codeOnly = tabsSrc.replace(/\/\/.*$/gm, "");
    const rawSharedCalls = codeOnly.match(/(?<!function\s)(?<!["'\`])\bshared\s*\(/g) || [];
    // Only the single helper `safeReadSharedObject` should invoke `shared(...)` directly.
    assert.equal(rawSharedCalls.length, 1, `Expected only safeReadSharedObject to call shared(), found ${rawSharedCalls.length}`);
  });
});
