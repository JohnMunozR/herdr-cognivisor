import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import {
  spaces, panes, terminals, agents, exec, hc, run, openOverlay, closeOverlay, props, keys,
  theme, window, shared, setShared, layout, layoutOptions, settings, appHome,
} from "herdr";
import * as fs from "fs/promises";
import {
  findNode,
  asPlainObject,
  resolveSpacePanelTarget,
  classifyViewerTab,
  isGenericName,
  isGenericTab,
  findLeadPane,
  extractJiraKey,
  extractPromptLine,
  summarizePrompt,
  cleanBranchSlug,
  buildTabContextMenuItems,
  computeTabContextMenuHeight,
  shouldConfirmTabClose,
  resolveMainStackTarget,
  toggleTabChatMode,
} from "./tab-logic.js";
import { createModLogger, renderErrorFallbackCard } from "./diagnostics.js";
import { resolveEditorialPalette, resolveEditorialFonts } from "./editorial-ui.js";

const READ_GIT = [
  "--no-optional-locks",
  "-c", "core.fsmonitor=false",
  "-c", "diff.autoRefreshIndex=false",
];

const PANEL_DEFS = [
  { id: "files", label: "Files", icon: "mods/foundry-tabs/icons/files.svg" },
  { id: "changes", label: "Review", icon: "mods/foundry-tabs/icons/changes.svg" },
  { id: "pr", label: "PR", icon: "mods/foundry-tabs/icons/pr.svg" },
  { id: "git", label: "Git", icon: "mods/foundry-tabs/icons/git.svg" },
];

const PROBE_COOLDOWN_MS = 8000;
const ACTIVE_STATUSES = new Set(["working", "done", "blocked"]);

function safeReadSharedObject(key) {
  try {
    return asPlainObject(shared(key));
  } catch {
    return {};
  }
}

function safeReadFlows() {
  return safeReadSharedObject("foundry.flows");
}

function openLastTabCloseConfirm(tabId) {
  openOverlay({
    mod: "foundry-modals",
    kind: "dialog",
    frame: "none",
    width: 380,
    height: 158,
    props: {
      role: "confirm",
      title: "Close space?",
      detail: "Closing the last tab will close this space and its running terminals.",
      confirmLabel: "Close",
      destructive: true,
      command: { name: "tab.close", args: { id: tabId, confirmed: true } },
    },
  });
}

export default class FoundryTabs extends View {
  init(initialProps, cx) {
    this.logger = createModLogger("foundry-tabs");
    const hostProps = props() ?? {};
    const p =
      initialProps && typeof initialProps === "object" && Object.keys(initialProps).length > 0
        ? { ...hostProps, ...initialProps }
        : hostProps;
    this.isTabMenu = Boolean(p.tabMenu);
    if (this.isTabMenu) {
      this.menuAt = 0;
      this.menuFocus = cx.focus_handle();
      this.menuFocus.focus();
      return;
    }

    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.probeCache = new Map();
    this.editingTabId = null;
    this.editingStartedAt = 0;
    this.hoveredTabId = null;
    this.knownTabIds = new Set();
    this.focusRenameTask = null;
    this.pendingPanelSyncTask = null;
    this.pendingTabScanTask = null;
    this.pendingMainStackTask = null;
    this.lastMainStackTarget = null;
    this.pendingFontPickerTask = null;
    try {
      const initLo = typeof layoutOptions === "function" ? layoutOptions() : null;
      this.lastLayoutChatFont = typeof initLo?.chat_font === "string" ? initLo.chat_font : null;
    } catch {
      this.lastLayoutChatFont = null;
    }

    this.renameInput = InputState.new({ placeholder: "Tab name" });
    this.renameInput.on("submit", (_e, cx) => this.commitRename(cx));
    this.renameInput.on("blur", (_e, cx) => {
      if (this.editingTabId && Date.now() - this.editingStartedAt > 150) {
        this.cancelRename(cx);
      }
    });

    this.scanUnnamedTabs(cx);
    cx.timer.every(5000, (cx) => this.scanUnnamedTabs(cx));
  }

  close() {
    try { this.logger?.dispose?.(); } catch {}
    try { this.focusRenameTask?.cancel(); } catch {}
    try { this.pendingPanelSyncTask?.cancel(); } catch {}
    try { this.pendingTabScanTask?.cancel(); } catch {}
    try { this.pendingMainStackTask?.cancel(); } catch {}
    try { this.pendingFontPickerTask?.cancel(); } catch {}
    this.focusRenameTask = null;
    this.pendingPanelSyncTask = null;
    this.pendingTabScanTask = null;
    this.pendingMainStackTask = null;
    this.pendingFontPickerTask = null;
    try { this.renameInput?.release(); } catch {}
    try { this.scroll?.release(); } catch {}
  }

  startRename(tab, currentName, cx) {
    this.editingTabId = tab.id;
    this.editingStartedAt = Date.now();
    const initial = String(currentName || "").trim();
    this.renameInput.set_value(initial);
    if (initial) {
      this.renameInput.set_selected_range({ start: 0, end: initial.length });
    }
    this.renameInput.focus();
    cx.notify();
    try { this.focusRenameTask?.cancel(); } catch {}
    this.focusRenameTask = cx.timer.after(20, () => {
      this.focusRenameTask = null;
      if (this.editingTabId === tab.id) {
        this.renameInput?.focus();
      }
    });
  }

  cancelRename(cx) {
    if (!this.editingTabId) return;
    this.editingTabId = null;
    cx.notify();
  }

  commitRename(cx) {
    const id = this.editingTabId;
    if (!id) return;
    const raw = this.renameInput.value().trim();
    this.editingTabId = null;

    const ownerSpace = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === id)) || spaces().find((s) => s.active);
    const flows = safeReadFlows();
    const existing = asPlainObject(flows[id]);

    if (raw) {
      run("tab.rename", { id, name: raw });
      const ticket = extractJiraKey(raw) || existing.ticket || null;
      setShared("foundry.flows", {
        ...flows,
        [id]: {
          ...existing,
          tabId: id,
          workspaceRoot: ownerSpace?.folder || existing.workspaceRoot || "",
          stage: existing.stage || "plan",
          ticket,
          derivedTitle: existing.derivedTitle ?? null,
          manualTitle: true,
          leadTerminal: existing.leadTerminal ?? null,
          reviewedServices: existing.reviewedServices || {},
          createdAt: existing.createdAt || Date.now(),
          updatedAt: Date.now(),
        },
      });
    } else {
      run("tab.rename", { id, name: "" });
      for (const cacheKey of this.probeCache.keys()) {
        if (cacheKey.startsWith(`${id}::`)) {
          this.probeCache.delete(cacheKey);
        }
      }
      setShared("foundry.flows", {
        ...flows,
        [id]: {
          ...existing,
          tabId: id,
          workspaceRoot: ownerSpace?.folder || existing.workspaceRoot || "",
          stage: existing.stage || "plan",
          ticket: existing.ticket ?? null,
          derivedTitle: null,
          autoNamed: false,
          manualTitle: false,
          leadTerminal: existing.leadTerminal ?? null,
          reviewedServices: existing.reviewedServices || {},
          createdAt: existing.createdAt || Date.now(),
          updatedAt: Date.now(),
        },
      });
    }
    cx.notify();
  }

  // Persist per-space panel choices in shared("foundry.spacePanels") without leaving stale transitions.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel || !cx) return;
    const panels = safeReadSharedObject("foundry.spacePanels");
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id;
      this.pending = null;
      this.editingTabId = null;
      this.hoveredTabId = null;
      if (!(first && !(space.id in panels))) {
        const stored = panels[space.id] ?? null;
        const want = resolveSpacePanelTarget(stored, enabled);
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          try { this.pendingPanelSyncTask?.cancel(); } catch {}
          this.pendingPanelSyncTask = cx.timer.after(0, () => {
            this.pendingPanelSyncTask = null;
            if (want) {
              run("layout.select", { stack: "panel-body", child: want });
              run("layout.show", { id: "panel" });
            } else {
              run("layout.hide", { id: "panel" });
            }
          });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (Object.prototype.hasOwnProperty.call(panels, space.id) && panels[space.id] === now) return;
    const spaceId = space.id;
    try { this.pendingPanelSyncTask?.cancel(); } catch {}
    this.pendingPanelSyncTask = cx.timer.after(0, () => {
      this.pendingPanelSyncTask = null;
      const latestPanels = safeReadSharedObject("foundry.spacePanels");
      if (Object.prototype.hasOwnProperty.call(latestPanels, spaceId) && latestPanels[spaceId] === now) return;
      setShared("foundry.spacePanels", { ...latestPanels, [spaceId]: now });
    });
  }

  scanUnnamedTabs(cx) {
    const allSpaces = spaces();
    const allPanes = panes();
    const allTerminals = terminals();
    const flows = safeReadFlows();
    const now = Date.now();

    for (const space of allSpaces) {
      for (const tab of space?.tabs ?? []) {
        if (tab.named || this.editingTabId === tab.id) continue;
        const flow = asPlainObject(flows[tab.id]);
        if (flow.manualTitle === true || flow.autoNamed === true) continue;

        const leadPane = findLeadPane(tab.id, allPanes, allTerminals, flow.leadTerminal);
        if (!leadPane?.terminal) continue;
        if (!isGenericTab(tab, leadPane.program)) continue;

        const terminal = leadPane.terminal;
        const cacheKey = `${tab.id}::${terminal}`;
        const cached = this.probeCache.get(cacheKey);
        if (cached?.done || cached?.inFlight) continue;
        if (cached?.lastAttempt && now - cached.lastAttempt < PROBE_COOLDOWN_MS) continue;

        this.probeCache.set(cacheKey, { lastAttempt: now, inFlight: true, done: false });
        cx.spawn(async (cx) => {
          await this.probeAndRenameTab({ space, tab, leadPane, terminal, cacheKey }, cx);
        });
      }
    }
  }

  async probeAndRenameTab({ space, tab, leadPane, terminal, cacheKey }, cx) {
    let renamed = false;
    try {
      const getRes = await hc(["get", terminal, "--json"]).catch(() => null);
      if (!getRes || getRes.code !== 0 || !getRes.stdout?.trim()) return;

      let info;
      try {
        info = JSON.parse(getRes.stdout);
      } catch {
        return;
      }
      if (!info || info.labels?.foundryRunner === "true") return;

      const infoStatus = typeof info.status === "string" ? info.status : info.status?.state;
      const firstMessage = typeof info.first_message === "string" ? info.first_message.trim() : "";
      const hasInteracted = Boolean(
        firstMessage ||
        (typeof info.turn === "number" && info.turn > 0) ||
        ACTIVE_STATUSES.has(infoStatus) ||
        ACTIVE_STATUSES.has(leadPane?.status) ||
        ACTIVE_STATUSES.has(tab.status),
      );
      if (!hasInteracted) return;

      let promptLine = "";
      if (!firstMessage) {
        const readRes = await hc(["read", "--lines", "40", terminal]).catch(() => null);
        if (readRes && readRes.code === 0 && readRes.stdout) {
          promptLine = extractPromptLine(readRes.stdout);
        }
      }

      const gitCwd = info.foreground?.cwd || leadPane.cwd || space?.folder || "";
      let branch = "";
      if (gitCwd) {
        const gitRes = await exec(
          "git",
          [...READ_GIT, "rev-parse", "--abbrev-ref", "HEAD"],
          { cwd: gitCwd, on: space?.machine || null, timeout: 4000 },
        ).catch(() => null);
        if (gitRes && gitRes.code === 0) {
          const out = (gitRes.stdout || "").trim();
          if (out && out !== "HEAD") branch = out;
        }
      }
      if (!branch && leadPane.branch) {
        branch = leadPane.branch;
      }

      const title = typeof info.title === "string" ? info.title.trim() : "";
      const statusMsg = typeof info.status?.msg === "string" ? info.status.msg.trim() : "";
      const ticket = extractJiraKey(firstMessage, promptLine, title, branch, statusMsg);
      const summary = summarizePrompt(firstMessage || promptLine, ticket);
      const branchSlug = cleanBranchSlug(branch, ticket);

      let derivedName = "";
      if (ticket && summary) derivedName = `${ticket} · ${summary}`;
      else if (ticket && branchSlug) derivedName = `${ticket} · ${branchSlug}`;
      else if (ticket) derivedName = ticket;
      else if (summary) derivedName = summary;
      else if (branchSlug) derivedName = branchSlug;

      if (!derivedName || isGenericName(derivedName, leadPane.program)) return;

      // Re-validate current tab and flow state after async awaits so manual renames always win.
      const freshSpace = spaces().find((s) => s.id === space.id);
      const freshTab = (freshSpace?.tabs ?? []).find((t) => t.id === tab.id);
      const freshFlows = safeReadFlows();
      const existing = asPlainObject(freshFlows[tab.id]);
      if (!freshTab || freshTab.named || this.editingTabId === tab.id) return;
      if (existing.manualTitle === true || existing.autoNamed === true) return;

      if (derivedName !== freshTab.name) {
        run("tab.rename", { id: tab.id, name: derivedName });
      }
      setShared("foundry.flows", {
        ...freshFlows,
        [tab.id]: {
          ...existing,
          tabId: tab.id,
          workspaceRoot: freshSpace?.folder || existing.workspaceRoot || "",
          stage: existing.stage || "plan",
          ticket: ticket || existing.ticket || null,
          derivedTitle: derivedName,
          autoNamed: true,
          manualTitle: Boolean(existing.manualTitle),
          leadTerminal: existing.leadTerminal || terminal,
          reviewedServices: existing.reviewedServices || {},
          createdAt: existing.createdAt || Date.now(),
          updatedAt: Date.now(),
        },
      });
      renamed = true;
      cx.notify();
    } finally {
      this.probeCache.set(cacheKey, {
        lastAttempt: Date.now(),
        inFlight: false,
        done: renamed,
      });
    }
  }

  renderTabContextMenu(cx) {
    const t = theme();
    const p = props() ?? {};
    const list = buildTabContextMenuItems({
      tabId: p.tabId,
      spaceId: p.spaceId,
      panesList: panes(),
      keysList: keys(),
    });
    if (list.length === 0) return div();
    if (this.menuAt >= list.length) this.menuAt = 0;

    const choose = (index) => {
      const entry = list[index];
      if (!entry) return;
      const overlayId = p.overlay;
      if (overlayId) closeOverlay(overlayId);
      if (entry.id === "rename") {
        const allSpaces = spaces() ?? [];
        const ownerSpace =
          allSpaces.find((s) => s.id === p.spaceId) ||
          allSpaces.find((s) => (s.tabs ?? []).some((tab) => tab.id === p.tabId)) ||
          null;
        const targetTab = (ownerSpace?.tabs ?? []).find((tab) => tab.id === p.tabId) || null;
        const tabPanes = panes().filter((pane) => pane.tab === p.tabId);
        const program =
          tabPanes.find((pane) => pane.program?.agent)?.program ?? tabPanes[0]?.program;
        const currentTabName = targetTab
          ? (/^tb\d+$/.test(targetTab.name) ? (program?.name ?? "Terminal") : targetTab.name)
          : "";
        openOverlay({
          mod: "foundry-modals",
          kind: "dialog",
          frame: "none",
          width: 380,
          height: 164,
          props: {
            role: "prompt",
            title: "Rename tab",
            value: currentTabName,
            command: { name: "tab.rename", args: { id: p.tabId } },
          },
        });
        return;
      }
      if (entry.id === "close-tab") {
        const allSpaces = spaces() ?? [];
        const ownerSpace =
          allSpaces.find((s) => s.id === p.spaceId) ||
          allSpaces.find((s) => (s.tabs ?? []).some((tab) => tab.id === p.tabId)) ||
          null;
        if (shouldConfirmTabClose(ownerSpace?.tabs)) {
          openLastTabCloseConfirm(p.tabId);
        } else {
          run("tab.close", { id: p.tabId });
        }
        return;
      }
      if (entry.selectTabFirst && p.tabId) {
        run("tab.select", { id: p.tabId });
      }
      run(entry.command, entry.args);
    };

    return v_flex()
      .id("foundry-tab-menu")
      .when(Boolean(this.menuFocus), (el) => el.track_focus(this.menuFocus))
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
      .on_key_down((e, keyCx) => {
        if (e.key === "down" || e.key === "ArrowDown") {
          this.menuAt = (this.menuAt + 1) % list.length;
        } else if (e.key === "up" || e.key === "ArrowUp") {
          this.menuAt = (this.menuAt - 1 + list.length) % list.length;
        } else if (e.key === "enter" || e.key === "Enter") {
          choose(this.menuAt);
          return;
        } else if (e.key === "escape" || e.key === "Escape") {
          if (p.overlay) closeOverlay(p.overlay);
          return;
        } else {
          return;
        }
        keyCx.notify();
      })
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
              .child("TAB"),
          ),
      )
      .child(
        v_flex()
          .py(4)
          .children(
            list.map((entry, idx) => {
              const selected = idx === this.menuAt;
              const destructive = entry.id === "close-tab" || entry.id === "close-pane";
              return v_flex()
                .when(idx > 0 && entry.dividerBefore, (el) =>
                  el.child(div().my(4).h(1).flex_none().bg(t.border)),
                )
                .child(
                  h_flex()
                    .id(`ctm-${entry.id}`)
                    .relative()
                    .h(28)
                    .px(10)
                    .gap(8)
                    .items_center()
                    .justify_between()
                    .cursor_pointer()
                    .text_color(destructive ? t.blocked : t.foreground)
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
                    .hover((s) => s.bg(t.hover))
                    .on_hover((on, hoverCx) => {
                      if (on && this.menuAt !== idx) {
                        this.menuAt = idx;
                        hoverCx.notify();
                      }
                    })
                    .on_click(() => choose(idx))
                    .child(
                      svg(`mods/foundry-tabs/icons/${entry.icon}.svg`)
                        .size(13)
                        .flex_none()
                        .text_color(destructive ? t.blocked : t.muted),
                    )
                    .child(div().flex_1().min_w(0).truncate().child(entry.label))
                    .when(Boolean(entry.shortcut), (el) =>
                      el.child(
                        h_flex()
                          .flex_none()
                          .h(17)
                          .px(4.5)
                          .rounded(3)
                          .bg(t.raised)
                          .border_1()
                          .border_color(t.border)
                          .items_center()
                          .justify_center()
                          .text_size(9.5)
                          .font_medium()
                          .text_color(t.dim)
                          .child(entry.shortcut),
                      ),
                    ),
                );
            }),
          ),
      );
  }

  render(cx) {
    try {
      if (this.isTabMenu || props()?.tabMenu) {
        return this.renderTabContextMenu(cx);
      }
      return this.renderInner(cx);
    } catch (err) {
      const ser = this.logger?.recordRenderError(err, { selected: this.selected || null }, cx);
      const summary = ser ? `${ser.name}: ${ser.message}` : String(err || "Render error");
      return renderErrorFallbackCard({
        modName: "foundry-tabs",
        errorSummary: summary,
        t: theme(),
        onRetry: (retryCx) => retryCx.notify(),
        onExport: (exportCx) => {
          exportCx.spawn(async () => {
            await this.logger?.exportReport({ trigger: "error-card" });
          });
        },
      });
    }
  }

  renderInner(cx) {
    const t = theme();
    const p = resolveEditorialPalette(t);
    const fonts = resolveEditorialFonts(settings?.());
    const space = spaces().find((p) => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }

    const allPanes = panes();
    const openFileTabs = safeReadSharedObject("foundry.openFileTabs");
    const stop = (_e, cx) => cx.stop_propagation();

    const root = layout();
    const sidebar = findNode(root, "sidebar");
    const sidebarVisible = Boolean(sidebar && !sidebar.hidden);
    const w = window();
    const hasMacTrafficLights = Boolean(
      w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights,
    );
    const leftClusterPl = hasMacTrafficLights
      ? Math.max(76, (root.traffic_lights[0] + 64) / (settings()?.zoom || 1))
      : 6;

    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    const enabled = PANEL_DEFS.map((d) => d.id);
    this.syncPanel(space, panel, body, enabled, cx);

    const activeTabObj = active >= 0 ? shown[active] : null;
    const mainStack = findNode(root, "main-stack");
    const chatViewOverrides = safeReadSharedObject("foundry.chatView");
    let autoSwitchChat = true;
    let layoutChatFont = null;
    try {
      const lo = typeof layoutOptions === "function" ? layoutOptions() : null;
      if (lo && (lo.auto_switch_chat === false || lo.auto_switch_chat === "off")) autoSwitchChat = false;
      if (typeof lo?.chat_font === "string") layoutChatFont = lo.chat_font;
    } catch {}
    if (layoutChatFont === "pick" && this.lastLayoutChatFont !== "pick" && !this.pendingFontPickerTask) {
      this.pendingFontPickerTask = cx.timer.after(0, (spawnCx) => {
        this.pendingFontPickerTask = null;
        openOverlay({
          mod: "foundry-modals",
          kind: "dialog",
          frame: "none",
          width: 480,
          height: 440,
          props: { role: "layout-settings" },
        });
        // Reset chat_font option back to "active" in settings.json so Pick… is immediately clickable again
        spawnCx.spawn(async () => {
          try {
            const settingsPath = `${appHome()}/settings.json`;
            const raw = await fs.readFile(settingsPath, "utf8");
            const data = JSON.parse(raw);
            if (data?.layouts?.foundry?.chat_font === "pick") {
              data.layouts.foundry.chat_font = "active";
              await fs.writeFile(settingsPath, `${JSON.stringify(data, null, 2)}\n`);
            }
          } catch {}
        });
      });
    }
    if (layoutChatFont !== null) {
      this.lastLayoutChatFont = layoutChatFont;
    }
    const chatStack = resolveMainStackTarget({
      activeTab: activeTabObj,
      panes: allPanes,
      agents: agents() ?? [],
      terminals: terminals() ?? [],
      chatViewOverrides,
      openFileEntry: activeTabObj ? openFileTabs[activeTabObj.id] ?? null : null,
      autoSwitchChat,
    });
    if (mainStack && mainStack.active !== chatStack.target && !this.pendingMainStackTask) {
      this.lastMainStackTarget = chatStack.target;
      const desiredChild = chatStack.target;
      this.pendingMainStackTask = cx.timer.after(0, () => {
        this.pendingMainStackTask = null;
        run("layout.select", { stack: "main-stack", child: desiredChild });
      });
    } else if (mainStack && mainStack.active === chatStack.target) {
      this.lastMainStackTarget = chatStack.target;
    }

    let hasNewUnseenTab = false;
    for (const tab of shown) {
      if (tab?.id && !this.knownTabIds.has(tab.id)) {
        this.knownTabIds.add(tab.id);
        hasNewUnseenTab = true;
      }
    }
    if (hasNewUnseenTab && !this.pendingTabScanTask) {
      this.pendingTabScanTask = cx.timer.after(0, (cx) => {
        this.pendingTabScanTask = null;
        this.scanUnnamedTabs(cx);
      });
    }

    const iconButton = (id, child, action, { activeTint = false, tooltip = null } = {}) =>
      div()
        .id(id)
        .size(24)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_color(activeTint ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
        .on_mouse_down("left", stop)
        .on_click(action)
        .child(child);

    const sidebarIconColor = sidebarVisible ? t.foreground : t.muted;
    const sidebarToggleIcon = h_flex()
      .w(14)
      .h(11)
      .rounded(2)
      .border_1()
      .border_color(sidebarIconColor)
      .overflow_hidden()
      .child(
        div()
          .w(4)
          .h_full()
          .border_r(1)
          .border_color(sidebarIconColor)
          .when(sidebarVisible, (el) => el.bg(t.selected)),
      );

    const gridDot = () =>
      div()
        .size(4)
        .rounded(1)
        .border_1()
        .border_color(t.muted);

    const quickPickerIcon = v_flex()
      .gap(2)
      .items_center()
      .justify_center()
      .child(h_flex().gap(2).child(gridDot()).child(gridDot()))
      .child(h_flex().gap(2).child(gridDot()).child(gridDot()));

    const item = (c, i) => {
      const tabPanes = allPanes.filter((p) => p.tab === c.id);
      const program =
        tabPanes.find((p) => p.program?.agent)?.program ??
        tabPanes[0]?.program;
      const openFileEntry = openFileTabs[c.id] || null;
      const { isViewerTab, modIconPath, usesAccentTint } = classifyViewerTab(tabPanes, openFileEntry);
      const displayName = /^tb\d+$/.test(c.name) ? (program?.name ?? "Terminal") : c.name;
      const isEditing = this.editingTabId === c.id;
      const isHovered = this.hoveredTabId === c.id;
      const showClose = (c.active || isViewerTab || isHovered) && !isEditing;
      const modIconColor = usesAccentTint
        ? (c.active ? (t.accent || t.foreground) : t.muted)
        : (openFileEntry?.iconColor || (c.active ? t.foreground : t.muted));

      return h_flex()
        .id(`tab-${c.id}`)
        .relative()
        .h_full()
        .min_w(112)
        .max_w(210)
        .px(10)
        .gap(6)
        .rounded(0)
        .items_center()
        .flex_none()
        .text_size(12.2)
        .when(c.active, (el) => el.font_medium())
        .when(Boolean(openFileEntry?.displayPath), (el) => el.tooltip(openFileEntry.displayPath))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, (el) =>
          el.on_size_change((_size, cx) => {
            this.scroll.scroll_to_item(active);
            cx.notify();
          }),
        )
        .bg(c.active ? p.canvas : p.canvas)
        .text_color(c.active ? p.inkPrimary : p.inkMuted)
        .when(!c.active, (el) => el.hover((s) => s.text_color(p.inkPrimary)))
        .on_hover((hovered, cx) => {
          const next = hovered ? c.id : (this.hoveredTabId === c.id ? null : this.hoveredTabId);
          if (next !== this.hoveredTabId) {
            this.hoveredTabId = next;
            cx.notify();
          }
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (isEditing) return;
          if (e.click_count === 2) {
            this.pressed = null;
            this.startRename(c, displayName, cx);
            return;
          }
          this.pressed = i;
        })
        .on_mouse_up("left", () => {
          if (isEditing || this.editingTabId === c.id) {
            this.pressed = null;
            return;
          }
          const from = this.pressed;
          this.pressed = null;
          if (from !== null && from !== i && shown[from]) {
            run("tab.move", {
              id: shown[from].id,
              index: space.tabs.findIndex((x) => x.id === c.id) + 1,
            });
          } else if (from === i) {
            run("tab.select", { id: c.id });
          }
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          const previewItems = buildTabContextMenuItems({
            tabId: c.id,
            spaceId: space.id,
            panesList: allPanes,
            keysList: [],
          });
          openOverlay({
            mod: "foundry-tabs",
            kind: "popup",
            frame: "none",
            width: 226,
            height: computeTabContextMenuHeight(previewItems),
            props: { tabMenu: true, tabId: c.id, spaceId: space.id },
          });
        })
        .when(c.active, (el) =>
          el.child(
            div()
              .absolute()
              .bottom(0)
              .left(10)
              .right(10)
              .h(2)
              .rounded_full()
              .bg(p.inkPrimary),
          ),
        )
        .when(Boolean(program?.icon), (el) =>
          el.child(
            program.tint
              ? svg(program.icon).size(13.5).flex_none().text_color(c.active ? t.foreground : t.muted)
              : image(program.icon).size(13.5).flex_none(),
          ),
        )
        .when(!program?.icon && Boolean(modIconPath), (el) =>
          el.child(svg(modIconPath).size(13).flex_none().text_color(modIconColor)),
        )
        .when(isEditing, (el) =>
          el.child(
            div()
              .id(`tab-rename-${c.id}`)
              .w(140)
              .h(22)
              .px(6)
              .flex()
              .items_center()
              .rounded(4)
              .bg(t.background)
              .border_1()
              .border_color(t.accent)
              .on_mouse_down("left", stop)
              .on_mouse_up("left", stop)
              .on_key_down((e, cx) => {
                if (e.key === "escape") {
                  cx.stop_propagation();
                  this.cancelRename(cx);
                }
              })
              .child(
                Input.new(this.renameInput)
                  .w_full()
                  .h_full()
                  .text_size(12)
                  .text_color(t.foreground),
              ),
          ),
        )
        .when(!isEditing, (el) =>
          el.child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .child(c.zoomed ? `${displayName} Z` : displayName),
          ),
        )
        .when(c.status === "working", (el) =>
          el.child(svg("mods/foundry-tabs/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
        )
        .when(c.status === "blocked" || c.status === "done", (el) =>
          el.child(div().size(6).rounded(3).flex_none().bg(t[c.status])),
        )
        .when(!isEditing, (el) =>
          el.child(
            showClose
              ? div()
                  .id(`close-${c.id}`)
                  .size(16)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(3)
                  .text_color(c.active ? t.muted : t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.selected).text_color(t.foreground))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (shouldConfirmTabClose(shown)) {
                      openLastTabCloseConfirm(c.id);
                    } else {
                      run("tab.close", { id: c.id });
                    }
                  })
                  .child(svg("mods/foundry-tabs/icons/close.svg").size(11))
              : div().size(16).flex_none(),
          ),
        );
    };

    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex()
        .id(`panel-${id}`)
        .relative()
        .h_full()
        .px(10)
        .gap(5)
        .flex_none()
        .items_center()
        .font_family(fonts.sans)
        .text_size(12)
        .when(on, (el) => el.font_medium())
        .cursor_pointer()
        .text_color(on ? p.inkPrimary : p.inkMuted)
        .hover((s) => s.text_color(p.inkPrimary))
        .on_mouse_down("left", stop)
        .on_click(() => {
          if (on) {
            run("layout.hide", { id: "panel" });
          } else {
            run("layout.select", { stack: "panel-body", child: id });
            run("layout.show", { id: "panel" });
          }
        })
        .when(on, (el) =>
          el.child(
            div()
              .absolute()
              .bottom(0)
              .left(8)
              .right(8)
              .h(2)
              .rounded_full()
              .bg(p.accent),
          ),
        )
        .child(svg(icon).size(12.5).flex_none().text_color(on ? p.accent : p.inkMuted))
        .child(label);
    };

    const newTabTrigger = h_flex()
      .id("tab-new")
      .h_full()
      .px(9)
      .gap(4)
      .flex_none()
      .items_center()
      .justify_center()
      .text_color(t.muted)
      .cursor_pointer()
      .tooltip("New tab")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_click(() =>
        openOverlay({
          mod: "foundry-modals",
          kind: "popup",
          frame: "none",
          width: 256,
          height: 396,
          props: { role: "new-menu", spaceId: space?.id ?? null },
        }),
      )
      .child(svg("mods/foundry-tabs/icons/plus.svg").size(13).flex_none())
      .child(
        svg("mods/foundry-tabs/icons/chevron-down.svg")
          .size(10.5)
          .flex_none()
          .text_color(t.dim),
      );

    let rightCluster = h_flex()
      .h_full()
      .flex_none()
      .items_center()
      .px(8)
      .gap(4)
      .when(chatStack.eligible, (el) => {
        const inChat = (mainStack?.active ?? chatStack.target) === "main-chat";
        return el.child(
          h_flex()
            .id("toggle-agent-chat")
            .h(26)
            .px(10)
            .gap(5)
            .flex_none()
            .items_center()
            .rounded_full()
            .border_1()
            .border_color(inChat ? p.accentBorder : p.borderHairline)
            .font_family(fonts.mono)
            .text_size(11)
            .font_medium()
            .cursor_pointer()
            .tooltip(inChat ? "Switch to raw terminal" : "Switch to Agent Chat view")
            .when(inChat, (b) => b.bg(p.accentSoft).text_color(p.accent))
            .when(!inChat, (b) => b.bg(p.elevated).text_color(p.inkSecondary).hover((s) => s.bg(p.hover).text_color(p.inkPrimary)))
            .on_mouse_down("left", stop)
            .on_click(() => {
              if (!activeTabObj?.id) return;
              const nextOverrides = toggleTabChatMode(
                safeReadSharedObject("foundry.chatView"),
                activeTabObj.id,
                inChat ? "main-chat" : "main-terminal",
              );
              const nextChild = inChat ? "main-terminal" : "main-chat";
              this.lastMainStackTarget = nextChild;
              setShared("foundry.chatView", nextOverrides);
              run("layout.select", { stack: "main-stack", child: nextChild });
            })
            .child(svg(inChat ? "mods/foundry-tabs/icons/chat.svg" : "mods/foundry-tabs/icons/terminal.svg").size(12.5).flex_none())
            .child(inChat ? "Chat" : "Term"),
        );
      })
      .child(
        iconButton(
          "search-everywhere",
          div().text_size(14).child("⌕"),
          () => run("mod.open", { name: "files-search" }),
          { tooltip: "Search everywhere" },
        ),
      )
      .child(div().w(1).h(14).flex_none().bg(t.border));

    for (const def of PANEL_DEFS) {
      if (enabled.includes(def.id)) {
        rightCluster = rightCluster.child(panelButton(def.id, def.label, def.icon));
      }
    }

    rightCluster = rightCluster.when(w?.buttons, (el) =>
      el
        .child(div().w(1).h(14).flex_none().bg(t.border))
        .child(
          iconButton(
            "minimize",
            w.platform === "windows" ? svg("mods/foundry-tabs/icons/win-min.svg").size(15) : "−",
            () => run("window.minimize"),
          ),
        )
        .child(
          iconButton(
            "maximize",
            w.platform === "windows"
              ? svg(`mods/foundry-tabs/${w.maximized ? "icons/win-restore.svg" : "icons/win-max.svg"}`).size(15)
              : "□",
            () => run("window.maximize"),
          ),
        )
        .child(
          iconButton(
            "close-window",
            w.platform === "windows"
              ? svg("mods/foundry-tabs/icons/win-close.svg").size(15)
              : svg("mods/foundry-tabs/icons/close.svg").size(12.5),
            () => run("window.close"),
          ),
        ),
    );

    return h_flex()
      .size_full()
      .w_full()
      .h(44)
      .min_w(0)
      .px(0)
      .gap(0)
      .items_center()
      .font_family(fonts.sans)
      .bg(p.canvas)
      .border_b(1)
      .border_color(p.borderHairline)
      .on_mouse_up("left", () => {
        this.pressed = null;
      })
      .on_scroll_wheel((e) => {
        if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next");
      })
      .child(
        h_flex()
          .h_full()
          .flex_none()
          .items_center()
          .pl(leftClusterPl)
          .pr(6)
          .gap(2)
          .child(
            iconButton(
              "sidebar-toggle",
              sidebarToggleIcon,
              () => run(sidebarVisible ? "layout.hide" : "layout.show", { id: "sidebar" }),
              { activeTint: sidebarVisible, tooltip: sidebarVisible ? "Hide sidebar" : "Show sidebar" },
            ),
          )
          .child(
            iconButton(
              "quick-picker",
              quickPickerIcon,
              () =>
                openOverlay({
                  mod: "foundry-modals",
                  kind: "popup",
                  frame: "none",
                  width: 580,
                  height: 420,
                  props: { role: "picker" },
                }),
              { tooltip: "Quick picker" },
            ),
          ),
      )
      .child(div().w(1).h_full().flex_none().bg(t.border))
      .child(
        h_flex()
          .id("tab-scroll")
          .flex_1()
          .min_w(0)
          .h_full()
          .items_center()
          .gap(0)
          .overflow_x_scrollbar()
          .track_scroll(this.scroll)
          .on_size_change((_size, cx) => {
            if (active >= 0) {
              this.scroll.scroll_to_item(active);
              cx.notify();
            }
          })
          .children(shown.map(item))
          .child(newTabTrigger),
      )
      .child(rightCluster);
  }
}
