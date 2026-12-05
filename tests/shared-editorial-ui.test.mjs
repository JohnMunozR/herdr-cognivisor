import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  EDITORIAL_THEME_DARK,
  EDITORIAL_THEME_LIGHT,
  SIGNAL_PET_ICON_FILES,
  withHexAlpha,
  computeHexLuma,
  resolveEditorialFonts,
  resolveEditorialPalette,
  nextEditorialThemeName,
  resolveSignalPetFrame,
  formatSectionLabel,
  formatEditorialQueryTitle,
  extractSourceCardsFromTools,
} from "../shared/editorial-ui-logic.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const ALL_MODS = [
  "files-search",
  "changes-review",
  "pr-review",
  "git-history",
  "foundry-tabs",
  "foundry-status",
  "foundry-sidebar",
  "foundry-modals",
  "agent-chat",
];

const PET_MODS = [
  "agent-chat",
  "foundry-sidebar",
  "foundry-status",
  "files-search",
  "changes-review",
  "pr-review",
  "git-history",
];

test("shared editorial-ui modules and Nodo Antena SVGs stay byte-identical across mods", () => {
  for (const file of ["editorial-ui-logic.js", "editorial-ui.js"]) {
    const canonical = readFileSync(resolve(ROOT, "shared", file), "utf8");
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(canonical), false, `${file} must not hardcode hex colors`);
    for (const mod of ALL_MODS) {
      const copy = readFileSync(resolve(ROOT, "mods", mod, file), "utf8");
      assert.equal(copy, canonical, `mods/${mod}/${file} drifted from shared/${file}`);
    }
  }

  for (const icon of SIGNAL_PET_ICON_FILES) {
    const canonicalSvg = readFileSync(resolve(ROOT, "shared/icons", icon), "utf8");
    assert.match(canonicalSvg, /stroke="currentColor"/);
    assert.match(canonicalSvg, /stroke-width="1\.75"/);
    for (const mod of PET_MODS) {
      const copySvg = readFileSync(resolve(ROOT, "mods", mod, "icons", icon), "utf8");
      assert.equal(copySvg, canonicalSvg, `mods/${mod}/icons/${icon} drifted from shared/icons/${icon}`);
    }
  }
});

test("editorial themes match Perplexity Light & Dark palette specification", () => {
  const dark = JSON.parse(readFileSync(resolve(ROOT, "themes/foundry-editorial-dark.json"), "utf8"));
  const light = JSON.parse(readFileSync(resolve(ROOT, "themes/foundry-editorial-light.json"), "utf8"));

  assert.equal(dark.colors.background, "#191A1A");
  assert.equal(dark.colors.surface, "#202222");
  assert.equal(dark.colors.raised, "#262828");
  assert.equal(dark.colors.foreground, "#ECECE9");
  assert.equal(dark.colors.accent, "#2FB8C6");

  assert.equal(light.colors.background, "#FCFCF9");
  assert.equal(light.colors.surface, "#F3F3EE");
  assert.equal(light.colors.raised, "#FFFFFF");
  assert.equal(light.colors.foreground, "#13343B");
  assert.equal(light.colors.accent, "#20808D");

  const darkPalette = resolveEditorialPalette(dark.colors);
  assert.equal(darkPalette.isDark, true);
  assert.equal(darkPalette.accent, "#2FB8C6");
  assert.equal(nextEditorialThemeName(dark.colors), EDITORIAL_THEME_LIGHT);

  const lightPalette = resolveEditorialPalette(light.colors);
  assert.equal(lightPalette.isDark, false);
  assert.equal(lightPalette.accent, "#20808D");
  assert.equal(nextEditorialThemeName(light.colors), EDITORIAL_THEME_DARK);
});

test("resolveSignalPetFrame handles idle and thinking 2-state animation cleanly", () => {
  const idle0 = resolveSignalPetFrame("idle", 0);
  assert.equal(idle0.state, "idle");
  assert.equal(idle0.isThinking, false);
  assert.equal(idle0.file, "signal-pet-idle.svg");

  const idleBlink = resolveSignalPetFrame("idle", 5);
  assert.equal(idleBlink.file, "signal-pet-idle-blink.svg");

  const think0 = resolveSignalPetFrame("thinking", 0);
  const think1 = resolveSignalPetFrame("thinking", 1);
  assert.equal(think0.state, "thinking");
  assert.equal(think0.isThinking, true);
  assert.equal(think0.file, "signal-pet-thinking-1.svg");
  assert.equal(think1.file, "signal-pet-thinking-2.svg");

  const fallback = resolveSignalPetFrame("unknown", -5);
  assert.equal(fallback.state, "idle");
  assert.equal(fallback.file, "signal-pet-idle.svg");
});

test("typography, hex alpha, section label, and source card helpers work cleanly", () => {
  const fonts = resolveEditorialFonts({ ui_font: "Inter", font_family: "JetBrains Mono" });
  assert.equal(fonts.sans, "Inter");
  assert.equal(fonts.mono, "JetBrains Mono");
  assert.ok(fonts.serif.length > 0);

  assert.equal(withHexAlpha("#20808D", "1a"), "#20808D1a");
  assert.equal(withHexAlpha("#abc", "20"), "#aabbcc20");
  assert.ok(computeHexLuma("#FCFCF9") > 0.9);
  assert.ok(computeHexLuma("#191A1A") < 0.2);

  assert.equal(formatSectionLabel("  Sources & Activity "), "SOURCES & ACTIVITY");
  assert.equal(formatEditorialQueryTitle("  Hello   world  ", 20), "Hello world");
  assert.equal(formatEditorialQueryTitle("abcdefghij", 5), "abcd…");

  const cards = extractSourceCardsFromTools([
    { name: "read_file", target: "mods/agent-chat/main.js", status: "done" },
    { name: "run_command", target: "npm test", status: "running" },
  ], 3);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].index, 1);
  assert.equal(cards[0].title, "main.js");
  assert.equal(cards[0].domain, "mods/agent-chat");
  assert.equal(cards[1].status, "running");
});
