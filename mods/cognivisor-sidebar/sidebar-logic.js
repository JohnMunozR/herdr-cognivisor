// Pure, zero-dependency business logic for Cognivisor Sidebar.
// Must remain free of gpui-kit, gpui-base, and herdr imports for node:test execution.

export const NARROW_THRESHOLD = 160;
export const DEFAULT_EXPANDED_WIDTH = 244;
export const MACOS_RAIL_WIDTH = 76;
export const RAIL_WIDTH = 44;

export const SIDE_MIN = 48;
export const SPACE_ROW_HEIGHT = 26;
export const SPACE_COMPACT_HEIGHT = 28;
export const MACHINE_HEADER_HEIGHT = 26;
export const MACHINE_LOGIN_HEIGHT = 44;
export const MACHINE_EMPTY_HEIGHT = 26;
export const AGENT_ROW_HEIGHT = 28;
export const AGENT_SUB_ROW_HEIGHT = 24;
export const AGENT_GROUP_HEADER_HEIGHT = 26;
export const AGENT_COMPACT_HEIGHT = 26;

export const READ_GIT_FLAGS = Object.freeze([
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.autoRefreshIndex=false",
]);

export const SPACE_COLOR_PALETTE = Object.freeze([
  "ansi6",
  "ansi3",
  "ansi4",
  "ansi5",
  "ansi2",
  "ansi1",
]);

const VALID_SPACE_COLOR_SET = new Set(SPACE_COLOR_PALETTE);

export const AGENT_RANK = Object.freeze({
  blocked: 4,
  done: 3,
  working: 2,
  idle: 1,
});

export const AGENT_SORTS = Object.freeze([
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
]);

export const AGENT_SECTION_LABELS = Object.freeze({
  4: "Needs you",
  3: "Done",
  2: "Working",
  1: "Idle",
});

export const AGENT_SECTION_STATUS = Object.freeze({
  4: "blocked",
  3: "done",
  2: "working",
});

const LEADING_EMOJI_RE =
  /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

export function asPlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

export function isNarrowSidebar(layoutTree, threshold = NARROW_THRESHOLD) {
  const px = findLayoutNode(layoutTree, "sidebar")?.size?.px;
  return (typeof px === "number" ? px : Infinity) < threshold;
}

export function computeSidebarToggleWidth(layoutTree, savedWidth, platform) {
  const currentPx = findLayoutNode(layoutTree, "sidebar")?.size?.px;
  const currentlyNarrow = (typeof currentPx === "number" ? currentPx : Infinity) < NARROW_THRESHOLD;
  if (currentlyNarrow) {
    const restored =
      typeof savedWidth === "number" && savedWidth >= NARROW_THRESHOLD
        ? savedWidth
        : DEFAULT_EXPANDED_WIDTH;
    return {
      nextWidth: restored,
      nextCollapsed: false,
      rememberWidth: null,
    };
  }
  return {
    nextWidth: platform === "macos" ? MACOS_RAIL_WIDTH : RAIL_WIDTH,
    nextCollapsed: true,
    rememberWidth: typeof currentPx === "number" ? currentPx : DEFAULT_EXPANDED_WIDTH,
  };
}

export function withAlpha(color, alphaHex) {
  if (typeof color !== "string" || !HEX_COLOR_RE.test(color)) return color;
  if (typeof alphaHex !== "string" || !/^[0-9a-fA-F]{2}$/.test(alphaHex)) return color;
  return `${color.slice(0, 7)}${alphaHex}`;
}

// ---------------------------------------------------------------------------
// Lock-free Git helpers
// ---------------------------------------------------------------------------

export function buildLockFreeGitArgs(subcommandArgs) {
  return [...READ_GIT_FLAGS, ...(Array.isArray(subcommandArgs) ? subcommandArgs : [])];
}

export function buildGitTopLevelArgs() {
  return buildLockFreeGitArgs(["rev-parse", "--path-format=absolute", "--show-toplevel"]);
}

export function buildGitCommonDirArgs() {
  return buildLockFreeGitArgs(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

export function buildGitSymbolicRefArgs() {
  return buildLockFreeGitArgs(["symbolic-ref", "-q", "HEAD"]);
}

export function buildGitRevListCountArgs() {
  return buildLockFreeGitArgs(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
}

export function basename(path) {
  if (typeof path !== "string" || !path) return "";
  return path.replace(/\/+$/, "").split("/").pop() ?? "";
}

export function deriveRepoName(commonDir) {
  if (typeof commonDir !== "string" || !commonDir) return "";
  if (commonDir.endsWith("/.git")) return basename(commonDir.slice(0, -5));
  const own = basename(commonDir);
  if (own === ".bare") {
    return basename(commonDir.slice(0, -own.length - 1));
  }
  return own.replace(/\.git$/, "");
}

export function parseGitAheadBehind(stdout) {
  if (typeof stdout !== "string" || !stdout.trim()) return { ahead: 0, behind: 0 };
  const parts = stdout.trim().split(/\s+/).map(Number);
  const ahead = Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : 0;
  const behind = Number.isFinite(parts[1]) && parts[1] > 0 ? parts[1] : 0;
  return { ahead, behind };
}

export function parseGitBranchName(stdout, code) {
  if (code !== 0 || typeof stdout !== "string" || !stdout.trim()) return "(detached)";
  return stdout.trim().replace(/^refs\/heads\//, "");
}

// ---------------------------------------------------------------------------
// Spaces helpers
// ---------------------------------------------------------------------------

export function resolveSpacePlace(space, panesList) {
  const tabs = new Set((space?.tabs ?? []).map((c) => c.id));
  const live = (panesList ?? []).find((p) => tabs.has(p.tab) && p.cwd);
  return live?.cwd || space?.folder || "";
}

export function spacePlaceKey(space, panesList) {
  return JSON.stringify([space?.machine ?? null, resolveSpacePlace(space, panesList)]);
}

export function extractLeadingEmoji(name) {
  if (typeof name !== "string" || !name) return null;
  return LEADING_EMOJI_RE.exec(name)?.[0] ?? null;
}

export function spaceAvatar(name) {
  const text = typeof name === "string" ? name : "";
  const emoji = extractLeadingEmoji(text);
  if (emoji) return emoji;
  const first = [...text][0];
  return first ? first.toUpperCase() : "?";
}

export function statusGlyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function resolveStatusColor(themeTokens, status) {
  return themeTokens?.[status] ?? themeTokens?.unknown;
}

export function assignSpaceColors(spacesList, existingColors) {
  const sp = Array.isArray(spacesList) ? spacesList : [];
  const prev = asPlainObject(existingColors);
  const ids = new Set(sp.map((s) => s.id));
  const kept = {};
  let changed = false;

  for (const [id, token] of Object.entries(prev)) {
    if (!ids.has(id)) {
      changed = true;
      continue;
    }
    if (typeof token === "string" && VALID_SPACE_COLOR_SET.has(token)) {
      kept[id] = token;
    } else {
      changed = true;
    }
  }

  for (const s of sp) {
    if (kept[s.id] || s.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[s.id] = SPACE_COLOR_PALETTE.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }

  return { colors: kept, changed };
}

export function resolveSpaceBadgeToken(spaceId, colorsMap) {
  const token = asPlainObject(colorsMap)[spaceId];
  return typeof token === "string" && VALID_SPACE_COLOR_SET.has(token) ? token : "ansi6";
}

export function orderSpacesWithWorktrees(spacesList, panesList, gitMap) {
  const sp = Array.isArray(spacesList) ? spacesList : [];
  const ps = Array.isArray(panesList) ? panesList : [];
  const git = asPlainObject(gitMap);

  const list = sp.map((w, i) => ({
    w,
    i,
    g: git[spacePlaceKey(w, ps)] ?? null,
  }));

  const mains = new Set(
    list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo),
  );
  const isNested = (r) => Boolean(r.g?.linked && mains.has(r.g.repo));

  const ordered = [];
  const placed = new Set();

  for (const r of list) {
    if (isNested(r)) continue;
    ordered.push({ ...r, tree: null });
    if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
    placed.add(r.g.repo);
    const kids = list.filter((k) => isNested(k) && k.g.repo === r.g.repo);
    kids.forEach((k, idx) => {
      ordered.push({ ...k, tree: idx === kids.length - 1 ? "└─" : "├─" });
    });
  }

  const order = sp.map((w) => w.id);
  const moves = [];
  for (let i = 0; i < ordered.length; i++) {
    const targetId = ordered[i].w.id;
    const from = order.indexOf(targetId);
    if (from === i || from === -1) continue;
    moves.push({
      id: targetId,
      index: i + 1,
      machine: ordered[i].w.machine ?? null,
    });
    order.splice(i, 0, order.splice(from, 1)[0]);
  }

  return { ordered, moves };
}

export function formatGitTail(gitInfo, tree, spaceName) {
  if (!gitInfo) return { label: "", ahead: 0, behind: 0 };
  const rawBranch = gitInfo.branch ?? "(detached)";
  const name = typeof spaceName === "string" ? spaceName : "";
  const fullName = name.toLowerCase();
  const emoji = extractLeadingEmoji(name);
  const stripped = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
  const matchesName = (text) => {
    const lower = String(text ?? "").toLowerCase();
    return Boolean(lower) && (lower === fullName || lower === stripped);
  };

  const branch =
    matchesName(rawBranch) || rawBranch === "master" || rawBranch === "main"
      ? ""
      : rawBranch;
  const repo = tree || matchesName(gitInfo.name) ? "" : gitInfo.name ?? "";
  const label = [repo, branch].filter(Boolean).join(" · ");

  return {
    label,
    ahead: Number(gitInfo.ahead) > 0 ? Number(gitInfo.ahead) : 0,
    behind: Number(gitInfo.behind) > 0 ? Number(gitInfo.behind) : 0,
  };
}

export function isMachineRebuilt(machine) {
  return (
    machine?.state === "unreachable" &&
    /^a different core answers there \("[^"]+"\)$/.test(machine?.why ?? "")
  );
}

export function collectRemoteMachineNames(rows, knownMachines, reconnectingMap) {
  const names = new Set();
  for (const r of rows ?? []) {
    if (r?.w?.machine) names.add(r.w.machine);
  }
  for (const m of knownMachines ?? []) {
    if (m?.name) names.add(m.name);
  }
  for (const name of Object.keys(asPlainObject(reconnectingMap))) {
    if (name) names.add(name);
  }
  return [...names].sort();
}

export function buildSpacesVirtualItems({
  rows,
  remoteMachines,
  knownMachines,
  machineLayouts,
  reconnecting,
  foldedMachines,
  spacesFolded,
  collapsed,
  shownSet,
  allSpaces,
}) {
  if (!collapsed && spacesFolded) {
    return { items: [], heights: [], activeIndex: -1 };
  }

  const items = [];
  const heights = [];
  let activeIndex = -1;

  const layoutsList = Array.isArray(machineLayouts) ? machineLayouts : [];
  const machinesList = Array.isArray(knownMachines) ? knownMachines : [];
  const reconnectingObj = asPlainObject(reconnecting);
  const foldedSet = foldedMachines instanceof Set ? foldedMachines : new Set(foldedMachines ?? []);
  const shown = shownSet instanceof Set ? shownSet : new Set(shownSet ?? []);
  const allSp = Array.isArray(allSpaces) ? allSpaces : [];

  const isLoading = (m) => {
    const layoutState = layoutsList.find((k) => k.name === m)?.layout;
    return (
      layoutState === "loading" ||
      (!layoutState && machinesList.some((k) => k.name === m && k.state === "connected")) ||
      allSp.some((s) => (s.machine ?? null) === m && !shown.has(s.id))
    );
  };

  const pushSpaceRow = (r) => {
    if (r.w.active) activeIndex = items.length;
    items.push({ kind: collapsed ? "compact-space" : "space", key: `sp-${r.w.id}`, row: r });
    heights.push(collapsed ? SPACE_COMPACT_HEIGHT : SPACE_ROW_HEIGHT);
  };

  if (!remoteMachines.length) {
    if (isLoading(null) && !rows.length) {
      items.push({ kind: "machine-loading", key: "loading-local", machineName: null });
      heights.push(MACHINE_EMPTY_HEIGHT);
      return { items, heights, activeIndex };
    }
    for (const r of rows) pushSpaceRow(r);
    return { items, heights, activeIndex };
  }

  const machineNames = [null, ...remoteMachines];
  for (const m of machineNames) {
    const mine = rows.filter((r) => (r.w.machine ?? null) === m);
    const repair = m ? reconnectingObj[m] ?? null : null;
    const machine = m ? machinesList.find((k) => k.name === m) ?? repair?.machine ?? null : null;
    const connected = !m || machine?.state === "connected";
    const rebuilt = Boolean(m && (isMachineRebuilt(machine) || repair));
    const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
    const folded = foldedSet.has(m);

    items.push({
      kind: "machine-header",
      key: `mh-${m ?? "local"}`,
      machineName: m,
      machine,
      repair,
      connected,
      rebuilt,
      login,
      folded,
    });
    heights.push(collapsed ? SPACE_COMPACT_HEIGHT + 2 : MACHINE_HEADER_HEIGHT);

    if (!collapsed && rebuilt) continue;

    if (!collapsed && login) {
      items.push({
        kind: "machine-login",
        key: `ml-${m}`,
        machineName: m,
        login,
      });
      heights.push(MACHINE_LOGIN_HEIGHT);
    }

    if (folded) continue;

    if (mine.length) {
      for (const r of mine) pushSpaceRow(r);
    } else if (isLoading(m)) {
      items.push({ kind: "machine-loading", key: `loading-${m ?? "local"}`, machineName: m });
      heights.push(MACHINE_EMPTY_HEIGHT);
    } else {
      items.push({ kind: "machine-empty", key: `empty-${m ?? "local"}`, machineName: m });
      heights.push(collapsed ? SPACE_COMPACT_HEIGHT : MACHINE_EMPTY_HEIGHT);
    }
  }

  return { items, heights, activeIndex };
}

// ---------------------------------------------------------------------------
// Agents helpers
// ---------------------------------------------------------------------------

export function cleanAgentTitle(raw) {
  return (raw ?? "")
    .replace(
      /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u,
      "",
    )
    .trim();
}

export function findLeadPanes(panesList) {
  const leads = new Map();
  for (const p of panesList ?? []) {
    if (!p?.terminal) continue;
    const current = leads.get(p.tab);
    if (
      !current ||
      (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))
    ) {
      leads.set(p.tab, p);
    }
  }
  return leads;
}

export function resolveAgentTabTitle(tab, leadPane) {
  const prog = leadPane?.program?.name;
  const live = cleanAgentTitle(leadPane?.title);
  const looksLikePath = /^[~/]|^[A-Za-z]:\\/.test(
    (leadPane?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""),
  );
  const telling =
    Boolean(live) &&
    live !== (leadPane?.terminal ?? leadPane?.address) &&
    live !== prog &&
    !looksLikePath &&
    !live.includes("@") &&
    live.toLowerCase() !== leadPane?.program?.key;
  return (tab?.name === prog || !tab?.named) && telling ? live : tab?.name ?? "";
}

export function resolveSubAgentStatus(sub, listedMap) {
  if (listedMap?.has(sub?.address)) return listedMap.get(sub.address);
  const s = sub?.status;
  if (s === "error") return "blocked";
  if (s === "done") return "idle";
  return s;
}

export function rankAgentStatus(status) {
  return AGENT_RANK[status] ?? 0;
}

export function buildSubAgentTree(terminalsList, parentAddr, lead = [], visited = new Set()) {
  if (!parentAddr || visited.has(parentAddr)) return [];
  const nextVisited = new Set(visited);
  nextVisited.add(parentAddr);
  const kids = (terminalsList ?? []).filter(
    (k) => k?.parent === parentAddr && k?.state === "live" && !nextVisited.has(k.address),
  );
  return kids.flatMap((k, idx) => {
    const last = idx === kids.length - 1;
    return [
      { t: k, lines: [...lead, last ? "└" : "├"] },
      ...buildSubAgentTree(terminalsList, k.address, [...lead, last ? "" : "│"], nextVisited),
    ];
  });
}

export function computeAgentUrgency(agent, subTree, listedMap) {
  const selfRank = rankAgentStatus(agent?.status);
  let maxRank = selfRank;
  for (const node of subTree ?? []) {
    const st = resolveSubAgentStatus(node.t, listedMap);
    const effective = st === "done" ? "idle" : st;
    const r = rankAgentStatus(effective);
    if (r > maxRank) maxRank = r;
  }
  return maxRank;
}

export function formatDuration(ms) {
  const safe = Math.max(0, Number(ms) || 0);
  const m = Math.floor(safe / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function extractRemoteMachine(address) {
  if (typeof address !== "string" || !address.includes("/")) return null;
  return address.split("/")[0] || null;
}

export function resolveSortOption(sortId) {
  return AGENT_SORTS.find((s) => s.id === sortId) ?? AGENT_SORTS[0];
}

export function trackAgentChanges(agentsList, prevChanged, now, retentionMs = 30 * 86400000) {
  const list = Array.isArray(agentsList) ? agentsList : [];
  const next = { ...asPlainObject(prevChanged) };
  let dirty = false;

  for (const a of list) {
    const normalized = a.status === "done" ? "idle" : a.status;
    if (next[a.address]?.s === normalized) continue;
    next[a.address] = { s: normalized, at: now };
    dirty = true;
  }

  if (dirty) {
    const listed = new Set(list.map((a) => a.address));
    for (const [addr, info] of Object.entries(next)) {
      if (!listed.has(addr) && now - (info?.at ?? 0) > retentionMs) {
        delete next[addr];
      }
    }
  }

  return { changed: next, dirty };
}

export function computeAgentDisplayDetails(agentsList, panesList, spacesList, tabCounts) {
  const leads = findLeadPanes(panesList);
  const tabs = new Map(
    (spacesList ?? []).flatMap((s) => s.tabs ?? []).map((tab) => [tab.id, tab]),
  );

  const labels = new Map();
  for (const a of agentsList ?? []) {
    const tab = tabs.get(a.tab);
    const many = (tabCounts.get(a.tab) ?? 0) > 1;
    const text = tab
      ? resolveAgentTabTitle(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab))
      : a.title || a.program?.name || "";
    labels.set(a.address, text);
  }

  const details = new Map();
  for (const a of agentsList ?? []) {
    const lbl = labels.get(a.address) ?? "";
    details.set(a.address, /^\d+$/.test(lbl) ? null : lbl);
  }

  const seen = {};
  for (const a of agentsList ?? []) {
    const key = `${a.space_name ?? ""}\u0000${details.get(a.address) ?? ""}`;
    seen[key] = (seen[key] ?? 0) + 1;
  }
  for (const a of agentsList ?? []) {
    if (details.get(a.address) == null && seen[`${a.space_name ?? ""}\u0000`] > 1) {
      details.set(a.address, labels.get(a.address));
    }
  }

  return { labels, details };
}

export function sortAndGroupAgents({
  agentsList,
  terminalsList,
  panesList,
  spacesList,
  sortId,
  changedMap,
  collapsed,
}) {
  const rawAgents = Array.isArray(agentsList) ? agentsList : [];
  const allTerms = Array.isArray(terminalsList) ? terminalsList : [];
  const changed = asPlainObject(changedMap);
  const listedMap = new Map(rawAgents.map((a) => [a.address, a.status]));

  const subTreeCache = new Map();
  const getSubs = (addr) => {
    if (collapsed) return [];
    if (!subTreeCache.has(addr)) {
      subTreeCache.set(addr, buildSubAgentTree(allTerms, addr));
    }
    return subTreeCache.get(addr);
  };

  const nested = new Set(
    collapsed ? [] : rawAgents.flatMap((a) => getSubs(a.address).map((s) => s.t.address)),
  );
  let list = rawAgents.filter((a) => a.pinned || !nested.has(a.address));

  const tabCounts = new Map();
  for (const a of list) {
    tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
  }

  const byPriority = resolveSortOption(sortId).id === "priority";
  const urgency = new Map(
    list.map((a) => [a.address, computeAgentUrgency(a, getSubs(a.address), listedMap)]),
  );
  const since = (a) => changed[a.address]?.at ?? 0;
  const rankOf = (a) => urgency.get(a.address) ?? 0;

  if (byPriority) {
    list = [...list].sort(
      (x, y) => rankOf(y) - rankOf(x) || since(y) - since(x) || (y.seq ?? 0) - (x.seq ?? 0),
    );
  }

  const pinned = list.filter((a) => a.pinned);
  const rest = list.filter((a) => !a.pinned);
  const ordered = [...pinned, ...rest];

  const groups = pinned.length
    ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }]
    : [];
  for (const a of rest) {
    const r = rankOf(a) || AGENT_RANK.idle;
    const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
    if (groups.at(-1)?.id === id) {
      groups.at(-1).members.push(a);
    } else {
      groups.push({
        id,
        label: byPriority ? AGENT_SECTION_LABELS[r] : a.space_name || "",
        status: byPriority ? AGENT_SECTION_STATUS[r] ?? null : null,
        members: [a],
      });
    }
  }

  const { labels, details } = computeAgentDisplayDetails(ordered, panesList, spacesList, tabCounts);
  const subTrees = new Map(ordered.map((a) => [a.address, getSubs(a.address)]));

  return {
    ordered,
    groups,
    listedMap,
    subTrees,
    labels,
    details,
    byPriority,
    orderAddresses: ordered.map((a) => a.address),
  };
}

export function buildAgentsVirtualItems({
  ordered,
  groups,
  subTrees,
  collapsed,
  byPriority,
  foldedSet,
}) {
  const folded = foldedSet instanceof Set ? foldedSet : new Set(foldedSet ?? []);
  const items = [];
  const heights = [];

  if (collapsed) {
    ordered.forEach((agent, index) => {
      items.push({ kind: "compact-agent", key: `ag-c-${agent.address}`, agent, index });
      heights.push(AGENT_COMPACT_HEIGHT);
    });
    return { items, heights };
  }

  let flatIndex = 0;
  for (const group of groups) {
    items.push({ kind: "group-header", key: `gh-${group.id}`, group });
    heights.push(AGENT_GROUP_HEADER_HEIGHT);
    if (folded.has(group.id)) {
      flatIndex += group.members.length;
      continue;
    }
    for (const agent of group.members) {
      const subs = subTrees.get(agent.address) ?? [];
      items.push({
        kind: "agent-row",
        key: `ag-${agent.address}`,
        agent,
        index: flatIndex++,
        subs,
        byPriority,
      });
      heights.push(AGENT_ROW_HEIGHT);
      if (!folded.has(agent.address) && subs.length) {
        for (const sub of subs) {
          items.push({
            kind: "sub-agent-row",
            key: `sub-${agent.address}-${sub.t.address}`,
            sub,
            compact: byPriority,
          });
          heights.push(AGENT_SUB_ROW_HEIGHT);
        }
      }
    }
  }

  return { items, heights };
}
