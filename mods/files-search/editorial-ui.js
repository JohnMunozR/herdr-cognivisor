// Shared GPUI editorial UI primitives ("Herdr Editorial + Nodo Antena").
// Synced across consuming mods via scripts/sync-shared.mjs & install.sh.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  resolveEditorialPalette,
  resolveEditorialFonts,
  resolveSignalPetFrame,
  formatSectionLabel,
} from "./editorial-ui-logic.js";

export {
  resolveEditorialPalette,
  resolveEditorialFonts,
  resolveSignalPetFrame,
  formatSectionLabel,
  withHexAlpha,
  nextEditorialThemeName,
  formatEditorialQueryTitle,
  extractSourceCardsFromTools,
  EDITORIAL_THEME_DARK,
  EDITORIAL_THEME_LIGHT,
} from "./editorial-ui-logic.js";

/**
 * Render the monochrome line-art mascot "Nodo Antena" (Signal Sprite)
 * with explicit 2-state synchronization ('idle' | 'thinking') and zero layout shift.
 */
export function renderSignalPet({
  modName,
  state = "idle",
  tick = 0,
  size = 28,
  palette,
  t,
}) {
  const p = palette || resolveEditorialPalette(t);
  const frame = resolveSignalPetFrame(state, tick);
  const iconPath = `mods/${modName}/icons/${frame.file}`;
  const color = frame.isThinking ? p.accent : p.inkPrimary;
  return div()
    .flex()
    .items_center()
    .justify_center()
    .w(size)
    .h(size)
    .flex_shrink_0()
    .child(svg(iconPath).size(size).text_color(color));
}

/**
 * Editorial uppercase monospace section label (.hrd-section-label).
 */
export function renderEditorialSectionLabel({
  text,
  count,
  palette,
  t,
  monoFont,
  rightEl,
}) {
  const p = palette || resolveEditorialPalette(t);
  const row = h_flex()
    .items_center()
    .justify_between()
    .gap(8)
    .child(
      h_flex()
        .items_center()
        .gap(6)
        .min_w(0)
        .child(
          div()
            .font_family(monoFont)
            .text_size(10.5)
            .font_medium()
            .text_color(p.inkSecondary)
            .child(formatSectionLabel(text))
        )
        .when(count !== undefined && count !== null && count !== "", (el) =>
          el.child(
            div()
              .font_family(monoFont)
              .text_size(10)
              .px(5)
              .py(0.5)
              .rounded(999)
              .bg(p.elevated)
              .border_1()
              .border_color(p.borderHairline)
              .text_color(p.inkMuted)
              .child(String(count))
          )
        )
    );
  if (rightEl) row.child(rightEl);
  return row;
}

/**
 * Compact Perplexity-style verified source / tool card (.hrd-source-card).
 */
export function renderSourceCard({
  id,
  index,
  title,
  domain,
  status = "done",
  palette,
  t,
  sansFont,
  monoFont,
  onClick,
}) {
  const p = palette || resolveEditorialPalette(t);
  const isRunning = status === "running";
  const isError = status === "error";
  const borderColor = isError
    ? p.error
    : isRunning
      ? p.accent
      : p.borderHairline;

  let card = v_flex()
    .flex_1()
    .min_w(0)
    .px(11)
    .py(9)
    .gap(6)
    .rounded(10)
    .bg(p.surface)
    .border_1()
    .border_color(borderColor)
    .cursor_pointer()
    .hover((s) => s.bg(p.hover).border_color(isRunning ? p.accent : p.borderStrong))
    .child(
      div()
        .w_full()
        .min_w(0)
        .font_family(sansFont)
        .text_size(12)
        .font_medium()
        .text_color(p.inkPrimary)
        .truncate()
        .child(String(title || ""))
    )
    .child(
      h_flex()
        .items_center()
        .gap(6)
        .min_w(0)
        .child(
          div()
            .flex()
            .items_center()
            .justify_center()
            .w(15)
            .h(15)
            .rounded(4)
            .bg(isRunning ? p.accentSoft : p.elevated)
            .border_1()
            .border_color(isRunning ? p.accent : p.borderStrong)
            .font_family(monoFont)
            .text_size(9.5)
            .text_color(isRunning ? p.accent : p.inkPrimary)
            .flex_shrink_0()
            .child(String(index))
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .font_family(monoFont)
            .text_size(10.5)
            .text_color(isError ? p.error : isRunning ? p.accent : p.inkMuted)
            .truncate()
            .child(String(domain || ""))
        )
    );

  if (id) card = card.id(id);
  if (onClick) card = card.on_click(onClick);
  return card;
}

/**
 * Numbered inline citation pill badge (.hrd-cite).
 */
export function renderCitationPill({
  id,
  index,
  palette,
  t,
  monoFont,
  onClick,
}) {
  const p = palette || resolveEditorialPalette(t);
  let pill = div()
    .flex()
    .items_center()
    .justify_center()
    .min_w(17)
    .h(17)
    .px(4)
    .rounded_full()
    .bg(p.surface)
    .border_1()
    .border_color(p.borderStrong)
    .font_family(monoFont)
    .text_size(10)
    .text_color(p.inkSecondary)
    .cursor_pointer()
    .hover((s) => s.border_color(p.accent).text_color(p.accent))
    .child(String(index));
  if (id) pill = pill.id(id);
  if (onClick) pill = pill.on_click(onClick);
  return pill;
}

/**
 * Centered editorial empty state with serif headline and calm subtitle.
 */
export function renderEditorialEmptyState({
  title,
  subtitle,
  palette,
  t,
  serifFont,
  sansFont,
  actionEl,
}) {
  const p = palette || resolveEditorialPalette(t);
  return v_flex()
    .flex_1()
    .size_full()
    .items_center()
    .justify_center()
    .gap(8)
    .px(24)
    .child(
      div()
        .font_family(serifFont)
        .text_size(20)
        .text_color(p.inkPrimary)
        .child(String(title || ""))
    )
    .when(Boolean(subtitle), (el) =>
      el.child(
        div()
          .font_family(sansFont)
          .text_size(12.5)
          .text_color(p.inkSecondary)
          .child(String(subtitle))
      )
    )
    .when(Boolean(actionEl), (el) => el.child(div().pt(6).child(actionEl)));
}
