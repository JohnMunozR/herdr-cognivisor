// Pure editorial design-system logic for Herdr Foundry ("Herdr Editorial + Nodo Antena").
// Zero host imports (no gpui-kit, gpui-base, or herdr) so Node --test exercises it cleanly.
// Zero hardcoded hex colors: all palette tones derive from Herdr's active theme() tokens.

export const EDITORIAL_THEME_DARK = "foundry-editorial-dark";
export const EDITORIAL_THEME_LIGHT = "foundry-editorial-light";

export const EDITORIAL_SERIF_FONT = "Liberation Serif";
export const EDITORIAL_SANS_FALLBACK = "Noto Sans";
export const EDITORIAL_MONO_FALLBACK = "JetBrainsMono Nerd Font";

export const SIGNAL_PET_IDLE_FRAMES = Object.freeze([
  "signal-pet-idle.svg",
  "signal-pet-idle.svg",
  "signal-pet-idle-float.svg",
  "signal-pet-idle-float.svg",
  "signal-pet-idle.svg",
  "signal-pet-idle-blink.svg",
]);

export const SIGNAL_PET_THINKING_FRAMES = Object.freeze([
  "signal-pet-thinking-1.svg",
  "signal-pet-thinking-2.svg",
  "signal-pet-thinking-3.svg",
  "signal-pet-thinking-4.svg",
]);

export const SIGNAL_PET_ICON_FILES = Object.freeze([
  "signal-pet-idle.svg",
  "signal-pet-idle-float.svg",
  "signal-pet-idle-blink.svg",
  "signal-pet-thinking-1.svg",
  "signal-pet-thinking-2.svg",
  "signal-pet-thinking-3.svg",
  "signal-pet-thinking-4.svg",
]);

/**
 * Append an 8-digit hex alpha suffix cleanly to any #RGB / #RRGGBB / #RRGGBBAA color token.
 * Returns the input unchanged if it is not a hex color.
 */
export function withHexAlpha(color, alphaHex) {
  if (typeof color !== "string" || !color.startsWith("#")) return color;
  const raw = color.slice(1);
  if (raw.length === 3) {
    const r = raw[0] + raw[0];
    const g = raw[1] + raw[1];
    const b = raw[2] + raw[2];
    return `#${r}${g}${b}${alphaHex}`;
  }
  if (raw.length === 6) return `#${raw}${alphaHex}`;
  if (raw.length === 8) return `#${raw.slice(0, 6)}${alphaHex}`;
  return color;
}

/**
 * Compute perceived luminance [0..1] of a hex color token.
 */
export function computeHexLuma(hex) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return 0;
  let raw = hex.slice(1);
  if (raw.length === 3) {
    raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
  }
  if (raw.length < 6) return 0;
  const r = parseInt(raw.slice(0, 2), 16) / 255;
  const g = parseInt(raw.slice(2, 4), 16) / 255;
  const b = parseInt(raw.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 0;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Resolve triple typographic hierarchy: editorial serif, reading/controls sans, metadata/code mono.
 */
export function resolveEditorialFonts(settingsObj = {}, overrides = {}) {
  const s = settingsObj && typeof settingsObj === "object" ? settingsObj : {};
  const o = overrides && typeof overrides === "object" ? overrides : {};
  const serif = (typeof o.serif === "string" && o.serif.trim())
    || EDITORIAL_SERIF_FONT;
  const sans = (typeof o.sans === "string" && o.sans.trim())
    || (typeof s.ui_font === "string" && s.ui_font.trim())
    || EDITORIAL_SANS_FALLBACK;
  const mono = (typeof o.mono === "string" && o.mono.trim())
    || (typeof s.font_family === "string" && s.font_family.trim())
    || EDITORIAL_MONO_FALLBACK;
  return { serif, sans, mono };
}

/**
 * Derive semantic editorial palette tokens strictly from Herdr's live theme() object.
 */
export function resolveEditorialPalette(t = {}) {
  const src = t && typeof t === "object" ? t : {};
  const canvas = src.background || src.canvas;
  const surface = src.chrome || src.surface || canvas;
  const elevated = src.raised || src.popover || surface;
  const hover = src.hover || elevated;
  const selected = src.selected || src.selection || hover;
  const inkPrimary = src.foreground;
  const inkBody = src.foreground;
  const inkSecondary = src.muted || inkPrimary;
  const inkMuted = src.dim || inkSecondary;
  const accent = src.accent || src.working || inkPrimary;
  const accentForeground = src.accent_foreground || src.solid_foreground || canvas;
  const working = src.working || accent;
  const blocked = src.blocked || src.ansi3 || accent;
  const done = src.done || src.ansi2 || accent;
  const error = src.ansi1 || blocked;

  const isDark = typeof src.is_dark === "boolean"
    ? src.is_dark
    : computeHexLuma(canvas) < 0.5;

  const borderHairline = src.border || withHexAlpha(inkPrimary, isDark ? "18" : "1a");
  const borderStrong = withHexAlpha(inkPrimary, isDark ? "2e" : "33");
  const accentSoft = withHexAlpha(accent, isDark ? "24" : "1a");
  const accentBorder = withHexAlpha(accent, isDark ? "66" : "55");

  return {
    isDark,
    canvas,
    surface,
    elevated,
    hover,
    selected,
    inkPrimary,
    inkBody,
    inkSecondary,
    inkMuted,
    accent,
    accentForeground,
    accentSoft,
    accentBorder,
    borderHairline,
    borderStrong,
    working,
    blocked,
    done,
    error,
  };
}

/**
 * Determine the next editorial theme when toggling between Light and Dark modes.
 */
export function nextEditorialThemeName(t = {}) {
  const isDark = typeof t?.is_dark === "boolean"
    ? t.is_dark
    : computeHexLuma(t?.background) < 0.5;
  return isDark ? EDITORIAL_THEME_LIGHT : EDITORIAL_THEME_DARK;
}

/**
 * Resolve Nodo Antena (Signal Sprite) SVG filename and state metadata.
 * Explicit 2-state contract: 'idle' | 'thinking'.
 */
export function resolveSignalPetFrame(state = "idle", tick = 0) {
  const normalized = state === "thinking" ? "thinking" : "idle";
  const safeTick = Number.isFinite(tick) && tick >= 0 ? Math.floor(tick) : 0;
  if (normalized === "thinking") {
    const file = SIGNAL_PET_THINKING_FRAMES[safeTick % SIGNAL_PET_THINKING_FRAMES.length];
    return { state: "thinking", file, isThinking: true };
  }
  const file = SIGNAL_PET_IDLE_FRAMES[safeTick % SIGNAL_PET_IDLE_FRAMES.length];
  return { state: "idle", file, isThinking: false };
}

/**
 * Format an uppercase editorial section label.
 */
export function formatSectionLabel(text) {
  return String(text || "").trim().toUpperCase();
}

/**
 * Format a compact editorial query title cleanly on a single or multi-line display.
 */
export function formatEditorialQueryTitle(text, maxChars = 240) {
  const cleaned = String(text || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Extract compact Perplexity-style source card descriptors from a tool group's items.
 */
export function extractSourceCardsFromTools(tools = [], maxCards = 6) {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const cards = [];
  for (let i = 0; i < tools.length && cards.length < maxCards; i += 1) {
    const tool = tools[i];
    if (!tool || typeof tool !== "object") continue;
    const rawName = String(tool.name || "tool");
    const target = String(tool.target || "").trim();
    const summary = String(tool.summary || "").trim();
    const segments = target ? target.split(/[\\/]/).filter(Boolean) : [];
    const lastSeg = segments.length > 0 ? segments[segments.length - 1] : "";
    const looksLikeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(lastSeg);
    const title = summary && (looksLikeUuid || !lastSeg || target.includes(" "))
      ? summary
      : (lastSeg || summary || rawName);
    const domain = segments.length > 1
      ? segments.slice(0, -1).slice(-2).join("/")
      : rawName;
    cards.push({
      index: cards.length + 1,
      title,
      domain,
      status: tool.status || "done",
      toolName: rawName,
      path: tool.path || target || "",
    });
  }
  return cards;
}
