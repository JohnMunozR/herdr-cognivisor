#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const SHARED_TARGETS = [
  {
    source: "shared/code-wrap.js",
    targets: [
      "mods/files-search/code-wrap.js",
      "mods/changes-review/code-wrap.js",
      "mods/pr-review/code-wrap.js",
      "mods/git-history/code-wrap.js",
      "mods/agent-chat/code-wrap.js",
    ],
  },
  {
    source: "shared/code-syntax.js",
    targets: [
      "mods/files-search/code-syntax.js",
      "mods/changes-review/code-syntax.js",
      "mods/pr-review/code-syntax.js",
      "mods/git-history/code-syntax.js",
      "mods/agent-chat/code-syntax.js",
    ],
  },
  {
    source: "shared/markdown-syntax.js",
    targets: [
      "mods/files-search/markdown-syntax.js",
      "mods/changes-review/markdown-syntax.js",
      "mods/pr-review/markdown-syntax.js",
      "mods/git-history/markdown-syntax.js",
      "mods/agent-chat/markdown-syntax.js",
    ],
  },
  {
    source: "shared/markdown-view-logic.js",
    targets: [
      "mods/files-search/markdown-view-logic.js",
      "mods/changes-review/markdown-view-logic.js",
      "mods/pr-review/markdown-view-logic.js",
      "mods/git-history/markdown-view-logic.js",
      "mods/agent-chat/markdown-view-logic.js",
    ],
  },
  {
    source: "shared/markdown-view.js",
    targets: [
      "mods/files-search/markdown-view.js",
      "mods/changes-review/markdown-view.js",
      "mods/pr-review/markdown-view.js",
      "mods/git-history/markdown-view.js",
      "mods/agent-chat/markdown-view.js",
    ],
  },
  {
    source: "shared/git-blame-logic.js",
    targets: [
      "mods/files-search/git-blame-logic.js",
      "mods/changes-review/git-blame-logic.js",
      "mods/pr-review/git-blame-logic.js",
    ],
  },
  {
    source: "shared/session-repos-logic.js",
    targets: [
      "mods/files-search/session-repos-logic.js",
      "mods/changes-review/session-repos-logic.js",
      "mods/git-history/session-repos-logic.js",
    ],
  },
  {
    source: "shared/dropdown-logic.js",
    targets: [
      "mods/files-search/dropdown-logic.js",
      "mods/pr-review/dropdown-logic.js",
      "mods/git-history/dropdown-logic.js",
      "mods/agent-chat/dropdown-logic.js",
    ],
  },
  {
    source: "shared/dropdown.js",
    targets: [
      "mods/files-search/dropdown.js",
      "mods/pr-review/dropdown.js",
      "mods/git-history/dropdown.js",
      "mods/agent-chat/dropdown.js",
    ],
  },
  {
    source: "shared/code-nav-logic.js",
    targets: [
      "mods/files-search/code-nav-logic.js",
    ],
  },
  {
    source: "shared/code-nav-js.js",
    targets: [
      "mods/files-search/code-nav-js.js",
    ],
  },
  {
    source: "shared/code-nav-python.js",
    targets: [
      "mods/files-search/code-nav-python.js",
    ],
  },
  {
    source: "shared/code-nav-java.js",
    targets: [
      "mods/files-search/code-nav-java.js",
    ],
  },
  {
    source: "shared/diagnostics-logic.js",
    targets: [
      "mods/files-search/diagnostics-logic.js",
      "mods/changes-review/diagnostics-logic.js",
      "mods/pr-review/diagnostics-logic.js",
      "mods/git-history/diagnostics-logic.js",
      "mods/foundry-tabs/diagnostics-logic.js",
      "mods/foundry-status/diagnostics-logic.js",
      "mods/foundry-sidebar/diagnostics-logic.js",
      "mods/foundry-modals/diagnostics-logic.js",
      "mods/agent-chat/diagnostics-logic.js",
    ],
  },
  {
    source: "shared/diagnostics.js",
    targets: [
      "mods/files-search/diagnostics.js",
      "mods/changes-review/diagnostics.js",
      "mods/pr-review/diagnostics.js",
      "mods/git-history/diagnostics.js",
      "mods/foundry-tabs/diagnostics.js",
      "mods/foundry-status/diagnostics.js",
      "mods/foundry-sidebar/diagnostics.js",
      "mods/foundry-modals/diagnostics.js",
      "mods/agent-chat/diagnostics.js",
    ],
  },
  {
    source: "shared/editorial-ui-logic.js",
    targets: [
      "mods/files-search/editorial-ui-logic.js",
      "mods/changes-review/editorial-ui-logic.js",
      "mods/pr-review/editorial-ui-logic.js",
      "mods/git-history/editorial-ui-logic.js",
      "mods/foundry-tabs/editorial-ui-logic.js",
      "mods/foundry-status/editorial-ui-logic.js",
      "mods/foundry-sidebar/editorial-ui-logic.js",
      "mods/foundry-modals/editorial-ui-logic.js",
      "mods/agent-chat/editorial-ui-logic.js",
    ],
  },
  {
    source: "shared/editorial-ui.js",
    targets: [
      "mods/files-search/editorial-ui.js",
      "mods/changes-review/editorial-ui.js",
      "mods/pr-review/editorial-ui.js",
      "mods/git-history/editorial-ui.js",
      "mods/foundry-tabs/editorial-ui.js",
      "mods/foundry-status/editorial-ui.js",
      "mods/foundry-sidebar/editorial-ui.js",
      "mods/foundry-modals/editorial-ui.js",
      "mods/agent-chat/editorial-ui.js",
    ],
  },
  ...[
    "signal-pet-idle.svg",
    "signal-pet-idle-float.svg",
    "signal-pet-idle-blink.svg",
    "signal-pet-thinking-1.svg",
    "signal-pet-thinking-2.svg",
    "signal-pet-thinking-3.svg",
    "signal-pet-thinking-4.svg",
  ].map((icon) => ({
    source: `shared/icons/${icon}`,
    targets: [
      `mods/agent-chat/icons/${icon}`,
      `mods/foundry-sidebar/icons/${icon}`,
      `mods/foundry-status/icons/${icon}`,
      `mods/files-search/icons/${icon}`,
      `mods/changes-review/icons/${icon}`,
      `mods/pr-review/icons/${icon}`,
      `mods/git-history/icons/${icon}`,
    ],
  })),
];

const checkOnly = process.argv.includes("--check");
let driftCount = 0;

for (const entry of SHARED_TARGETS) {
  const srcPath = resolve(ROOT, entry.source);
  const srcContent = readFileSync(srcPath, "utf8");

  for (const relTarget of entry.targets) {
    const destPath = resolve(ROOT, relTarget);
    const existing = existsSync(destPath) ? readFileSync(destPath, "utf8") : null;
    if (existing === srcContent) continue;

    if (checkOnly) {
      console.error(`drift: ${relTarget} does not match ${entry.source}`);
      driftCount += 1;
    } else {
      mkdirSync(dirname(destPath), { recursive: true });
      writeFileSync(destPath, srcContent, "utf8");
      console.log(`synced: ${entry.source} -> ${relTarget}`);
    }
  }
}

if (checkOnly && driftCount > 0) {
  process.exit(1);
}
