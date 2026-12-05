// Pure helper logic for cognivisor-modals: role auto-detection, lock-free Git args,
// menu builders, picker section filtering, shortcut formatting, and toast helpers.
// Zero gpui-kit / gpui-base / herdr imports so node --test executes this cleanly.

export const READ_GIT_FLAGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.autoRefreshIndex=false",
];

export const MODAL_ROLES = new Set([
  "confirm",
  "prompt",
  "toast",
  "terminal-menu",
  "space-menu",
  "new-menu",
  "picker",
  "layout-settings",
]);

export const LAYOUT_SETTINGS_KEY = "cognivisor.layoutSettings";
export const CHAT_FONT_SIZES = [12, 13, 14, 15, 16];
export const DEFAULT_LAYOUT_SETTINGS = {
  chatFont: "",
  chatFontSize: 13,
  uiFont: "",
  autoSwitchChat: true,
};

export function normalizeLayoutSettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const chatFont = typeof src.chatFont === "string" ? src.chatFont.trim() : "";
  const uiFont = typeof src.uiFont === "string" ? src.uiFont.trim() : "";
  const rawSize = Number(src.chatFontSize);
  const chatFontSize =
    Number.isFinite(rawSize) && rawSize >= 11 && rawSize <= 18
      ? Math.round(rawSize)
      : DEFAULT_LAYOUT_SETTINGS.chatFontSize;
  const autoSwitchChat =
    typeof src.autoSwitchChat === "boolean"
      ? src.autoSwitchChat
      : DEFAULT_LAYOUT_SETTINGS.autoSwitchChat;
  return { chatFont, chatFontSize, uiFont, autoSwitchChat };
}

/**
 * Parse installed system font families from fc-list (`Family1,Family2\n...`) or PowerShell/dir output.
 * Deduplicates and sorts alphabetically (case-insensitive).
 */
export function parseInstalledFontFamilies(rawOutput) {
  const seen = new Map();
  for (const line of String(rawOutput || "").split(/\r?\n/)) {
    for (const part of line.split(",")) {
      const name = part.trim();
      if (!name || name.startsWith(".")) continue;
      const key = name.toLowerCase();
      if (!seen.has(key)) seen.set(key, name);
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}

export function filterFontFamilies(families, query) {
  const list = Array.isArray(families) ? families : [];
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list;
  return list.filter((name) => String(name).toLowerCase().includes(q));
}

export function formatChatFontPillLabel(fontName, maxLen = 22) {
  const name = String(fontName || "").trim();
  if (!name) return "Default";
  if (name.length <= maxLen) return name;
  return `${name.slice(0, Math.max(4, maxLen - 1)).trimEnd()}…`;
}

export const SPACE_COLOR_TOKENS = [
  "ansi6",
  "ansi3",
  "ansi4",
  "ansi5",
  "ansi2",
  "ansi1",
];

const EMOJI_LEAD_RE =
  /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

const MACHINE_LOGIN_RE =
  /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/;

export function mergeProps(hostProps, initialProps) {
  const host =
    hostProps && typeof hostProps === "object" && !Array.isArray(hostProps)
      ? hostProps
      : {};
  if (
    initialProps &&
    typeof initialProps === "object" &&
    !Array.isArray(initialProps) &&
    Object.keys(initialProps).length > 0
  ) {
    return { ...host, ...initialProps };
  }
  return host;
}

export function detectModalRole(propsObj) {
  const p = propsObj && typeof propsObj === "object" ? propsObj : {};
  if (typeof p.role === "string" && MODAL_ROLES.has(p.role)) {
    return p.role;
  }
  if (p.tab === "pane") return "terminal-menu";
  if (p.tab === "space") return "space-menu";
  if (
    typeof p.title === "string" &&
    ("level" in p || "body" in p || "timeout" in p)
  ) {
    return "toast";
  }
  return "picker";
}

export function buildLockFreeGitArgs(args) {
  const tail = Array.isArray(args) ? args : [];
  return [...READ_GIT_FLAGS, ...tail];
}

export function parseGitCheckoutType(topOut, commonOut) {
  const top = String(topOut ?? "").trim();
  const common = String(commonOut ?? "").trim();
  if (!top || !common) return null;
  const normalizedTop = top.replace(/[\\/]+$/, "");
  const normalizedCommon = common.replace(/[\\/]+$/, "");
  return normalizedCommon === `${normalizedTop}/.git` ? "main" : "linked";
}

export function resolveSpacePlace(space, panesList) {
  if (!space || typeof space !== "object") return "";
  const tabs = new Set(
    (Array.isArray(space.tabs) ? space.tabs : [])
      .map((c) => c?.id)
      .filter(Boolean),
  );
  const allPanes = Array.isArray(panesList) ? panesList : [];
  const live = allPanes.find((p) => p && tabs.has(p.tab) && p.cwd);
  return live?.cwd || space.folder || "";
}

export function resolveToastAccentToken(level) {
  const normalized = String(level ?? "").trim().toLowerCase();
  if (normalized === "error") return "blocked";
  if (normalized === "warn" || normalized === "warning") return "working";
  if (normalized === "success" || normalized === "ok") return "done";
  return "accent";
}

export function resolveToastIconName(level) {
  const normalized = String(level ?? "").trim().toLowerCase();
  if (normalized === "error" || normalized === "warn" || normalized === "warning") {
    return "alert";
  }
  if (normalized === "success" || normalized === "ok") {
    return "check";
  }
  return "info";
}

export function parseMachineLoginToast(body) {
  if (typeof body !== "string" || !body) return null;
  const m = MACHINE_LOGIN_RE.exec(body.trim());
  if (!m) return null;
  return {
    machine: m[1],
    command: `hc machine login ${m[1]}`,
  };
}

export function isDestructiveConfirm(propsObj) {
  const p = propsObj && typeof propsObj === "object" ? propsObj : {};
  if (p.destructive === true) return true;
  if (typeof p.command?.name === "string" && p.command.name.endsWith(".close")) {
    return true;
  }
  return false;
}

export function resolvePromptEyebrow(propsObj) {
  const p = propsObj && typeof propsObj === "object" ? propsObj : {};
  if (typeof p.eyebrow === "string" && p.eyebrow.trim()) {
    return p.eyebrow.trim().toUpperCase();
  }
  const title = String(p.title ?? "").trim().toLowerCase();
  const cmd = String(p.command?.name ?? "").trim().toLowerCase();
  if (title.startsWith("rename") || cmd.endsWith(".rename")) {
    return "RENAME";
  }
  return "INPUT";
}

export function buildCloseSpaceConfirmDetail(spaceName, tabCount, terminalCount) {
  const name = String(spaceName ?? "").trim() || "this space";
  const tabs = Math.max(0, Number(tabCount) || 0);
  const terms = Math.max(0, Number(terminalCount) || 0);
  const tabPart = `${tabs} ${tabs === 1 ? "tab" : "tabs"}`;
  const termPart =
    terms > 0 ? ` and ${terms} ${terms === 1 ? "terminal" : "terminals"}` : "";
  return `Close "${name}" with ${tabPart}${termPart}? Running processes in this space will be stopped.`;
}

export function formatShortcutKeys(rawKeys, platform = "linux") {
  const text = String(rawKeys ?? "").trim();
  if (!text) return "";
  const mac = platform === "macos";
  const names = mac
    ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" }
    : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = {
    secondary: mac ? "cmd" : "ctrl",
    super: "cmd",
    win: "cmd",
    meta: "cmd",
    control: "ctrl",
  };
  return text
    .split(/\s+/)
    .map((stroke) => {
      const parts = stroke.split("-");
      let key = parts.pop() ?? "";
      if (key === "") {
        key = "-";
        parts.pop();
      }
      const held = new Set(
        parts
          .filter(Boolean)
          .map((m) => alias[m.toLowerCase()] ?? m.toLowerCase()),
      );
      if (/^[A-Z]$/.test(key)) held.add("shift");
      const label =
        key.length === 1
          ? key.toUpperCase()
          : key[0].toUpperCase() + key.slice(1).toLowerCase();
      return [
        ...Object.keys(names)
          .filter((m) => held.has(m))
          .map((m) => names[m]),
        label,
      ].join(mac ? "" : "+");
    })
    .join(" ");
}

export function resolveModalShortcut(keysList, command, args, platform) {
  if (!Array.isArray(keysList) || !command) return "";
  const firstVal =
    args && typeof args === "object" ? Object.values(args)[0] : null;
  const hit = keysList.find(
    (b) =>
      b?.section === "global" &&
      (b.action === command ||
        (firstVal != null && b.action === `${command}:${firstVal}`)),
  );
  if (!hit?.keys) return "";
  return platform
    ? formatShortcutKeys(hit.keys, platform)
    : formatShortcutKeys(hit.keys, "linux");
}

export function buildTerminalMenuItems({
  target,
  panesList,
  terminalsList,
  keysList,
  platform = "linux",
} = {}) {
  const tg = target && typeof target === "object" ? target : {};
  const allTerms = Array.isArray(terminalsList) ? terminalsList : [];
  const allPanes = Array.isArray(panesList) ? panesList : [];

  const term = allTerms.find((t) => t?.address === tg.terminal) || null;
  const parent =
    term?.parent
      ? allTerms.find((t) => t?.address === term.parent) || null
      : null;
  const toProgram = term?.labels?.["herdr.right-click"] === "program";
  const paneObj = allPanes.find((p) => p?.pane === tg.pane) || null;
  const inTab = Boolean(paneObj);
  const isZoomed = Boolean(paneObj?.zoomed);
  const currentName = paneObj?.name || term?.name || "";

  const out = [];

  if (inTab) {
    out.push(
      {
        id: "rename",
        label: "Rename",
        action: "prompt-rename",
        command: "pane.rename",
        args: { pane: tg.pane },
        currentName,
        icon: "rename",
        shortcut: resolveModalShortcut(
          keysList,
          "pane.rename",
          { pane: tg.pane },
          platform,
        ),
        dividerBefore: false,
        destructive: false,
        enabled: true,
      },
      {
        id: "split-right",
        label: "Split right",
        action: "run",
        command: "pane.split",
        args: { direction: "right", pane: tg.pane },
        icon: "split-right",
        shortcut: resolveModalShortcut(
          keysList,
          "pane.split",
          { direction: "right", pane: tg.pane },
          platform,
        ),
        dividerBefore: true,
        destructive: false,
        enabled: true,
      },
      {
        id: "split-down",
        label: "Split down",
        action: "run",
        command: "pane.split",
        args: { direction: "down", pane: tg.pane },
        icon: "split-down",
        shortcut: resolveModalShortcut(
          keysList,
          "pane.split",
          { direction: "down", pane: tg.pane },
          platform,
        ),
        dividerBefore: false,
        destructive: false,
        enabled: true,
      },
      {
        id: "zoom",
        label: isZoomed ? "Restore pane" : "Zoom pane",
        action: "run",
        command: "pane.zoom",
        args: { pane: tg.pane },
        icon: isZoomed ? "unzoom" : "zoom",
        shortcut: resolveModalShortcut(
          keysList,
          "pane.zoom",
          { pane: tg.pane },
          platform,
        ),
        dividerBefore: false,
        destructive: false,
        enabled: true,
      },
    );
  }

  if (term) {
    out.push({
      id: "right-click",
      label: toProgram
        ? "Use Herdr right-click menu"
        : "Send right-clicks to pane",
      action: "run",
      command: "terminal.right_click",
      args: { terminal: term.address, to: toProgram ? "menu" : "program" },
      icon: "settings",
      shortcut: resolveModalShortcut(
        keysList,
        "terminal.right_click",
        { terminal: term.address },
        platform,
      ),
      dividerBefore: inTab,
      destructive: false,
      enabled: true,
    });
  }

  if (parent && term) {
    out.push({
      id: "park",
      label: `Send back to ${parent.name || parent.address}`,
      action: "run",
      command: "terminal.park",
      args: { terminal: term.address },
      icon: "layers",
      shortcut: resolveModalShortcut(
        keysList,
        "terminal.park",
        { terminal: term.address },
        platform,
      ),
      dividerBefore: false,
      destructive: false,
      enabled: true,
    });
  }

  if (inTab) {
    out.push({
      id: "close-pane",
      label: "Close pane",
      action: "run",
      command: "pane.close",
      args: { pane: tg.pane },
      icon: "x",
      shortcut: resolveModalShortcut(
        keysList,
        "pane.close",
        { pane: tg.pane },
        platform,
      ),
      dividerBefore: true,
      destructive: true,
      enabled: true,
    });
  }

  return out;
}

export function buildSpaceMenuItems({
  target,
  space,
  gitCheckout,
  keysList,
  panesList,
  platform = "linux",
} = {}) {
  const tg = target && typeof target === "object" ? target : {};
  const spaceId = tg.id ?? space?.id ?? "";
  const spaceName = space?.name ?? "";
  const tabs = Array.isArray(space?.tabs) ? space.tabs : [];
  const tabIds = new Set(tabs.map((c) => c?.id).filter(Boolean));
  const allPanes = Array.isArray(panesList) ? panesList : [];
  const terminalCount = allPanes.filter(
    (p) => p && tabIds.has(p.tab) && p.terminal,
  ).length;

  const out = [
    {
      id: "rename",
      label: "Rename",
      action: "prompt-rename",
      command: "space.rename",
      args: { id: spaceId },
      currentName: spaceName,
      icon: "rename",
      shortcut: resolveModalShortcut(
        keysList,
        "space.rename",
        { id: spaceId },
        platform,
      ),
      dividerBefore: false,
      destructive: false,
      enabled: true,
    },
  ];

  if (gitCheckout === "main" || gitCheckout === "linked") {
    out.push(
      {
        id: "worktree-new",
        label: "New worktree",
        action: "worktree",
        command: "worktree",
        args: { space: spaceId, action: "new" },
        icon: "branch",
        shortcut: "",
        dividerBefore: true,
        destructive: false,
        enabled: true,
      },
      {
        id: "worktree-open",
        label: "Open worktree",
        action: "worktree",
        command: "worktree",
        args: { space: spaceId, action: "open" },
        icon: "branch",
        shortcut: "",
        dividerBefore: false,
        destructive: false,
        enabled: true,
      },
    );
  }

  if (gitCheckout === "linked") {
    out.push({
      id: "worktree-remove",
      label: "Remove worktree",
      action: "worktree",
      command: "worktree",
      args: { space: spaceId, action: "remove" },
      icon: "branch",
      shortcut: "",
      dividerBefore: false,
      destructive: false,
      enabled: true,
    });
  }

  out.push({
    id: "close-space",
    label: "Close space",
    action: "confirm-close",
    command: "space.close",
    args: { id: spaceId, confirmed: true },
    spaceName,
    tabCount: tabs.length,
    terminalCount,
    icon: "x",
    shortcut: resolveModalShortcut(
      keysList,
      "space.close",
      { id: spaceId },
      platform,
    ),
    dividerBefore: true,
    destructive: true,
    enabled: true,
  });

  return out;
}

export function buildNewMenuItems({
  agentsList,
  failed = false,
  activeSpace = null,
  focusedCwd = "",
  keysList,
  platform = "linux",
} = {}) {
  const list = Array.isArray(agentsList) ? agentsList : [];
  const spaceId = activeSpace?.id;
  const installed = list.filter((a) => a && a.installed);
  const uninstalled = failed
    ? []
    : list.filter((a) => a && !a.installed).slice(0, 2);
  const choices = [...installed, ...uninstalled];

  const out = [
    {
      kind: "section",
      id: "sec-agents",
      label: "AGENTS",
      dividerBefore: false,
    },
  ];

  choices.forEach((a, i) => {
    const isInstalled = Boolean(a.installed);
    out.push({
      kind: "item",
      id: `agent-${a.key || i}`,
      label: a.name || a.key || "Agent",
      action: "run",
      command: "tab.new",
      args: { name: a.name, space: spaceId, argv: a.run },
      agentIcon: a.icon || null,
      agentTint: Boolean(a.tint),
      icon: "terminal",
      shortcut: isInstalled ? (i < 9 ? String(i + 1) : "") : "not installed",
      digit: isInstalled && i < 9 ? i + 1 : null,
      enabled: isInstalled,
      dividerBefore: false,
    });
  });

  if (failed || list.length === 0) {
    out.push({
      kind: "status",
      id: "agents-status",
      label: failed
        ? "Could not check installed agents"
        : "Checking installed agents…",
      enabled: false,
      dividerBefore: false,
    });
  }

  out.push(
    {
      kind: "section",
      id: "sec-workspace",
      label: "WORKSPACE",
      dividerBefore: true,
    },
    {
      kind: "item",
      id: "new-terminal",
      label: "New terminal",
      action: "run",
      command: "tab.new",
      args: { space: spaceId },
      icon: "terminal",
      shortcut: resolveModalShortcut(keysList, "tab.new", null, platform),
      enabled: true,
      dividerBefore: false,
    },
    {
      kind: "item",
      id: "new-space",
      label: "New space",
      action: "run",
      command: "space.new",
      args: {},
      icon: "plus",
      shortcut: resolveModalShortcut(keysList, "space.new", null, platform),
      enabled: true,
      dividerBefore: false,
    },
    {
      kind: "item",
      id: "new-worktree",
      label: "New worktree…",
      action: "worktree",
      command: "worktree",
      args: { space: spaceId, folder: focusedCwd || undefined, action: "new" },
      icon: "branch",
      shortcut: "",
      enabled: Boolean(spaceId),
      dividerBefore: false,
    },
    {
      kind: "item",
      id: "open-worktree",
      label: "Open worktree…",
      action: "worktree",
      command: "worktree",
      args: { space: spaceId, folder: focusedCwd || undefined, action: "open" },
      icon: "branch",
      shortcut: "",
      enabled: Boolean(spaceId),
      dividerBefore: false,
    },
  );

  return out;
}

export function spaceAvatar(name) {
  const text = String(name ?? "");
  const emoji = EMOJI_LEAD_RE.exec(text)?.[0];
  if (emoji) return emoji;
  const first = [...text][0];
  return first ? first.toUpperCase() : "?";
}

export function resolveSpaceColorToken(space, sharedColors, allSpaces) {
  if (!space || space.name === "~") return "dim";
  const stored =
    sharedColors && typeof sharedColors === "object"
      ? sharedColors[space.id]
      : null;
  if (typeof stored === "string" && SPACE_COLOR_TOKENS.includes(stored)) {
    return stored;
  }
  const list = Array.isArray(allSpaces) ? allSpaces : [];
  const idx = list.findIndex((s) => s?.id === space.id);
  const slot = idx >= 0 ? idx % SPACE_COLOR_TOKENS.length : 0;
  return SPACE_COLOR_TOKENS[slot];
}

export function buildPickerSections({
  spacesList,
  agentsList,
  terminalsList,
  machinesList,
} = {}) {
  const allSpaces = Array.isArray(spacesList) ? spacesList : [];
  const allAgents = Array.isArray(agentsList) ? agentsList : [];
  const liveTerms = (Array.isArray(terminalsList) ? terminalsList : []).filter(
    (x) => x?.state === "live",
  );
  const remotes = Array.isArray(machinesList) ? machinesList : [];

  const teamOf = (addrs) => {
    let n = 0;
    const seen = new Set();
    const walk = (addr) => {
      for (const t of liveTerms) {
        if (t.parent === addr && !seen.has(t.address)) {
          seen.add(t.address);
          n += 1;
          walk(t.address);
        }
      }
    };
    for (const addr of addrs) {
      if (addr) walk(addr);
    }
    return n;
  };

  const spaceGroups = allSpaces.map((w) => {
    const tabs = Array.isArray(w?.tabs) ? w.tabs : [];
    const items = tabs.map((ctx) => {
      const mine = allAgents.filter((a) => a?.tab === ctx.id);
      const team = teamOf(mine.map((a) => a.address));
      const programNames = mine
        .map((a) => a.program?.name || "agent")
        .filter(Boolean);
      return {
        id: `ctx-${ctx.id}`,
        kind: "ctx",
        label: ctx.name || "Untitled",
        subtitle:
          programNames.join(" · ") + (team > 0 ? `  +${team}` : ""),
        status: ctx.status || "",
        active: Boolean(w.active && ctx.active),
        space: w,
        ctx,
        mine,
        team,
        command: "tab.select",
        args: { id: ctx.id },
        searchText: [w.name, ctx.name, ...programNames]
          .filter(Boolean)
          .join(" ")
          .toLowerCase(),
      };
    });
    return {
      id: `space-${w.id}`,
      kind: "space",
      label: w.name || "Space",
      space: w,
      quiet: !w.status,
      items,
    };
  });

  const busy = spaceGroups.filter((g) => !g.quiet && g.items.length > 0);
  const quiet = spaceGroups.filter((g) => g.quiet && g.items.length > 0);
  busy.sort(
    (a, b) =>
      Number(b.space?.status === "blocked") -
      Number(a.space?.status === "blocked"),
  );

  const actionsSection = {
    id: "sec-actions",
    kind: "actions",
    label: "ACTIONS",
    quiet: false,
    items: [
      {
        id: "act-new-tab",
        kind: "action",
        label: "New tab",
        icon: "plus",
        command: "tab.new",
        args: {},
        searchText: "new tab terminal",
      },
      {
        id: "act-new-space",
        kind: "action",
        label: "New space",
        icon: "plus",
        command: "space.new",
        args: { machine: "" },
        searchText: "new space workspace project",
      },
      {
        id: "act-settings",
        kind: "action",
        label: "Settings",
        icon: "settings",
        command: "app.settings",
        args: {},
        searchText: "settings preferences config",
      },
    ],
  };

  const sections = [...busy, ...quiet, actionsSection];

  if (remotes.length > 0) {
    sections.push({
      id: "sec-remote",
      kind: "remote",
      label: "REMOTE MACHINES",
      quiet: false,
      items: remotes.map((m) => ({
        id: `remote-${m}`,
        kind: "remote",
        label: `New space on ${m}`,
        icon: "server",
        machine: m,
        command: "space.new",
        args: { machine: m },
        searchText: `new space remote machine ${m}`.toLowerCase(),
      })),
    });
  }

  return sections;
}

export function filterPickerItems(query, sections) {
  const list = Array.isArray(sections) ? sections : [];
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) {
    return list.filter((s) => Array.isArray(s?.items) && s.items.length > 0);
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const out = [];
  for (const sec of list) {
    const items = Array.isArray(sec?.items) ? sec.items : [];
    const matched = items.filter((item) => {
      const hay = (
        item?.searchText ??
        [sec.label, item?.label, item?.subtitle, ...(item?.keywords ?? [])]
          .filter(Boolean)
          .join(" ")
      ).toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
    if (matched.length > 0) {
      out.push({ ...sec, items: matched });
    }
  }
  return out;
}

export function flattenPickerRows(
  sections,
  { showEarlier = false, query = "" } = {},
) {
  const list = Array.isArray(sections) ? sections : [];
  const hasQuery = Boolean(String(query ?? "").trim());
  const busySpaces = list.filter((s) => s.kind === "space" && !s.quiet);
  const quietSpaces = list.filter((s) => s.kind === "space" && s.quiet);
  const otherSections = list.filter((s) => s.kind !== "space");

  const rows = [];
  const pushSpace = (sec) => {
    rows.push({
      kind: "head",
      id: `head-${sec.id}`,
      section: sec,
      selectable: false,
    });
    for (const item of sec.items) {
      rows.push({ ...item, selectable: true });
    }
  };

  for (const sec of busySpaces) pushSpace(sec);

  if (quietSpaces.length > 0) {
    if (!hasQuery) {
      rows.push({
        kind: "earlier",
        id: "pk-earlier",
        count: quietSpaces.length,
        expanded: Boolean(showEarlier),
        selectable: true,
      });
    }
    if (showEarlier || hasQuery) {
      for (const sec of quietSpaces) pushSpace(sec);
    }
  }

  for (const sec of otherSections) {
    rows.push({
      kind: "section",
      id: `head-${sec.id}`,
      label: sec.label,
      dividerBefore: rows.length > 0,
      selectable: false,
    });
    for (const item of sec.items) {
      rows.push({ ...item, selectable: true });
    }
  }

  return rows;
}

export function computePopupHeight(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const rowHeight = opts.rowHeight ?? 28;
  const sectionHeight = opts.sectionHeight ?? 22;
  const statusHeight = opts.statusHeight ?? 24;
  const dividerHeight = opts.dividerHeight ?? 7;
  const headerHeight = opts.headerHeight ?? 27;
  const padding = opts.padding ?? 8;
  const minHeight = opts.minHeight ?? 68;
  const maxHeight = opts.maxHeight ?? 480;

  let total = padding + headerHeight;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (i > 0 && it?.dividerBefore) total += dividerHeight;
    if (it?.kind === "section" || it?.kind === "head") {
      total += sectionHeight;
    } else if (it?.kind === "status") {
      total += statusHeight;
    } else {
      total += rowHeight;
    }
  }
  return Math.max(minHeight, Math.min(maxHeight, total));
}

export function stepSelectableIndex(items, currentIndex, delta, isSelectable) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return -1;
  const check =
    typeof isSelectable === "function"
      ? isSelectable
      : (it) => it && it.enabled !== false && it.selectable !== false && it.kind !== "section" && it.kind !== "head" && it.kind !== "status";

  const valid = [];
  for (let i = 0; i < list.length; i++) {
    if (check(list[i])) valid.push(i);
  }
  if (valid.length === 0) return -1;

  const pos = valid.indexOf(currentIndex);
  if (pos === -1) {
    return delta < 0 ? valid[valid.length - 1] : valid[0];
  }
  const nextPos = (pos + delta + valid.length) % valid.length;
  return valid[nextPos];
}
