// Pure zero-UI logic for mods/pr-review (branch comparison, diff parsing,
// variable-height virtualization, review checklist, inline notes, and Markdown export).
// Keep free of gpui-kit, gpui-base, herdr, and Node-only imports.
import { tokenizeCodeLine } from "./code-syntax.js";
import {
  isMarkdownExt,
  createMarkdownState,
  advanceMarkdownState,
  tokenizeMarkdownLine,
} from "./markdown-syntax.js";
import { getDiffMarkdownPlan } from "./markdown-view-logic.js";

export const READ_GIT_FLAGS = Object.freeze([
  "--no-optional-locks",
  "-c", "core.fsmonitor=false",
  "-c", "diff.autoRefreshIndex=false",
]);

export const MAX_DIFF_SYNTAX_LINE_CHARS = 1600;
export const MAX_CONTEXT_SOURCE_BYTES = 600000;

export const BASE_BRANCH_NAMES = new Set([
  "main",
  "master",
  "development",
  "develop",
  "dev",
  "release",
  "ci",
]);

const BASE_BRANCH_PRIORITY = [
  "origin/main",
  "origin/master",
  "origin/development",
  "origin/develop",
  "origin/release",
  "origin/ci",
  "main",
  "master",
  "development",
  "develop",
  "release",
  "ci",
];

// --- Path & Workspace Helpers ---

export function normalizeGitPath(p) {
  if (typeof p !== "string") return "";
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

export function basenamePath(p) {
  const norm = normalizeGitPath(p);
  if (!norm) return "";
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function dirnamePath(p) {
  const norm = normalizeGitPath(p);
  if (!norm) return "";
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

export function isHomeDirectoryRoot(folder) {
  const norm = normalizeGitPath(folder);
  if (!norm) return false;
  if (/^\/home\/[^/]+$/.test(norm)) return true;
  if (/^\/Users\/[^/]+$/.test(norm)) return true;
  if (/^[A-Za-z]:\/Users\/[^/]+$/.test(norm)) return true;
  return false;
}

export function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  const children = Array.isArray(node.children) ? node.children : [];
  for (let i = 0; i < children.length; i++) {
    const found = findLayoutNode(children[i], id);
    if (found) return found;
  }
  return null;
}

export function isPrPanelVisible(layoutRoot) {
  if (!layoutRoot || typeof layoutRoot !== "object") return false;
  const panel = findLayoutNode(layoutRoot, "panel");
  const body = findLayoutNode(layoutRoot, "panel-body");
  if (panel && body) {
    return !panel.hidden && body.active === "pr";
  }
  const block = findLayoutNode(layoutRoot, "pr");
  return block ? !block.hidden : false;
}

export function resolveSessionAgentTabId(space, allPanes, spaceAgentTabs) {
  if (!space || !space.id) return "";
  const tabs = Array.isArray(space.tabs) ? space.tabs : [];
  const panes = Array.isArray(allPanes) ? allPanes : [];
  const tabSet = new Set(tabs.map((t) => t?.id).filter(Boolean));

  const activeTabId = space.active || "";
  const activeHasTerminal = activeTabId && panes.some((p) => p?.tab === activeTabId && !p?.mod);
  if (activeHasTerminal) return activeTabId;

  const remembered = spaceAgentTabs && typeof spaceAgentTabs === "object"
    ? spaceAgentTabs[space.id]
    : "";
  if (remembered && tabSet.has(remembered) && panes.some((p) => p?.tab === remembered && !p?.mod)) {
    return remembered;
  }

  for (const t of tabs) {
    if (t?.id && panes.some((p) => p?.tab === t.id && !p?.mod)) {
      return t.id;
    }
  }
  return activeTabId || "";
}

export function resolveWorkspaceFolder(space, allPanes, spaceAgentTabs, focusedPaneId = "") {
  const candidates = resolveWorkspaceCandidates(space, allPanes, spaceAgentTabs, focusedPaneId);
  return candidates[0] || "";
}

/**
 * Return ordered, deduplicated candidate directories for single-repo Git discovery:
 * 1. Focused terminal pane cwd in this Space
 * 2. Active session agent tab's terminal pane cwd
 * 3. space.folder (unless home directory while a deeper pane cwd exists)
 * 4. Any other terminal pane cwd in this Space
 */
export function resolveWorkspaceCandidates(space, allPanes, spaceAgentTabs, focusedPaneId = "") {
  if (!space) return [];
  const panes = Array.isArray(allPanes) ? allPanes : [];
  const spaceTabIds = new Set((Array.isArray(space.tabs) ? space.tabs : []).map((t) => t?.id).filter(Boolean));
  const sessionTabId = resolveSessionAgentTabId(space, panes, spaceAgentTabs);
  const spaceFolder = typeof space.folder === "string" ? space.folder.trim() : "";

  const out = [];
  const seen = new Set();
  const push = (dir) => {
    const clean = typeof dir === "string" ? dir.trim() : "";
    if (!clean) return;
    const norm = normalizeGitPath(clean);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push(clean);
  };

  // 1. Focused terminal pane cwd in this space
  if (focusedPaneId) {
    const focPane = panes.find((p) => p?.id === focusedPaneId && !p?.mod && p?.cwd && spaceTabIds.has(p.tab));
    if (focPane?.cwd) push(focPane.cwd);
  }

  // 2. Active session tab terminal pane cwd
  if (sessionTabId) {
    const tabPane = panes.find((p) => p?.tab === sessionTabId && !p?.mod && p?.cwd);
    if (tabPane?.cwd) push(tabPane.cwd);
  }

  // 3. space.folder (if not a home root when we already have a deeper pane cwd)
  if (spaceFolder && !(isHomeDirectoryRoot(spaceFolder) && out.length > 0)) {
    push(spaceFolder);
  }

  // 4. Any other terminal pane cwd in this space
  for (const p of panes) {
    if (p && !p.mod && p.cwd && spaceTabIds.has(p.tab)) {
      push(p.cwd);
    }
  }

  // 5. Fallback to spaceFolder even if home root
  if (spaceFolder) push(spaceFolder);
  return out;
}

// --- Git Branch Parsing & Base Auto-Detection ---

export function stripRemotePrefix(branchName) {
  const s = String(branchName || "").trim();
  const idx = s.indexOf("/");
  if (idx <= 0) return s;
  const prefix = s.slice(0, idx);
  if (prefix === "origin" || prefix === "upstream") {
    return s.slice(idx + 1);
  }
  return s;
}

export function isBaseBranchName(branchName) {
  const short = stripRemotePrefix(branchName).toLowerCase();
  return BASE_BRANCH_NAMES.has(short);
}

/**
 * Parse output of:
 *   git for-each-ref --sort=-committerdate
 *     --format=%(refname:short)%09%(refname)%09%(objectname:short)%09%(committerdate:relative)%09%(subject)
 *     refs/heads refs/remotes
 */
export function parseForEachRefOutput(stdout) {
  if (typeof stdout !== "string" || !stdout) return [];
  const lines = stdout.split(/\r?\n/);
  const result = [];
  const seen = new Set();

  for (const rawLine of lines) {
    if (!rawLine) continue;
    const parts = rawLine.split("\t");
    const name = (parts[0] || "").trim();
    const fullRef = (parts[1] || "").trim();
    const shortHash = (parts[2] || "").trim();
    const relDate = (parts[3] || "").trim();
    const subject = (parts.slice(4).join("\t") || "").trim();

    if (!name || seen.has(name)) continue;
    // Skip symbolic remote HEAD pointers like "origin/HEAD" or bare "origin"
    if (fullRef.endsWith("/HEAD") || name.endsWith("/HEAD") || fullRef === "refs/remotes/origin") {
      continue;
    }

    const isRemote = fullRef.startsWith("refs/remotes/");
    let remoteName = "";
    let shortName = name;
    if (isRemote) {
      const slash = name.indexOf("/");
      if (slash <= 0) continue; // skip bare remote name without branch
      remoteName = name.slice(0, slash);
      shortName = name.slice(slash + 1);
      if (!shortName || shortName === "HEAD") continue;
    }

    seen.add(name);
    result.push({
      name,
      fullRef,
      shortHash,
      relDate,
      subject,
      isRemote,
      remoteName,
      shortName,
      isBase: BASE_BRANCH_NAMES.has(shortName.toLowerCase()),
    });
  }
  return result;
}

export function inferBranchBaseHintRefs(prRef) {
  const short = stripRemotePrefix(prRef).toLowerCase();
  if (!short) return [];
  if (short.startsWith("hotfix/") || short.startsWith("release/")) {
    return ["origin/main", "origin/master", "main", "master"];
  }
  if (
    short.startsWith("feature/") ||
    short.startsWith("feat/") ||
    short.startsWith("fix/") ||
    short.startsWith("bugfix/") ||
    short.startsWith("chore/") ||
    short.startsWith("refactor/")
  ) {
    return [
      "origin/development",
      "origin/develop",
      "origin/main",
      "origin/master",
      "development",
      "develop",
      "main",
      "master",
    ];
  }
  return [];
}

/**
 * Auto-detect the most likely base branch for a PR branch.
 */
export function inferPrBaseBranch(branches, prRef = "", originHeadRef = "") {
  const list = Array.isArray(branches) ? branches : [];
  if (list.length === 0) return "";
  const byName = new Map(list.map((b) => [b.name, b]));
  const prNorm = String(prRef || "").trim();
  const prShort = stripRemotePrefix(prNorm);

  const isUsableBase = (candidate) => {
    if (!candidate || !byName.has(candidate)) return false;
    if (candidate === prNorm) return false;
    // Avoid picking origin/foo as base of local foo
    if (prShort && stripRemotePrefix(candidate) === prShort) return false;
    return true;
  };

  // 1. Gitflow prefix hints
  const hints = inferBranchBaseHintRefs(prNorm);
  for (const h of hints) {
    if (isUsableBase(h)) return h;
  }

  // 2. origin/HEAD symbolic target (e.g., "origin/main")
  const headNorm = String(originHeadRef || "").trim().replace(/^refs\/remotes\//, "");
  if (isUsableBase(headNorm)) return headNorm;

  // 3. Standard priority list
  for (const p of BASE_BRANCH_PRIORITY) {
    if (isUsableBase(p)) return p;
  }

  // 4. Any other branch
  for (const b of list) {
    if (isUsableBase(b.name)) return b.name;
  }
  return "";
}

/**
 * Pick default PR branch when opening the panel with no prior selection.
 * If currently checked out on a non-base feature branch, preselect it so the diff appears immediately.
 */
export function pickDefaultPrBranch(branches, currentBranch = "", baseRef = "") {
  const list = Array.isArray(branches) ? branches : [];
  const cur = String(currentBranch || "").trim();
  if (!cur || cur === "HEAD" || cur === baseRef) return "";
  if (isBaseBranchName(cur)) return "";
  const match = list.find((b) => b.name === cur);
  return match ? match.name : "";
}

/**
 * Build searchable dropdown items for either the PR branch or Base branch selector.
 */
export function buildBranchDropdownItems(branches, {
  role = "pr",
  selectedRef = "",
  otherRef = "",
  currentBranch = "",
} = {}) {
  const list = Array.isArray(branches) ? branches : [];
  if (list.length === 0) {
    return [{ type: "empty", id: `pr-${role}-empty`, label: "No branches found" }];
  }

  const makeOption = (b, idx) => {
    const isCurrent = !b.isRemote && currentBranch && b.name === currentBranch;
    const isOther = otherRef && b.name === otherRef;
    let meta = "";
    if (isCurrent) meta = "HEAD";
    else if (isOther) meta = role === "pr" ? "base" : "PR";
    else if (b.isRemote) meta = b.remoteName;

    const sublineParts = [];
    if (b.shortHash) sublineParts.push(b.shortHash);
    if (b.relDate) sublineParts.push(b.relDate);
    if (b.subject) sublineParts.push(b.subject.slice(0, 48));

    return {
      type: "option",
      id: `pr-${role}-opt-${idx}`,
      value: b.name,
      label: b.name,
      meta,
      subline: sublineParts.join(" · "),
      selected: b.name === selectedRef,
      fontMedium: b.name === selectedRef || isCurrent,
      searchText: `${b.name} ${b.shortName} ${b.subject || ""} ${b.shortHash || ""}`,
    };
  };

  const items = [];
  let idx = 0;

  if (role === "base") {
    const baseBranches = list.filter((b) => b.isBase);
    const otherBranches = list.filter((b) => !b.isBase);
    if (baseBranches.length > 0) {
      items.push({ type: "section", id: "pr-base-sec-base", label: "Base Branches" });
      for (const b of baseBranches) items.push(makeOption(b, idx++));
    }
    if (otherBranches.length > 0) {
      items.push({ type: "section", id: "pr-base-sec-other", label: "Other Branches" });
      for (const b of otherBranches) items.push(makeOption(b, idx++));
    }
    return items;
  }

  // PR branch selector: local feature branches, remote feature branches, then base branches
  const localFeature = list.filter((b) => !b.isRemote && !b.isBase);
  const remoteFeature = list.filter((b) => b.isRemote && !b.isBase);
  const baseBranches = list.filter((b) => b.isBase);

  if (localFeature.length > 0) {
    items.push({ type: "section", id: "pr-head-sec-local", label: "Local Branches" });
    for (const b of localFeature) items.push(makeOption(b, idx++));
  }
  if (remoteFeature.length > 0) {
    items.push({ type: "section", id: "pr-head-sec-remote", label: "Remote Branches" });
    for (const b of remoteFeature) items.push(makeOption(b, idx++));
  }
  if (baseBranches.length > 0) {
    items.push({ type: "section", id: "pr-head-sec-base", label: "Base Branches" });
    for (const b of baseBranches) items.push(makeOption(b, idx++));
  }
  return items;
}

// --- Zero-Checkout Diff Parsing ---

/**
 * Parse `git diff --name-status -z --no-renames <mergeBase> <prRef>`
 */
export function parseNameStatusZ(stdout) {
  if (typeof stdout !== "string" || !stdout) return [];
  const tokens = stdout.split("\0");
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const rawStatus = tokens[i++];
    if (!rawStatus) continue;
    const code = rawStatus[0];
    if (code === "R" || code === "C") {
      const oldPath = tokens[i++] || "";
      const newPath = tokens[i++] || "";
      if (newPath) {
        out.push({ status: code, path: normalizeGitPath(newPath), oldPath: normalizeGitPath(oldPath) });
      }
    } else {
      const filePath = tokens[i++] || "";
      if (filePath) {
        out.push({ status: code, path: normalizeGitPath(filePath), oldPath: "" });
      }
    }
  }
  return out;
}

/**
 * Parse `git diff --numstat -z --no-renames <mergeBase> <prRef>`
 */
export function parseNumstatZ(stdout) {
  const map = new Map();
  if (typeof stdout !== "string" || !stdout) return map;
  const entries = stdout.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const tab1 = entry.indexOf("\t");
    if (tab1 < 0) continue;
    const tab2 = entry.indexOf("\t", tab1 + 1);
    if (tab2 < 0) continue;
    const addRaw = entry.slice(0, tab1);
    const delRaw = entry.slice(tab1 + 1, tab2);
    let filePath = entry.slice(tab2 + 1);
    if (!filePath && i + 2 < entries.length) {
      // Rename format under -z: "add\tdel\t\0old\0new"
      i += 2;
      filePath = entries[i] || "";
    }
    const norm = normalizeGitPath(filePath);
    if (!norm) continue;
    const binary = addRaw === "-" || delRaw === "-";
    map.set(norm, {
      add: binary ? 0 : (parseInt(addRaw, 10) || 0),
      del: binary ? 0 : (parseInt(delRaw, 10) || 0),
      binary,
    });
  }
  return map;
}

export function mergePrDiffFiles(nameStatusList, numstatMap, meta = {}) {
  const list = Array.isArray(nameStatusList) ? nameStatusList : [];
  const stats = numstatMap instanceof Map ? numstatMap : new Map();
  const files = list.map((item) => {
    const st = stats.get(item.path) || { add: 0, del: 0, binary: false };
    return {
      key: item.path,
      path: item.path,
      oldPath: item.oldPath || "",
      displayPath: item.path,
      status: item.status || "M",
      add: st.add,
      del: st.del,
      binary: Boolean(st.binary),
      mergeBase: meta.mergeBase || "",
      prHash: meta.prHash || "",
      baseRef: meta.baseRef || "",
      prRef: meta.prRef || "",
    };
  });
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function summarizePrDiffStats(files) {
  let add = 0;
  let del = 0;
  for (const f of Array.isArray(files) ? files : []) {
    add += Number(f?.add) || 0;
    del += Number(f?.del) || 0;
  }
  return { count: Array.isArray(files) ? files.length : 0, add, del };
}

// --- Unified Diff Line Parsing, Syntax Tokenization & Context Expansion ---

function getFileExt(filePath) {
  const base = basenamePath(filePath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function parseUnifiedDiffLines(rawDiff) {
  if (typeof rawDiff !== "string" || !rawDiff) return [];
  const rawLines = rawDiff.replace(/\r\n/g, "\n").split("\n");
  // Trim trailing empty line from final newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  return rawLines;
}

export function diffRows(lines, filePath = "") {
  const list = Array.isArray(lines) ? lines : [];
  const ext = getFileExt(filePath);
  const isMd = isMarkdownExt(ext);
  let mdState = isMd ? createMarkdownState() : null;

  const rows = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (let i = 0; i < list.length; i++) {
    const line = list[i];
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode ") ||
      line.startsWith("deleted file mode ") ||
      line.startsWith("old mode ") ||
      line.startsWith("new mode ") ||
      line.startsWith("similarity index ") ||
      line.startsWith("rename from ") ||
      line.startsWith("rename to ") ||
      line.startsWith("Binary files ")
    ) {
      if (line.startsWith("Binary files ")) {
        rows.push({ kind: "hdr", text: line, oldLine: null, newLine: null, tokens: null });
      }
      continue;
    }

    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (hunkMatch) {
      oldLine = parseInt(hunkMatch[1], 10);
      newLine = parseInt(hunkMatch[3], 10);
      inHunk = true;
      if (isMd) mdState = createMarkdownState();
      rows.push({
        kind: "hdr",
        text: line,
        oldStart: oldLine,
        oldCount: hunkMatch[2] !== undefined ? parseInt(hunkMatch[2], 10) : 1,
        newStart: newLine,
        newCount: hunkMatch[4] !== undefined ? parseInt(hunkMatch[4], 10) : 1,
        oldLine: null,
        newLine: null,
        tokens: null,
      });
      continue;
    }

    if (!inHunk) continue;
    if (line.startsWith("\\ No newline at end of file")) continue;

    const prefix = line[0] || " ";
    const text = line.length > 0 ? line.slice(1) : "";
    const capped = text.length > MAX_DIFF_SYNTAX_LINE_CHARS
      ? text.slice(0, MAX_DIFF_SYNTAX_LINE_CHARS)
      : text;

    let tokens = null;
    if (isMd) {
      tokens = tokenizeMarkdownLine(capped, mdState);
      if (prefix !== "-") {
        mdState = advanceMarkdownState(capped, mdState);
      }
    } else if (ext) {
      tokens = tokenizeCodeLine(capped, ext);
    }

    if (prefix === "+") {
      rows.push({ kind: "add", text, oldLine: null, newLine: newLine++, tokens });
    } else if (prefix === "-") {
      rows.push({ kind: "del", text, oldLine: oldLine++, newLine: null, tokens });
    } else {
      rows.push({ kind: "ctx", text, oldLine: oldLine++, newLine: newLine++, tokens });
    }
  }
  return rows;
}

export function annotateDiffGaps(rows, totalSourceLines = 0) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return list;
  const out = [];
  let prevNewEnd = 0;
  let prevOldEnd = 0;
  let gapIdx = 0;

  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (r.kind === "hdr" && Number.isFinite(r.newStart)) {
      const startNew = r.newStart;
      const startOld = r.oldStart || startNew;
      if (startNew > prevNewEnd + 1) {
        const hiddenCount = startNew - prevNewEnd - 1;
        out.push({
          kind: "gap",
          gapId: `gap-${gapIdx++}`,
          fromNew: prevNewEnd + 1,
          toNew: startNew - 1,
          fromOld: prevOldEnd + 1,
          hiddenCount,
          text: `Expand ${hiddenCount} unchanged ${hiddenCount === 1 ? "line" : "lines"}`,
          oldLine: null,
          newLine: null,
          tokens: null,
        });
      }
      out.push(r);
      continue;
    }
    if (Number.isFinite(r.newLine) && r.newLine > prevNewEnd) prevNewEnd = r.newLine;
    if (Number.isFinite(r.oldLine) && r.oldLine > prevOldEnd) prevOldEnd = r.oldLine;
    out.push(r);
  }

  if (totalSourceLines > prevNewEnd && prevNewEnd > 0) {
    const hiddenCount = totalSourceLines - prevNewEnd;
    out.push({
      kind: "gap",
      gapId: `gap-${gapIdx++}`,
      fromNew: prevNewEnd + 1,
      toNew: totalSourceLines,
      fromOld: prevOldEnd + 1,
      hiddenCount,
      text: `Expand ${hiddenCount} unchanged ${hiddenCount === 1 ? "line" : "lines"}`,
      oldLine: null,
      newLine: null,
      tokens: null,
    });
  }
  return out;
}

export function expandDiffGapInRows(rows, gapId, sourceLines, filePath = "") {
  const list = Array.isArray(rows) ? rows : [];
  const src = Array.isArray(sourceLines) ? sourceLines : [];
  const idx = list.findIndex((r) => r.kind === "gap" && r.gapId === gapId);
  if (idx < 0) return list;

  const gap = list[idx];
  const ext = getFileExt(filePath);
  const isMd = isMarkdownExt(ext);
  let mdState = isMd ? createMarkdownState() : null;

  const expanded = [];
  const fromNew = Math.max(1, Number(gap.fromNew) || 1);
  const toNew = Math.min(src.length, Number(gap.toNew) || 0);
  let oldNum = Math.max(1, Number(gap.fromOld) || fromNew);

  for (let ln = fromNew; ln <= toNew; ln++) {
    const text = src[ln - 1] ?? "";
    const capped = text.length > MAX_DIFF_SYNTAX_LINE_CHARS
      ? text.slice(0, MAX_DIFF_SYNTAX_LINE_CHARS)
      : text;
    let tokens = null;
    if (isMd) {
      tokens = tokenizeMarkdownLine(capped, mdState);
      mdState = advanceMarkdownState(capped, mdState);
    } else if (ext) {
      tokens = tokenizeCodeLine(capped, ext);
    }
    expanded.push({
      kind: "ctx",
      text,
      oldLine: oldNum++,
      newLine: ln,
      tokens,
    });
  }

  return [...list.slice(0, idx), ...expanded, ...list.slice(idx + 1)];
}

// --- Variable-Height Diff Virtualization Math ---

export function buildVariableRowLayout(heights) {
  const list = Array.isArray(heights) ? heights : [];
  const offsets = new Array(list.length);
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    offsets[i] = total;
    const h = Number(list[i]);
    total += Number.isFinite(h) && h > 0 ? h : 20;
  }
  return { heights: list, offsets, totalHeight: total };
}

export function computeVariableWindowSlice(layout, scrollPx, viewportH, overscan = 3) {
  const count = layout?.offsets?.length || 0;
  if (count === 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0, totalHeight: 0, clampedScrollPx: 0 };
  }
  const totalHeight = layout.totalHeight || 0;
  const safeViewportH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 400;
  const maxScroll = Math.max(0, totalHeight - safeViewportH);
  const clampedScrollPx = Math.max(0, Math.min(maxScroll, Number(scrollPx) || 0));

  // Binary search first row whose bottom > clampedScrollPx
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const bottom = layout.offsets[mid] + (layout.heights[mid] || 20);
    if (bottom <= clampedScrollPx) lo = mid + 1;
    else hi = mid;
  }
  const start = Math.max(0, lo - overscan);

  const visibleBottom = clampedScrollPx + safeViewportH;
  let end = lo;
  while (end < count && layout.offsets[end] < visibleBottom) {
    end++;
  }
  end = Math.min(count, end + overscan);

  const topSpacer = layout.offsets[start] || 0;
  const endBottom = end < count ? layout.offsets[end] : totalHeight;
  const bottomSpacer = Math.max(0, totalHeight - endBottom);

  return { start, end, topSpacer, bottomSpacer, totalHeight, clampedScrollPx };
}

export function computeDiffScrollOffsetForRow(layout, rowIndex, viewportH) {
  if (!layout || !Array.isArray(layout.offsets) || rowIndex < 0 || rowIndex >= layout.offsets.length) {
    return 0;
  }
  const safeViewportH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 400;
  const maxScroll = Math.max(0, (layout.totalHeight || 0) - safeViewportH);
  const target = Math.max(0, layout.offsets[rowIndex] - Math.floor(safeViewportH * 0.25));
  return Math.min(maxScroll, target);
}

export function computeDiffScrollbarMetrics(totalHeight, viewportH, scrollPx, minThumbH = 24) {
  const safeTotal = Math.max(0, Number(totalHeight) || 0);
  const safeViewport = Math.max(1, Number(viewportH) || 1);
  if (safeTotal <= safeViewport) {
    return { visible: false, thumbH: safeViewport, thumbTop: 0, maxScroll: 0 };
  }
  const maxScroll = safeTotal - safeViewport;
  const clamped = Math.max(0, Math.min(maxScroll, Number(scrollPx) || 0));
  const thumbH = Math.max(minThumbH, Math.min(safeViewport, Math.round((safeViewport / safeTotal) * safeViewport)));
  const maxThumbTop = Math.max(1, safeViewport - thumbH);
  const thumbTop = Math.round((clamped / maxScroll) * maxThumbTop);
  return { visible: true, thumbH, thumbTop, maxScroll };
}

export function resolveDiffWheelDeltaPx(event, lineStepPx = 24) {
  const rawY = Number(event?.delta_y ?? event?.deltaY ?? 0);
  if (!Number.isFinite(rawY) || rawY === 0) return 0;
  const isPixels = event?.delta_mode === "pixels" || event?.isPixels === true || Math.abs(rawY) >= 12;
  return isPixels ? -rawY : -rawY * lineStepPx;
}

// --- Review Checklist & Fingerprints ---

export function buildPrPairKey(repoRoot, baseRef, prRef) {
  return `${normalizeGitPath(repoRoot)}::${String(baseRef || "").trim()}::${String(prRef || "").trim()}`;
}

export function computePrFileFingerprint(file) {
  if (!file || typeof file !== "object") return "";
  return `${file.status || "M"}|${file.add || 0}|${file.del || 0}|${file.binary ? 1 : 0}|${file.mergeBase || ""}|${file.prHash || ""}|${file.path || ""}`;
}

export function reconcilePrReviewedFiles(reviewedMap, files) {
  const src = reviewedMap && typeof reviewedMap === "object" ? reviewedMap : {};
  const byPath = new Map((Array.isArray(files) ? files : []).map((f) => [f.path, f]));
  const next = {};
  let changed = false;

  for (const [filePath, entry] of Object.entries(src)) {
    const file = byPath.get(filePath);
    if (!file || !entry?.reviewed) {
      changed = true;
      continue;
    }
    const curFp = computePrFileFingerprint(file);
    if (entry.fp && entry.fp !== curFp) {
      changed = true;
      continue;
    }
    next[filePath] = entry;
  }
  return { reviewed: next, changed };
}

export function applyPrFileReviewToggle(reviewedMap, file, nextReviewed, now = Date.now()) {
  const next = { ...(reviewedMap && typeof reviewedMap === "object" ? reviewedMap : {}) };
  if (!file || !file.path) return next;
  if (nextReviewed) {
    next[file.path] = {
      reviewed: true,
      fp: computePrFileFingerprint(file),
      reviewedAt: now,
    };
  } else {
    delete next[file.path];
  }
  return next;
}

export function pickNextUnreviewedPrFile(files, currentPath, reviewedMap) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return null;
  const rev = reviewedMap && typeof reviewedMap === "object" ? reviewedMap : {};
  const curIdx = list.findIndex((f) => f.path === currentPath);
  const start = curIdx >= 0 ? curIdx + 1 : 0;

  for (let offset = 0; offset < list.length; offset++) {
    const idx = (start + offset) % list.length;
    const candidate = list[idx];
    if (candidate.path !== currentPath && !rev[candidate.path]?.reviewed) {
      return candidate;
    }
  }
  return null;
}

export function countPrReviewedFiles(files, reviewedMap) {
  const list = Array.isArray(files) ? files : [];
  const rev = reviewedMap && typeof reviewedMap === "object" ? reviewedMap : {};
  let reviewed = 0;
  for (const f of list) {
    if (rev[f.path]?.reviewed) reviewed++;
  }
  return { reviewed, total: list.length };
}

// --- Inline PR Review Notes & Markdown Formatter ---

export function buildPrCommentKey(filePath, line, side = "new") {
  const normSide = side === "old" ? "old" : "new";
  return `${normalizeGitPath(filePath)}::${normSide}::${Number(line) || 0}`;
}

export function upsertPrNote(notes, note) {
  const list = Array.isArray(notes) ? [...notes] : [];
  if (!note || !note.file || !Number.isFinite(Number(note.line))) return list;
  const text = String(note.text || "").trim();
  const key = buildPrCommentKey(note.file, note.line, note.side);
  const idx = list.findIndex((n) => buildPrCommentKey(n.file, n.line, n.side) === key);

  if (!text) {
    if (idx >= 0) list.splice(idx, 1);
    return list;
  }

  const normalized = {
    key,
    file: normalizeGitPath(note.file),
    line: Number(note.line),
    side: note.side === "old" ? "old" : "new",
    text,
    snippet: typeof note.snippet === "string" ? note.snippet.slice(0, 240) : "",
    ts: Number(note.ts) || Date.now(),
  };

  if (idx >= 0) list[idx] = normalized;
  else list.push(normalized);
  return list;
}

export function removePrNote(notes, key) {
  const list = Array.isArray(notes) ? notes : [];
  return list.filter((n) => buildPrCommentKey(n.file, n.line, n.side) !== key);
}

export function getPrNotesForFile(notes, filePath) {
  const norm = normalizeGitPath(filePath);
  return (Array.isArray(notes) ? notes : []).filter((n) => normalizeGitPath(n.file) === norm);
}

/**
 * Format PR review notes into clean Markdown suitable for both clipboard paste
 * into GitHub/GitLab/Bitbucket and dispatching to an AI agent via `hc send`.
 */
export function formatPrReviewMarkdown({
  repoName = "",
  repoRoot = "",
  prRef = "",
  baseRef = "",
  mergeBase = "",
  notes = [],
} = {}) {
  const list = Array.isArray(notes) ? notes : [];
  if (list.length === 0) return "";

  const byFile = new Map();
  for (const n of list) {
    const f = normalizeGitPath(n.file);
    if (!byFile.has(f)) byFile.set(f, []);
    byFile.get(f).push(n);
  }

  const headerRepo = repoName || basenamePath(repoRoot) || "repository";
  const lines = [
    `## PR Review: \`${prRef || "PR"}\` → \`${baseRef || "base"}\` (${headerRepo})`,
  ];
  if (mergeBase) {
    lines.push(`Merge-base: \`${String(mergeBase).slice(0, 7)}\``);
  }
  lines.push("");

  for (const [file, fileNotes] of byFile.entries()) {
    const sorted = [...fileNotes].sort((a, b) => (a.line - b.line) || a.side.localeCompare(b.side));
    lines.push(`### \`${file}\``);
    for (const n of sorted) {
      const sideLabel = n.side === "old" ? " (removed line)" : "";
      lines.push(`- **Line ${n.line}${sideLabel}:** ${n.text}`);
      if (n.snippet) {
        lines.push(`  > \`${n.snippet.trim()}\``);
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

// --- Viewer & Markdown Preview Helpers ---

export function computePrViewerLoadedKey(diff) {
  if (!diff || !diff.openFileKey) return "";
  return [
    diff.requestSeq || 0,
    diff.openFileKey,
    diff.mergeBase || "",
    diff.prHash || "",
    diff.expanded ? 1 : 0,
  ].join("|");
}

export function formatPrReviewTabTitle(file, prRef = "") {
  const name = basenamePath(file?.path || file?.displayPath || "");
  if (!name) return prRef ? `PR: ${stripRemotePrefix(prRef)}` : "PR Review";
  return `PR: ${name}`;
}

export function resolvePrMarkdownSourceSpec(openFile, mergeBase = "", prRef = "") {
  if (!openFile || !openFile.path) {
    return { available: false, reason: "No file selected" };
  }
  const plan = getDiffMarkdownPlan(openFile.status || "M");
  if (openFile.status === "D") {
    const ref = mergeBase || openFile.mergeBase || "";
    const targetPath = openFile.oldPath || openFile.path;
    if (!ref) return { available: false, reason: "Missing merge-base reference for deleted file" };
    return {
      available: true,
      gitSpec: `${ref}:${targetPath}`,
      noticeBanner: plan.noticeBanner || "Deleted in PR — showing base version before deletion",
    };
  }
  const ref = prRef || openFile.prRef || openFile.prHash || "";
  if (!ref) return { available: false, reason: "Missing PR branch reference" };
  return {
    available: true,
    gitSpec: `${ref}:${openFile.path}`,
    noticeBanner: "",
  };
}

// --- Lead-Terminal-Prioritized Agent Resolver ---

export function findActiveAgentFromList({
  sessionTabId = "",
  flows = {},
  focusedAgent = "",
  allPanes = [],
  allTerminals = [],
  allAgents = [],
} = {}) {
  const agents = Array.isArray(allAgents) ? allAgents : [];
  const terminals = Array.isArray(allTerminals) ? allTerminals : [];
  const panes = Array.isArray(allPanes) ? allPanes : [];
  const isRunner = (item) => item?.labels?.foundryRunner === "true";

  const byAddr = new Map();
  for (const a of agents) {
    if (a?.address) byAddr.set(a.address, a);
  }
  for (const t of terminals) {
    if (t?.address && !byAddr.has(t.address)) byAddr.set(t.address, t);
  }

  // 1. Lead terminal recorded in foundry.flows[sessionTabId]
  const flow = sessionTabId && flows && typeof flows === "object" ? flows[sessionTabId] : null;
  if (flow?.leadTerminal && byAddr.has(flow.leadTerminal)) {
    const lead = byAddr.get(flow.leadTerminal);
    if (!isRunner(lead)) return lead;
  }

  // 2. Focused agent (non-runner)
  if (focusedAgent && byAddr.has(focusedAgent)) {
    const foc = byAddr.get(focusedAgent);
    if (!isRunner(foc)) return foc;
  }

  // 3. Non-runner agent in sessionTabId
  if (sessionTabId) {
    const tabPaneIds = new Set(panes.filter((p) => p?.tab === sessionTabId && !p?.mod).map((p) => p.terminal || p.id).filter(Boolean));
    const tabAgent = agents.find((a) => !isRunner(a) && (a.tab === sessionTabId || tabPaneIds.has(a.terminal) || tabPaneIds.has(a.address)));
    if (tabAgent) return tabAgent;
  }

  // 4. First non-runner agent globally
  const nonRunner = agents.find((a) => !isRunner(a));
  if (nonRunner) return nonRunner;

  return agents[0] || null;
}

// --- File-Type Icon Resolution ---

const FILE_TYPE_EXT_MAP = {
  js: { kind: "javascript", colorKey: "yellow" },
  mjs: { kind: "javascript", colorKey: "yellow" },
  cjs: { kind: "javascript", colorKey: "yellow" },
  jsx: { kind: "react", colorKey: "cyan" },
  ts: { kind: "typescript", colorKey: "accent" },
  mts: { kind: "typescript", colorKey: "accent" },
  tsx: { kind: "react", colorKey: "cyan" },
  json: { kind: "json", colorKey: "yellow" },
  md: { kind: "markdown", colorKey: "accent" },
  mdx: { kind: "markdown", colorKey: "accent" },
  py: { kind: "python", colorKey: "accent" },
  rs: { kind: "code", colorKey: "red" },
  go: { kind: "code", colorKey: "cyan" },
  java: { kind: "java", colorKey: "red" },
  kt: { kind: "kotlin", colorKey: "magenta" },
  css: { kind: "css", colorKey: "accent" },
  scss: { kind: "css", colorKey: "magenta" },
  html: { kind: "html", colorKey: "red" },
  yml: { kind: "yaml", colorKey: "magenta" },
  yaml: { kind: "yaml", colorKey: "magenta" },
  toml: { kind: "settings", colorKey: "yellow" },
  sh: { kind: "shell", colorKey: "green" },
  bash: { kind: "shell", colorKey: "green" },
  zsh: { kind: "shell", colorKey: "green" },
  sql: { kind: "database", colorKey: "yellow" },
  svg: { kind: "image", colorKey: "magenta" },
  png: { kind: "image", colorKey: "magenta" },
  jpg: { kind: "image", colorKey: "magenta" },
  webp: { kind: "image", colorKey: "magenta" },
  lock: { kind: "lock", colorKey: "muted" },
};

export function resolvePrFileIconSpec(filePath) {
  const base = basenamePath(filePath).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return { kind: "docker", path: "mods/pr-review/icons/file-types/docker.svg", colorKey: "accent" };
  }
  if (base === ".gitignore" || base === ".gitattributes") {
    return { kind: "git", path: "mods/pr-review/icons/file-types/git.svg", colorKey: "red" };
  }
  const ext = getFileExt(filePath);
  const spec = FILE_TYPE_EXT_MAP[ext];
  if (spec) {
    return {
      kind: spec.kind,
      path: `mods/pr-review/icons/file-types/${spec.kind}.svg`,
      colorKey: spec.colorKey,
    };
  }
  return {
    kind: "file",
    path: "mods/pr-review/icons/file-types/file.svg",
    colorKey: "muted",
  };
}
