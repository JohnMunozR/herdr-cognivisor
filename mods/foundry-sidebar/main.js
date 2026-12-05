// Foundry Sidebar — unified Warp Drive-inspired sidebar replacing Herdr's
// built-in workspace-chrome, spaces, and agents mods across 4 layout slots
// (role: "header" | "spaces" | "agents" | "footer") plus the sortMenu popup.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  agents,
  terminals,
  focused,
  run,
  openOverlay,
  closeOverlay,
  exec,
  hc,
  theme,
  settings,
  shared,
  setShared,
  setAgentOrder,
  watchFolder,
  window,
  layout,
  props,
  updates,
  checking,
} from "herdr";
import {
  resolveEditorialPalette,
  resolveEditorialFonts,
} from "./editorial-ui.js";
import {
  SIDE_MIN,
  AGENT_RANK,
  AGENT_SORTS,
  asPlainObject,
  isNarrowSidebar,
  computeSidebarToggleWidth,
  withAlpha,
  buildGitTopLevelArgs,
  buildGitCommonDirArgs,
  buildGitSymbolicRefArgs,
  buildGitRevListCountArgs,
  deriveRepoName,
  parseGitAheadBehind,
  parseGitBranchName,
  spacePlaceKey,
  spaceAvatar,
  statusGlyph,
  resolveStatusColor,
  assignSpaceColors,
  resolveSpaceBadgeToken,
  orderSpacesWithWorktrees,
  formatGitTail,
  collectRemoteMachineNames,
  buildSpacesVirtualItems,
  resolveSubAgentStatus,
  formatDuration,
  extractRemoteMachine,
  resolveSortOption,
  trackAgentChanges,
  sortAndGroupAgents,
  buildAgentsVirtualItems,
} from "./sidebar-logic.js";

const ICON_DIR = "mods/foundry-sidebar/icons";
const FALLBACK_GIT_MS = 60000;
const GIT_CONCURRENCY = 6;
const RAIL_CELL = 32;

function iconPath(name) {
  return `${ICON_DIR}/${name}.svg`;
}

async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

function readSharedObject(key) {
  try {
    return asPlainObject(shared(key));
  } catch {
    return {};
  }
}

function toggleSidebarWidth() {
  const currentLayout = layout();
  const saved = shared("sidebar.width");
  const { nextWidth, nextCollapsed, rememberWidth } = computeSidebarToggleWidth(
    currentLayout,
    saved,
    window()?.platform,
  );
  if (rememberWidth !== null) {
    setShared("sidebar.width", rememberWidth);
  }
  setShared("sidebar.collapsed", nextCollapsed);
  run("layout.resize", { id: "sidebar", px: nextWidth });
}

function renderProgramIcon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).w(size).h(size).flex_none();
}

export default class FoundrySidebar extends View {
  init(initialProps, cx) {
    const hostProps = props() ?? {};
    const p =
      initialProps && typeof initialProps === "object" && Object.keys(initialProps).length > 0
        ? { ...hostProps, ...initialProps }
        : hostProps;
    this.role = p.sortMenu ? "sortMenu" : p.role ?? "header";
    this.isCheckMode = Boolean(checking());

    // Deferred side-effect task handles (cancelled in close())
    this.colorSyncTask = null;
    this.moveSyncTask = null;
    this.scrollSyncTask = null;
    this.agentStateSyncTask = null;
    this.agentOrderSyncTask = null;

    if (this.role === "spaces") {
      this.initSpaces(cx);
    } else if (this.role === "agents") {
      this.initAgents(cx);
    }
  }

  close() {
    for (const key of [
      "colorSyncTask",
      "moveSyncTask",
      "scrollSyncTask",
      "agentStateSyncTask",
      "agentOrderSyncTask",
    ]) {
      try {
        this[key]?.cancel?.();
      } catch {}
      this[key] = null;
    }
    if (this.watching) {
      for (const pending of this.watching.values()) {
        try {
          pending?.cancel?.();
        } catch {}
      }
      this.watching.clear();
    }
    try {
      this.spacesScroll?.release?.();
    } catch {}
    try {
      this.agentsScroll?.release?.();
    } catch {}
    this.spacesScroll = null;
    this.agentsScroll = null;
  }

  // -------------------------------------------------------------------------
  // Spaces state & background Git / Machine sync
  // -------------------------------------------------------------------------

  initSpaces(cx) {
    this.git = {};
    this.checked = {};
    this.unsure = new Set();
    this.pending = new Set();
    this.busy = {};
    this.ready = {};
    this.at = {};
    this.watching = new Map();
    this.shown = new Set((spaces() ?? []).map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.ordering = null;
    this.copiedLogin = null;
    this.revealed = null;
    this.revealedAt = -1;
    this.activeIndex = -1;
    this.machines = [];
    this.spacesScroll = ScrollHandle.new();

    const persisted = readSharedObject("foundry.sidebar");
    this.spacesFolded = Boolean(persisted.spacesFolded);
    this.foldedMachines = new Set(
      Array.isArray(persisted.foldedMachines) ? persisted.foldedMachines : [],
    );
    const rawReconnecting = asPlainObject(persisted.reconnecting);
    this.reconnecting = {};
    for (const [name, entry] of Object.entries(rawReconnecting)) {
      if (entry && typeof entry === "object") {
        this.reconnecting[name] = { ...entry, busy: false };
      }
    }

    if (!this.isCheckMode) {
      this.refreshMachines(cx);
      cx.timer.every(15000, (c) => this.refreshMachines(c));
      cx.timer.every(1000, (c) => this.checkNewSpaces(c));
    }
  }

  persistSidebarState() {
    const prev = readSharedObject("foundry.sidebar");
    const serializedReconnecting = {};
    for (const [name, entry] of Object.entries(this.reconnecting ?? {})) {
      if (entry && typeof entry === "object") {
        serializedReconnecting[name] = {
          machine: entry.machine,
          removed: Boolean(entry.removed),
          error: entry.error ?? null,
        };
      }
    }
    setShared("foundry.sidebar", {
      ...prev,
      spacesFolded: Boolean(this.spacesFolded),
      foldedMachines: [...(this.foldedMachines ?? [])],
      reconnecting: serializedReconnecting,
    });
  }

  scheduleColorSync(colors, cx) {
    try {
      this.colorSyncTask?.cancel?.();
    } catch {}
    this.colorSyncTask = cx.timer.after(0, () => {
      this.colorSyncTask = null;
      setShared("space.colors", colors);
    });
  }

  scheduleMoveSync(moves, key, cx) {
    const movedMachines = [...new Set(moves.map((m) => m.machine ?? null))];
    this.ordering = { key, at: Date.now(), machines: movedMachines };
    try {
      this.moveSyncTask?.cancel?.();
    } catch {}
    this.moveSyncTask = cx.timer.after(0, () => {
      this.moveSyncTask = null;
      for (const mv of moves) {
        run("space.move", { id: mv.id, index: mv.index });
      }
    });
  }

  scheduleScrollReveal(index, cx) {
    try {
      this.scrollSyncTask?.cancel?.();
    } catch {}
    this.scrollSyncTask = cx.timer.after(0, () => {
      this.scrollSyncTask = null;
      if (index >= 0) {
        this.spacesScroll?.scroll_to_item(index);
      }
    });
  }

  orderingDue(now) {
    return (
      Boolean(this.ordering) &&
      now - this.ordering.at >= 1000 &&
      this.ordering.machines.every((name) =>
        (machines() ?? []).some((m) => m.name === name && m.layout === "ready"),
      )
    );
  }

  checkNewSpaces(cx) {
    const now = Date.now();
    const sp = spaces() ?? [];
    for (const s of sp) {
      if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    }
    const due = this.collectDueGitKeys(now, sp, panes() ?? []);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) {
      cx.notify();
    }
  }

  collectDueGitKeys(now, sp, ps) {
    const at = {};
    for (const s of sp) at[s.id] = spacePlaceKey(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));

    for (const k of Object.keys(this.git)) {
      if (!keys.has(k)) {
        delete this.git[k];
        delete this.checked[k];
        this.unsure.delete(k);
      }
    }

    const activeRepos = new Set(
      Object.values(this.git)
        .filter(Boolean)
        .map((g) => g.repo),
    );
    for (const [repo, pending] of this.watching) {
      if (!activeRepos.has(JSON.stringify([null, repo]))) {
        this.watching.delete(repo);
        try {
          pending.cancel();
        } catch {}
      }
    }

    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) {
      if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    }
    this.at = at;

    const spaceOf = {};
    for (const s of sp) {
      for (const tab of s.tabs ?? []) spaceOf[tab.id] = s;
    }

    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) {
        for (const k of this.sameRepoKeys(at[spaceOf[p.tab].id], keys)) due.add(k);
      }
    }
    this.busy = busy;

    for (const m of machines() ?? []) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) {
        for (const k of keys) {
          if (JSON.parse(k)[0] === m.name) due.add(k);
        }
      }
      this.ready[m.name] = ready;
    }

    if (window()?.active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        const machineName = JSON.parse(k)[0];
        if (asks && !this.foldedMachines.has(machineName) && now - (this.checked[k] ?? 0) > FALLBACK_GIT_MS) {
          due.add(k);
        }
      }
    }

    return due;
  }

  sameRepoKeys(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async (c) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          const parsed = JSON.parse(r.stdout);
          this.machines = (parsed.machines ?? []).filter((m) => !m.temporary);
        }
      } catch {}
      c.notify();
    });
  }

  reconnectMachine(machine, cx) {
    const name = machine?.name;
    if (!name || this.reconnecting[name]?.busy) return;
    const state = (this.reconnecting[name] ??= { machine, removed: false, error: null });
    state.busy = true;
    state.error = null;
    this.persistSidebarState();
    cx.notify();

    cx.spawn(async (c) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try {
              error = JSON.parse(r.stdout || r.stderr).error?.message;
            } catch {}
            throw new Error(error || r.stderr || r.stdout || "Could not connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.persistSidebarState();
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.foldedMachines.delete(name);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e?.message ?? e);
        state.busy = false;
      }
      this.persistSidebarState();
      this.refreshMachines(c);
      c.notify();
    });
  }

  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (c) => {
      while (this.pending.size) {
        const batch = [...this.pending];
        this.pending.clear();
        let cursor = 0;
        await Promise.all(
          Array.from({ length: Math.min(GIT_CONCURRENCY, batch.length) }, async () => {
            while (cursor < batch.length) {
              await this.inspectGitKey(batch[cursor++], c);
            }
          }),
        );
      }
      this.refreshing = false;
      c.notify();
    });
  }

  async inspectGitKey(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      const [topRes, commonRes] = await both(
        exec("git", buildGitTopLevelArgs(), { cwd, on }),
        exec("git", buildGitCommonDirArgs(), { cwd, on }),
      );
      if (topRes.code !== 0 || commonRes.code !== 0) {
        const stderr = topRes.code !== 0 ? topRes.stderr : commonRes.stderr;
        if (!/not a git repository/i.test(stderr ?? "")) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else {
          this.git[key] = null;
        }
        return;
      }
      const top = topRes.stdout.replace(/\n$/, "");
      const repo = commonRes.stdout.replace(/\n$/, "");
      const [branchRes, countsRes] = await both(
        exec("git", buildGitSymbolicRefArgs(), { cwd, on }),
        exec("git", buildGitRevListCountArgs(), { cwd, on }),
      );
      const { ahead, behind } =
        countsRes.code === 0 ? parseGitAheadBehind(countsRes.stdout) : { ahead: 0, behind: 0 };
      this.git[key] = {
        name: deriveRepoName(repo),
        branch: parseGitBranchName(branchRes.stdout, branchRes.code),
        ahead,
        behind,
        repo: JSON.stringify([on, repo]),
        linked: repo !== `${top}/.git`,
      };
      if (!on) this.watchRepo(repo, cx);
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watchRepo(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    let debounceTimer = null;
    cx.spawn(async (c) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          if (debounceTimer) {
            try { debounceTimer.cancel?.(); } catch {}
          }
          if (c?.timer?.after) {
            debounceTimer = c.timer.after(800, (tc) => {
              debounceTimer = null;
              const liveKeys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
              if (liveKeys.length) this.refreshGit(liveKeys, tc);
            });
          } else {
            this.refreshGit(keys, c);
          }
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (debounceTimer) {
        try { debounceTimer.cancel?.(); } catch {}
      }
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  // -------------------------------------------------------------------------
  // Agents state & deferred sync
  // -------------------------------------------------------------------------

  initAgents(cx) {
    this.agentsScroll = ScrollHandle.new();
    this.hoveredAgent = null;
    this.foldedAgents = new Set();
    this.lastAgentOrderKey = null;

    const persisted = readSharedObject("foundry.agentsState");
    this.changed = asPlainObject(persisted.changed);
    this.foldedGroups = new Set(
      Array.isArray(persisted.foldedGroups) ? persisted.foldedGroups : [],
    );

    if (!this.isCheckMode) {
      cx.timer.every(30000, (c) => c.notify());
    }
  }

  activeAgentSort() {
    const persisted = readSharedObject("foundry.agentsState");
    const sortId = shared("agents.sort") ?? persisted.sort;
    return resolveSortOption(sortId);
  }

  persistAgentsState(overrides = {}) {
    const prev = readSharedObject("foundry.agentsState");
    setShared("foundry.agentsState", {
      ...prev,
      sort: overrides.sort ?? prev.sort ?? this.activeAgentSort().id,
      changed: overrides.changed ?? this.changed ?? prev.changed ?? {},
      foldedGroups: overrides.foldedGroups ?? [...(this.foldedGroups ?? [])],
    });
  }

  scheduleAgentStateSync(cx) {
    try {
      this.agentStateSyncTask?.cancel?.();
    } catch {}
    this.agentStateSyncTask = cx.timer.after(0, () => {
      this.agentStateSyncTask = null;
      this.persistAgentsState({ changed: this.changed });
    });
  }

  scheduleAgentOrderSync(addresses, cx) {
    const key = JSON.stringify(addresses);
    if (key === this.lastAgentOrderKey) return;
    this.lastAgentOrderKey = key;
    try {
      this.agentOrderSyncTask?.cancel?.();
    } catch {}
    this.agentOrderSyncTask = cx.timer.after(0, () => {
      this.agentOrderSyncTask = null;
      setAgentOrder(addresses);
    });
  }

  // -------------------------------------------------------------------------
  // Role 1: Header (#brand, 56px, window_drag: true)
  // -------------------------------------------------------------------------

  headerIconButton(id, iconName, tooltipText, action, t) {
    return div()
      .id(id)
      .size(22)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tooltipText)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(svg(iconPath(iconName)).size(13.5));
  }

  renderHeader(t, collapsed) {
    if (collapsed) {
      return h_flex()
        .size_full()
        .bg(t.chrome)
        .border_b(1)
        .border_color(t.border)
        .items_center()
        .justify_center()
        .child(
          div()
            .id("sidebar-expand")
            .size(26)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(5)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Expand Sidebar")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(toggleSidebarWidth)
            .child(svg(iconPath("sidebar")).size(14)),
        );
    }

    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());
    const anyWorking = (agents() ?? []).some((a) => a?.status === "working");

    const navItem = (id, iconName, label, action) =>
      h_flex()
        .id(id)
        .h(30)
        .px(10)
        .mx(6)
        .gap(9)
        .items_center()
        .rounded(8)
        .text_size(12.5)
        .text_color(p.inkSecondary)
        .cursor_pointer()
        .hover((s) => s.bg(p.hover).text_color(p.inkPrimary))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(action)
        .child(svg(iconPath(iconName)).size(13.5).flex_none().text_color(p.inkSecondary))
        .child(div().min_w(0).truncate().child(label));

    return v_flex()
      .size_full()
      .bg(p.surface)
      .border_b(1)
      .border_color(p.borderHairline)
      .font_family(fonts.sans)
      .pb(6)
      .child(
        h_flex()
          .h(44)
          .px(12)
          .gap(6)
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .items_center()
              .gap(8)
              .min_w(0)
              .child(
                div()
                  .min_w(0)
                  .truncate()
                  .font_family(fonts.serif)
                  .text_size(18)
                  .text_color(p.inkPrimary)
                  .child("Foundry"),
              ),
          )
          .child(
            h_flex()
              .gap(2)
              .items_center()
              .child(
                this.headerIconButton(
                  "hdr-quick-search",
                  "search",
                  "Quick Search",
                  () => run("mod.open", { name: "files-search" }),
                  t,
                ),
              )
              .child(
                this.headerIconButton(
                  "hdr-collapse-rail",
                  "sidebar",
                  "Collapse Sidebar",
                  toggleSidebarWidth,
                  t,
                ),
              ),
          ),
      )
      .child(
        v_flex()
          .gap(2)
          .pt(2)
          .child(navItem("nav-new-session", "plus", "New session", () => run("space.new")))
          .child(navItem("nav-quick-search", "search", "Search files", () => run("mod.open", { name: "files-search" })))
          .child(
            navItem("nav-command-picker", "command", "Commands", () =>
              openOverlay({
                mod: "foundry-modals",
                kind: "popup",
                frame: "none",
                width: 580,
                height: 420,
                props: { role: "picker" },
              }),
            ),
          ),
      );
  }

  // -------------------------------------------------------------------------
  // Role 2: Spaces (#spaces, weight: 1, min: 90)
  // -------------------------------------------------------------------------

  renderGitTail(g, tree, spaceName, t) {
    const tail = formatGitTail(g, tree, spaceName);
    return h_flex()
      .flex_auto()
      .min_w(tail.label ? SIDE_MIN : 0)
      .gap(4)
      .justify_end()
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .when(Boolean(tail.label), (el) =>
        el.child(div().min_w(0).truncate().child(tail.label)),
      )
      .when(tail.ahead > 0, (el) =>
        el.child(div().flex_none().text_color(t.ansi2).child(`↑${tail.ahead}`)),
      )
      .when(tail.behind > 0, (el) =>
        el.child(div().flex_none().text_color(t.ansi1).child(`↓${tail.behind}`)),
      );
  }

  renderSpaceRow({ w, i, g, tree }, t, colorsMap, allSpaces) {
    const on = Boolean(w.active);
    const fromIndex =
      this.pressed === null ? -1 : allSpaces.findIndex((s) => s.id === this.pressed);
    const token = resolveSpaceBadgeToken(w.id, colorsMap);
    const badgeColor = t[token] ?? t.accent;
    const badgeBg = withAlpha(badgeColor, "26");

    return h_flex()
      .w_full()
      .h(26)
      .px(6)
      .items_center()
      .child(
        v_flex()
          .relative()
          .w_full()
          .id(`space-${w.id}`)
          .h(26)
          .px(8)
          .justify_center()
          .rounded(5)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.selected))
          .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
          .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) =>
            el.child(
              div()
                .absolute()
                .left(0)
                .right(0)
                .h(2)
                .bg(t.accent)
                .when(fromIndex < i, (line) => line.bottom(0))
                .when(fromIndex > i, (line) => line.top(0)),
            ),
          )
          .on_mouse_down("left", () => {
            this.pressed = w.id;
            this.over = w.id;
          })
          .on_mouse_move((_e, cx) => {
            const source = (spaces() ?? []).find((s) => s.id === this.pressed);
            const over =
              source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
            if (this.pressed !== null && this.over !== over) {
              this.over = over;
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            const from = this.pressed;
            const over = this.over;
            this.pressed = null;
            this.over = null;
            if (from !== null && over === w.id && from !== w.id) {
              const idx = (spaces() ?? []).findIndex((s) => s.id === w.id);
              if (idx !== -1) run("space.move", { id: from, index: idx + 1 });
            } else if (from === w.id) {
              run("space.select", { id: w.id });
            }
            cx.notify();
          })
          .on_mouse_down("right", () => {
            openOverlay({
              mod: "foundry-modals",
              kind: "popup",
              frame: "none",
              width: 226,
              height: 244,
              props: { role: "space-menu", tab: "space", target: { id: w.id } },
            });
          })
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .when(Boolean(tree), (el) =>
                el
                  .pl(12)
                  .child(
                    div()
                      .flex_none()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(tree),
                  )
                  .child(
                    svg(iconPath("branch")).size(12).flex_none().text_color(t.dim),
                  ),
              )
              .when(!tree, (el) =>
                el.child(
                  h_flex()
                    .size(16)
                    .flex_none()
                    .rounded(4)
                    .bg(badgeBg)
                    .items_center()
                    .justify_center()
                    .text_size(10)
                    .font_semibold()
                    .text_color(badgeColor)
                    .child(spaceAvatar(w.name)),
                ),
              )
              .child(
                div()
                  .flex_initial()
                  .min_w(SIDE_MIN)
                  .truncate()
                  .text_size(12.5)
                  .text_color(t.foreground)
                  .child(w.name),
              )
              .child(g ? this.renderGitTail(g, tree, w.name, t) : div().flex_1()),
          ),
      );
  }

  renderCompactSpaceRow({ w, i }, t) {
    return h_flex()
      .w_full()
      .h(28)
      .items_center()
      .justify_center()
      .child(
        h_flex()
          .id(`space-${w.id}`)
          .relative()
          .w(RAIL_CELL)
          .h(24)
          .rounded(5)
          .justify_center()
          .items_center()
          .cursor_pointer()
          .tooltip(w.name)
          .when(w.active, (el) => el.bg(t.selected))
          .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click(() => run("space.select", { id: w.id }))
          .on_mouse_down("right", () => {
            openOverlay({
              mod: "foundry-modals",
              kind: "popup",
              frame: "none",
              width: 226,
              height: 244,
              props: { role: "space-menu", tab: "space", target: { id: w.id } },
            });
          })
          .child(
            div()
              .text_size(12)
              .text_color(w.active ? t.foreground : t.muted)
              .child(String(i + 1)),
          )
          .child(
            div()
              .absolute()
              .right(4)
              .text_size(11)
              .text_color(resolveStatusColor(t, w.status))
              .child(statusGlyph(w.status)),
          ),
      );
  }

  renderMachineHeaderItem(item, t, collapsed) {
    const { machineName: m, machine, repair, connected, rebuilt, login, folded } = item;
    const icon = svg(iconPath(m ? "server" : "monitor")).size(12).flex_none();
    const badge = div()
      .absolute()
      .right(-3)
      .bottom(-2)
      .size(6)
      .rounded(3)
      .border_1()
      .border_color(t.chrome)
      .bg(connected ? t.ansi2 : t.dim);

    const head = h_flex()
      .id(`machine-${m ?? "local"}`)
      .h(26)
      .w_full()
      .px(collapsed ? 0 : 8)
      .gap(6)
      .items_center()
      .rounded(5)
      .text_size(11)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(collapsed, (el) =>
        el
          .w(RAIL_CELL)
          .justify_center()
          .tooltip(
            login
              ? `${m} needs a login: run ${login}. Click to open Machines settings.`
              : m
                ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}`
                : "This computer",
          ),
      )
      .on_click((_e, cx) => {
        if (collapsed && login) {
          run("app.settings", { section: "machines" });
          return;
        }
        if (folded) this.foldedMachines.delete(m);
        else this.foldedMachines.add(m);
        this.persistSidebarState();
        cx.notify();
      })
      .when(machine?.keeps_running_after_logout === false, (el) =>
        el.child(
          div()
            .id(`machine-logout-${m}`)
            .flex_none()
            .text_color(t.blocked)
            .tooltip("Agents stop when you disconnect. Click for the fix.")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              openOverlay({ mod: "machine-add", kind: "dialog", width: 560 });
            })
            .child("⚠"),
        ),
      )
      .when(!collapsed, (el) => el.child(icon))
      .when(collapsed, (el) =>
        el.child(
          div()
            .relative()
            .flex_none()
            .child(icon)
            .when(Boolean(m), (inner) => inner.child(badge)),
        ),
      )
      .when(!collapsed, (el) =>
        el
          .child(div().flex_1().min_w(0).truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, (inner) =>
            inner.child(
              div()
                .flex_none()
                .child((machine?.state ?? "asleep").replace(/_/g, " ")),
            ),
          )
          .when(rebuilt, (inner) =>
            inner.child(
              h_flex()
                .flex_none()
                .gap(3)
                .items_center()
                .child(div().max_w(120).truncate().child(repair?.error || "rebuilt ·"))
                .child(
                  div()
                    .id(`machine-connect-${m}`)
                    .text_color(repair?.error ? t.blocked : t.muted)
                    .hover((s) => s.text_color(t.foreground))
                    .tooltip(
                      repair?.error ||
                        "This machine was rebuilt or replaced. Click to reconnect.",
                    )
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.reconnectMachine(machine, cx);
                    })
                    .child(repair?.busy ? "Connecting…" : "Connect"),
                ),
            ),
          )
          .when(connected, (inner) =>
            inner.child(
              div()
                .id(`machine-add-${m ?? "local"}`)
                .flex_none()
                .px(4)
                .rounded(4)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(`New space on ${m ?? "this computer"}`)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  run("space.new", { machine: m ?? "" });
                })
                .child("+"),
            ),
          )
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(
            svg(iconPath(folded ? "chevron-right" : "chevron-down")).size(11).flex_none(),
          ),
      );

    return h_flex()
      .w_full()
      .h(collapsed ? 30 : 26)
      .px(collapsed ? 0 : 6)
      .items_center()
      .when(collapsed, (el) => el.justify_center())
      .child(head);
  }

  renderMachineLoginItem(item, t) {
    const { machineName: m, login } = item;
    return v_flex()
      .w_full()
      .h(44)
      .px(12)
      .justify_center()
      .gap(2)
      .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .tooltip(login)
              .text_size(11)
              .text_color(t.muted)
              .child(login),
          )
          .child(
            div()
              .id(`machine-login-copy-${m}`)
              .flex_none()
              .px(5)
              .py(1)
              .rounded(4)
              .text_size(11)
              .text_color(t.foreground)
              .bg(t.raised)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                cx.write_to_clipboard(login);
                this.copiedLogin = login;
                cx.notify();
              })
              .child(this.copiedLogin === login ? "Copied" : "Copy"),
          ),
      );
  }

  renderMachineEmptyItem(item, t, collapsed) {
    const m = item.machineName;
    return h_flex()
      .w_full()
      .h(collapsed ? 28 : 26)
      .px(collapsed ? 0 : 6)
      .items_center()
      .when(collapsed, (el) => el.justify_center())
      .child(
        h_flex()
          .id(`machine-new-${m ?? "local"}`)
          .h(24)
          .when(!collapsed, (el) => el.w_full().px(8))
          .when(collapsed, (el) => el.w(RAIL_CELL).justify_center())
          .gap(6)
          .items_center()
          .rounded(5)
          .text_size(11.5)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new", { machine: m ?? "" }))
          .when(collapsed, (el) =>
            el
              .tooltip(`New space on ${m ?? "this computer"}`)
              .child(
                h_flex()
                  .size(18)
                  .rounded(4)
                  .border_1()
                  .border_color(t.dim)
                  .items_center()
                  .justify_center()
                  .child(svg(iconPath("plus")).size(10)),
              ),
          )
          .when(!collapsed, (el) =>
            el.child(svg(iconPath("plus")).size(11)).child("New space there"),
          ),
      );
  }

  renderMachineLoadingItem(item, t, collapsed) {
    const m = item.machineName;
    return h_flex()
      .id(`machine-loading-${m ?? "local"}`)
      .w_full()
      .h(26)
      .px(collapsed ? 0 : 14)
      .items_center()
      .when(collapsed, (el) => el.justify_center())
      .text_size(11.5)
      .text_color(t.dim)
      .child(collapsed ? "…" : "Loading…");
  }

  renderSpaces(t, collapsed, cx) {
    const sp = spaces() ?? [];
    const ps = panes() ?? [];
    const now = Date.now();

    // Balanced semantic color assignment — deferred out of render()
    const existingColors = readSharedObject("space.colors");
    const { colors: nextColors, changed: colorsChanged } = assignSpaceColors(sp, existingColors);
    if (colorsChanged && !this.isCheckMode) {
      this.scheduleColorSync(nextColors, cx);
    }

    // Track newly created spaces waiting briefly for git info
    for (const w of sp) {
      if (this.shown.has(w.id)) continue;
      const key = spacePlaceKey(w, ps);
      if (key in this.git || now - (this.born[w.id] ??= now) > 1500) {
        this.shown.add(w.id);
      }
    }

    const { ordered, moves } = orderSpacesWithWorktrees(sp, ps, this.git);
    const machineLayouts = machines() ?? [];
    if (moves.length === 0) {
      this.ordering = null;
    } else if (!this.isCheckMode) {
      const targetKey = JSON.stringify([
        sp.map((w) => w.id),
        ordered.map((r) => r.w.id),
        machineLayouts,
      ]);
      if (this.ordering?.key !== targetKey || this.orderingDue(now)) {
        this.scheduleMoveSync(moves, targetKey, cx);
      }
    }

    const visibleRows = ordered.filter((r) => this.shown.has(r.w.id));
    const remoteMachines = collectRemoteMachineNames(
      visibleRows,
      this.machines,
      this.reconnecting,
    );

    const { items, heights, activeIndex } = buildSpacesVirtualItems({
      rows: visibleRows,
      remoteMachines,
      knownMachines: this.machines,
      machineLayouts,
      reconnecting: this.reconnecting,
      foldedMachines: this.foldedMachines,
      spacesFolded: this.spacesFolded,
      collapsed,
      shownSet: this.shown,
      allSpaces: sp,
    });

    this.activeIndex = activeIndex;
    const activeId = sp.find((p) => p.active)?.id ?? null;
    if (activeId !== this.revealed || activeIndex !== this.revealedAt) {
      this.revealed = activeId;
      this.revealedAt = activeIndex;
      if (activeIndex >= 0 && !this.isCheckMode) {
        this.scheduleScrollReveal(activeIndex, cx);
      }
    }

    const spaceRows = items.map((item) => {
      if (item.kind === "space") {
        return this.renderSpaceRow(item.row, t, nextColors, sp);
      }
      if (item.kind === "compact-space") {
        return this.renderCompactSpaceRow(item.row, t);
      }
      if (item.kind === "machine-header") {
        return this.renderMachineHeaderItem(item, t, collapsed);
      }
      if (item.kind === "machine-login") {
        return this.renderMachineLoginItem(item, t);
      }
      if (item.kind === "machine-empty") {
        return this.renderMachineEmptyItem(item, t, collapsed);
      }
      return this.renderMachineLoadingItem(item, t, collapsed);
    });

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .child(
        h_flex()
          .h(28)
          .px(collapsed ? 0 : 10)
          .flex_none()
          .items_center()
          .when(collapsed, (el) => el.justify_center())
          .when(!collapsed, (el) => el.justify_between())
          .when(!collapsed, (el) =>
            el.child(
              h_flex()
                .id("spaces-section-toggle")
                .gap(5)
                .items_center()
                .cursor_pointer()
                .rounded(4)
                .px(2)
                .py(2)
                .hover((s) => s.text_color(t.foreground))
                .on_click((_e, c) => {
                  this.spacesFolded = !this.spacesFolded;
                  this.persistSidebarState();
                  c.notify();
                })
                .child(
                  svg(iconPath(this.spacesFolded ? "chevron-right" : "chevron-down"))
                    .size(11)
                    .flex_none()
                    .text_color(t.muted),
                )
                .child(
                  div()
                    .text_size(10.5)
                    .font_semibold()
                    .text_color(t.muted)
                    .child("SPACES"),
                )
                .when(this.spacesFolded && visibleRows.length > 0, (inner) =>
                  inner.child(
                    div()
                      .px(4)
                      .rounded(3)
                      .bg(t.raised)
                      .text_size(10)
                      .text_color(t.dim)
                      .child(String(visibleRows.length)),
                  ),
                ),
            ),
          )
          .child(
            div()
              .id("space-new")
              .size(20)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(4)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("New Space")
              .on_click(() => run("space.new"))
              .child(svg(iconPath("plus")).size(12)),
          ),
      )
      .when(collapsed || !this.spacesFolded, (el) =>
        el.child(
          v_flex()
            .id("foundry-spaces-body")
            .flex_1()
            .min_h(0)
            .w_full()
            .pb(6)
            .overflow_y_scrollbar()
            .track_scroll(this.spacesScroll)
            .on_size_change(() => {
              if (this.activeIndex >= 0) {
                this.spacesScroll?.scroll_to_item(this.activeIndex);
              }
            })
            .on_mouse_up("left", (_e, c) => {
              if (this.pressed !== null) {
                this.pressed = null;
                this.over = null;
                c.notify();
              }
            })
            .children(spaceRows),
        ),
      );
  }

  // -------------------------------------------------------------------------
  // Role 3: Agents (#agents, weight: 1, min: 90) & sortMenu popup
  // -------------------------------------------------------------------------

  renderSortMenu(t) {
    const activeSort = this.activeAgentSort().id;
    return v_flex()
      .id("foundry-sort-menu")
      .w_full()
      .min_h(0)
      .p(0)
      .gap(0)
      .rounded(4)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .bg(t.chrome)
      .text_size(12)
      .text_color(t.foreground)
      .child(
        h_flex()
          .h(26)
          .px(10)
          .flex_none()
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            div()
              .text_size(10.5)
              .font_semibold()
              .text_color(t.muted)
              .child("SORT AGENTS"),
          ),
      )
      .child(
        v_flex()
          .py(4)
          .children(
            AGENT_SORTS.map((s) => {
              const selected = s.id === activeSort;
              return h_flex()
                .id(`sort-${s.id}`)
                .relative()
                .h(28)
                .px(10)
                .gap(8)
                .items_center()
                .cursor_pointer()
                .text_color(t.foreground)
                .when(selected, (el) =>
                  el
                    .bg(t.selected)
                    .child(
                      div()
                        .absolute()
                        .left(0)
                        .top(0)
                        .bottom(0)
                        .w(2)
                        .bg(t.accent),
                    ),
                )
                .hover((el) => el.bg(t.hover))
                .on_click(() => {
                  const prev = readSharedObject("foundry.agentsState");
                  setShared("foundry.agentsState", { ...prev, sort: s.id });
                  setShared("agents.sort", s.id);
                  const overlayId = props()?.overlay;
                  if (overlayId) closeOverlay(overlayId);
                })
                .child(
                  svg(iconPath(s.icon))
                    .size(13)
                    .flex_none()
                    .text_color(selected ? t.accent : t.muted),
                )
                .child(div().flex_1().min_w(0).truncate().child(s.label))
                .when(selected, (el) =>
                  el.child(
                    svg(iconPath("check")).size(13).flex_none().text_color(t.accent),
                  ),
                );
            }),
          ),
      );
  }

  renderAgentStatus(t, status, compact = false) {
    const color = t[status] ?? t.dim;
    if (status === "working") {
      return svg(iconPath("spinner"))
        .size(12)
        .mx(1)
        .flex_none()
        .text_color(t.working)
        .spin(900);
    }
    if (status === "blocked" && compact) {
      return div()
        .size(14)
        .flex_none()
        .rounded(4)
        .bg(withAlpha(t.blocked, "26"))
        .text_size(10)
        .font_bold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .justify_center()
        .child("!");
    }
    if (status === "blocked") {
      return div()
        .flex_none()
        .px(5)
        .h(17)
        .rounded(4)
        .bg(withAlpha(t.blocked, "26"))
        .text_size(10)
        .font_semibold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .child("Needs you");
    }
    if (status === "idle") {
      return div()
        .size(7)
        .mx(3)
        .flex_none()
        .rounded(4)
        .border(1.5)
        .border_color(t.idle ?? t.dim);
    }
    if (status === "done") {
      return div().size(7).mx(3).flex_none().rounded(4).bg(color);
    }
    return div().size(7).mx(3).flex_none();
  }

  renderSubAgentRow(t, sub, shownAgent, listedMap, compact) {
    const k = sub.t;
    const st = resolveSubAgentStatus(k, listedMap);
    const pic = renderProgramIcon(k.program, 13, t.foreground);
    const on = Boolean(shownAgent && k.address === shownAgent);

    return h_flex()
      .w_full()
      .h(24)
      .px(6)
      .items_center()
      .child(
        h_flex()
          .id(`sub-${k.address}`)
          .w_full()
          .h(24)
          .pl(32)
          .pr(8)
          .rounded(5)
          .gap(0)
          .items_center()
          .text_size(12)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.raised))
          .hover((s) => s.bg(t.hover))
          .on_click(() =>
            listedMap.has(k.address)
              ? run("pane.focus", { terminal: k.address })
              : run("terminal.peek", { terminal: k.address }),
          )
          .children(
            sub.lines.map((l) =>
              div()
                .self_start()
                .mt(-4)
                .w(9)
                .h(16)
                .mr(4)
                .flex_none()
                .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.border))
                .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(5)),
            ),
          )
          .when(Boolean(pic), (el) => el.child(div().mr(6).child(pic)))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_color(on ? t.foreground : t.muted)
              .child(k.name || k.template || k.program?.name || k.address),
          )
          .child(this.renderAgentStatus(t, st, compact)),
      );
  }

  renderAgentGroupHeader(group, t, byPriority) {
    const open = !this.foldedGroups.has(group.id);
    const top = group.members.reduce(
      (best, a) =>
        (AGENT_RANK[a.status] ?? 0) > (AGENT_RANK[best] ?? 0) ? a.status : best,
      null,
    );

    return h_flex()
      .w_full()
      .h(26)
      .px(10)
      .pt(4)
      .gap(6)
      .items_center()
      .text_size(10.5)
      .font_semibold()
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .id(group.id)
      .on_click((_e, cx) => {
        if (open) this.foldedGroups.add(group.id);
        else this.foldedGroups.delete(group.id);
        this.persistAgentsState();
        cx.notify();
      })
      .child(
        div()
          .truncate()
          .text_color(t[group.status] ?? t.dim)
          .child(group.label),
      )
      .when(byPriority || !open, (el) =>
        el.child(div().text_color(t.dim).child(String(group.members.length))),
      )
      .child(div().flex_1())
      .when(!open, (el) =>
        el
          .when(!byPriority && Boolean(top) && top !== "idle", (inner) =>
            inner.child(this.renderAgentStatus(t, top, true)),
          )
          .child(svg(iconPath("chevron-right")).size(11).flex_none().text_color(t.dim)),
      );
  }

  renderAgentRow(item, t, listedMap, labels, details, now) {
    const { agent: a, subs, byPriority } = item;
    const pic = renderProgramIcon(a.program, 15, t.foreground);
    const labelText = labels.get(a.address) ?? "";
    const more = details.get(a.address);
    const machine = extractRemoteMachine(a.address);
    const when = this.changed[a.address]?.at ?? 0;
    const idle = a.status === "idle" && !a.focused;
    const isPinned = Boolean(a.pinned);
    const full = byPriority || isPinned;
    const displayName = full
      ? a.space_name || labelText
      : more ?? (/^\d+$/.test(labelText) ? a.program?.name || labelText : labelText);

    const renderFoldBadge = () => {
      const sts = subs.map((s) => resolveSubAgentStatus(s.t, listedMap));
      const top = sts.reduce(
        (m, st) => ((AGENT_RANK[st] ?? 0) > (AGENT_RANK[m] ?? 0) ? st : m),
        null,
      );
      const open = !this.foldedAgents.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(10.5)
        .text_color(open ? t.dim : t[top] ?? t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (open) this.foldedAgents.add(a.address);
          else this.foldedAgents.delete(a.address);
          cx.notify();
        })
        .child(svg(iconPath(open ? "chevron-down" : "chevron-right")).size(10).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    const pinButton = div()
      .id(`pin-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(isPinned ? "Unpin" : "Pin to the top")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("terminal.pin", { terminal: a.address, pinned: !isPinned });
        this.hoveredAgent = null;
        cx.notify();
      })
      .child(svg(iconPath(isPinned ? "pin-off" : "pin")).size(12));

    const p = resolveEditorialPalette(t);
    const isWorking = a.status === "working";
    return h_flex()
      .w_full()
      .h(32)
      .px(8)
      .items_center()
      .child(
        h_flex()
          .id(`ag-${a.address}`)
          .w_full()
          .h(30)
          .px(9)
          .rounded(9)
          .border_1()
          .border_color(isWorking ? p.accentBorder : a.focused ? p.borderStrong : p.surface)
          .items_center()
          .gap(7)
          .cursor_pointer()
          .bg(a.focused ? p.elevated : isWorking ? p.accentSoft : p.surface)
          .when(!a.focused && !isWorking, (el) => el.hover((s) => s.bg(p.hover)))
          .on_hover((on, cx) => {
            if (on) this.hoveredAgent = a.address;
            else if (this.hoveredAgent === a.address) this.hoveredAgent = null;
            cx.notify();
          })
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .when(Boolean(pic), (el) =>
            el.child(
              div()
                .id(`agent-fold-${a.address}`)
                .when(subs.length > 0, (inner) =>
                  inner.on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (this.foldedAgents.has(a.address)) this.foldedAgents.delete(a.address);
                    else this.foldedAgents.add(a.address);
                    cx.notify();
                  }),
                )
                .child(pic),
            ),
          )
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(4)
              .items_center()
              .child(
                div()
                  .min_w(0)
                  .max_w(full && more ? 115 : 190)
                  .truncate()
                  .text_size(12.5)
                  .text_color(idle ? t.muted : t.foreground)
                  .child(displayName),
              )
              .when(full && Boolean(more), (el) =>
                el.child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(11.5)
                    .text_color(t.dim)
                    .child(`· ${more}`),
                ),
              ),
          )
          .when(Boolean(machine), (el) =>
            el.child(div().flex_none().text_size(10).text_color(t.dim).child(machine)),
          )
          .when(subs.length > 0, (el) => el.child(renderFoldBadge()))
          .when(this.hoveredAgent === a.address, (el) => el.child(pinButton))
          .when(this.hoveredAgent !== a.address && Boolean(when), (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(10.5)
                .text_color(t.dim)
                .child(formatDuration(now - when)),
            ),
          )
          .child(this.renderAgentStatus(t, a.status, byPriority && !isPinned)),
      );
  }

  renderCompactAgentRow(item, t) {
    const { agent: a, index } = item;
    return h_flex()
      .w_full()
      .h(26)
      .px(4)
      .items_center()
      .justify_center()
      .child(
        h_flex()
          .id(`ag-${a.address}`)
          .w_full()
          .h(24)
          .px(3)
          .rounded(5)
          .items_center()
          .gap(3)
          .cursor_pointer()
          .tooltip(a.space_name || a.title || a.address)
          .when(a.focused, (el) => el.bg(t.selected))
          .when(!a.focused, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .whitespace_nowrap()
              .text_right()
              .text_size(11.5)
              .text_color(a.focused ? t.foreground : t.muted)
              .child(String(index + 1)),
          )
          .child(
            h_flex()
              .w(14)
              .flex_none()
              .items_center()
              .justify_center()
              .child(this.renderAgentStatus(t, a.status, true)),
          ),
      );
  }

  renderAgents(t, collapsed, cx) {
    const sort = this.activeAgentSort();
    const rawAgents = agents() ?? [];
    const allTerms = terminals() ?? [];
    const allPanes = panes() ?? [];
    const allSpaces = spaces() ?? [];
    const shownAgent = focused()?.agent ?? null;
    const now = Date.now();

    const { changed: nextChanged, dirty } = trackAgentChanges(rawAgents, this.changed, now);
    if (dirty) {
      this.changed = nextChanged;
      if (!this.isCheckMode) {
        this.scheduleAgentStateSync(cx);
      }
    }

    const { ordered, groups, listedMap, subTrees, labels, details, byPriority, orderAddresses } =
      sortAndGroupAgents({
        agentsList: rawAgents,
        terminalsList: allTerms,
        panesList: allPanes,
        spacesList: allSpaces,
        sortId: sort.id,
        changedMap: this.changed,
        collapsed,
      });

    if (!this.isCheckMode) {
      this.scheduleAgentOrderSync(orderAddresses, cx);
    }

    const combinedFolded = new Set([...this.foldedGroups, ...this.foldedAgents]);
    const { items, heights } = buildAgentsVirtualItems({
      ordered,
      groups,
      subTrees,
      collapsed,
      byPriority,
      foldedSet: combinedFolded,
    });

    const agentRows = items.map((item) => {
      if (item.kind === "group-header") {
        return this.renderAgentGroupHeader(item.group, t, byPriority);
      }
      if (item.kind === "agent-row") {
        return this.renderAgentRow(item, t, listedMap, labels, details, now);
      }
      if (item.kind === "sub-agent-row") {
        return this.renderSubAgentRow(t, item.sub, shownAgent, listedMap, item.compact);
      }
      return this.renderCompactAgentRow(item, t);
    });

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .px(10)
            .flex_none()
            .items_center()
            .justify_between()
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(
                  div()
                    .text_size(11.5)
                    .font_medium()
                    .text_color(t.muted)
                    .child("Agents"),
                )
                .child(
                  div()
                    .px(5)
                    .h(16)
                    .rounded(4)
                    .bg(t.raised)
                    .flex()
                    .items_center()
                    .text_size(10)
                    .text_color(t.dim)
                    .child(String(ordered.length)),
                ),
            )
            .child(
              div()
                .id("ag-sort")
                .size(20)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(`Sort agents: ${sort.label}`)
                .on_click(() =>
                  openOverlay({
                    mod: "foundry-sidebar",
                    kind: "popup",
                    frame: "none",
                    width: 208,
                    height: 104,
                    props: { sortMenu: true },
                  }),
                )
                .child(svg(iconPath(sort.icon)).size(12)),
            ),
        ),
      )
      .when(ordered.length === 0 && !collapsed, (el) =>
        el.child(
          div()
            .px(12)
            .py(6)
            .text_size(11.5)
            .text_color(t.dim)
            .child(
              "No active agents yet. Agents appear here when they report status.",
            ),
        ),
      )
      .child(
        v_flex()
          .id("foundry-agents-body")
          .flex_1()
          .min_h(0)
          .w_full()
          .pb(6)
          .overflow_y_scrollbar()
          .track_scroll(this.agentsScroll)
          .children(agentRows),
      )
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(26)
            .flex_none()
            .items_center()
            .justify_center()
            .child(
              div()
                .id("agents-rail-expand")
                .size(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .text_size(13)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Expand Sidebar")
                .on_click(toggleSidebarWidth)
                .child("»"),
            ),
        ),
      );
  }

  // -------------------------------------------------------------------------
  // Role 4: Footer (#sidebar-footer, 36px)
  // -------------------------------------------------------------------------

  renderFooter(t, collapsed) {
    const hasUpdate = Boolean(updates()?.app?.ready);

    if (collapsed) {
      return h_flex()
        .size_full()
        .h(36)
        .px(2)
        .gap(2)
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border)
        .items_center()
        .justify_center()
        .child(
          div()
            .id("footer-settings")
            .relative()
            .size(18)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Settings")
            .on_click(() => run("app.settings"))
            .child(svg(iconPath("settings")).size(12))
            .when(hasUpdate, (el) =>
              el.child(div().absolute().top(1).right(1).size(5).rounded_full().bg(t.accent)),
            ),
        )
        .child(
          div()
            .id("footer-machine")
            .size(18)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Add Machine")
            .on_click(() => run("mod.open", { name: "machine-add" }))
            .child(svg(iconPath("plus")).size(12)),
        );
    }

    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());

    return h_flex()
      .size_full()
      .h(46)
      .px(10)
      .gap(6)
      .bg(p.surface)
      .border_t(1)
      .border_color(p.borderHairline)
      .items_center()
      .child(
        h_flex()
          .id("footer-settings")
          .h(28)
          .px(8)
          .gap(6)
          .rounded(8)
          .items_center()
          .font_family(fonts.sans)
          .text_size(12)
          .text_color(p.inkSecondary)
          .cursor_pointer()
          .hover((s) => s.bg(p.hover).text_color(p.inkPrimary))
          .on_click(() => run("app.settings"))
          .child(svg(iconPath("settings")).size(13.5).flex_none())
          .child("Settings")
          .when(hasUpdate, (el) =>
            el.child(div().size(6).rounded_full().flex_none().bg(p.accent)),
          ),
      );
  }

  // -------------------------------------------------------------------------
  // Main render router
  // -------------------------------------------------------------------------

  render(cx) {
    const t = theme();
    const layoutCfg = shared("foundry.layoutSettings");
    const uiFont = typeof layoutCfg?.uiFont === "string" ? layoutCfg.uiFont.trim() : "";
    const applyUiFont = (el) => (uiFont ? el.font_family(uiFont) : el);

    if (this.role === "sortMenu" || props()?.sortMenu) {
      return applyUiFont(this.renderSortMenu(t));
    }
    const collapsed = isNarrowSidebar(layout());
    if (this.role === "spaces") {
      return applyUiFont(this.renderSpaces(t, collapsed, cx));
    }
    if (this.role === "agents") {
      return applyUiFont(this.renderAgents(t, collapsed, cx));
    }
    if (this.role === "footer") {
      return applyUiFont(this.renderFooter(t, collapsed));
    }
    return applyUiFont(this.renderHeader(t, collapsed));
  }
}
