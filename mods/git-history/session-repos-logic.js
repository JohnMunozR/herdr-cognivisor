// Canonical zero-UI session repository scoping, two-phase targeted candidate selection,
// and per-tab Git worktree isolation engine shared across files-search, changes-review, and git-history.
// Keep this module strictly free of gpui-kit, gpui-base, and herdr imports.

export const READ_GIT_FLAGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.autoRefreshIndex=false",
];

export const BASE_BRANCH_NAMES = new Set([
  "main",
  "master",
  "development",
  "develop",
  "release",
  "ci",
  "HEAD",
  "",
]);

export const SMALL_WORKSPACE_REPO_CAP = 6;
export const MAX_SIBLING_HEAD_PROBES = 250;
export const WORKTREE_MAIN_OVERRIDE = "__main__";

export function normPathStr(p) {
  const s = String(p || "").replace(/\\/g, "/");
  if (s === "/") return "/";
  return s.replace(/\/+$/, "");
}

export function normCmpStr(p, isWindows = false) {
  const n = normPathStr(p);
  return isWindows ? n.toLowerCase() : n;
}

export function isSameOrChildPath(child, parent, isWindows = false) {
  const c = normCmpStr(child, isWindows);
  const p = normCmpStr(parent, isWindows);
  if (!c || !p) return false;
  return c === p || c.startsWith(p + "/");
}

function isWindowsDrivePath(normPath) {
  return /^[a-zA-Z]:\//.test(String(normPath || "")) || /^[a-zA-Z]:$/.test(String(normPath || ""));
}

function joinPathSegs(base, ...parts) {
  let out = String(base || "").replace(/\\/g, "/");
  for (const part of parts) {
    const clean = String(part || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean) continue;
    if (!out) out = clean;
    else if (out.endsWith("/")) out += clean;
    else out += "/" + clean;
  }
  return out;
}

function escapeRegexLiteral(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripAnsiEscapes(text) {
  return String(text || "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function direntIsDirectory(entry) {
  return typeof entry?.isDirectory === "function"
    ? Boolean(entry.isDirectory())
    : Boolean(entry?.isDirectory);
}

/**
 * Parse a branch name from raw `.git/HEAD` content (`ref: refs/heads/<branch>`).
 * Returns `""` for detached HEAD commits or invalid inputs.
 */
export function parseGitHeadBranch(headContent) {
  const m = String(headContent || "").match(/^\s*ref:\s*refs\/heads\/(.+?)\s*$/m);
  return m ? m[1].trim() : "";
}

/**
 * Resolve `rawTarget` against `baseDir` with pure cross-platform `/` normalization,
 * collapsing `.` and `..` segments cleanly for POSIX, Windows drive (`C:/...`), and UNC (`//...`) paths.
 */
export function resolveNormalizedPath(baseDir, rawTarget) {
  const cleanTarget = String(rawTarget || "").trim().replace(/\\/g, "/");
  if (!cleanTarget) return normPathStr(baseDir);

  let combined;
  if (/^(?:[a-zA-Z]:\/|\/|\/\/)/.test(cleanTarget)) {
    combined = cleanTarget;
  } else {
    const cleanBase = normPathStr(baseDir);
    combined = cleanBase ? `${cleanBase}/${cleanTarget}` : cleanTarget;
  }

  let prefix = "";
  let rest = combined;
  const uncMatch = rest.match(/^(\/\/[^/]+\/[^/]+)(?:\/(.*))?$/);
  const driveMatch = !uncMatch ? rest.match(/^([a-zA-Z]:)(?:\/(.*))?$/) : null;
  if (uncMatch) {
    prefix = uncMatch[1];
    rest = uncMatch[2] || "";
  } else if (driveMatch) {
    prefix = driveMatch[1];
    rest = driveMatch[2] || "";
  } else if (rest.startsWith("/")) {
    prefix = "/";
    rest = rest.slice(1);
  }

  const stack = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!prefix) {
        stack.push("..");
      }
    } else {
      stack.push(part);
    }
  }

  if (prefix === "/") return `/${stack.join("/")}`;
  if (prefix) return stack.length > 0 ? `${prefix}/${stack.join("/")}` : prefix;
  return stack.join("/");
}

/**
 * Resolve the actual gitdir path from a `.git` worktree/submodule file (`gitdir: <path>`).
 * Supports POSIX paths, Windows drive/UNC paths, and relative paths resolved against `repoRoot`.
 */
export function resolveGitDirPath(repoRoot, gitFileContent) {
  const m = String(gitFileContent || "").match(/^\s*gitdir:\s*(.+?)\s*$/mi);
  if (!m) return "";
  const rawTarget = m[1].trim();
  if (!rawTarget) return "";
  if (/^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(rawTarget)) {
    return rawTarget;
  }
  return repoRoot ? resolveNormalizedPath(repoRoot, rawTarget) : rawTarget;
}

/**
 * Read a local repository's checked-out branch directly from `.git/HEAD` (or linked worktree
 * `gitdir:` target) without spawning a `git` subprocess. Returns `""` on detached HEAD or error.
 */
export async function readLocalGitHeadBranch(repoRoot, fsDeps) {
  if (!repoRoot) return "";
  const reader = typeof fsDeps?.readFile === "function" ? fsDeps.readFile : null;
  if (!reader) return "";
  const rootStr = String(repoRoot);
  try {
    const rawHead = await reader(joinPathSegs(rootStr, ".git", "HEAD"), "utf8");
    return parseGitHeadBranch(typeof rawHead === "string" ? rawHead : String(rawHead || ""));
  } catch {
    // `.git` may be a worktree/submodule pointer file (`gitdir: ...`) instead of a directory.
  }
  try {
    const rawPointer = await reader(joinPathSegs(rootStr, ".git"), "utf8");
    const gitDir = resolveGitDirPath(rootStr, typeof rawPointer === "string" ? rawPointer : String(rawPointer || ""));
    if (!gitDir) return "";
    const rawHead = await reader(joinPathSegs(gitDir, "HEAD"), "utf8");
    return parseGitHeadBranch(typeof rawHead === "string" ? rawHead : String(rawHead || ""));
  } catch {
    return "";
  }
}

/**
 * Parse the main repository root from a resolved linked-worktree gitdir path
 * (e.g. `/repos/app/.git/worktrees/feat-x` -> `{ isWorktree: true, mainRepoRoot: "/repos/app", worktreeName: "feat-x", worktreeGitDir }`).
 * Returns `null` for non-worktree gitdirs (such as submodules under `.git/modules/...`).
 */
export function parseWorktreeMainRepoFromGitDir(gitDirPath) {
  const norm = normPathStr(gitDirPath);
  if (!norm) return null;
  const stdMatch = norm.match(/^(.+)\/\.git\/worktrees\/([^/]+)$/i);
  if (stdMatch) {
    return {
      isWorktree: true,
      mainRepoRoot: normPathStr(stdMatch[1]),
      worktreeName: stdMatch[2],
      worktreeGitDir: norm,
    };
  }
  const bareMatch = norm.match(/^(.+)\/worktrees\/([^/]+)$/i);
  if (bareMatch && !bareMatch[1].toLowerCase().endsWith("/.git")) {
    return {
      isWorktree: true,
      mainRepoRoot: normPathStr(bareMatch[1]),
      worktreeName: bareMatch[2],
      worktreeGitDir: norm,
    };
  }
  return null;
}

/**
 * Inspect `<repoRoot>/.git` without spawning `git` to determine whether `repoRoot` is a linked
 * Git worktree and, if so, resolve its `mainRepoRoot` and `worktreeGitDir`.
 */
export async function inspectLocalGitWorktreeMeta(repoRoot, fsDeps) {
  const normRoot = normPathStr(repoRoot);
  if (!normRoot) {
    return { isWorktree: false, mainRepoRoot: "", worktreeName: "", worktreeGitDir: "" };
  }
  const reader = typeof fsDeps?.readFile === "function" ? fsDeps.readFile : null;
  if (!reader) {
    return { isWorktree: false, mainRepoRoot: normRoot, worktreeName: "", worktreeGitDir: "" };
  }
  try {
    const rawPointer = await reader(joinPathSegs(repoRoot, ".git"), "utf8");
    const m = String(rawPointer || "").match(/^\s*gitdir:\s*(.+?)\s*$/mi);
    if (!m) {
      return { isWorktree: false, mainRepoRoot: normRoot, worktreeName: "", worktreeGitDir: "" };
    }
    const resolvedGitDir = resolveNormalizedPath(normRoot, m[1].trim());
    const parsed = parseWorktreeMainRepoFromGitDir(resolvedGitDir);
    if (parsed && parsed.mainRepoRoot) {
      return parsed;
    }
    return { isWorktree: false, mainRepoRoot: normRoot, worktreeName: "", worktreeGitDir: resolvedGitDir };
  } catch {
    return { isWorktree: false, mainRepoRoot: normRoot, worktreeName: "", worktreeGitDir: "" };
  }
}

/**
 * Discover all existing linked Git worktrees registered under `<mainRepoRoot>/.git/worktrees`
 * using direct filesystem reads (zero `git` subprocess spawns).
 */
export async function readLocalLinkedWorktrees(mainRepoRoot, fsDeps) {
  const normMain = normPathStr(mainRepoRoot);
  if (!normMain) return [];
  const dirReader = typeof fsDeps?.readdir === "function" ? fsDeps.readdir : null;
  const fileReader = typeof fsDeps?.readFile === "function" ? fsDeps.readFile : null;
  const statFn = typeof fsDeps?.stat === "function" ? fsDeps.stat : null;
  const existsFn = typeof fsDeps?.exists === "function" ? fsDeps.exists : null;
  if (!dirReader || !fileReader) return [];

  const worktreesBase = joinPathSegs(mainRepoRoot, ".git", "worktrees");
  let entries;
  try {
    entries = await dirReader(worktreesBase, { withFileTypes: true });
  } catch {
    return [];
  }
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const results = [];
  const seenRoots = new Set();
  const isWin = isWindowsDrivePath(normMain);

  for (const entry of entries) {
    const wtName = typeof entry === "string" ? entry : (direntIsDirectory(entry) ? entry.name : "");
    if (!wtName || wtName === "." || wtName === "..") continue;
    const wtMetaDir = joinPathSegs(worktreesBase, wtName);
    const gitdirFile = joinPathSegs(wtMetaDir, "gitdir");
    let rawGitdir = "";
    try {
      rawGitdir = String(await fileReader(gitdirFile, "utf8") || "").trim();
    } catch {
      continue;
    }
    if (!rawGitdir) continue;
    const resolvedGitFile = resolveNormalizedPath(normPathStr(wtMetaDir), rawGitdir);
    const wtRoot = resolvedGitFile.replace(/\/\.git$/i, "");
    const normWtRoot = normPathStr(wtRoot);
    const cmpWtRoot = normCmpStr(normWtRoot, isWin);
    if (!normWtRoot || !cmpWtRoot || cmpWtRoot === normCmpStr(normMain, isWin) || seenRoots.has(cmpWtRoot)) {
      continue;
    }

    let existsOnDisk = false;
    if (statFn) {
      try {
        existsOnDisk = Boolean(await statFn(normWtRoot));
      } catch {
        existsOnDisk = false;
      }
    } else if (existsFn) {
      try {
        existsOnDisk = Boolean(await existsFn(normWtRoot));
      } catch {
        existsOnDisk = false;
      }
    } else {
      existsOnDisk = true;
    }
    if (!existsOnDisk) continue;

    let branch = "";
    try {
      const rawHead = await fileReader(joinPathSegs(wtMetaDir, "HEAD"), "utf8");
      branch = parseGitHeadBranch(typeof rawHead === "string" ? rawHead : String(rawHead || ""));
    } catch {
      branch = "";
    }

    let createdAtMs = 0;
    if (statFn) {
      try {
        const st = await statFn(gitdirFile);
        const birth = Number(st?.birthtimeMs || 0);
        const mtime = Number(st?.mtimeMs || 0);
        createdAtMs = Number.isFinite(birth) && birth > 0 ? birth : (Number.isFinite(mtime) && mtime > 0 ? mtime : 0);
      } catch {
        createdAtMs = 0;
      }
    }

    seenRoots.add(cmpWtRoot);
    const name = normWtRoot.split("/").filter(Boolean).pop() || wtName;
    results.push({
      root: normWtRoot,
      name,
      worktreeName: wtName,
      mainRepoRoot: normMain,
      worktreeGitDir: normPathStr(wtMetaDir),
      branch,
      createdAtMs,
    });
  }

  return results;
}

/**
 * Parse lock-free `git worktree list --porcelain` output (used as SSH fallback when local
 * filesystem inspection is unavailable). Returns `{ mainRepoRoot, worktrees }`.
 */
export function parseGitWorktreeListPorcelain(stdout) {
  const text = String(stdout || "");
  if (!text.trim()) return { mainRepoRoot: "", worktrees: [] };
  const blocks = text.split(/\r?\n\r?\n+/).map((b) => b.trim()).filter(Boolean);
  const parsed = [];
  for (const block of blocks) {
    let root = "";
    let branch = "";
    let prunable = false;
    let bare = false;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        root = normPathStr(line.slice("worktree ".length).trim());
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      } else if (line === "bare") {
        bare = true;
      }
    }
    if (root) parsed.push({ root, branch, prunable, bare });
  }
  if (parsed.length === 0) return { mainRepoRoot: "", worktrees: [] };
  const mainRepoRoot = parsed[0].root;
  const worktrees = [];
  for (let i = 1; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (item.prunable || item.bare) continue;
    const name = item.root.split("/").filter(Boolean).pop() || `worktree-${i}`;
    worktrees.push({
      root: item.root,
      name,
      worktreeName: name,
      mainRepoRoot,
      worktreeGitDir: "",
      branch: item.branch,
      createdAtMs: 0,
    });
  }
  return { mainRepoRoot, worktrees };
}

function tokenizeSimpleShellArgs(argStr) {
  const tokens = [];
  const s = String(argStr || "");
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i += 1;
    if (i >= s.length) break;
    let tok = "";
    const ch = s[i];
    if (ch === "\"" || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < s.length && s[i] !== quote) {
        if (quote === "\"" && s[i] === "\\" && i + 1 < s.length && (s[i + 1] === "\"" || s[i + 1] === "\\")) {
          i += 1;
        }
        tok += s[i];
        i += 1;
      }
      if (i < s.length && s[i] === quote) i += 1;
    } else {
      while (i < s.length && !/\s/.test(s[i])) {
        if (s[i] === ";" || s[i] === "&" || s[i] === "|") break;
        tok += s[i];
        i += 1;
      }
      if (!tok && (s[i] === ";" || s[i] === "&" || s[i] === "|")) break;
    }
    if (tok) tokens.push(tok);
    if (i < s.length && (s[i] === ";" || s[i] === "&" || s[i] === "|")) break;
  }
  return tokens;
}

const WORKTREE_ADD_FLAGS_WITH_VALUE = new Set(["-b", "-B", "--reason", "--orphan"]);

/**
 * Extract target path(s) from `git worktree add [options] <path>` invocations in a session
 * terminal transcript, supporting `-C <dir>`, `-b/-B <branch>`, quoted paths, and Windows separators.
 * Returns `{ path, gitCwd }[]` in chronological order (oldest -> newest).
 */
export function extractWorktreeAddTargetsFromTranscript(transcript) {
  if (typeof transcript !== "string" || !transcript) return [];
  const clean = stripAnsiEscapes(transcript);
  if (!clean) return [];
  const matches = [];
  const cmdRe = /\bgit\s+([^\r\n;|&]*?\bworktree\s+add\b[^\r\n;|&]*)/gi;
  let m;
  while ((m = cmdRe.exec(clean)) !== null) {
    const tokens = tokenizeSimpleShellArgs(m[1]);
    let gitCwd = "";
    let addIdx = -1;
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i] === "-C" && i + 1 < tokens.length) {
        gitCwd = tokens[i + 1];
        i += 1;
        continue;
      }
      if (tokens[i].toLowerCase() === "worktree" && tokens[i + 1]?.toLowerCase() === "add") {
        addIdx = i + 2;
        break;
      }
    }
    if (addIdx < 0) continue;
    let targetPath = "";
    for (let i = addIdx; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (t === "--") {
        targetPath = tokens[i + 1] || "";
        break;
      }
      if (WORKTREE_ADD_FLAGS_WITH_VALUE.has(t)) {
        i += 1;
        continue;
      }
      if (t.startsWith("-")) continue;
      targetPath = t;
      break;
    }
    if (targetPath) {
      matches.push({ path: targetPath, gitCwd });
    }
  }
  return matches;
}

export const MAX_TRANSCRIPT_MATCH_CHARS = 65_536;

/**
 * Normalize a terminal transcript once for bounded, zero-OOM token matching.
 * Clamps to the trailing `MAX_TRANSCRIPT_MATCH_CHARS` characters so multi-megabyte
 * terminal dumps never exhaust QuickJS heap when checking dozens of sibling repos.
 */
export function normalizeTranscriptForMatching(transcript, isWindows = false, maxChars = MAX_TRANSCRIPT_MATCH_CHARS) {
  if (!transcript) return "";
  let s = String(transcript);
  if (s.length > maxChars) {
    s = s.slice(s.length - maxChars);
  }
  if (s.includes("\\")) {
    s = s.replace(/\\/g, "/");
  }
  return isWindows ? s.toLowerCase() : s;
}

function isBoundaryBefore(ch) {
  return (
    ch === " " || ch === "\t" || ch === "\n" || ch === "\r" ||
    ch === "\"" || ch === "'" || ch === "`" || ch === "(" || ch === ":" || ch === "/"
  );
}

function isBoundaryAfter(ch, allowSlash = true, allowQuestionDot = false) {
  if (
    ch === " " || ch === "\t" || ch === "\n" || ch === "\r" ||
    ch === "\"" || ch === "'" || ch === "`" || ch === ")" || ch === "," || ch === ":"
  ) {
    return true;
  }
  if (allowSlash && ch === "/") return true;
  if (allowQuestionDot && (ch === "?" || ch === ".")) return true;
  return false;
}

export function includesBoundedToken(haystack, needle, { allowSlashAfter = true, allowQuestionDotAfter = false } = {}) {
  if (!haystack || !needle) return false;
  const nLen = needle.length;
  const hLen = haystack.length;
  let pos = haystack.indexOf(needle, 0);
  while (pos !== -1) {
    const okBefore = pos === 0 || isBoundaryBefore(haystack[pos - 1]);
    const end = pos + nLen;
    const okAfter = end === hLen || isBoundaryAfter(haystack[end], allowSlashAfter, allowQuestionDotAfter);
    if (okBefore && okAfter) return true;
    pos = haystack.indexOf(needle, pos + 1);
  }
  return false;
}

/**
 * Return true when a service (`root`, `relPath`, or `name`) is mentioned in a terminal transcript.
 * Uses bounded string matching (zero per-repo RegExp compilation) to prevent QuickJS OOM.
 */
export function serviceMentionedInTranscript(service, transcript, isWindows = false, preNormalized = false) {
  if (!service || !transcript) return false;
  const tr = preNormalized ? String(transcript) : normalizeTranscriptForMatching(transcript, isWindows);
  if (!tr) return false;
  const cmpRoot = normCmpStr(service.root, isWindows);
  if (cmpRoot && tr.includes(cmpRoot)) return true;
  const cmpRel = isWindows ? String(service.relPath || "").trim().toLowerCase() : String(service.relPath || "").trim();
  if (cmpRel && cmpRel.length >= 2 && includesBoundedToken(tr, cmpRel, { allowSlashAfter: true })) {
    return true;
  }
  const cmpName = isWindows ? String(service.name || "").trim().toLowerCase() : String(service.name || "").trim();
  if (cmpName && cmpName.length >= 3 && includesBoundedToken(tr, cmpName, { allowSlashAfter: true })) {
    return true;
  }
  return false;
}

function worktreeMentionedWithPathCue(wt, mainRepoRoot, transcript, isWindows = false) {
  if (!wt?.root || !transcript) return false;
  const rawTr = String(transcript).replace(/\\/g, "/");
  const tr = isWindows ? rawTr.toLowerCase() : rawTr;
  const normRoot = normPathStr(wt.root);
  const cmpRoot = isWindows ? normRoot.toLowerCase() : normRoot;
  if (cmpRoot && tr.includes(`${cmpRoot}/`)) return true;

  const normMain = normPathStr(mainRepoRoot);
  const cmpMain = isWindows ? normMain.toLowerCase() : normMain;
  if (cmpMain && cmpRoot.startsWith(cmpMain + "/")) {
    const relFromMain = cmpRoot.slice(cmpMain.length + 1);
    if (relFromMain.length >= 2) {
      const relRe = new RegExp(`(?:^|[\\s"'\`(:\\/])${escapeRegexLiteral(relFromMain)}(?:\\/|\\s|"|'|\`|$)`);
      if (relRe.test(tr)) return true;
    }
  }

  const cmpName = isWindows ? String(wt.name || "").toLowerCase() : String(wt.name || "");
  if (cmpName && cmpName.length >= 3) {
    const nameWithSlashRe = new RegExp(`(?:^|[\\s"'\`(:\\/])${escapeRegexLiteral(cmpName)}\\/`);
    if (nameWithSlashRe.test(tr)) return true;
  }
  return false;
}

/**
 * Resolve per-tab Git worktree bindings and main-repo shadowing so a session working inside a
 * linked Git worktree focuses ONLY on that worktree and never leaks concurrent edits made
 * by another agent in the main repository checkout.
 */
export function resolveSessionWorktreeBindings({
  workspaceRoot = "",
  paneCwds = [],
  transcript = "",
  linkedWorktreesByMain = null,
  workspaceWorktreeMeta = null,
  persistedBindings = null,
  sessionStartedAt = 0,
  isWindows = false,
} = {}) {
  const activeBindings = new Map();
  const shadowedMainRoots = new Set();
  const activeWorktreeRoots = new Set();
  const nextPersistedBindings = {};

  const normWs = normPathStr(workspaceRoot);
  const cmpWs = normCmpStr(normWs, isWindows);
  const normPaneCwds = (Array.isArray(paneCwds) ? paneCwds : []).map((c) => normPathStr(c)).filter(Boolean);
  const rawPersisted = persistedBindings && typeof persistedBindings === "object" && !Array.isArray(persistedBindings)
    ? persistedBindings
    : {};
  const persistedByCmpMain = new Map();
  for (const [k, v] of Object.entries(rawPersisted)) {
    const normK = normPathStr(k);
    const cmpK = normCmpStr(normK, isWindows);
    if (!cmpK || !v || typeof v !== "object") continue;
    persistedByCmpMain.set(cmpK, {
      mainRepoRoot: normK,
      root: v.root === WORKTREE_MAIN_OVERRIDE ? WORKTREE_MAIN_OVERRIDE : normPathStr(v.root),
      mode: v.mode === "manual" ? "manual" : "auto",
    });
  }

  // Case 1: Workspace root itself is a linked worktree -> always shadow its main repository.
  if (workspaceWorktreeMeta?.isWorktree && workspaceWorktreeMeta.mainRepoRoot && normWs) {
    const mainNorm = normPathStr(workspaceWorktreeMeta.mainRepoRoot);
    const cmpMain = normCmpStr(mainNorm, isWindows);
    if (cmpMain && cmpMain !== cmpWs) {
      const selfWt = {
        root: normWs,
        name: normWs.split("/").filter(Boolean).pop() || workspaceWorktreeMeta.worktreeName || "worktree",
        worktreeName: workspaceWorktreeMeta.worktreeName || "",
        mainRepoRoot: mainNorm,
        worktreeGitDir: normPathStr(workspaceWorktreeMeta.worktreeGitDir || ""),
        branch: "",
        createdAtMs: 0,
      };
      activeBindings.set(cmpMain, { mainRepoRoot: mainNorm, worktree: selfWt, source: "workspace", mode: "workspace" });
      shadowedMainRoots.add(cmpMain);
      activeWorktreeRoots.add(cmpWs);
    }
  }

  const addTargets = transcript ? extractWorktreeAddTargetsFromTranscript(transcript) : [];
  const mapEntries = linkedWorktreesByMain instanceof Map
    ? Array.from(linkedWorktreesByMain.entries())
    : (linkedWorktreesByMain && typeof linkedWorktreesByMain === "object" ? Object.entries(linkedWorktreesByMain) : []);

  for (const [rawMainKey, rawList] of mapEntries) {
    const worktrees = Array.isArray(rawList) ? rawList.filter((w) => Boolean(w?.root)) : [];
    if (worktrees.length === 0) continue;
    const mainNorm = normPathStr(worktrees[0].mainRepoRoot || rawMainKey);
    const cmpMain = normCmpStr(mainNorm, isWindows);
    if (!cmpMain || activeBindings.has(cmpMain)) continue;

    const findWtByRoot = (targetRoot) => {
      const cmpTarget = normCmpStr(targetRoot, isWindows);
      if (!cmpTarget) return null;
      return worktrees.find((w) => normCmpStr(w.root, isWindows) === cmpTarget) || null;
    };

    const persisted = persistedByCmpMain.get(cmpMain) || null;

    if (persisted?.mode === "manual") {
      if (persisted.root === WORKTREE_MAIN_OVERRIDE) {
        nextPersistedBindings[mainNorm] = { root: WORKTREE_MAIN_OVERRIDE, mode: "manual" };
        continue;
      }
      const manualWt = findWtByRoot(persisted.root);
      if (manualWt) {
        activeBindings.set(cmpMain, { mainRepoRoot: mainNorm, worktree: manualWt, source: "manual", mode: "manual" });
        shadowedMainRoots.add(cmpMain);
        activeWorktreeRoots.add(normCmpStr(manualWt.root, isWindows));
        nextPersistedBindings[mainNorm] = { root: normPathStr(manualWt.root), mode: "manual" };
        continue;
      }
    }

    let matchedWt = null;
    let matchedSource = "";
    for (const cwd of normPaneCwds) {
      const found = worktrees.find((w) => isSameOrChildPath(cwd, w.root, isWindows));
      if (found) {
        matchedWt = found;
        matchedSource = "paneCwd";
        break;
      }
    }

    if (!matchedWt && addTargets.length > 0) {
      for (let i = addTargets.length - 1; i >= 0; i -= 1) {
        const entry = addTargets[i];
        const baseCandidates = [];
        if (entry.gitCwd) baseCandidates.push(resolveNormalizedPath(mainNorm, entry.gitCwd));
        baseCandidates.push(mainNorm);
        for (const cwd of normPaneCwds) baseCandidates.push(cwd);
        for (const base of baseCandidates) {
          const resolved = resolveNormalizedPath(base, entry.path);
          const found = findWtByRoot(resolved);
          if (found) {
            matchedWt = found;
            matchedSource = "transcriptAdd";
            break;
          }
        }
        if (matchedWt) break;
      }
    }

    if (!matchedWt && persisted?.mode === "auto" && persisted.root && persisted.root !== WORKTREE_MAIN_OVERRIDE) {
      const prevWt = findWtByRoot(persisted.root);
      if (prevWt) {
        matchedWt = prevWt;
        matchedSource = "persisted";
      }
    }

    if (!matchedWt && transcript) {
      const startedAtNum = Number(sessionStartedAt || 0);
      const refMatches = [];
      for (const w of worktrees) {
        const hasPathCue = worktreeMentionedWithPathCue(w, mainNorm, transcript, isWindows);
        const mentioned = hasPathCue || serviceMentionedInTranscript(w, transcript, isWindows);
        if (!mentioned) continue;
        const createdDuringSession = Boolean(
          startedAtNum > 0 &&
          Number(w.createdAtMs || 0) > 0 &&
          Number(w.createdAtMs) >= (startedAtNum - 60_000),
        );
        if (createdDuringSession || hasPathCue) {
          refMatches.push({ wt: w, createdDuringSession, hasPathCue });
        }
      }
      if (refMatches.length === 1) {
        matchedWt = refMatches[0].wt;
        matchedSource = "transcriptRef";
      } else if (refMatches.length > 1) {
        const recent = refMatches.filter((r) => r.createdDuringSession);
        if (recent.length === 1) {
          matchedWt = recent[0].wt;
          matchedSource = "transcriptRef";
        }
      }
    }

    if (matchedWt) {
      activeBindings.set(cmpMain, { mainRepoRoot: mainNorm, worktree: matchedWt, source: matchedSource, mode: "auto" });
      shadowedMainRoots.add(cmpMain);
      activeWorktreeRoots.add(normCmpStr(matchedWt.root, isWindows));
      nextPersistedBindings[mainNorm] = { root: normPathStr(matchedWt.root), mode: "auto" };
    }
  }

  return {
    activeBindings,
    shadowedMainRoots,
    activeWorktreeRoots,
    nextPersistedBindings,
  };
}

/**
 * Collect active non-base feature branches from the workspace root, active tab panes,
 * and active linked worktrees.
 */
export function collectActiveFeatureBranches(
  serviceResults,
  { workspaceRoot = "", paneCwds = [], activeWorktreeRoots = null, isWindows = false } = {},
) {
  const active = new Set();
  const cmpWs = workspaceRoot ? normCmpStr(workspaceRoot, isWindows) : "";
  const normCwds = (Array.isArray(paneCwds) ? paneCwds : []).map((c) => normPathStr(c)).filter(Boolean);
  const activeWtSet = new Set(
    (activeWorktreeRoots ? Array.from(activeWorktreeRoots) : []).map((r) => normCmpStr(r, isWindows)).filter(Boolean),
  );
  for (const res of Array.isArray(serviceResults) ? serviceResults : []) {
    if (!res || res.error) continue;
    const branch = String(res.branch || res.service?.branch || "").trim();
    if (!branch || BASE_BRANCH_NAMES.has(branch)) continue;
    const normRoot = normPathStr(res.service?.root);
    if (!normRoot) continue;
    const cmpRoot = normCmpStr(normRoot, isWindows);
    const inWs = Boolean(cmpWs && cmpRoot === cmpWs);
    const inCwd = normCwds.some((c) => isSameOrChildPath(c, normRoot, isWindows));
    const inWt = Boolean(cmpRoot && activeWtSet.has(cmpRoot));
    if (inWs || inCwd || inWt) {
      active.add(branch);
    }
  }
  return active;
}

/**
 * Return true when `branch` is a non-base feature branch present in `activeFeatureBranches`.
 */
export function isMatchingFeatureBranch(branch, activeFeatureBranches) {
  const clean = String(branch || "").trim();
  if (!clean || BASE_BRANCH_NAMES.has(clean)) return false;
  if (!activeFeatureBranches || typeof activeFeatureBranches.has !== "function") return false;
  return activeFeatureBranches.has(clean);
}

/**
 * Run an async worker across `items` with a bounded worker pool while preserving input order
 * and aborting launches immediately whenever `isStale()` turns true or `opts.budgetMs` expires.
 */
export async function runWithConcurrency(items, concurrency, workerFn, isStale = null, opts = null) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(list.length, Math.trunc(Number(concurrency) || 1)));
  const budgetMs = Number.isFinite(Number(opts?.budgetMs)) && Number(opts.budgetMs) > 0
    ? Number(opts.budgetMs)
    : 0;
  const minCompleted = Number.isFinite(Number(opts?.minCompleted)) && Number(opts.minCompleted) > 0
    ? Math.trunc(Number(opts.minCompleted))
    : 0;
  const nowFn = typeof opts?.nowFn === "function" ? opts.nowFn : Date.now;
  const startedAt = budgetMs > 0 ? nowFn() : 0;
  const results = new Array(list.length);
  let nextIdx = 0;
  let completedCount = 0;

  const budgetExceeded = () => (
    budgetMs > 0 &&
    completedCount >= minCompleted &&
    (nowFn() - startedAt) >= budgetMs
  );

  const worker = async () => {
    while (true) {
      if (typeof isStale === "function" && isStale()) return;
      if (budgetExceeded()) return;
      const idx = nextIdx;
      if (idx >= list.length) return;
      nextIdx += 1;
      results[idx] = await workerFn(list[idx], idx);
      completedCount += 1;
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

/**
 * Partition discovered candidate repositories into:
 * - `corePrimary`: active worktrees, `workspaceRoot` repo, and active tab `paneCwds` (rank 0-1).
 * - `secondaryPrimary`: restored `sessionRepos` (dirty/ahead ordered first) and small-container
 *   children `<= smallWorkspaceCap` (rank 2-3).
 * - `primary`: combined ordered `corePrimary + secondaryPrimary`.
 * - `deferred`: sibling/extra repositories that MUST NOT spawn `git` unless matched in Phase 2.
 * Shadowed main repositories (`shadowedMainRoots`) are excluded completely.
 */
export function selectSnapshotCandidateRepos(
  candidateServices,
  {
    workspaceRoot = "",
    paneCwds = [],
    sessionRepos = [],
    activeWorktreeRoots = null,
    shadowedMainRoots = null,
    isWindows = false,
    smallWorkspaceCap = SMALL_WORKSPACE_REPO_CAP,
  } = {},
) {
  const list = Array.isArray(candidateServices) ? candidateServices.filter((s) => Boolean(s?.root)) : [];
  if (list.length === 0) return { primary: [], corePrimary: [], secondaryPrimary: [], deferred: [] };

  const cmpWs = workspaceRoot ? normCmpStr(workspaceRoot, isWindows) : "";
  const normCwds = (Array.isArray(paneCwds) ? paneCwds : []).map((c) => normPathStr(c)).filter(Boolean);
  const sessionRepoSet = new Set(
    (Array.isArray(sessionRepos) ? sessionRepos : []).map((r) => normCmpStr(r, isWindows)).filter(Boolean),
  );
  const activeWtSet = new Set(
    (activeWorktreeRoots ? Array.from(activeWorktreeRoots) : []).map((r) => normCmpStr(r, isWindows)).filter(Boolean),
  );
  const shadowedSet = new Set(
    (shadowedMainRoots ? Array.from(shadowedMainRoots) : []).map((r) => normCmpStr(r, isWindows)).filter(Boolean),
  );
  const cap = Number.isFinite(Number(smallWorkspaceCap)) && Number(smallWorkspaceCap) >= 0
    ? Math.trunc(Number(smallWorkspaceCap))
    : SMALL_WORKSPACE_REPO_CAP;

  let hasWorkspaceRootRepo = false;
  let nonSiblingCount = 0;
  for (const s of list) {
    const cmpRoot = normCmpStr(s.root, isWindows);
    if (shadowedSet.has(cmpRoot)) continue;
    if ((cmpWs && cmpRoot === cmpWs) || activeWtSet.has(cmpRoot)) hasWorkspaceRootRepo = true;
    if (!s.isSibling) nonSiblingCount += 1;
  }
  const includeSmallWorkspaceChildren = Boolean(!hasWorkspaceRootRepo && nonSiblingCount > 0 && nonSiblingCount <= cap);

  const prioritizedPrimary = [];
  const deferred = [];
  const seen = new Set();

  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    const normRoot = normPathStr(s.root);
    const cmpRoot = normCmpStr(normRoot, isWindows);
    if (!cmpRoot || seen.has(cmpRoot)) continue;
    if (shadowedSet.has(cmpRoot)) continue;
    seen.add(cmpRoot);

    const inActiveWorktree = activeWtSet.has(cmpRoot);
    const inWorkspaceRoot = Boolean(cmpWs && cmpRoot === cmpWs);
    const inPaneCwd = normCwds.some((c) => isSameOrChildPath(c, normRoot, isWindows));
    const inSessionRepos = sessionRepoSet.has(cmpRoot);
    const inSmallContainer = Boolean(includeSmallWorkspaceChildren && !s.isSibling);

    if (inActiveWorktree || inWorkspaceRoot || inPaneCwd || inSessionRepos || inSmallContainer) {
      const hasKnownChanges = Boolean((Number(s.workingCount) || 0) > 0 || (Number(s.aheadCount) || 0) > 0);
      const rank = (inActiveWorktree || inWorkspaceRoot)
        ? 0
        : inPaneCwd
          ? 1
          : inSessionRepos
            ? (hasKnownChanges ? 2 : 2.5)
            : 3;
      prioritizedPrimary.push({ service: s, rank, idx: i });
    } else {
      deferred.push(s);
    }
  }

  prioritizedPrimary.sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx));
  const corePrimary = [];
  const secondaryPrimary = [];
  for (const item of prioritizedPrimary) {
    if (item.rank <= 1) corePrimary.push(item.service);
    else secondaryPrimary.push(item.service);
  }
  return {
    primary: prioritizedPrimary.map((item) => item.service),
    corePrimary,
    secondaryPrimary,
    deferred,
  };
}

/**
 * Filter `deferred` sibling/container repositories using zero-git session signals
 * (agent transcript mention OR matching non-base feature branch from `.git/HEAD` probe).
 */
export function selectRelevantDeferredRepos(
  deferredCandidates,
  {
    transcript = "",
    activeFeatureBranches = null,
    probedBranches = null,
    isWindows = false,
  } = {},
) {
  const list = Array.isArray(deferredCandidates) ? deferredCandidates : [];
  if (list.length === 0) return [];
  const normTranscript = transcript ? normalizeTranscriptForMatching(transcript, isWindows) : "";
  const selected = [];
  for (const service of list) {
    if (!service?.root) continue;
    const cmpRoot = normCmpStr(service.root, isWindows);
    const probedBranch = probedBranches && typeof probedBranches.get === "function"
      ? (probedBranches.get(cmpRoot) || probedBranches.get(service.root) || "")
      : "";
    const branch = String(probedBranch || service.branch || "").trim();
    const matchesBranch = isMatchingFeatureBranch(branch, activeFeatureBranches);
    if (matchesBranch || (normTranscript && serviceMentionedInTranscript(service, normTranscript, isWindows, true))) {
      selected.push(branch && !service.branch ? { ...service, branch } : service);
    }
  }
  return selected;
}

/**
 * Select the canonical set of repositories visible in Files / Git selectors for the active tab:
 * 1. The current repository where the terminal/workspace stands (or its active linked worktree if shadowed),
 * 2. Any repositories inside `workspaceRoot` (multi-repo container) or active tab `paneCwds`,
 * 3. Any repositories modified/attributed during the current session (`sessionServices` / `sessionRepos`),
 * strictly excluding unrelated sibling repositories and any shadowed main repository.
 */
export function selectVisibleSessionRepoRoots({
  workspaceRoot = "",
  discoveredRoots = [],
  paneCwds = [],
  sessionServices = [],
  sessionRepos = [],
  activeBindings = null,
  activeWorktreeRoots = null,
  shadowedMainRoots = null,
  isWindows = false,
} = {}) {
  const cmpWs = workspaceRoot ? normCmpStr(workspaceRoot, isWindows) : "";
  const normCwds = (Array.isArray(paneCwds) ? paneCwds : []).map((c) => normPathStr(c)).filter(Boolean);
  const shadowedSet = new Set(
    (shadowedMainRoots ? Array.from(shadowedMainRoots) : []).map((r) => normCmpStr(r, isWindows)).filter(Boolean),
  );

  // Preserve original path casing on Windows when `activeWorktreeRoots` contains normalized compare keys.
  const prettyByCmp = new Map();
  const rememberPretty = (raw) => {
    const norm = normPathStr(typeof raw === "string" ? raw : (raw?.root || raw?.path || ""));
    const cmp = normCmpStr(norm, isWindows);
    if (norm && cmp && !prettyByCmp.has(cmp)) prettyByCmp.set(cmp, norm);
  };
  if (activeBindings instanceof Map) {
    for (const binding of activeBindings.values()) rememberPretty(binding?.worktree?.root);
  }
  for (const item of Array.isArray(discoveredRoots) ? discoveredRoots : []) rememberPretty(item);
  for (const svc of Array.isArray(sessionServices) ? sessionServices : []) rememberPretty(svc);
  for (const repoRoot of Array.isArray(sessionRepos) ? sessionRepos : []) rememberPretty(repoRoot);

  const activeWtList = [];
  const activeWtSet = new Set();
  if (activeBindings instanceof Map) {
    for (const binding of activeBindings.values()) {
      const wtNorm = normPathStr(binding?.worktree?.root);
      const wtCmp = normCmpStr(wtNorm, isWindows);
      if (wtNorm && wtCmp && !activeWtSet.has(wtCmp)) {
        activeWtSet.add(wtCmp);
        activeWtList.push(wtNorm);
      }
    }
  }
  for (const rawWt of activeWorktreeRoots ? Array.from(activeWorktreeRoots) : []) {
    const norm = normPathStr(rawWt);
    const cmp = normCmpStr(norm, isWindows);
    if (norm && cmp && !activeWtSet.has(cmp)) {
      activeWtSet.add(cmp);
      activeWtList.push(prettyByCmp.get(cmp) || norm);
    }
  }

  const out = [];
  const seen = new Set();
  const addRoot = (raw) => {
    const norm = normPathStr(typeof raw === "string" ? raw : (raw?.root || raw?.path || ""));
    const cmp = normCmpStr(norm, isWindows);
    if (!norm || !cmp || seen.has(cmp) || shadowedSet.has(cmp)) return;
    seen.add(cmp);
    out.push(prettyByCmp.get(cmp) || norm);
  };

  // 1. Active linked worktrees first (rank 0)
  for (const wtRoot of activeWtList) addRoot(wtRoot);

  // 2. Discovered repositories inside `workspaceRoot` or matching active tab `paneCwds`
  for (const item of Array.isArray(discoveredRoots) ? discoveredRoots : []) {
    const norm = normPathStr(typeof item === "string" ? item : (item?.root || item?.path || ""));
    const cmp = normCmpStr(norm, isWindows);
    if (!norm || !cmp || shadowedSet.has(cmp)) continue;
    const isInWs = Boolean(
      cmpWs && (
        cmp === cmpWs ||
        isSameOrChildPath(norm, workspaceRoot, isWindows) ||
        isSameOrChildPath(workspaceRoot, norm, isWindows)
      ),
    );
    const isInCwd = normCwds.some((c) => isSameOrChildPath(c, norm, isWindows));
    if (isInWs || isInCwd || activeWtSet.has(cmp)) {
      addRoot(norm);
    }
  }

  // 3. Session-modified repositories from `cognivisor.services.services` and `flow.sessionRepos`
  for (const svc of Array.isArray(sessionServices) ? sessionServices : []) {
    addRoot(svc);
  }
  for (const repoRoot of Array.isArray(sessionRepos) ? sessionRepos : []) {
    addRoot(repoRoot);
  }

  return out;
}
