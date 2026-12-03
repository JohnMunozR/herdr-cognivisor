// Pure zero-dependency Git Blame parser, formatter, LRU cache, and context-menu
// geometry engine shared across herdr-cognivisor code & diff viewers.
// Keep free of gpui-kit, gpui-base, herdr, and Node-only imports.

export const BLAME_READ_GIT_FLAGS = Object.freeze([
  "--no-optional-locks",
  "-c", "core.fsmonitor=false",
  "-c", "diff.autoRefreshIndex=false",
]);

export const BLAME_GUTTER_WIDTH = 176;
export const BLAME_EXEC_TIMEOUT_MS = 10000;
const ZERO_HASH_RE = /^0+$/;
const HEADER_LINE_RE = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/;

/**
 * Build lock-free `git blame --line-porcelain` argument vector.
 * @param {{ rev?: string, filePath: string }} opts
 * @returns {string[]}
 */
export function buildGitBlameArgs({ rev = "", filePath = "" } = {}) {
  const args = [...BLAME_READ_GIT_FLAGS, "blame", "--line-porcelain"];
  const cleanRev = typeof rev === "string" ? rev.trim() : "";
  if (cleanRev) args.push(cleanRev);
  args.push("--", String(filePath || ""));
  return args;
}

/**
 * Single-pass O(n) parser for `git blame --line-porcelain` stdout.
 * Returns a Map keyed by 1-based final line number -> blame metadata.
 * @param {string} stdout
 * @returns {Map<number, { hash: string, shortHash: string, author: string, authorTime: number, summary: string, uncommitted: boolean }>}
 */
export function parseGitBlamePorcelain(stdout) {
  const map = new Map();
  if (typeof stdout !== "string" || !stdout) return map;

  const lines = stdout.split(/\r?\n/);
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    // Content line starts with a tab and closes the current blame block
    if (line.charCodeAt(0) === 9) {
      if (current && current.finalLine > 0) {
        map.set(current.finalLine, {
          hash: current.hash,
          shortHash: current.shortHash,
          author: current.author,
          authorTime: current.authorTime,
          summary: current.summary,
          uncommitted: current.uncommitted,
        });
      }
      current = null;
      continue;
    }

    if (!current) {
      const m = HEADER_LINE_RE.exec(line);
      if (m) {
        const hash = m[1];
        const finalLine = parseInt(m[3], 10) || 0;
        const uncommitted = ZERO_HASH_RE.test(hash);
        current = {
          hash,
          shortHash: hash.slice(0, 7),
          finalLine,
          author: uncommitted ? "Not Committed Yet" : "",
          authorTime: 0,
          summary: "",
          uncommitted,
        };
      }
      continue;
    }

    if (line.startsWith("author ")) {
      current.author = line.slice(7).trim();
    } else if (line.startsWith("author-time ")) {
      const sec = parseInt(line.slice(12).trim(), 10);
      if (Number.isFinite(sec) && sec > 0) current.authorTime = sec;
    } else if (line.startsWith("summary ")) {
      current.summary = line.slice(8).trim();
    }
  }

  return map;
}

/**
 * Format Unix timestamp (seconds) as fixed-width YYYY-MM-DD date string.
 * @param {number} unixSeconds
 * @returns {string}
 */
export function formatBlameDate(unixSeconds) {
  const sec = Number(unixSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return "";
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Truncate an author name cleanly to fit the fixed-width blame gutter.
 * @param {string} author
 * @param {number} [maxChars=14]
 * @returns {string}
 */
export function formatBlameAuthor(author, maxChars = 14) {
  const clean = typeof author === "string" ? author.trim() : "";
  if (!clean) return "Unknown";
  if (clean.toLowerCase() === "not committed yet") return "Uncommitted";
  const cap = Number.isFinite(maxChars) && maxChars >= 4 ? Math.floor(maxChars) : 14;
  if (clean.length <= cap) return clean;
  return `${clean.slice(0, cap - 1)}…`;
}

/**
 * Produce display strings for a blame gutter cell.
 * @param {{ author?: string, authorTime?: number, uncommitted?: boolean } | null | undefined} entry
 * @param {{ maxAuthorChars?: number }} [opts]
 * @returns {{ author: string, date: string, text: string, uncommitted: boolean } | null}
 */
export function formatBlameGutterEntry(entry, { maxAuthorChars = 13 } = {}) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.uncommitted) {
    return {
      author: "Uncommitted",
      date: "local",
      text: "Uncommitted · local",
      uncommitted: true,
    };
  }
  const author = formatBlameAuthor(entry.author, maxAuthorChars);
  const date = formatBlameDate(entry.authorTime);
  const text = date ? `${author} · ${date}` : author;
  return {
    author,
    date,
    text,
    uncommitted: false,
  };
}

/**
 * Clamp a right-click context menu inside its container bounds.
 * @param {{ x?: number, y?: number, containerWidth?: number, containerHeight?: number, menuWidth?: number, menuHeight?: number, margin?: number }} opts
 * @returns {{ left: number, top: number }}
 */
export function computeContextMenuPosition({
  x = 12,
  y = 12,
  containerWidth = 800,
  containerHeight = 500,
  menuWidth = 192,
  menuHeight = 40,
  margin = 8,
} = {}) {
  const safeW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 800;
  const safeH = Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 500;
  const safeMW = Number.isFinite(menuWidth) && menuWidth > 0 ? menuWidth : 192;
  const safeMH = Number.isFinite(menuHeight) && menuHeight > 0 ? menuHeight : 40;
  const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : 8;

  const rawX = Number.isFinite(Number(x)) ? Number(x) : safeMargin;
  const rawY = Number.isFinite(Number(y)) ? Number(y) : safeMargin;

  const maxLeft = Math.max(safeMargin, safeW - safeMW - safeMargin);
  const maxTop = Math.max(safeMargin, safeH - safeMH - safeMargin);

  return {
    left: Math.round(Math.max(safeMargin, Math.min(maxLeft, rawX))),
    top: Math.round(Math.max(safeMargin, Math.min(maxTop, rawY))),
  };
}

/**
 * Bounded LRU cache for parsed blame maps keyed by `${repoRoot}|${rev}|${filePath}`.
 * @param {number} [maxEntries=16]
 */
export function createBlameCache(maxEntries = 16) {
  const cap = Number.isFinite(maxEntries) && maxEntries > 0 ? Math.floor(maxEntries) : 16;
  const map = new Map();

  return {
    get(key) {
      if (!key || !map.has(key)) return null;
      const val = map.get(key);
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key, value) {
      if (!key) return;
      if (map.has(key)) map.delete(key);
      if (map.size >= cap) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(key, value);
    },
    delete(key) {
      if (key) map.delete(key);
    },
    clear() {
      map.clear();
    },
    size() {
      return map.size;
    },
  };
}
