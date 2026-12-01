import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  READ_GIT_FLAGS,
  MODAL_ROLES,
  SPACE_COLOR_TOKENS,
  mergeProps,
  detectModalRole,
  buildLockFreeGitArgs,
  parseGitCheckoutType,
  resolveSpacePlace,
  resolveToastAccentToken,
  resolveToastIconName,
  parseMachineLoginToast,
  isDestructiveConfirm,
  resolvePromptEyebrow,
  buildCloseSpaceConfirmDetail,
  formatShortcutKeys,
  resolveModalShortcut,
  buildTerminalMenuItems,
  buildSpaceMenuItems,
  buildNewMenuItems,
  spaceAvatar,
  resolveSpaceColorToken,
  buildPickerSections,
  filterPickerItems,
  flattenPickerRows,
  computePopupHeight,
  stepSelectableIndex,
} from "../mods/cognivisor-modals/modals-logic.js";

describe("cognivisor-modals role detection & props merging", () => {
  test("mergeProps preserves host props when initialProps is empty or null", () => {
    const host = { tab: "pane", target: { pane: "p1" }, overlay: "ov1" };
    assert.deepEqual(mergeProps(host, {}), host);
    assert.deepEqual(mergeProps(host, null), host);
    assert.deepEqual(mergeProps(host, undefined), host);
    assert.deepEqual(mergeProps(host, { role: "confirm" }), {
      ...host,
      role: "confirm",
    });
  });

  test("detectModalRole honors explicit roles first", () => {
    for (const role of MODAL_ROLES) {
      assert.equal(detectModalRole({ role }), role);
    }
    assert.equal(
      detectModalRole({ role: "confirm", tab: "pane", title: "x", body: "y" }),
      "confirm",
    );
  });

  test("detectModalRole auto-detects Herdr layout hooks and falls back to picker", () => {
    assert.equal(
      detectModalRole({ tab: "pane", target: { pane: "p1", terminal: "t1" } }),
      "terminal-menu",
    );
    assert.equal(
      detectModalRole({ tab: "space", target: { id: "sp1" } }),
      "space-menu",
    );
    assert.equal(
      detectModalRole({ title: "Agent finished", level: "success" }),
      "toast",
    );
    assert.equal(
      detectModalRole({ title: "Build failed", body: "Exit code 1" }),
      "toast",
    );
    assert.equal(
      detectModalRole({ title: "Saved", timeout: 3000 }),
      "toast",
    );
    assert.equal(detectModalRole({}), "picker");
    assert.equal(detectModalRole(null), "picker");
    assert.equal(detectModalRole({ role: "unknown-role" }), "picker");
  });
});

describe("cognivisor-modals lock-free Git helpers", () => {
  test("buildLockFreeGitArgs always prepends mandatory lock-free flags", () => {
    const args = buildLockFreeGitArgs(["rev-parse", "--show-toplevel"]);
    assert.deepEqual(args.slice(0, READ_GIT_FLAGS.length), READ_GIT_FLAGS);
    assert.deepEqual(args.slice(READ_GIT_FLAGS.length), [
      "rev-parse",
      "--show-toplevel",
    ]);
    assert.deepEqual(buildLockFreeGitArgs(null), READ_GIT_FLAGS);
  });

  test("parseGitCheckoutType distinguishes main checkouts from linked worktrees", () => {
    assert.equal(
      parseGitCheckoutType("/repo/app\n", "/repo/app/.git\n"),
      "main",
    );
    assert.equal(
      parseGitCheckoutType("/repo/app-wt/", "/repo/app/.git"),
      "linked",
    );
    assert.equal(parseGitCheckoutType("", "/repo/app/.git"), null);
    assert.equal(parseGitCheckoutType("/repo/app", ""), null);
  });

  test("resolveSpacePlace prefers live pane cwd over static space folder", () => {
    const space = {
      id: "sp1",
      folder: "/home/dev/fallback",
      tabs: [{ id: "tb1" }, { id: "tb2" }],
    };
    const panes = [
      { tab: "other", cwd: "/other" },
      { tab: "tb2", cwd: "/home/dev/live-worktree" },
    ];
    assert.equal(resolveSpacePlace(space, panes), "/home/dev/live-worktree");
    assert.equal(resolveSpacePlace(space, []), "/home/dev/fallback");
    assert.equal(resolveSpacePlace(null, panes), "");
  });
});

describe("cognivisor-modals toast, confirm, and prompt helpers", () => {
  test("resolveToastAccentToken & resolveToastIconName map levels to theme tokens", () => {
    assert.equal(resolveToastAccentToken("error"), "blocked");
    assert.equal(resolveToastAccentToken("warn"), "working");
    assert.equal(resolveToastAccentToken("warning"), "working");
    assert.equal(resolveToastAccentToken("success"), "done");
    assert.equal(resolveToastAccentToken("ok"), "done");
    assert.equal(resolveToastAccentToken("info"), "accent");
    assert.equal(resolveToastAccentToken(undefined), "accent");

    assert.equal(resolveToastIconName("error"), "alert");
    assert.equal(resolveToastIconName("warning"), "alert");
    assert.equal(resolveToastIconName("success"), "check");
    assert.equal(resolveToastIconName("info"), "info");
  });

  test("parseMachineLoginToast detects hc machine login instructions", () => {
    assert.deepEqual(
      parseMachineLoginToast("devbox-1 needs login; run hc machine login devbox-1"),
      { machine: "devbox-1", command: "hc machine login devbox-1" },
    );
    assert.equal(parseMachineLoginToast("Normal body message"), null);
    assert.equal(parseMachineLoginToast(null), null);
  });

  test("isDestructiveConfirm & resolvePromptEyebrow classify dialog intents", () => {
    assert.equal(isDestructiveConfirm({ destructive: true }), true);
    assert.equal(
      isDestructiveConfirm({ command: { name: "space.close" } }),
      true,
    );
    assert.equal(
      isDestructiveConfirm({ command: { name: "pane.close" } }),
      true,
    );
    assert.equal(
      isDestructiveConfirm({ command: { name: "tab.rename" } }),
      false,
    );

    assert.equal(resolvePromptEyebrow({ title: "Rename pane" }), "RENAME");
    assert.equal(
      resolvePromptEyebrow({ title: "Label", command: { name: "space.rename" } }),
      "RENAME",
    );
    assert.equal(resolvePromptEyebrow({ title: "Branch name" }), "INPUT");
    assert.equal(resolvePromptEyebrow({ eyebrow: "custom" }), "CUSTOM");
  });

  test("buildCloseSpaceConfirmDetail formats singular and plural counts cleanly", () => {
    assert.equal(
      buildCloseSpaceConfirmDetail("api", 1, 1),
      'Close "api" with 1 tab and 1 terminal? Running processes in this space will be stopped.',
    );
    assert.equal(
      buildCloseSpaceConfirmDetail("web", 3, 5),
      'Close "web" with 3 tabs and 5 terminals? Running processes in this space will be stopped.',
    );
    assert.equal(
      buildCloseSpaceConfirmDetail("", 0, 0),
      'Close "this space" with 0 tabs? Running processes in this space will be stopped.',
    );
  });
});

describe("cognivisor-modals shortcut formatting & resolution", () => {
  test("formatShortcutKeys formats bindings cleanly per platform", () => {
    assert.equal(formatShortcutKeys("secondary-t", "linux"), "Ctrl+T");
    assert.equal(formatShortcutKeys("secondary-t", "macos"), "⌘T");
    assert.equal(formatShortcutKeys("ctrl-shift-p", "linux"), "Ctrl+Shift+P");
    assert.equal(formatShortcutKeys("alt-f", "linux"), "Alt+F");
    assert.equal(formatShortcutKeys("", "linux"), "");
  });

  test("resolveModalShortcut resolves global direct and parameterized bindings", () => {
    const bindings = [
      { section: "global", action: "pane.split:right", keys: "ctrl-d" },
      { section: "global", action: "pane.split:down", keys: "ctrl-shift-d" },
      { section: "global", action: "tab.new", keys: "secondary-t" },
      { section: "local", action: "pane.close", keys: "ctrl-w" },
    ];
    assert.equal(
      resolveModalShortcut(bindings, "pane.split", { direction: "right" }, "linux"),
      "Ctrl+D",
    );
    assert.equal(
      resolveModalShortcut(bindings, "pane.split", { direction: "down" }, "linux"),
      "Ctrl+Shift+D",
    );
    assert.equal(
      resolveModalShortcut(bindings, "tab.new", null, "macos"),
      "⌘T",
    );
    assert.equal(resolveModalShortcut(bindings, "pane.close", null, "linux"), "");
  });
});

describe("cognivisor-modals menu builders", () => {
  test("buildTerminalMenuItems covers in-tab pane, zoomed state, right-click toggle, and parent park", () => {
    const items = buildTerminalMenuItems({
      target: { pane: "p1", terminal: "t2" },
      panesList: [{ pane: "p1", name: "API Server", zoomed: true }],
      terminalsList: [
        { address: "t1", name: "Claude" },
        {
          address: "t2",
          name: "Subagent",
          parent: "t1",
          labels: { "herdr.right-click": "program" },
        },
      ],
      keysList: [{ section: "global", action: "pane.split:right", keys: "ctrl-d" }],
      platform: "linux",
    });

    const byId = Object.fromEntries(items.map((it) => [it.id, it]));
    assert.equal(byId.rename.action, "prompt-rename");
    assert.equal(byId.rename.currentName, "API Server");
    assert.equal(byId["split-right"].shortcut, "Ctrl+D");
    assert.equal(byId["split-down"].args.direction, "down");
    assert.equal(byId.zoom.label, "Restore pane");
    assert.equal(byId.zoom.icon, "unzoom");
    assert.equal(byId["right-click"].label, "Use Herdr right-click menu");
    assert.equal(byId["right-click"].args.to, "menu");
    assert.equal(byId.park.label, "Send back to Claude");
    assert.equal(byId.park.command, "terminal.park");
    assert.equal(byId["close-pane"].destructive, true);
    assert.equal(byId["close-pane"].dividerBefore, true);
  });

  test("buildTerminalMenuItems omits pane actions for standalone layout terminals", () => {
    const items = buildTerminalMenuItems({
      target: { pane: "block-1", terminal: "t1" },
      panesList: [],
      terminalsList: [{ address: "t1", name: "Shell", labels: {} }],
      keysList: [],
    });
    assert.deepEqual(
      items.map((it) => it.id),
      ["right-click"],
    );
    assert.equal(items[0].label, "Send right-clicks to pane");
    assert.equal(items[0].args.to, "program");
  });

  test("buildSpaceMenuItems adapts worktree entries by gitCheckout and wires confirm-close", () => {
    const space = {
      id: "sp1",
      name: "backend",
      tabs: [{ id: "tb1" }, { id: "tb2" }],
    };
    const panesList = [
      { tab: "tb1", terminal: "t1" },
      { tab: "tb2", terminal: "t2" },
      { tab: "tb2", terminal: "t3" },
    ];

    const noGit = buildSpaceMenuItems({
      target: { id: "sp1" },
      space,
      gitCheckout: null,
      panesList,
    });
    assert.deepEqual(
      noGit.map((i) => i.id),
      ["rename", "close-space"],
    );

    const mainRepo = buildSpaceMenuItems({
      target: { id: "sp1" },
      space,
      gitCheckout: "main",
      panesList,
    });
    assert.deepEqual(
      mainRepo.map((i) => i.id),
      ["rename", "worktree-new", "worktree-open", "close-space"],
    );

    const linkedWt = buildSpaceMenuItems({
      target: { id: "sp1" },
      space,
      gitCheckout: "linked",
      panesList,
    });
    assert.deepEqual(
      linkedWt.map((i) => i.id),
      ["rename", "worktree-new", "worktree-open", "worktree-remove", "close-space"],
    );

    const closeEntry = linkedWt.find((i) => i.id === "close-space");
    assert.equal(closeEntry.action, "confirm-close");
    assert.equal(closeEntry.args.confirmed, true);
    assert.equal(closeEntry.tabCount, 2);
    assert.equal(closeEntry.terminalCount, 3);
  });

  test("buildNewMenuItems renders AGENTS and WORKSPACE sections with digits and disabled caps", () => {
    const items = buildNewMenuItems({
      agentsList: [
        { key: "claude", name: "Claude", installed: true, run: ["claude"] },
        { key: "codex", name: "Codex", installed: true, run: ["codex"] },
        { key: "a1", name: "Uninstalled 1", installed: false, run: ["u1"] },
        { key: "a2", name: "Uninstalled 2", installed: false, run: ["u2"] },
        { key: "a3", name: "Uninstalled 3", installed: false, run: ["u3"] },
      ],
      failed: false,
      activeSpace: { id: "sp1" },
      focusedCwd: "/repo/api",
      keysList: [{ section: "global", action: "tab.new", keys: "ctrl-t" }],
      platform: "linux",
    });

    const agentItems = items.filter((i) => i.kind === "item" && i.id.startsWith("agent-"));
    assert.equal(agentItems.length, 4); // 2 installed + 2 capped uninstalled
    assert.equal(agentItems[0].digit, 1);
    assert.equal(agentItems[0].shortcut, "1");
    assert.deepEqual(agentItems[0].args, {
      name: "Claude",
      space: "sp1",
      argv: ["claude"],
    });
    assert.equal(agentItems[2].enabled, false);
    assert.equal(agentItems[2].shortcut, "not installed");

    const sections = items.filter((i) => i.kind === "section").map((s) => s.label);
    assert.deepEqual(sections, ["AGENTS", "WORKSPACE"]);

    const newTerm = items.find((i) => i.id === "new-terminal");
    assert.equal(newTerm.shortcut, "Ctrl+T");
    assert.equal(items.find((i) => i.id === "new-worktree").enabled, true);

    const noSpaceItems = buildNewMenuItems({
      agentsList: [],
      failed: true,
      activeSpace: null,
    });
    assert.equal(
      noSpaceItems.find((i) => i.kind === "status")?.label,
      "Could not check installed agents",
    );
    assert.equal(noSpaceItems.find((i) => i.id === "new-worktree").enabled, false);
  });
});

describe("cognivisor-modals picker sections, filtering, and navigation", () => {
  const sampleSpaces = [
    {
      id: "sp-work",
      name: "api",
      active: true,
      status: "working",
      tabs: [{ id: "tb-1", name: "Checkout service", active: true, status: "working" }],
    },
    {
      id: "sp-block",
      name: "billing",
      active: false,
      status: "blocked",
      tabs: [{ id: "tb-2", name: "Fix invoice", active: false, status: "blocked" }],
    },
    {
      id: "sp-quiet",
      name: "docs",
      active: false,
      status: "",
      tabs: [{ id: "tb-3", name: "README", active: false, status: "" }],
    },
  ];

  const sampleAgents = [
    { tab: "tb-1", address: "a1", program: { name: "Claude" } },
    { tab: "tb-2", address: "a2", program: { name: "Codex" } },
  ];

  const sampleTerminals = [
    { address: "a1", state: "live" },
    { address: "sub1", parent: "a1", state: "live" },
    { address: "sub2", parent: "sub1", state: "live" },
  ];

  test("buildPickerSections prioritizes blocked spaces, computes team counts, and adds actions & remote", () => {
    const sections = buildPickerSections({
      spacesList: sampleSpaces,
      agentsList: sampleAgents,
      terminalsList: sampleTerminals,
      machinesList: ["gpu-box"],
    });

    assert.equal(sections[0].label, "billing");
    assert.equal(sections[1].label, "api");
    assert.equal(sections[1].items[0].team, 2);
    assert.equal(sections[1].items[0].subtitle, "Claude  +2");
    assert.equal(sections[2].label, "docs");
    assert.equal(sections[2].quiet, true);
    assert.equal(sections[3].label, "ACTIONS");
    assert.deepEqual(
      sections[3].items.map((i) => i.command),
      ["tab.new", "space.new", "app.settings"],
    );
    assert.equal(sections[4].label, "REMOTE MACHINES");
    assert.equal(sections[4].items[0].label, "New space on gpu-box");
  });

  test("filterPickerItems matches multi-token queries across spaces, tabs, agents, and actions", () => {
    const sections = buildPickerSections({
      spacesList: sampleSpaces,
      agentsList: sampleAgents,
      terminalsList: sampleTerminals,
      machinesList: ["gpu-box"],
    });

    const filtered = filterPickerItems("api claude", sections);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].label, "api");
    assert.equal(filtered[0].items.length, 1);

    const remoteMatch = filterPickerItems("gpu-box", sections);
    assert.equal(remoteMatch.length, 1);
    assert.equal(remoteMatch[0].kind, "remote");

    const settingsMatch = filterPickerItems("settings", sections);
    assert.equal(settingsMatch.length, 1);
    assert.equal(settingsMatch[0].items[0].command, "app.settings");

    assert.deepEqual(filterPickerItems("zzzz-nonexistent", sections), []);
  });

  test("flattenPickerRows collapses quiet spaces unless showEarlier or query is non-empty", () => {
    const sections = buildPickerSections({
      spacesList: sampleSpaces,
      agentsList: sampleAgents,
      terminalsList: sampleTerminals,
      machinesList: [],
    });

    const collapsed = flattenPickerRows(sections, { showEarlier: false, query: "" });
    assert.equal(collapsed.some((r) => r.kind === "earlier" && r.count === 1), true);
    assert.equal(collapsed.some((r) => r.id === "ctx-tb-3"), false);

    const expanded = flattenPickerRows(sections, { showEarlier: true, query: "" });
    assert.equal(expanded.some((r) => r.kind === "earlier" && r.expanded === true), true);
    assert.equal(expanded.some((r) => r.id === "ctx-tb-3"), true);

    const filtered = filterPickerItems("readme", sections);
    const searched = flattenPickerRows(filtered, { showEarlier: false, query: "readme" });
    assert.equal(searched.some((r) => r.kind === "earlier"), false);
    assert.equal(searched.some((r) => r.id === "ctx-tb-3"), true);
  });

  test("spaceAvatar & resolveSpaceColorToken avoid hardcoded hex colors", () => {
    assert.equal(spaceAvatar("🚀 launch"), "🚀");
    assert.equal(spaceAvatar("api"), "A");
    assert.equal(spaceAvatar(""), "?");

    const tok = resolveSpaceColorToken(
      { id: "sp1", name: "api" },
      { sp1: "ansi4" },
      sampleSpaces,
    );
    assert.equal(tok, "ansi4");
    assert.equal(
      resolveSpaceColorToken({ id: "sp-home", name: "~" }, {}, sampleSpaces),
      "dim",
    );
    const fallback = resolveSpaceColorToken(
      { id: "sp-unknown", name: "other" },
      { "sp-unknown": "#ff0000" },
      sampleSpaces,
    );
    assert.equal(SPACE_COLOR_TOKENS.includes(fallback), true);
  });

  test("computePopupHeight & stepSelectableIndex handle sizing and keyboard wrapping", () => {
    const list = [
      { kind: "section", label: "AGENTS" },
      { kind: "item", id: "a", enabled: true },
      { kind: "item", id: "b", enabled: false },
      { kind: "section", label: "WORKSPACE", dividerBefore: true },
      { kind: "item", id: "c", enabled: true },
    ];
    const h = computePopupHeight(list);
    assert.equal(h, 8 + 27 + 22 + 28 + 28 + 7 + 22 + 28);
    assert.equal(h > 68 && h <= 480, true);

    assert.equal(stepSelectableIndex(list, 1, 1), 4);
    assert.equal(stepSelectableIndex(list, 4, 1), 1);
    assert.equal(stepSelectableIndex(list, 1, -1), 4);
    assert.equal(stepSelectableIndex(list, -1, 1), 1);
    assert.equal(stepSelectableIndex(list, -1, -1), 4);
  });
});

describe("cognivisor-modals Cognivisor invariants & regression checks", () => {
  const modDir = resolve(process.cwd(), "mods/cognivisor-modals");
  const mainSrc = readFileSync(resolve(modDir, "main.js"), "utf8");
  const logicSrc = readFileSync(resolve(modDir, "modals-logic.js"), "utf8");

  test("zero localStorage, zero hardcoded hex colors, zero font_mono, zero cross-mod imports", () => {
    for (const src of [mainSrc, logicSrc]) {
      assert.equal(/\blocalStorage\b/.test(src), false);
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false);
      assert.equal(/\.font_mono\s*\(/.test(src), false);
      assert.equal(/from\s+["']\.\.\//.test(src), false);
    }
  });

  test("pure modals-logic.js has zero gpui-kit, gpui-base, or herdr imports", () => {
    assert.equal(/from\s+["'](gpui-kit|gpui-base|herdr)["']/.test(logicSrc), false);
  });

  test("main.js uses ScrollHandle + overflow_y_scrollbar (zero v_virtual_list), props() ?? {}, checking(), and lock-free git", () => {
    assert.equal(/\bv_virtual_list\s*\(/.test(mainSrc), false);
    assert.equal(mainSrc.includes("ScrollHandle.new()"), true);
    assert.equal(mainSrc.includes(".overflow_y_scrollbar()"), true);
    assert.equal(mainSrc.includes("props() ?? {}"), true);
    assert.equal(mainSrc.includes("checking()"), true);
    assert.equal(mainSrc.includes("buildLockFreeGitArgs("), true);
    assert.equal(/exec\s*\(\s*["']git["']\s*,\s*\[/.test(mainSrc), false);
  });

  test("mod.json and all required self-contained monochrome SVG icons exist", () => {
    const manifest = JSON.parse(readFileSync(resolve(modDir, "mod.json"), "utf8"));
    assert.deepEqual(manifest, {
      place: "none",
      title: "Cognivisor Modals",
      overlay: {
        kind: "popup",
        at: "top",
        offset: 48,
        width: 580,
        height: 420,
        frame: "none",
      },
    });

    const requiredIcons = [
      "x",
      "plus",
      "search",
      "rename",
      "split-right",
      "split-down",
      "zoom",
      "unzoom",
      "branch",
      "terminal",
      "layers",
      "alert",
      "check",
      "info",
      "settings",
      "server",
    ];
    for (const name of requiredIcons) {
      const p = resolve(modDir, "icons", `${name}.svg`);
      assert.equal(existsSync(p), true, `Missing icon: ${name}.svg`);
      const svgText = readFileSync(p, "utf8");
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(svgText), false, `Hardcoded hex in ${name}.svg`);
    }
  });
});
