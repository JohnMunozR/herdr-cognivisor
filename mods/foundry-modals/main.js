// Foundry Modals — unified Warp-styled modal, popup, menu, picker, and toast suite
// replacing Herdr's shipped confirm, prompt, toast, menu, new-menu, and picker overlays.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import {
  spaces,
  panes,
  terminals,
  agents,
  knownAgents,
  run,
  exec,
  hc,
  openOverlay,
  closeOverlay,
  props,
  keys,
  theme,
  settings,
  window,
  shared,
  setShared,
  checking,
  appHome,
} from "herdr";
import * as fs from "fs/promises";
import {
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
  LAYOUT_SETTINGS_KEY,
  CHAT_FONT_SIZES,
  normalizeLayoutSettings,
  parseInstalledFontFamilies,
  filterFontFamilies,
  formatChatFontPillLabel,
} from "./modals-logic.js";

const ICON_DIR = "mods/foundry-modals/icons";
const KNOWN_AGENTS_KEY = "foundry-modals.agents";

function iconPath(name) {
  return `${ICON_DIR}/${name}.svg`;
}

function readSharedObject(key) {
  try {
    const val = shared(key);
    return val && typeof val === "object" && !Array.isArray(val) ? val : {};
  } catch {
    return {};
  }
}

import { resolveEditorialFonts } from "./editorial-ui.js";

function renderKbdChip(t, label) {
  const { mono } = resolveEditorialFonts(settings?.());
  return h_flex()
    .h(18)
    .px(6)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded_full()
    .bg(t.raised)
    .border_1()
    .border_color(t.border)
    .font_family(mono)
    .text_size(9.5)
    .font_medium()
    .text_color(t.dim)
    .child(label);
}

function renderEyebrow(t, label) {
  const { mono } = resolveEditorialFonts(settings?.());
  return div()
    .font_family(mono)
    .text_size(10.5)
    .font_medium()
    .text_color(t.muted)
    .child(label);
}

function renderDivider(t, mx = 0, my = 3) {
  return div().mx(mx).my(my).h(1).flex_none().bg(t.border);
}

function renderAccentTopLine(color) {
  return div().w_full().h(1.5).flex_none().bg(color);
}

function renderLeftIndicator(color) {
  return div()
    .absolute()
    .left(0)
    .top(0)
    .bottom(0)
    .w(2)
    .bg(color);
}

function renderFooterHint(t, key, label) {
  return h_flex()
    .gap(4)
    .flex_none()
    .items_center()
    .child(renderKbdChip(t, key))
    .child(div().text_size(10.5).text_color(t.dim).child(label));
}

function renderPrimaryButton(t, { id, label, kbd, destructive = false, onClick }) {
  const fill = destructive ? t.blocked : t.solid;
  const fg = t.solid_foreground;
  return h_flex()
    .id(id)
    .h(28)
    .px(12)
    .gap(6)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded_full()
    .bg(fill)
    .text_color(fg)
    .font_medium()
    .text_size(12)
    .cursor_pointer()
    .hover((s) => s.opacity(0.9))
    .on_click(onClick)
    .child(label)
    .when(Boolean(kbd), (el) =>
      el.child(
        h_flex()
          .h(16)
          .px(4)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(3)
          .border_1()
          .border_color(fg)
          .opacity(0.8)
          .text_size(9.5)
          .text_color(fg)
          .child(kbd),
      ),
    );
}

function renderSecondaryButton(t, { id, label, kbd, onClick }) {
  return h_flex()
    .id(id)
    .h(26)
    .px(10)
    .gap(6)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(4)
    .bg(t.raised)
    .border_1()
    .border_color(t.border)
    .text_color(t.foreground)
    .text_size(12)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click(onClick)
    .child(label)
    .when(Boolean(kbd), (el) => el.child(renderKbdChip(t, kbd)));
}

export default class FoundryModals extends View {
  init(initialProps, cx) {
    this.initialProps =
      initialProps && typeof initialProps === "object" ? initialProps : null;
    this.isCheckMode = Boolean(checking());
    this.handle = cx.focus_handle();

    // Timers and handles cleaned up in close()
    this.focusTimer = null;
    this.toastTimer = null;
    this.deferredInitTimer = null;
    this.confirmScroll = null;
    this.newMenuScroll = null;
    this.pickerScroll = null;

    // Shared role state
    this.closed = false;
    this.initializedRole = null;
    this.menuAt = 0;
    this.gitCheckout = null;
    this.toastCopied = false;

    // Prompt state
    this.promptText = "";
    this.promptInput = null;
    this.promptFocused = true;

    // New-menu state
    this.knownAgentsList = [];
    this.knownAgentsFailed = false;
    this.newMenuAt = -1;

    // Picker state
    this.pickerFilter = "";
    this.pickerInput = null;
    this.pickerFocused = true;
    this.pickerAt = null;
    this.showEarlier = false;
    this.remoteMachines = [];

    // Layout settings state
    this.fontFilter = "";
    this.fontSearchInput = null;
    this.fontScroll = null;
    this.fontTarget = "chat"; // "chat" | "ui"
    this.installedFonts = [];
    this.fontsLoading = false;

    const p = this.currentProps();
    const role = detectModalRole(p);
    this.initForRole(role, p, cx);
  }

  currentProps() {
    return mergeProps(props() ?? {}, this.initialProps);
  }

  dismissOverlay(p) {
    this.closed = true;
    const target = p ?? this.currentProps();
    if (this.toastTimer) {
      try {
        this.toastTimer.cancel?.();
      } catch {}
      this.toastTimer = null;
    }
    if (target?.overlay != null) {
      closeOverlay(target.overlay);
    }
  }

  initForRole(role, p, cx) {
    this.initializedRole = role;

    if (role === "confirm") {
      this.confirmScroll = ScrollHandle.new();
      if (!this.isCheckMode) this.handle.focus();
      return;
    }

    if (role === "prompt") {
      this.ensurePromptInput(p);
      if (!this.isCheckMode) {
        this.promptInput.focus();
        this.focusTimer = cx.timer.after(180, () => {
          this.focusTimer = null;
          try {
            this.promptInput?.focus?.();
          } catch {}
        });
      }
      return;
    }

    if (role === "toast") {
      if (
        !this.isCheckMode &&
        typeof p.timeout === "number" &&
        p.timeout > 0
      ) {
        this.toastTimer = cx.timer.after(p.timeout, () => {
          this.toastTimer = null;
          this.dismissOverlay(this.currentProps());
        });
      }
      return;
    }

    if (role === "terminal-menu") {
      this.menuAt = 0;
      if (!this.isCheckMode) this.handle.focus();
      return;
    }

    if (role === "space-menu") {
      this.menuAt = 0;
      if (!this.isCheckMode) this.handle.focus();
      const targetId = p.target?.id ?? p.spaceId;
      const space = spaces().find((s) => s.id === targetId);
      const folder = space ? resolveSpacePlace(space, panes()) : "";
      if (folder && !this.isCheckMode) {
        cx.spawn(async (spawnCx) => {
          try {
            const top = await exec(
              "git",
              buildLockFreeGitArgs(["rev-parse", "--show-toplevel"]),
              { cwd: folder, on: space.machine },
            );
            const common = await exec(
              "git",
              buildLockFreeGitArgs([
                "rev-parse",
                "--path-format=absolute",
                "--git-common-dir",
              ]),
              { cwd: folder, on: space.machine },
            );
            if (top.code === 0 && common.code === 0) {
              this.gitCheckout = parseGitCheckoutType(top.stdout, common.stdout);
            } else {
              this.gitCheckout = null;
            }
          } catch {
            this.gitCheckout = null;
          }
          spawnCx.notify();
        });
      }
      return;
    }

    if (role === "new-menu") {
      this.newMenuScroll = ScrollHandle.new();
      if (!this.isCheckMode) this.handle.focus();
      const activeSpace = spaces().find((s) => s.active) || null;
      const machine = activeSpace?.machine;
      const cacheKey = machine ?? "";
      const cached = readSharedObject(KNOWN_AGENTS_KEY);
      this.knownAgentsList = Array.isArray(cached[cacheKey])
        ? cached[cacheKey]
        : [];
      if (!this.isCheckMode) {
        cx.spawn(async (spawnCx) => {
          try {
            const found = await knownAgents({ on: machine });
            this.knownAgentsList = Array.isArray(found) ? found : [];
            this.knownAgentsFailed = false;
            setShared(KNOWN_AGENTS_KEY, {
              ...readSharedObject(KNOWN_AGENTS_KEY),
              [cacheKey]: this.knownAgentsList,
            });
          } catch {
            this.knownAgentsFailed = true;
          }
          spawnCx.notify();
        });
      }
      return;
    }

    if (role === "layout-settings") {
      this.fontScroll = ScrollHandle.new();
      if (!this.fontSearchInput) {
        this.fontSearchInput = InputState.new({ placeholder: "Search installed fonts…" });
        this.fontSearchInput.on("change", (_e, changeCx) => {
          this.fontFilter = this.fontSearchInput?.value?.() ?? "";
          changeCx.notify();
        });
      }
      if (!this.isCheckMode) {
        this.fontSearchInput.focus();
        this.loadInstalledFonts(cx);
      }
      return;
    }

    // Default: "picker"
    this.ensurePickerInput();
    this.pickerScroll = ScrollHandle.new();
    if (!this.isCheckMode) {
      this.pickerInput.focus();
      this.focusTimer = cx.timer.after(180, () => {
        this.focusTimer = null;
        try {
          this.pickerInput?.focus?.();
        } catch {}
      });
      cx.spawn(async (spawnCx) => {
        try {
          const res = await hc(["machine", "ls", "--json"]);
          if (res.code === 0) {
            const parsed = JSON.parse(res.stdout);
            this.remoteMachines = (parsed?.machines ?? [])
              .filter((m) => m && m.state === "connected" && !m.temporary)
              .map((m) => m.name)
              .filter(Boolean);
          }
        } catch {}
        spawnCx.notify();
      });
    }
  }

  ensurePromptInput(p) {
    if (this.promptInput) return;
    this.promptText = typeof p?.value === "string" ? p.value : "";
    this.promptInput = InputState.new({
      value: this.promptText,
      placeholder: typeof p?.placeholder === "string" ? p.placeholder : "",
    });
    if (this.promptText.length > 0) {
      this.promptInput.set_selected_range({
        start: 0,
        end: this.promptText.length,
      });
    }
    this.promptInput.on("change", (_e, changeCx) => {
      this.promptText = this.promptInput.value();
      changeCx.notify();
    });
    this.promptInput.on("submit", () => {
      this.submitPrompt(this.currentProps());
    });
    this.promptInput.on("focus", (_e, focusCx) => {
      this.promptFocused = true;
      focusCx.notify();
    });
    this.promptInput.on("blur", (_e, blurCx) => {
      this.promptFocused = false;
      blurCx.notify();
    });
  }

  ensurePickerInput() {
    if (this.pickerInput) return;
    this.pickerInput = InputState.new({
      placeholder: "Go to a tab, space, agent, or action…",
    });
    this.pickerInput.on("change", (_e, changeCx) => {
      this.pickerFilter = this.pickerInput.value();
      const rows = this.buildCurrentPickerRows();
      const firstCtx = rows.findIndex((r) => r.kind === "ctx");
      const firstAny = rows.findIndex((r) => r.selectable);
      this.pickerAt = this.pickerFilter
        ? (firstCtx >= 0 ? firstCtx : firstAny)
        : firstAny;
      changeCx.notify();
    });
    this.pickerInput.on("submit", (_e, submitCx) => {
      const rows = this.buildCurrentPickerRows();
      const sel = rows[this.pickerAt];
      this.choosePickerRow(sel, submitCx);
    });
    this.pickerInput.on("focus", (_e, focusCx) => {
      this.pickerFocused = true;
      focusCx.notify();
    });
    this.pickerInput.on("blur", (_e, blurCx) => {
      this.pickerFocused = false;
      blurCx.notify();
    });
  }

  close() {
    for (const timerKey of ["focusTimer", "toastTimer", "deferredInitTimer"]) {
      try {
        this[timerKey]?.cancel?.();
      } catch {}
      this[timerKey] = null;
    }
    for (const scrollKey of ["confirmScroll", "newMenuScroll", "pickerScroll"]) {
      try {
        this[scrollKey]?.release?.();
      } catch {}
      this[scrollKey] = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Role: confirm
  // ---------------------------------------------------------------------------
  submitConfirm(p) {
    if (this.closed) return;
    this.dismissOverlay(p);
    if (p?.command?.name) {
      run(p.command.name, p.command.args ?? {});
    }
  }

  renderConfirm(t, p) {
    const destructive = isDestructiveConfirm(p);
    const accentColor = destructive ? t.blocked : t.accent;
    const title = p.title ?? "Are you sure?";
    const detail = p.detail ?? "";
    const confirmLabel = p.confirmLabel ?? "Confirm";
    const cancelLabel = p.cancelLabel ?? "Cancel";
    if (!this.confirmScroll) this.confirmScroll = ScrollHandle.new();

    return v_flex()
      .id("cm-confirm")
      .track_focus(this.handle)
      .on_key_down((e, keyCx) => {
        if (e.key === "enter" || e.key === "Enter") {
          this.submitConfirm(this.currentProps());
        } else if (e.key === "escape" || e.key === "Escape") {
          this.dismissOverlay(this.currentProps());
        } else {
          return;
        }
        keyCx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(0)
      .gap(0)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .child(
        h_flex()
          .h(30)
          .px(10)
          .gap(6)
          .flex_none()
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                svg(iconPath(destructive ? "alert" : "info"))
                  .size(13)
                  .flex_none()
                  .text_color(accentColor),
              )
              .child(renderEyebrow(t, "CONFIRM")),
          )
          .child(
            div()
              .id("cm-confirm-esc")
              .cursor_pointer()
              .on_click(() => this.dismissOverlay(p))
              .child(renderKbdChip(t, "Esc")),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .bg(t.background)
          .px(14)
          .py(12)
          .gap(5)
          .child(
            div()
              .flex_none()
              .text_size(13)
              .font_bold()
              .text_color(t.foreground)
              .child(title),
          )
          .when(Boolean(detail), (el) =>
            el.child(
              v_flex()
                .flex_1()
                .min_h(0)
                .overflow_y_scrollbar()
                .track_scroll(this.confirmScroll)
                .text_size(12)
                .text_color(t.muted)
                .child(detail),
            ),
          ),
      )
      .child(
        h_flex()
          .h(38)
          .px(10)
          .gap(6)
          .flex_none()
          .items_center()
          .justify_end()
          .bg(t.chrome)
          .border_t(1)
          .border_color(t.border)
          .child(
            renderSecondaryButton(t, {
              id: "cm-confirm-cancel",
              label: cancelLabel,
              onClick: () => this.dismissOverlay(p),
            }),
          )
          .child(
            renderPrimaryButton(t, {
              id: "cm-confirm-ok",
              label: confirmLabel,
              kbd: "↵",
              destructive,
              onClick: () => this.submitConfirm(p),
            }),
          ),
      );
  }

  // ---------------------------------------------------------------------------
  // Role: prompt
  // ---------------------------------------------------------------------------
  submitPrompt(p) {
    if (this.closed) return;
    const field = typeof p?.field === "string" && p.field ? p.field : "name";
    const val = String(this.promptText ?? "").trim();
    this.dismissOverlay(p);
    if (p?.command?.name) {
      run(p.command.name, { ...(p.command.args ?? {}), [field]: val });
    }
  }

  renderPrompt(t, p) {
    this.ensurePromptInput(p);
    const eyebrow = resolvePromptEyebrow(p);
    const title = (p.title ?? "Enter value").replace(/^./, (c) =>
      c.toUpperCase(),
    );
    const confirmLabel = p.confirmLabel ?? "Save";
    const cancelLabel = p.cancelLabel ?? "Cancel";

    return v_flex()
      .id("cm-prompt")
      .track_focus(this.handle)
      .on_key_down((e, keyCx) => {
        if (e.key === "escape" || e.key === "Escape") {
          this.dismissOverlay(this.currentProps());
          keyCx.stop_propagation();
        }
      })
      .size_full()
      .min_h(0)
      .p(0)
      .gap(0)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .child(renderAccentTopLine(t.accent))
      .child(
        h_flex()
          .h(30)
          .px(10)
          .gap(6)
          .flex_none()
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                svg(iconPath("rename"))
                  .size(13)
                  .flex_none()
                  .text_color(t.accent),
              )
              .child(renderEyebrow(t, eyebrow)),
          )
          .child(
            div()
              .id("cm-prompt-esc")
              .cursor_pointer()
              .on_click(() => this.dismissOverlay(p))
              .child(renderKbdChip(t, "Esc")),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .bg(t.background)
          .px(14)
          .py(10)
          .gap(6)
          .child(
            div()
              .text_size(12.5)
              .font_semibold()
              .text_color(t.foreground)
              .child(title),
          )
          .child(
            Input.new(this.promptInput)
              .h(32)
              .px(8)
              .rounded(4)
              .bg(t.chrome)
              .border_1()
              .border_color(this.promptFocused ? t.accent : t.border)
              .text_size(12.5)
              .text_color(t.foreground),
          )
          .when(Boolean(p.hint), (el) =>
            el.child(div().text_size(11.5).text_color(t.muted).child(p.hint)),
          ),
      )
      .child(
        h_flex()
          .h(38)
          .px(10)
          .gap(6)
          .flex_none()
          .items_center()
          .justify_end()
          .bg(t.chrome)
          .border_t(1)
          .border_color(t.border)
          .child(
            renderSecondaryButton(t, {
              id: "cm-prompt-cancel",
              label: cancelLabel,
              onClick: () => this.dismissOverlay(p),
            }),
          )
          .child(
            renderPrimaryButton(t, {
              id: "cm-prompt-save",
              label: confirmLabel,
              kbd: "↵",
              onClick: () => this.submitPrompt(p),
            }),
          ),
      );
  }

  // ---------------------------------------------------------------------------
  // Role: toast
  // ---------------------------------------------------------------------------
  renderToast(t, p) {
    const accentToken = resolveToastAccentToken(p.level);
    const accentColor = t[accentToken] ?? t.accent;
    const iconName = resolveToastIconName(p.level);
    const login = parseMachineLoginToast(p.body);
    const fitHeight = Boolean(p.fitHeight);

    const textBlock = (value) =>
      fitHeight
        ? div().child(value)
        : div()
            .truncate()
            .child(typeof value === "string" ? value.split("\n", 1)[0] : value);

    const runActionAndDismiss = () => {
      if (p.action?.name) {
        run(p.action.name, p.action.args ?? {});
      }
      this.dismissOverlay(p);
    };

    return h_flex()
      .id("cm-toast")
      .when(fitHeight, (el) => el.w_full().min_h(58).flex_none())
      .when(!fitHeight, (el) => el.size_full())
      .p(0)
      .gap(0)
      .items_stretch()
      .rounded(4)
      .overflow_hidden()
      .bg(t.chrome)
      .border_1()
      .border_color(t.border)
      .text_color(t.foreground)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => runActionAndDismiss())
      .child(div().w(3).flex_none().bg(accentColor))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .px(10)
          .py(8)
          .gap(8)
          .items_center()
          .child(
            p.icon
              ? image(p.icon).w(15).h(15).flex_none()
              : svg(iconPath(iconName))
                  .size(14)
                  .flex_none()
                  .text_color(accentColor),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .overflow_hidden()
              .child(
                textBlock(
                  login ? `${login.machine} needs a login: run` : p.title ?? "",
                )
                  .text_size(12)
                  .font_semibold()
                  .text_color(t.foreground),
              )
              .when(!login && Boolean(p.body), (el) =>
                el.child(
                  textBlock(p.body).text_size(11.5).text_color(t.muted),
                ),
              )
              .when(Boolean(login), (el) =>
                el.child(
                  h_flex()
                    .gap(6)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .truncate()
                        .tooltip(login.command)
                        .text_size(11.5)
                        .text_color(t.muted)
                        .child(login.command),
                    )
                    .child(
                      h_flex()
                        .id("cm-toast-copy")
                        .h(20)
                        .px(6)
                        .flex_none()
                        .items_center()
                        .rounded(4)
                        .bg(t.raised)
                        .border_1()
                        .border_color(t.border)
                        .text_size(10.5)
                        .text_color(t.foreground)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.selected))
                        .on_click((_e, clickCx) => {
                          clickCx.stop_propagation();
                          clickCx.write_to_clipboard(login.command);
                          this.toastCopied = true;
                          clickCx.notify();
                        })
                        .child(this.toastCopied ? "Copied" : "Copy"),
                    ),
                ),
              ),
          )
          .when(Boolean(p.action?.name), (el) =>
            el.child(
              h_flex()
                .id("cm-toast-action")
                .h(22)
                .px(8)
                .flex_none()
                .items_center()
                .rounded(4)
                .bg(t.raised)
                .border_1()
                .border_color(t.border)
                .text_size(11)
                .font_medium()
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.selected))
                .on_click((_e, clickCx) => {
                  clickCx.stop_propagation();
                  runActionAndDismiss();
                })
                .child(p.action.label || "Open"),
            ),
          )
          .child(
            h_flex()
              .id("cm-toast-close")
              .size(20)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(4)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.raised).text_color(t.foreground))
              .on_click((_e, clickCx) => {
                clickCx.stop_propagation();
                this.dismissOverlay(p);
              })
              .child(svg(iconPath("x")).size(12)),
          ),
      );
  }

  // ---------------------------------------------------------------------------
  // Role: terminal-menu & space-menu
  // ---------------------------------------------------------------------------
  executeTerminalMenuItem(entry, p) {
    if (!entry) return;
    this.dismissOverlay(p);
    if (entry.action === "prompt-rename") {
      openOverlay({
        mod: "foundry-modals",
        kind: "dialog",
        frame: "none",
        width: 380,
        height: 164,
        props: {
          role: "prompt",
          title: "Rename pane",
          value: entry.currentName ?? "",
          command: { name: "pane.rename", args: entry.args },
        },
      });
      return;
    }
    run(entry.command, entry.args ?? {});
  }

  executeSpaceMenuItem(entry, p) {
    if (!entry) return;
    this.dismissOverlay(p);
    if (entry.action === "prompt-rename") {
      openOverlay({
        mod: "foundry-modals",
        kind: "dialog",
        frame: "none",
        width: 380,
        height: 164,
        props: {
          role: "prompt",
          title: "Rename space",
          value: entry.currentName ?? "",
          command: { name: "space.rename", args: entry.args },
        },
      });
      return;
    }
    if (entry.action === "worktree") {
      openOverlay({
        mod: "worktree",
        kind: "dialog",
        ...(entry.args?.action === "open"
          ? { width: 560, height: 480 }
          : { width: 440, height: 260 }),
        props: entry.args,
      });
      return;
    }
    if (entry.action === "confirm-close") {
      openOverlay({
        mod: "foundry-modals",
        kind: "dialog",
        frame: "none",
        width: 380,
        height: 158,
        props: {
          role: "confirm",
          title: "Close space?",
          detail: buildCloseSpaceConfirmDetail(
            entry.spaceName,
            entry.tabCount,
            entry.terminalCount,
          ),
          destructive: true,
          confirmLabel: "Close space",
          command: { name: "space.close", args: entry.args },
        },
      });
      return;
    }
    run(entry.command, entry.args ?? {});
  }

  renderContextMenu(t, { id, eyebrow, list, onChoose, p, frameless = true }) {
    const applyChrome = (el) =>
      frameless
        ? el
            .rounded(4)
            .border_1()
            .border_color(t.border)
            .shadow_lg()
            .overflow_hidden()
        : el;

    if (list.length === 0) {
      return applyChrome(
        v_flex()
          .id(id)
          .w_full()
          .p(0)
          .gap(0)
          .bg(t.chrome)
          .text_size(12)
          .text_color(t.dim)
          .child(
            h_flex()
              .h(26)
              .px(10)
              .flex_none()
              .items_center()
              .bg(t.chrome)
              .border_b(1)
              .border_color(t.border)
              .child(renderEyebrow(t, eyebrow)),
          )
          .child(div().px(10).py(8).child("No actions available")),
      );
    }
    if (this.menuAt < 0 || this.menuAt >= list.length) {
      this.menuAt = 0;
    }

    return applyChrome(
      v_flex()
        .id(id)
        .track_focus(this.handle)
        .w_full()
        .min_h(0)
        .p(0)
        .gap(0)
        .bg(t.chrome)
        .text_color(t.foreground)
        .on_key_down((e, keyCx) => {
          if (e.key === "down" || e.key === "ArrowDown") {
            this.menuAt = stepSelectableIndex(list, this.menuAt, 1);
          } else if (e.key === "up" || e.key === "ArrowUp") {
            this.menuAt = stepSelectableIndex(list, this.menuAt, -1);
          } else if (e.key === "enter" || e.key === "Enter") {
            onChoose(list[this.menuAt]);
            keyCx.stop_propagation();
            return;
          } else if (e.key === "escape" || e.key === "Escape") {
            this.dismissOverlay(p);
            keyCx.stop_propagation();
            return;
          } else {
            return;
          }
          keyCx.stop_propagation();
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
            .child(renderEyebrow(t, eyebrow)),
        )
        .child(
          v_flex()
            .py(3)
            .children(
              list.map((entry, idx) => {
                const selected = idx === this.menuAt;
                return v_flex()
                  .when(idx > 0 && entry.dividerBefore, (el) =>
                    el.child(renderDivider(t, 0, 3)),
                  )
                  .child(
                    h_flex()
                      .id(`${id}-${entry.id}`)
                      .relative()
                      .h(28)
                      .px(10)
                      .gap(8)
                      .items_center()
                      .justify_between()
                      .text_size(12)
                      .cursor_pointer()
                      .text_color(entry.destructive ? t.blocked : t.foreground)
                      .when(selected, (el) =>
                        el
                          .bg(t.selected)
                          .child(renderLeftIndicator(t.accent)),
                      )
                      .hover((s) => s.bg(t.hover))
                      .on_hover((on, hoverCx) => {
                        if (on && this.menuAt !== idx) {
                          this.menuAt = idx;
                          hoverCx.notify();
                        }
                      })
                      .on_click(() => onChoose(entry))
                      .child(
                        svg(iconPath(entry.icon))
                          .size(13)
                          .flex_none()
                          .text_color(entry.destructive ? t.blocked : t.muted),
                      )
                      .child(div().flex_1().min_w(0).truncate().child(entry.label))
                      .when(Boolean(entry.shortcut), (el) =>
                        el.child(renderKbdChip(t, entry.shortcut)),
                      ),
                  );
              }),
            ),
        ),
    );
  }

  renderTerminalMenu(t, p) {
    const platform = window()?.platform ?? "linux";
    const list = buildTerminalMenuItems({
      target: p.target,
      panesList: panes(),
      terminalsList: terminals(),
      keysList: keys(),
      platform,
    });
    return this.renderContextMenu(t, {
      id: "cm-terminal-menu",
      eyebrow: "TERMINAL",
      list,
      p,
      frameless: false,
      onChoose: (entry) => this.executeTerminalMenuItem(entry, p),
    });
  }

  renderSpaceMenu(t, p) {
    const platform = window()?.platform ?? "linux";
    const targetId = p.target?.id ?? p.spaceId;
    const space = spaces().find((s) => s.id === targetId) || null;
    const list = buildSpaceMenuItems({
      target: p.target ?? { id: targetId },
      space,
      gitCheckout: this.gitCheckout,
      keysList: keys(),
      panesList: panes(),
      platform,
    });
    return this.renderContextMenu(t, {
      id: "cm-space-menu",
      eyebrow: "SPACE",
      list,
      p,
      frameless: true,
      onChoose: (entry) => this.executeSpaceMenuItem(entry, p),
    });
  }

  // ---------------------------------------------------------------------------
  // Role: new-menu
  // ---------------------------------------------------------------------------
  executeNewMenuItem(entry, p) {
    if (!entry || entry.enabled === false) return;
    this.dismissOverlay(p);
    if (entry.action === "worktree") {
      openOverlay({
        mod: "worktree",
        kind: "dialog",
        ...(entry.args?.action === "open"
          ? { width: 560, height: 480 }
          : { width: 460, height: 280 }),
        props: entry.args,
      });
      return;
    }
    run(entry.command, entry.args ?? {});
  }

  renderNewMenu(t, p) {
    const platform = window()?.platform ?? "linux";
    const activeSpace = spaces().find((s) => s.active) || null;
    const focusedCwd = panes().find((pn) => pn.focused)?.cwd || "";
    const items = buildNewMenuItems({
      agentsList: this.knownAgentsList,
      failed: this.knownAgentsFailed,
      activeSpace,
      focusedCwd,
      keysList: keys(),
      platform,
    });

    if (!this.newMenuScroll) this.newMenuScroll = ScrollHandle.new();
    const isSelectable = (it) => it && it.kind === "item" && it.enabled !== false;
    if (this.newMenuAt < 0 || !isSelectable(items[this.newMenuAt])) {
      this.newMenuAt = items.findIndex(isSelectable);
    }

    const popupHeight = computePopupHeight(items, {
      headerHeight: 27,
      dividerHeight: 7,
      padding: 8,
      minHeight: 160,
      maxHeight: 396,
    });

    return v_flex()
      .id("cm-new-menu")
      .track_focus(this.handle)
      .w_full()
      .h(popupHeight)
      .min_h(0)
      .p(0)
      .gap(0)
      .rounded(4)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .bg(t.chrome)
      .text_color(t.foreground)
      .on_key_down((e, keyCx) => {
        if (e.key === "down" || e.key === "ArrowDown") {
          this.newMenuAt = stepSelectableIndex(
            items,
            this.newMenuAt,
            1,
            isSelectable,
          );
          if (this.newMenuAt >= 0) {
            this.newMenuScroll?.scroll_to_item?.(this.newMenuAt);
          }
          keyCx.stop_propagation();
          keyCx.notify();
          return;
        }
        if (e.key === "up" || e.key === "ArrowUp") {
          this.newMenuAt = stepSelectableIndex(
            items,
            this.newMenuAt,
            -1,
            isSelectable,
          );
          if (this.newMenuAt >= 0) {
            this.newMenuScroll?.scroll_to_item?.(this.newMenuAt);
          }
          keyCx.stop_propagation();
          keyCx.notify();
          return;
        }
        if (e.key === "enter" || e.key === "Enter") {
          this.executeNewMenuItem(items[this.newMenuAt], p);
          keyCx.stop_propagation();
          return;
        }
        if (e.key === "escape" || e.key === "Escape") {
          this.dismissOverlay(p);
          keyCx.stop_propagation();
          return;
        }
        if (
          !e.modifiers?.control &&
          !e.modifiers?.platform &&
          !e.modifiers?.alt &&
          /^[1-9]$/.test(e.key)
        ) {
          const digit = Number(e.key);
          const hit = items.find((it) => it.kind === "item" && it.digit === digit);
          if (hit) {
            this.executeNewMenuItem(hit, p);
            keyCx.stop_propagation();
          }
        }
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
          .child(renderEyebrow(t, "NEW")),
      )
      .child(
        v_flex()
          .id("cm-new-menu-list")
          .flex_1()
          .min_h(0)
          .py(3)
          .overflow_y_scrollbar()
          .track_scroll(this.newMenuScroll)
          .children(
            items.map((entry, idx) => {
              if (entry.kind === "section") {
                return v_flex()
                  .when(idx > 0 && entry.dividerBefore, (el) =>
                    el.child(renderDivider(t, 0, 3)),
                  )
                  .child(
                    div()
                      .px(10)
                      .pt(4)
                      .pb(3)
                      .child(renderEyebrow(t, entry.label)),
                  );
              }
              if (entry.kind === "status") {
                return div()
                  .px(10)
                  .py(5)
                  .text_size(11.5)
                  .text_color(t.dim)
                  .child(entry.label);
              }
              const enabled = entry.enabled !== false;
              const selected = enabled && idx === this.newMenuAt;
              const iconEl = entry.agentIcon
                ? entry.agentTint
                  ? svg(entry.agentIcon)
                      .size(13)
                      .flex_none()
                      .text_color(enabled ? t.foreground : t.dim)
                  : image(entry.agentIcon).w(13).h(13).flex_none()
                : svg(iconPath(entry.icon))
                    .size(13)
                    .flex_none()
                    .text_color(enabled ? t.muted : t.dim);

              return h_flex()
                .id(`cm-nm-${entry.id}`)
                .relative()
                .h(28)
                .px(10)
                .gap(8)
                .flex_none()
                .items_center()
                .justify_between()
                .text_size(12)
                .text_color(enabled ? t.foreground : t.dim)
                .when(enabled, (el) =>
                  el
                    .cursor_pointer()
                    .when(selected, (s) =>
                      s.bg(t.selected).child(renderLeftIndicator(t.accent)),
                    )
                    .hover((s) => s.bg(t.hover))
                    .on_hover((on, hoverCx) => {
                      if (on && this.newMenuAt !== idx) {
                        this.newMenuAt = idx;
                        hoverCx.notify();
                      }
                    })
                    .on_click(() => this.executeNewMenuItem(entry, p)),
                )
                .child(iconEl)
                .child(div().flex_1().min_w(0).truncate().child(entry.label))
                .when(Boolean(entry.shortcut) && enabled, (el) =>
                  el.child(renderKbdChip(t, entry.shortcut)),
                )
                .when(Boolean(entry.shortcut) && !enabled, (el) =>
                  el.child(
                    div()
                      .flex_none()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(entry.shortcut),
                  ),
                );
            }),
          ),
      );
  }

  // ---------------------------------------------------------------------------
  // Role: picker
  // ---------------------------------------------------------------------------
  buildCurrentPickerRows() {
    const sections = buildPickerSections({
      spacesList: spaces(),
      agentsList: agents(),
      terminalsList: terminals(),
      machinesList: this.remoteMachines,
    });
    const filtered = filterPickerItems(this.pickerFilter, sections);
    return flattenPickerRows(filtered, {
      showEarlier: this.showEarlier,
      query: this.pickerFilter,
    });
  }

  choosePickerRow(row, cx) {
    if (this.closed || !row || !row.selectable) return;
    if (row.kind === "earlier") {
      this.showEarlier = !this.showEarlier;
      const rows = this.buildCurrentPickerRows();
      const idx = rows.findIndex((r) => r.kind === "earlier");
      if (idx >= 0) this.pickerAt = idx;
      if (!this.isCheckMode) {
        try {
          this.pickerInput?.focus?.();
        } catch {}
      }
      cx?.notify?.();
      return;
    }
    this.dismissOverlay(this.currentProps());
    if (row.command) {
      run(row.command, row.args ?? {});
    }
  }

  renderStatusGlyph(t, status) {
    if (status === "working") {
      return svg(iconPath("spinner"))
        .size(12)
        .flex_none()
        .text_color(t.working)
        .spin(900);
    }
    const color = t[status] ?? t.dim;
    const glyph = status === "idle" ? "○" : status ? "●" : "·";
    return div()
      .w(12)
      .flex_none()
      .text_size(11)
      .text_color(color)
      .child(glyph);
  }

  renderPicker(t, p) {
    this.ensurePickerInput();
    if (!this.pickerScroll) this.pickerScroll = ScrollHandle.new();

    const allSpaces = spaces();
    const sharedColors = readSharedObject("space.colors");
    const rows = this.buildCurrentPickerRows();
    const isSelectable = (r) => Boolean(r?.selectable);

    if (this.pickerAt === null) {
      const activeIdx = rows.findIndex((r) => r.kind === "ctx" && r.active);
      this.pickerAt =
        activeIdx >= 0 ? activeIdx : rows.findIndex(isSelectable);
    } else if (
      this.pickerAt < 0 ||
      this.pickerAt >= rows.length ||
      !isSelectable(rows[this.pickerAt])
    ) {
      this.pickerAt = rows.findIndex(isSelectable);
    }

    const sel = this.pickerAt >= 0 ? rows[this.pickerAt] : null;

    return v_flex()
      .id("cm-picker")
      .track_focus(this.handle)
      .w_full()
      .h(420)
      .min_h(0)
      .p(0)
      .gap(0)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .on_key_down((e, keyCx) => {
        const k = e.key;
        if (k === "escape" || k === "Escape") {
          this.dismissOverlay(p);
          keyCx.stop_propagation();
          return;
        }
        if (k === "down" || k === "ArrowDown") {
          this.pickerAt = stepSelectableIndex(
            rows,
            this.pickerAt,
            1,
            isSelectable,
          );
          if (this.pickerAt >= 0) {
            this.pickerScroll?.scroll_to_item?.(this.pickerAt);
          }
          keyCx.stop_propagation();
          keyCx.notify();
          return;
        }
        if (k === "up" || k === "ArrowUp") {
          this.pickerAt = stepSelectableIndex(
            rows,
            this.pickerAt,
            -1,
            isSelectable,
          );
          if (this.pickerAt >= 0) {
            this.pickerScroll?.scroll_to_item?.(this.pickerAt);
          }
          keyCx.stop_propagation();
          keyCx.notify();
          return;
        }
        if ((k === "enter" || k === "Enter") && !this.pickerFocused) {
          this.choosePickerRow(sel, keyCx);
          keyCx.stop_propagation();
          return;
        }
        if ((k === "d" || k === "D") && e.modifiers?.control) {
          if (sel?.kind === "ctx" && sel.ctx?.id) {
            this.dismissOverlay(p);
            run("tab.close", { id: sel.ctx.id });
          }
          keyCx.stop_propagation();
        }
      })
      .child(renderAccentTopLine(t.accent))
      .child(
        h_flex()
          .h(30)
          .px(10)
          .gap(8)
          .flex_none()
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(renderEyebrow(t, "QUICK SWITCHER"))
          .child(
            div()
              .id("cm-picker-esc")
              .cursor_pointer()
              .on_click(() => this.dismissOverlay(p))
              .child(renderKbdChip(t, "Esc")),
          ),
      )
      .child(
        h_flex()
          .h(36)
          .px(10)
          .gap(8)
          .flex_none()
          .items_center()
          .bg(t.background)
          .border_b(1)
          .border_color(this.pickerFocused ? t.accent : t.border)
          .child(
            svg(iconPath("search"))
              .size(14)
              .flex_none()
              .text_color(this.pickerFocused ? t.accent : t.dim),
          )
          .child(
            Input.new(this.pickerInput)
              .flex_1()
              .h_full()
              .text_size(12.5)
              .text_color(t.foreground),
          ),
      )
      .child(
        v_flex()
          .id("cm-picker-list")
          .flex_1()
          .min_h(0)
          .py(4)
          .bg(t.chrome)
          .overflow_y_scrollbar()
          .track_scroll(this.pickerScroll)
          .children(
            rows.map((r, idx) => {
              if (r.kind === "head") {
                const space = r.section.space;
                const badgeToken = resolveSpaceColorToken(
                  space,
                  sharedColors,
                  allSpaces,
                );
                const badgeBg = t[badgeToken] ?? t.accent;
                return h_flex()
                  .px(10)
                  .pt(6)
                  .pb(3)
                  .gap(6)
                  .flex_none()
                  .items_center()
                  .child(
                    h_flex()
                      .size(16)
                      .flex_none()
                      .rounded(4)
                      .bg(badgeBg)
                      .items_center()
                      .justify_center()
                      .text_size(9.5)
                      .font_bold()
                      .text_color(t.solid_foreground)
                      .child(spaceAvatar(space?.name ?? "")),
                  )
                  .child(
                    renderEyebrow(t, String(space?.name ?? "").toUpperCase()),
                  );
              }

              if (r.kind === "section") {
                return v_flex()
                  .flex_none()
                  .when(r.dividerBefore, (el) =>
                    el.child(renderDivider(t, 0, 4)),
                  )
                  .child(
                    div()
                      .px(10)
                      .pt(6)
                      .pb(3)
                      .child(renderEyebrow(t, r.label)),
                  );
              }

              const on = idx === this.pickerAt;

              if (r.kind === "earlier") {
                const countLabel = `${r.count} quiet space${r.count === 1 ? "" : "s"}`;
                return v_flex()
                  .flex_none()
                  .child(renderDivider(t, 0, 4))
                  .child(
                    h_flex()
                      .id("cm-pk-earlier")
                      .relative()
                      .h(28)
                      .px(10)
                      .gap(8)
                      .items_center()
                      .justify_between()
                      .text_size(12)
                      .text_color(on ? t.foreground : t.muted)
                      .cursor_pointer()
                      .when(on, (el) =>
                        el.bg(t.selected).child(renderLeftIndicator(t.accent)),
                      )
                      .hover((s) => s.bg(t.hover).text_color(t.foreground))
                      .on_hover((hovered, hoverCx) => {
                        if (hovered && this.pickerAt !== idx) {
                          this.pickerAt = idx;
                          hoverCx.notify();
                        }
                      })
                      .on_click((_e, clickCx) =>
                        this.choosePickerRow(r, clickCx),
                      )
                      .child(
                        div()
                          .flex_1()
                          .min_w(0)
                          .truncate()
                          .child(`Earlier: ${countLabel}`),
                      )
                      .child(
                        div()
                          .flex_none()
                          .text_size(11)
                          .text_color(t.dim)
                          .child(r.expanded ? "▴" : "▾"),
                      ),
                  );
              }

              if (r.kind === "action" || r.kind === "remote") {
                return h_flex()
                  .id(`cm-pk-${r.id}`)
                  .relative()
                  .h(28)
                  .px(10)
                  .gap(8)
                  .flex_none()
                  .items_center()
                  .text_size(12)
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .when(on, (el) =>
                    el.bg(t.selected).child(renderLeftIndicator(t.accent)),
                  )
                  .hover((s) => s.bg(t.hover))
                  .on_hover((hovered, hoverCx) => {
                    if (hovered && this.pickerAt !== idx) {
                      this.pickerAt = idx;
                      hoverCx.notify();
                    }
                  })
                  .on_click((_e, clickCx) => this.choosePickerRow(r, clickCx))
                  .child(
                    svg(iconPath(r.icon || "plus"))
                      .size(13)
                      .flex_none()
                      .text_color(t.muted),
                  )
                  .child(div().flex_1().min_w(0).truncate().child(r.label));
              }

              // Default: ctx row
              return h_flex()
                .id(`cm-pk-${r.id}`)
                .relative()
                .h(28)
                .px(10)
                .gap(8)
                .flex_none()
                .items_center()
                .text_size(12)
                .cursor_pointer()
                .when(on, (el) =>
                  el.bg(t.selected).child(renderLeftIndicator(t.accent)),
                )
                .hover((s) => s.bg(t.hover))
                .on_hover((hovered, hoverCx) => {
                  if (hovered && this.pickerAt !== idx) {
                    this.pickerAt = idx;
                    hoverCx.notify();
                  }
                })
                .on_click((_e, clickCx) => this.choosePickerRow(r, clickCx))
                .child(this.renderStatusGlyph(t, r.status))
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_color(t.foreground)
                    .when(r.active, (el) => el.font_semibold())
                    .child(r.label),
                )
                .when(r.status === "blocked", (el) =>
                  el.child(
                    div()
                      .flex_none()
                      .text_size(10.5)
                      .text_color(t.blocked)
                      .child("needs you"),
                  ),
                )
                .when(r.status === "done", (el) =>
                  el.child(
                    div()
                      .flex_none()
                      .text_size(10.5)
                      .text_color(t.done)
                      .child("finished"),
                  ),
                )
                .when(Boolean(r.subtitle), (el) =>
                  el.child(
                    div()
                      .flex_none()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(r.subtitle),
                  ),
                );
            }),
          )
          .when(rows.length === 0, (el) =>
            el.child(
              div()
                .px(10)
                .py(12)
                .text_size(12)
                .text_color(t.dim)
                .child("No matching items"),
            ),
          ),
      )
      .child(
        h_flex()
          .h(24)
          .px(8)
          .gap(6)
          .flex_none()
          .items_center()
          .bg(t.chrome)
          .border_t(1)
          .border_color(t.border)
          .child(renderFooterHint(t, "↑↓", "Navigate"))
          .child(renderFooterHint(t, "↵", "Open"))
          .child(renderFooterHint(t, "^D", "Close tab"))
          .child(div().flex_1())
          .child(renderFooterHint(t, "Esc", "Close")),
      );
  }

  loadInstalledFonts(cx) {
    if (this.fontsLoading || this.installedFonts.length > 0) return;
    this.fontsLoading = true;
    cx.spawn(async (spawnCx) => {
      try {
        const plat = window()?.platform || "linux";
        let out = "";
        if (plat === "windows") {
          const r = await exec(
            "powershell",
            [
              "-NoProfile",
              "-Command",
              "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }",
            ],
            { timeout: 6000 },
          );
          out = r?.stdout || "";
        } else {
          const r = await exec("fc-list", [":", "family"], { timeout: 6000 }).catch(() => null);
          if (r && r.code === 0 && r.stdout) {
            out = r.stdout;
          } else if (plat === "macos") {
            const fb = await exec(
              "sh",
              [
                "-c",
                'ls /System/Library/Fonts /Library/Fonts "$HOME/Library/Fonts" 2>/dev/null | sed -E "s/\\.(ttf|otf|ttc|dfont)$//i"',
              ],
              { timeout: 6000 },
            ).catch(() => null);
            out = fb?.stdout || "";
          }
        }
        this.installedFonts = parseInstalledFontFamilies(out);
      } catch {
        this.installedFonts = [];
      } finally {
        this.fontsLoading = false;
        spawnCx.notify();
      }
    });
  }

  updateLayoutSetting(patch, cx) {
    const current = normalizeLayoutSettings(readSharedObject(LAYOUT_SETTINGS_KEY));
    const next = normalizeLayoutSettings({ ...current, ...patch });
    setShared(LAYOUT_SETTINGS_KEY, next);
    if ("chatFont" in patch && cx?.spawn) {
      const pillLabel = formatChatFontPillLabel(next.chatFont);
      cx.spawn(async () => {
        try {
          const layoutPath = `${appHome()}/layouts/foundry.json`;
          const raw = await fs.readFile(layoutPath, "utf8");
          const data = JSON.parse(raw);
          const choices = data?.options?.chat_font?.choices;
          if (Array.isArray(choices) && choices.length >= 2 && choices[0]?.label !== pillLabel) {
            choices[0].label = pillLabel;
            await fs.writeFile(layoutPath, `${JSON.stringify(data, null, 2)}\n`);
          }
        } catch {}
      });
    }
    cx?.notify?.();
  }

  renderLayoutSettings(t, p, cx) {
    const cfg = normalizeLayoutSettings(readSharedObject(LAYOUT_SETTINGS_KEY));
    const filtered = filterFontFamilies(this.installedFonts, this.fontFilter);
    const isChatTarget = this.fontTarget !== "ui";
    const activeFont = isChatTarget ? (cfg.chatFont || "") : (cfg.uiFont || "");
    const applyFont = (family, clickCx) =>
      this.updateLayoutSetting(isChatTarget ? { chatFont: family } : { uiFont: family }, clickCx);

    return v_flex()
      .size_full()
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .rounded(10)
      .overflow_hidden()
      .on_key_down((e) => {
        if (e.key === "escape") {
          this.dismissOverlay(p);
        }
      })
      .child(
        h_flex()
          .h(40)
          .px(14)
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            div()
              .text_size(13)
              .font_semibold()
              .text_color(t.foreground)
              .child("Foundry Layout Settings"),
          )
          .child(
            h_flex()
              .id("layout-settings-close")
              .size(24)
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.dismissOverlay(p))
              .child(svg(`${ICON_DIR}/close.svg`).size(12)),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .p(14)
          .gap(12)
          .child(
            v_flex()
              .gap(6)
              .child(
                h_flex()
                  .justify_between()
                  .items_center()
                  .gap(8)
                  .child(
                    h_flex()
                      .gap(4)
                      .child(
                        h_flex()
                          .id("font-target-chat")
                          .h(24)
                          .px(8)
                          .items_center()
                          .rounded(4)
                          .border_1()
                          .border_color(isChatTarget ? (t.accent || t.border) : t.border)
                          .bg(isChatTarget ? (t.selected || t.hover) : t.chrome)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, clickCx) => {
                            this.fontTarget = "chat";
                            clickCx.notify();
                          })
                          .child(
                            div()
                              .text_size(11)
                              .font_semibold()
                              .text_color(t.foreground)
                              .child("Agent Chat Font"),
                          ),
                      )
                      .child(
                        h_flex()
                          .id("font-target-ui")
                          .h(24)
                          .px(8)
                          .items_center()
                          .rounded(4)
                          .border_1()
                          .border_color(!isChatTarget ? (t.accent || t.border) : t.border)
                          .bg(!isChatTarget ? (t.selected || t.hover) : t.chrome)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, clickCx) => {
                            this.fontTarget = "ui";
                            clickCx.notify();
                          })
                          .child(
                            div()
                              .text_size(11)
                              .font_semibold()
                              .text_color(t.foreground)
                              .child("App UI Font"),
                          ),
                      ),
                  )
                  .child(
                    div()
                      .text_size(11)
                      .text_color(t.muted)
                      .truncate()
                      .child(activeFont || "Herdr / System Default"),
                  ),
              )
              .when(Boolean(this.fontSearchInput), (el) =>
                el.child(
                  Input.new(this.fontSearchInput)
                    .h(28)
                    .px(8)
                    .rounded(6)
                    .bg(t.raised || t.chrome)
                    .border_1()
                    .border_color(t.border)
                    .text_size(12)
                    .text_color(t.foreground),
                ),
              )
              .child(
                v_flex()
                  .id("layout-font-list")
                  .w_full()
                  .h(210)
                  .rounded(6)
                  .bg(t.chrome)
                  .border_1()
                  .border_color(t.border)
                  .overflow_y_scrollbar()
                  .track_scroll(this.fontScroll)
                  .p(4)
                  .gap(2)
                  .child(
                    h_flex()
                      .id("font-opt-default")
                      .h(28)
                      .px(8)
                      .items_center()
                      .justify_between()
                      .rounded(4)
                      .cursor_pointer()
                      .when(!activeFont, (el) => el.bg(t.selected || t.hover))
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, clickCx) => applyFont("", clickCx))
                      .child(
                        div()
                          .text_size(12)
                          .text_color(t.foreground)
                          .child("Herdr / System Default"),
                      )
                      .when(!activeFont, (el) =>
                        el.child(div().text_size(11).text_color(t.accent || t.foreground).child("✓")),
                      ),
                  )
                  .when(this.fontsLoading, (el) =>
                    el.child(
                      div().px(8).py(8).text_size(11.5).text_color(t.muted).child("Loading installed system fonts…"),
                    ),
                  )
                  .when(!this.fontsLoading && filtered.length === 0, (el) =>
                    el.child(
                      div().px(8).py(8).text_size(11.5).text_color(t.dim).child("No matching fonts found"),
                    ),
                  )
                  .children(
                    filtered.slice(0, 200).map((family) => {
                      const isSel = activeFont === family;
                      return h_flex()
                        .id(`font-opt-${family}`)
                        .h(28)
                        .px(8)
                        .items_center()
                        .justify_between()
                        .rounded(4)
                        .cursor_pointer()
                        .when(isSel, (el) => el.bg(t.selected || t.hover))
                        .hover((s) => s.bg(t.hover))
                        .on_click((_e, clickCx) => applyFont(family, clickCx))
                        .child(
                          div()
                            .font_family(family)
                            .text_size(12)
                            .text_color(t.foreground)
                            .truncate()
                            .child(family),
                        )
                        .when(isSel, (el) =>
                          el.child(div().text_size(11).text_color(t.accent || t.foreground).child("✓")),
                        );
                    }),
                  ),
              ),
          )
          .child(
            v_flex()
              .p(10)
              .gap(4)
              .rounded(6)
              .bg(t.raised || t.chrome)
              .border_1()
              .border_color(t.border)
              .when(Boolean(activeFont), (el) => el.font_family(activeFont))
              .child(
                div()
                  .text_size(10)
                  .text_color(t.dim)
                  .child("PREVIEW"),
              )
              .child(
                div()
                  .text_size(cfg.chatFontSize)
                  .text_color(t.foreground)
                  .child("The quick brown fox jumps over 0123456789 — const ok = fn(x) => x !== null;"),
              ),
          ),
      )
      .child(
        h_flex()
          .h(28)
          .px(12)
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_t(1)
          .border_color(t.border)
          .child(div().text_size(10.5).text_color(t.muted).child("Changes apply immediately"))
          .child(renderFooterHint(t, "Esc", "Close")),
      );
  }

  // ---------------------------------------------------------------------------
  // Root render dispatch
  // ---------------------------------------------------------------------------
  render(cx) {
    const t = theme();
    const p = this.currentProps();
    const role = detectModalRole(p);

    if (role !== this.initializedRole && !this.deferredInitTimer && !this.isCheckMode) {
      this.deferredInitTimer = cx.timer.after(0, () => {
        this.deferredInitTimer = null;
        const latest = this.currentProps();
        const latestRole = detectModalRole(latest);
        if (latestRole !== this.initializedRole) {
          this.initForRole(latestRole, latest, cx);
          cx.notify();
        }
      });
    }

    switch (role) {
      case "confirm":
        return this.renderConfirm(t, p);
      case "prompt":
        return this.renderPrompt(t, p);
      case "toast":
        return this.renderToast(t, p);
      case "terminal-menu":
        return this.renderTerminalMenu(t, p);
      case "space-menu":
        return this.renderSpaceMenu(t, p);
      case "new-menu":
        return this.renderNewMenu(t, p);
      case "layout-settings":
        return this.renderLayoutSettings(t, p, cx);
      case "picker":
      default:
        return this.renderPicker(t, p);
    }
  }
}
