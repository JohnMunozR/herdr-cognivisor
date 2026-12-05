import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, agents, theme, shared, run, window, keys, layout } from "herdr";
import { createModLogger } from "./diagnostics.js";

function normPath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function shortFolder(folder) {
  const norm = normPath(folder);
  if (!norm) return "";
  const parts = norm.split("/").filter(Boolean);
  return parts[parts.length - 1] || norm;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class CognivisorStatus extends View {
  init() {
    this.logger = createModLogger("cognivisor-status");
    this.exportingDiagnostics = false;
  }

  close() {
    try { this.logger?.dispose?.(); } catch {}
  }

  exportDiagnostics(cx) {
    if (this.exportingDiagnostics) return;
    this.exportingDiagnostics = true;
    const diag = shared("cognivisor.diagnostics");
    this.logger?.action("status.exportDiagnostics", {
      unreadErrors: Number(diag?.errorCount) || 0,
      lastErrorMod: diag?.lastErrorMod || null,
    }, cx);
    cx.spawn(async (cx) => {
      try {
        await this.logger?.exportReport({ trigger: "status-bar" });
      } finally {
        this.exportingDiagnostics = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  // Format the actual bound key for app.palette; returns null when unbound.
  paletteBinding() {
    const mac = window()?.platform === "macos";
    const mod = {
      cmd: mac ? "⌘" : "Ctrl+",
      ctrl: mac ? "⌃" : "Ctrl+",
      shift: mac ? "⇧" : "Shift+",
      alt: mac ? "⌥" : "Alt+",
      option: mac ? "⌥" : "Alt+",
    };
    const allKeys = keys() ?? [];
    const b = allKeys.find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys?.split("-");
    return parts ? parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("") : null;
  }

  render() {
    const t = theme();
    const spaceList = spaces() ?? [];
    const space = spaceList.find((s) => s.active) ?? null;

    const root = layout();
    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    const filesOpen = Boolean(panel && !panel.hidden && body?.active === "files");

    const cognivisorServices = shared("cognivisor.services");
    const activeFolder = space?.folder ? normPath(space.folder) : null;
    const servicesRoot = cognivisorServices?.workspaceRoot ? normPath(cognivisorServices.workspaceRoot) : null;
    const servicesMatchSpace = !activeFolder || !servicesRoot || servicesRoot === activeFolder;
    const services = servicesMatchSpace && Array.isArray(cognivisorServices?.services) ? cognivisorServices.services : [];
    const dirtyCount = services.filter((s) => (Number(s?.workingCount) || 0) > 0 || s?.dirty === true).length;
    const serviceNoun = services.length === 1 ? "service" : "services";
    const servicesText = dirtyCount > 0
      ? `${services.length} ${serviceNoun} · ${dirtyCount} dirty`
      : `${services.length} ${serviceNoun}`;

    const activeServiceState = shared("cognivisor.activeService");
    const activeServiceMatchesSpace =
      !activeFolder ||
      !activeServiceState?.workspaceRoot ||
      normPath(activeServiceState.workspaceRoot) === activeFolder;
    const activeServiceObj =
      activeServiceMatchesSpace && activeServiceState?.serviceId && activeServiceState.serviceId !== "all"
        ? services.find((s) => s?.id === activeServiceState.serviceId) ?? null
        : null;
    const folderLabel = activeServiceObj?.name || shortFolder(space?.folder);
    const folderTooltip = activeServiceObj?.root || space?.folder || "";

    const agentList = agents() ?? [];
    const blockedCount = agentList.filter((a) => a.status === "blocked").length;
    const workingCount = agentList.filter((a) => a.status === "working").length;
    const agentDotColor = blockedCount > 0 ? t.blocked : workingCount > 0 ? t.working : t.dim;
    const agentNoun = agentList.length === 1 ? "agent" : "agents";

    const diag = shared("cognivisor.diagnostics");
    const diagErrors = Number(diag?.errorCount) || 0;
    const diagTooltip = diagErrors > 0
      ? `${diagErrors} diagnostic ${diagErrors === 1 ? "error" : "errors"} (${diag?.lastErrorMod || "mod"}: ${diag?.lastErrorEvent || "error"}). Click to export JSON report.`
      : "Export Cognivisor diagnostic JSON report";

    const paletteKey = this.paletteBinding();

    const chip = (id, { active = false, textColor = null, hoverTextColor = null, tooltip = null, onClick = null } = {}) => {
      const baseColor = textColor || (active ? t.foreground : t.muted);
      const nextHoverText = hoverTextColor || t.foreground;
      return h_flex()
        .id(id)
        .h(18)
        .px(6)
        .gap(4)
        .flex_none()
        .items_center()
        .rounded(4)
        .bg(active ? t.selected : t.raised)
        .text_size(11)
        .text_color(baseColor)
        .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
        .when(Boolean(onClick), (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(nextHoverText))
            .on_click(onClick),
        );
    };

    const folderIcon = (color) =>
      v_flex()
        .w(10)
        .h(8.5)
        .flex_none()
        .justify_end()
        .child(div().w(4.5).h(2).rounded_tl(1.5).rounded_tr(1.5).bg(color))
        .child(div().w(10).h(6.5).rounded(1.5).border_1().border_color(color));

    const machineName = space?.machine ?? "This computer";
    const machineChip = chip("status-machine", {
      textColor: t.foreground,
      tooltip: space?.machine ? `Remote host: ${space.machine}` : "Local machine",
    })
      .child(div().text_size(11).font_semibold().text_color(t.accent).child("^"))
      .child(div().max_w(140).truncate().child(machineName));

    const servicesChip = chip("status-services", {
      textColor: dirtyCount > 0 ? t.foreground : t.muted,
      tooltip: dirtyCount > 0
        ? `${servicesText} — click to open Review drawer`
        : `${servicesText} — click to open Review drawer`,
      onClick: () => {
        run("layout.select", { stack: "panel-body", child: "changes" });
        run("layout.show", { id: "panel" });
      },
    })
      .child(div().size(6).rounded(3).flex_none().bg(dirtyCount > 0 ? t.working : t.done))
      .child(div().truncate().child(servicesText));

    const filesChip = chip("status-files", {
      active: filesOpen,
      tooltip: filesOpen ? "Hide Files panel" : "Open Files panel",
      onClick: () => {
        if (filesOpen) {
          run("layout.hide", { id: "panel" });
        } else {
          run("layout.select", { stack: "panel-body", child: "files" });
          run("layout.show", { id: "panel" });
        }
      },
    })
      .child(folderIcon(filesOpen ? t.foreground : t.muted))
      .child("Files");

    const folderChip = chip("status-folder", {
      tooltip: folderTooltip,
    })
      .child(
        activeServiceObj
          ? svg("mods/cognivisor-status/icons/layers.svg").size(11).flex_none().text_color(t.muted)
          : folderIcon(t.muted),
      )
      .child(div().max_w(160).truncate().child(folderLabel));

    const branchChip = chip("status-branch", {
      tooltip: space?.branch ? `Branch ${space.branch} — click to open Git history` : null,
      onClick: () => {
        run("layout.select", { stack: "panel-body", child: "git" });
        run("layout.show", { id: "panel" });
      },
    })
      .child(svg("mods/cognivisor-status/icons/branch.svg").size(11.5).flex_none().text_color(t.muted))
      .child(div().max_w(160).truncate().child(space?.branch || ""));

    const agentsChip = chip("status-agents", {
      tooltip: `${agentList.length} ${agentNoun} (${workingCount} working, ${blockedCount} blocked)`,
    })
      .child(div().size(6).rounded(3).flex_none().bg(agentDotColor))
      .child(`${agentList.length} ${agentNoun}`)
      .when(workingCount > 0, (el) => el.child(div().text_color(t.working).child(`· ${workingCount} working`)))
      .when(blockedCount > 0, (el) => el.child(div().text_color(t.blocked).child(`· ${blockedCount} blocked`)));

    const logsChip = chip("status-diagnostics", {
      textColor: diagErrors > 0 ? t.blocked : t.dim,
      hoverTextColor: diagErrors > 0 ? t.blocked : t.foreground,
      tooltip: diagTooltip,
      onClick: (_e, cx) => this.exportDiagnostics(cx),
    }).child(
      this.exportingDiagnostics
        ? "Exporting…"
        : diagErrors > 0
          ? `⚠ ${diagErrors} ${diagErrors === 1 ? "error" : "errors"} · Export`
          : "Logs",
    );

    const paletteChip = chip("palette", {
      textColor: t.muted,
      tooltip: "Open command palette",
      onClick: () => run("app.palette"),
    })
      .child("Palette")
      .when(Boolean(paletteKey), (el) => el.child(div().text_color(t.dim).child(paletteKey)));

    const layoutCfg = shared("cognivisor.layoutSettings");
    const uiFont = typeof layoutCfg?.uiFont === "string" ? layoutCfg.uiFont.trim() : "";

    return h_flex()
      .id("cognivisor-status")
      .size_full()
      .w_full()
      .h(26)
      .px(8)
      .gap(6)
      .items_center()
      .overflow_hidden()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11)
      .when(Boolean(uiFont), (el) => el.font_family(uiFont))
      .text_color(t.muted)
      .child(machineChip)
      .when(services.length > 0, (el) => el.child(servicesChip))
      .child(filesChip)
      .child(
        h_flex()
          .ml_auto()
          .flex_none()
          .items_center()
          .gap(5)
          .when(Boolean(folderLabel), (el) => el.child(folderChip))
          .when(Boolean(space?.branch), (el) => el.child(branchChip))
          .child(agentsChip)
          .child(logsChip)
          .child(paletteChip),
      );
  }
}
