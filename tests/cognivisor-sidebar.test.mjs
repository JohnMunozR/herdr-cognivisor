import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  NARROW_THRESHOLD,
  DEFAULT_EXPANDED_WIDTH,
  MACOS_RAIL_WIDTH,
  RAIL_WIDTH,
  READ_GIT_FLAGS,
  SPACE_COLOR_PALETTE,
  findLayoutNode,
  isNarrowSidebar,
  computeSidebarToggleWidth,
  withAlpha,
  buildLockFreeGitArgs,
  buildGitTopLevelArgs,
  buildGitCommonDirArgs,
  buildGitSymbolicRefArgs,
  buildGitRevListCountArgs,
  basename,
  deriveRepoName,
  parseGitAheadBehind,
  parseGitBranchName,
  resolveSpacePlace,
  spacePlaceKey,
  extractLeadingEmoji,
  spaceAvatar,
  statusGlyph,
  resolveStatusColor,
  assignSpaceColors,
  resolveSpaceBadgeToken,
  orderSpacesWithWorktrees,
  formatGitTail,
  isMachineRebuilt,
  collectRemoteMachineNames,
  buildSpacesVirtualItems,
  cleanAgentTitle,
  findLeadPanes,
  resolveAgentTabTitle,
  resolveSubAgentStatus,
  rankAgentStatus,
  buildSubAgentTree,
  computeAgentUrgency,
  formatDuration,
  extractRemoteMachine,
  resolveSortOption,
  trackAgentChanges,
  sortAndGroupAgents,
  buildAgentsVirtualItems,
} from "../mods/cognivisor-sidebar/sidebar-logic.js";

describe("cognivisor-sidebar layout & theme helpers", () => {
  test("findLayoutNode traverses nested layout trees", () => {
    const tree = {
      id: "root",
      children: [
        { id: "tabs", size: { px: 36 } },
        {
          id: "workspace",
          children: [{ id: "sidebar", size: { px: 244 } }],
        },
      ],
    };
    assert.equal(findLayoutNode(tree, "sidebar")?.size?.px, 244);
    assert.equal(findLayoutNode(tree, "root")?.id, "root");
    assert.equal(findLayoutNode(tree, "missing"), null);
    assert.equal(findLayoutNode(null, "sidebar"), null);
  });

  test("isNarrowSidebar detects rail widths strictly below threshold", () => {
    assert.equal(isNarrowSidebar({ id: "sidebar", size: { px: 44 } }), true);
    assert.equal(isNarrowSidebar({ id: "sidebar", size: { px: NARROW_THRESHOLD - 1 } }), true);
    assert.equal(isNarrowSidebar({ id: "sidebar", size: { px: NARROW_THRESHOLD } }), false);
    assert.equal(isNarrowSidebar({ id: "sidebar", size: { px: 244 } }), false);
    assert.equal(isNarrowSidebar(null), false);
  });

  test("computeSidebarToggleWidth toggles cleanly between expanded and rail widths", () => {
    const expandedTree = { id: "sidebar", size: { px: 260 } };
    assert.deepEqual(computeSidebarToggleWidth(expandedTree, null, "linux"), {
      nextWidth: RAIL_WIDTH,
      nextCollapsed: true,
      rememberWidth: 260,
    });
    assert.deepEqual(computeSidebarToggleWidth(expandedTree, null, "macos"), {
      nextWidth: MACOS_RAIL_WIDTH,
      nextCollapsed: true,
      rememberWidth: 260,
    });

    const railTree = { id: "sidebar", size: { px: 44 } };
    assert.deepEqual(computeSidebarToggleWidth(railTree, 280, "linux"), {
      nextWidth: 280,
      nextCollapsed: false,
      rememberWidth: null,
    });
    assert.deepEqual(computeSidebarToggleWidth(railTree, 44, "linux"), {
      nextWidth: DEFAULT_EXPANDED_WIDTH,
      nextCollapsed: false,
      rememberWidth: null,
    });
  });

  test("withAlpha safely appends or replaces alpha channel on hex tokens", () => {
    assert.equal(withAlpha("#3b82f6", "26"), "#3b82f626");
    assert.equal(withAlpha("#3b82f6ff", "40"), "#3b82f640");
    assert.equal(withAlpha("invalid", "26"), "invalid");
  });
});

describe("cognivisor-sidebar lock-free git helpers", () => {
  test("all git arg builders prepend lock-free flags", () => {
    for (const args of [
      buildLockFreeGitArgs(["status"]),
      buildGitTopLevelArgs(),
      buildGitCommonDirArgs(),
      buildGitSymbolicRefArgs(),
      buildGitRevListCountArgs(),
    ]) {
      assert.deepEqual(args.slice(0, READ_GIT_FLAGS.length), [...READ_GIT_FLAGS]);
    }
    assert.equal(buildGitTopLevelArgs().includes("--show-toplevel"), true);
    assert.equal(buildGitCommonDirArgs().includes("--git-common-dir"), true);
    assert.equal(buildGitSymbolicRefArgs().includes("symbolic-ref"), true);
    assert.equal(buildGitRevListCountArgs().includes("--left-right"), true);
  });

  test("deriveRepoName handles standard, bare, and hidden .bare repos", () => {
    assert.equal(basename("/home/dev/api///"), "api");
    assert.equal(deriveRepoName("/home/dev/my-app/.git"), "my-app");
    assert.equal(deriveRepoName("/home/dev/my-app/.bare"), "my-app");
    assert.equal(deriveRepoName("/srv/git/payments.git"), "payments");
  });

  test("parseGitAheadBehind and parseGitBranchName parse git output safely", () => {
    assert.deepEqual(parseGitAheadBehind("3\t2\n"), { ahead: 3, behind: 2 });
    assert.deepEqual(parseGitAheadBehind(""), { ahead: 0, behind: 0 });
    assert.deepEqual(parseGitAheadBehind("bad data"), { ahead: 0, behind: 0 });

    assert.equal(parseGitBranchName("refs/heads/feat/sidebar\n", 0), "feat/sidebar");
    assert.equal(parseGitBranchName("", 1), "(detached)");
  });
});

describe("cognivisor-sidebar spaces logic", () => {
  test("spaceAvatar extracts full leading emoji or uppercase initial", () => {
    assert.equal(extractLeadingEmoji("🚀 deploy"), "🚀");
    assert.equal(spaceAvatar("🚀 deploy"), "🚀");
    assert.equal(spaceAvatar("cognivisor"), "C");
    assert.equal(spaceAvatar(""), "?");
    assert.equal(statusGlyph("blocked"), "●");
    assert.equal(statusGlyph("done"), "●");
    assert.equal(statusGlyph("working"), "·");
    assert.equal(resolveStatusColor({ blocked: "R", unknown: "U" }, "blocked"), "R");
    assert.equal(resolveStatusColor({ unknown: "U" }, "other"), "U");
  });

  test("assignSpaceColors balances semantic palette tokens, skips ~, prunes stale IDs, and replaces non-token values", () => {
    const sp = [
      { id: "s0", name: "~" },
      { id: "s1", name: "api" },
      { id: "s2", name: "web" },
      { id: "s3", name: "worker" },
      { id: "s4", name: "legacy" },
    ];
    const existing = {
      stale: "ansi1",
      s1: "ansi4",
      s4: "#123456",
    };

    const { colors, changed } = assignSpaceColors(sp, existing);
    assert.equal(changed, true);
    assert.equal("stale" in colors, false);
    assert.equal("s0" in colors, false);
    assert.equal(colors.s1, "ansi4");
    for (const id of ["s1", "s2", "s3", "s4"]) {
      assert.equal(SPACE_COLOR_PALETTE.includes(colors[id]), true);
    }
    assert.equal(new Set(Object.values(colors)).size, 4);

    // Calling again with resulting map should be stable (changed === false)
    const second = assignSpaceColors(sp, colors);
    assert.equal(second.changed, false);
    assert.deepEqual(second.colors, colors);

    assert.equal(resolveSpaceBadgeToken("s1", colors), "ansi4");
    assert.equal(resolveSpaceBadgeToken("missing", colors), "ansi6");
  });

  test("resolveSpacePlace prefers live terminal pane cwd over space folder", () => {
    const space = { id: "s1", folder: "/home/dev/repo", machine: null, tabs: [{ id: "t1" }] };
    const panes = [{ tab: "t1", cwd: "/home/dev/repo/packages/ui" }];
    assert.equal(resolveSpacePlace(space, panes), "/home/dev/repo/packages/ui");
    assert.equal(resolveSpacePlace(space, []), "/home/dev/repo");
    assert.equal(spacePlaceKey(space, panes), JSON.stringify([null, "/home/dev/repo/packages/ui"]));
  });

  test("orderSpacesWithWorktrees nests linked worktrees under their main repo and computes exact space.move sequence", () => {
    const sp = [
      { id: "wt1", name: "feat-a", folder: "/work/app-wt1", machine: null, tabs: [] },
      { id: "other", name: "docs", folder: "/work/docs", machine: null, tabs: [] },
      { id: "main", name: "app", folder: "/work/app", machine: null, tabs: [] },
      { id: "wt2", name: "feat-b", folder: "/work/app-wt2", machine: null, tabs: [] },
    ];
    const repoKey = JSON.stringify([null, "/work/app/.git"]);
    const gitMap = {
      [JSON.stringify([null, "/work/app-wt1"])]: { name: "app", branch: "feat-a", repo: repoKey, linked: true },
      [JSON.stringify([null, "/work/docs"])]: null,
      [JSON.stringify([null, "/work/app"])]: { name: "app", branch: "main", repo: repoKey, linked: false },
      [JSON.stringify([null, "/work/app-wt2"])]: { name: "app", branch: "feat-b", repo: repoKey, linked: true },
    };

    const { ordered, moves } = orderSpacesWithWorktrees(sp, [], gitMap);
    assert.deepEqual(
      ordered.map((r) => ({ id: r.w.id, tree: r.tree })),
      [
        { id: "other", tree: null },
        { id: "main", tree: null },
        { id: "wt1", tree: "├─" },
        { id: "wt2", tree: "└─" },
      ],
    );
    assert.ok(moves.length > 0);

    // Simulating the emitted 1-based moves on sp should reproduce ordered exactly
    const simulated = sp.map((s) => s.id);
    for (const mv of moves) {
      const from = simulated.indexOf(mv.id);
      const [item] = simulated.splice(from, 1);
      simulated.splice(mv.index - 1, 0, item);
    }
    assert.deepEqual(
      simulated,
      ordered.map((r) => r.w.id),
    );
  });

  test("formatGitTail omits redundant repo/main branch and retains unusual branch + ahead/behind", () => {
    assert.deepEqual(
      formatGitTail({ name: "cognivisor", branch: "main", ahead: 0, behind: 0 }, null, "cognivisor"),
      { label: "", ahead: 0, behind: 0 },
    );
    assert.deepEqual(
      formatGitTail({ name: "cognivisor", branch: "feat/sidebar", ahead: 2, behind: 1 }, null, "🚀 cognivisor"),
      { label: "feat/sidebar", ahead: 2, behind: 1 },
    );
    assert.deepEqual(
      formatGitTail({ name: "api", branch: "fix-auth", ahead: 1, behind: 0 }, null, "workspace"),
      { label: "api · fix-auth", ahead: 1, behind: 0 },
    );
    assert.deepEqual(
      formatGitTail({ name: "api", branch: "fix-auth", ahead: 0, behind: 3 }, "└─", "fix-auth"),
      { label: "", ahead: 0, behind: 3 },
    );
  });

  test("machine helpers and buildSpacesVirtualItems handle remote grouping, login guidance, and folding", () => {
    assert.equal(
      isMachineRebuilt({ state: "unreachable", why: 'a different core answers there ("abc")' }),
      true,
    );
    assert.equal(isMachineRebuilt({ state: "connected", why: "" }), false);

    const rows = [
      { w: { id: "s1", name: "local-app", machine: null, active: false }, i: 0, g: null, tree: null },
      { w: { id: "s2", name: "remote-api", machine: "vps", active: true }, i: 1, g: null, tree: null },
    ];
    const knownMachines = [
      { name: "vps", state: "connected" },
      { name: "box2", state: "needs_login" },
    ];
    const remotes = collectRemoteMachineNames(rows, knownMachines, {});
    assert.deepEqual(remotes, ["box2", "vps"]);

    const built = buildSpacesVirtualItems({
      rows,
      remoteMachines: remotes,
      knownMachines,
      machineLayouts: [{ name: "vps", layout: "ready" }],
      reconnecting: {},
      foldedMachines: new Set(),
      spacesFolded: false,
      collapsed: false,
      shownSet: new Set(["s1", "s2"]),
      allSpaces: rows.map((r) => r.w),
    });

    assert.equal(built.items.length, built.heights.length);
    assert.equal(built.items[built.activeIndex]?.key, "sp-s2");
    assert.equal(built.items.some((i) => i.kind === "machine-login" && i.machineName === "box2"), true);

    // Folding the whole SPACES section in expanded mode hides items cleanly
    const folded = buildSpacesVirtualItems({
      rows,
      remoteMachines: remotes,
      knownMachines,
      machineLayouts: [],
      reconnecting: {},
      foldedMachines: new Set(),
      spacesFolded: true,
      collapsed: false,
      shownSet: new Set(["s1", "s2"]),
      allSpaces: rows.map((r) => r.w),
    });
    assert.deepEqual(folded.items, []);
    assert.equal(folded.activeIndex, -1);
  });
});

describe("cognivisor-sidebar agents logic", () => {
  test("cleanAgentTitle strips spinners/status marks while preserving brackets and regular emojis", () => {
    assert.equal(cleanAgentTitle("✦  Working"), "Working");
    assert.equal(cleanAgentTitle("⠋ - Thinking"), "Thinking");
    assert.equal(cleanAgentTitle("[ ! ] Waiting for input"), "Waiting for input");
    assert.equal(cleanAgentTitle("[web] login"), "[web] login");
    assert.equal(cleanAgentTitle("🔴 deploy"), "🔴 deploy");
    assert.equal(cleanAgentTitle("✋ Approval needed"), "Approval needed");
  });

  test("findLeadPanes and resolveAgentTabTitle prioritize agents and avoid raw paths", () => {
    const panes = [
      { tab: "t1", terminal: "term1", focused: false, program: { name: "zsh", agent: false } },
      { tab: "t1", terminal: "term2", focused: false, program: { name: "Claude Code", key: "claude", agent: true }, title: "✦ Fix auth" },
    ];
    const leads = findLeadPanes(panes);
    assert.equal(leads.get("t1")?.terminal, "term2");

    assert.equal(
      resolveAgentTabTitle({ id: "t1", name: "Claude Code", named: false }, leads.get("t1")),
      "Fix auth",
    );
    assert.equal(
      resolveAgentTabTitle(
        { id: "t1", name: "1", named: false },
        { terminal: "term3", title: "~/Projects/herdr", program: { name: "zsh", key: "zsh" } },
      ),
      "1",
    );
  });

  test("sub-agent tree, status resolution, and urgency inheritance work without cycles", () => {
    const terms = [
      { address: "parent", parent: null, state: "live", status: "working" },
      { address: "child-err", parent: "parent", state: "live", status: "error" },
      { address: "child-done", parent: "parent", state: "live", status: "done" },
      { address: "grandchild", parent: "child-err", state: "live", status: "working" },
      { address: "dead", parent: "parent", state: "exited", status: "error" },
    ];

    const tree = buildSubAgentTree(terms, "parent");
    assert.deepEqual(
      tree.map((n) => ({ addr: n.t.address, lines: n.lines })),
      [
        { addr: "child-err", lines: ["├"] },
        { addr: "grandchild", lines: ["│", "└"] },
        { addr: "child-done", lines: ["└"] },
      ],
    );

    const listed = new Map([["parent", "working"]]);
    assert.equal(resolveSubAgentStatus(terms[1], listed), "blocked");
    assert.equal(resolveSubAgentStatus(terms[2], listed), "idle");
    assert.equal(computeAgentUrgency({ status: "working" }, tree, listed), rankAgentStatus("blocked"));

    // Helper done alone does not pull working parent out of working
    const doneOnlyTree = [{ t: { address: "c2", status: "done" }, lines: ["└"] }];
    assert.equal(computeAgentUrgency({ status: "working" }, doneOnlyTree, listed), rankAgentStatus("working"));

    // Cycle safety check
    const cyclic = [
      { address: "a", parent: "b", state: "live" },
      { address: "b", parent: "a", state: "live" },
    ];
    assert.equal(buildSubAgentTree(cyclic, "a").length, 1);
  });

  test("formatDuration, extractRemoteMachine, resolveSortOption, and trackAgentChanges", () => {
    assert.equal(formatDuration(15000), "<1m");
    assert.equal(formatDuration(5 * 60000), "5m");
    assert.equal(formatDuration(3 * 3600000), "3h");
    assert.equal(formatDuration(48 * 3600000), "2d");

    assert.equal(extractRemoteMachine("vps/t7"), "vps");
    assert.equal(extractRemoteMachine("t7"), null);

    assert.equal(resolveSortOption("grouped").id, "grouped");
    assert.equal(resolveSortOption("unknown").id, "priority");

    const now = 100 * 86400000;
    const prev = {
      a1: { s: "idle", at: now - 1000 },
      stale: { s: "idle", at: now - 40 * 86400000 },
    };
    // "done" normalizes to "idle", so a1 transitioning idle->done is NOT dirty
    const r1 = trackAgentChanges([{ address: "a1", status: "done" }], prev, now);
    assert.equal(r1.dirty, false);

    // a2 working triggers dirty and prunes stale (>30d)
    const r2 = trackAgentChanges(
      [
        { address: "a1", status: "done" },
        { address: "a2", status: "working" },
      ],
      prev,
      now,
    );
    assert.equal(r2.dirty, true);
    assert.equal(r2.changed.a2.s, "working");
    assert.equal("stale" in r2.changed, false);
  });

  test("sortAndGroupAgents and buildAgentsVirtualItems sort by priority, pin first, and flatten virtual rows", () => {
    const agentsList = [
      { address: "a-idle", pane: "p1", space: "s1", space_name: "api", tab: "t1", status: "idle", seq: 1, pinned: false },
      { address: "a-pin", pane: "p2", space: "s1", space_name: "api", tab: "t2", status: "idle", seq: 2, pinned: true },
      { address: "a-block", pane: "p3", space: "s2", space_name: "web", tab: "t3", status: "blocked", seq: 3, pinned: false },
      { address: "a-work", pane: "p4", space: "s2", space_name: "web", tab: "t4", status: "working", seq: 4, pinned: false },
    ];
    const terminalsList = [
      { address: "sub1", parent: "a-work", state: "live", status: "working", name: "explorer" },
    ];

    const res = sortAndGroupAgents({
      agentsList,
      terminalsList,
      panesList: [],
      spacesList: [],
      sortId: "priority",
      changedMap: {
        "a-block": { s: "blocked", at: 1000 },
        "a-work": { s: "working", at: 2000 },
        "a-idle": { s: "idle", at: 3000 },
        "a-pin": { s: "idle", at: 500 },
      },
      collapsed: false,
    });

    assert.deepEqual(res.orderAddresses, ["a-pin", "a-block", "a-work", "a-idle"]);
    assert.deepEqual(
      res.groups.map((g) => g.label),
      ["Pinned", "Needs you", "Working", "Idle"],
    );

    const virt = buildAgentsVirtualItems({
      ordered: res.ordered,
      groups: res.groups,
      subTrees: res.subTrees,
      collapsed: false,
      byPriority: true,
      foldedSet: new Set(),
    });
    assert.equal(virt.items.length, virt.heights.length);
    assert.equal(virt.items.some((i) => i.kind === "sub-agent-row" && i.sub.t.address === "sub1"), true);

    // Folding parent hides its sub-agent row
    const virtFolded = buildAgentsVirtualItems({
      ordered: res.ordered,
      groups: res.groups,
      subTrees: res.subTrees,
      collapsed: false,
      byPriority: true,
      foldedSet: new Set(["a-work"]),
    });
    assert.equal(virtFolded.items.some((i) => i.kind === "sub-agent-row"), false);

    // Grouped-by-space mode
    const groupedRes = sortAndGroupAgents({
      agentsList,
      terminalsList: [],
      panesList: [],
      spacesList: [],
      sortId: "grouped",
      changedMap: {},
      collapsed: false,
    });
    assert.deepEqual(
      groupedRes.groups.map((g) => g.label),
      ["Pinned", "api", "web"],
    );
  });

  test("regression: sidebar interactive lists use overflow_y_scrollbar + ScrollHandle instead of handler-restricted v_virtual_list", () => {
    const src = readFileSync(
      resolve(process.cwd(), "mods/cognivisor-sidebar/main.js"),
      "utf8",
    );
    assert.equal(/\bv_virtual_list\s*\(/.test(src), false);
    assert.equal(src.includes("ScrollHandle.new()"), true);
    assert.equal(src.includes(".overflow_y_scrollbar()"), true);
    assert.equal(src.includes("props() ?? {}"), true);
  });
});
