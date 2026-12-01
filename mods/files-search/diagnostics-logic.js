// Canonical pure diagnostic logging, redaction, ring-buffer, and JSON report builder.
// Zero external/host dependencies: executes identically under Node `--test` and GPUI QuickJS.

export const DIAGNOSTICS_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_RING_ENTRIES = 250;
export const DEFAULT_MAX_MERGED_ENTRIES = 1250;
export const DEFAULT_MAX_REPORT_FILES = 10;
export const DEFAULT_REPORT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_STRING_LEN = 512;
export const DEFAULT_MAX_STACK_LEN = 2048;
export const DEFAULT_MAX_CRASH_LOG_BYTES = 512 * 1024;
export const DEFAULT_SPAWN_STORM_WINDOW_MS = 10_000;
export const DEFAULT_SPAWN_STORM_THRESHOLD = 20;
export const DEFAULT_WATCHER_HIGH_THRESHOLD = 24;
export const DEFAULT_EVENT_LOOP_STALL_MS = 1500;

const FORBIDDEN_KEY_SET = new Set([
  "content",
  "source",
  "sourcetext",
  "rawtext",
  "diff",
  "patch",
  "hunk",
  "hunks",
  "transcript",
  "commenttext",
  "notetext",
  "commitmessage",
  "messagebody",
  "querytext",
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "authorization",
  "cookie",
  "env",
]);

const VALID_LEVELS = new Set(["action", "lifecycle", "info", "warn", "error", "perf"]);

/**
 * Redact secrets, credentials, and user home-directory prefixes from a string,
 * clamping length safely to prevent oversized log payloads.
 */
export function redactString(input, opts = {}) {
  if (input === null || input === undefined) return "";
  let str = String(input);
  const maskHomeDir = opts.maskHomeDir !== false;
  const maxLen = Number.isFinite(Number(opts.maxLen)) && Number(opts.maxLen) > 0
    ? Math.trunc(Number(opts.maxLen))
    : DEFAULT_MAX_STRING_LEN;

  // Mask URL credentials: https://user:pass@host -> https://[redacted]@host
  str = str.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@:]+):([^/\s@]+)@/g, "$1[redacted]@");
  // Mask Bearer / Basic authorization tokens
  str = str.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]");
  // Mask common token prefixes (GitHub, OpenAI/Anthropic, AWS, Slack)
  str = str.replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|sk|xoxb|xoxp|AKIA)[_-]?[A-Za-z0-9_-]{12,}\b/g, "[redacted-token]");
  // Mask key=value secret assignments (skip already-redacted Bearer/Basic values)
  str = str.replace(/\b(token|api[_-]?key|secret|password|passwd|authorization)\s*[:=]\s*(?!Bearer\s+\[redacted\]|Basic\s+\[redacted\]|\[redacted\])["']?[^\s"',;]{4,}["']?/gi, "$1=[redacted]");

  if (maskHomeDir) {
    // Windows C:\Users\<name> or C:/Users/<name>
    str = str.replace(/[a-zA-Z]:[\\/]+Users[\\/]+[^\\/\s"']+/gi, "~");
    // POSIX /home/<name> or /Users/<name>
    str = str.replace(/\/(?:home|Users)\/[^/\s"']+/g, "~");
  }

  if (str.length > maxLen) {
    str = str.slice(0, Math.max(0, maxLen - 1)) + "…";
  }
  return str;
}

/**
 * Safely serialize any thrown value (Error, null, undefined, primitive, or object)
 * into a deterministic JSON-safe structure.
 */
export function serializeError(err, opts = {}) {
  const maskHomeDir = opts.maskHomeDir !== false;
  if (err === null) {
    return {
      type: "null",
      name: "NullException",
      message: "Null exception thrown",
      stack: "",
    };
  }
  if (err === undefined) {
    return {
      type: "undefined",
      name: "UndefinedException",
      message: "Undefined exception thrown",
      stack: "",
    };
  }
  if (typeof err === "string") {
    return {
      type: "string",
      name: "ThrownString",
      message: redactString(err, { maskHomeDir, maxLen: DEFAULT_MAX_STRING_LEN }),
      stack: "",
    };
  }
  if (typeof err === "number" || typeof err === "boolean") {
    return {
      type: typeof err,
      name: "ThrownPrimitive",
      message: String(err),
      stack: "",
    };
  }
  if (typeof err === "object") {
    const isErrObj = err instanceof Error || typeof err.message === "string" || typeof err.stack === "string";
    const name = redactString(err.name || (isErrObj ? "Error" : "ThrownObject"), { maskHomeDir, maxLen: 120 });
    const rawMsg = typeof err.message === "string"
      ? err.message
      : (() => {
          try {
            return JSON.stringify(err);
          } catch {
            return String(err);
          }
        })();
    const out = {
      type: isErrObj ? "error" : "object",
      name,
      message: redactString(rawMsg, { maskHomeDir, maxLen: DEFAULT_MAX_STRING_LEN }),
      stack: typeof err.stack === "string"
        ? redactString(err.stack, { maskHomeDir, maxLen: DEFAULT_MAX_STACK_LEN })
        : "",
    };
    if (err.code !== undefined && err.code !== null) {
      out.code = redactString(String(err.code), { maskHomeDir, maxLen: 64 });
    }
    return out;
  }
  return {
    type: typeof err,
    name: "UnknownException",
    message: redactString(String(err), { maskHomeDir, maxLen: DEFAULT_MAX_STRING_LEN }),
    stack: "",
  };
}

/**
 * Recursively sanitize metadata payloads: redacts forbidden keys, caps depth/array/key counts,
 * guards circular references, and applies redactString to all string leaves.
 */
export function sanitizeLogPayload(value, opts = {}) {
  const maskHomeDir = opts.maskHomeDir !== false;
  const maxDepth = Number.isFinite(Number(opts.maxDepth)) ? Math.max(1, Math.trunc(Number(opts.maxDepth))) : 3;
  const maxKeys = Number.isFinite(Number(opts.maxKeys)) ? Math.max(1, Math.trunc(Number(opts.maxKeys))) : 24;
  const maxArrayLen = Number.isFinite(Number(opts.maxArrayLen)) ? Math.max(1, Math.trunc(Number(opts.maxArrayLen))) : 20;
  const seen = new WeakSet();

  function walk(val, depth) {
    if (val === null || val === undefined) return val === undefined ? null : null;
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return Number.isFinite(val) ? val : null;
    if (typeof val === "string") return redactString(val, { maskHomeDir, maxLen: DEFAULT_MAX_STRING_LEN });
    if (typeof val !== "object") return redactString(String(val), { maskHomeDir, maxLen: 128 });
    if (val instanceof Error) return serializeError(val, { maskHomeDir });

    if (seen.has(val)) return "[circular]";
    if (depth >= maxDepth) {
      return Array.isArray(val) ? `[array(${val.length})]` : "[object]";
    }
    seen.add(val);

    if (Array.isArray(val)) {
      const out = [];
      const limit = Math.min(val.length, maxArrayLen);
      for (let i = 0; i < limit; i += 1) {
        out.push(walk(val[i], depth + 1));
      }
      if (val.length > maxArrayLen) {
        out.push(`…(+${val.length - maxArrayLen})`);
      }
      return out;
    }

    const out = {};
    const keys = Object.keys(val);
    let count = 0;
    for (const k of keys) {
      if (count >= maxKeys) {
        out._truncatedKeys = keys.length - count;
        break;
      }
      const lower = k.toLowerCase();
      if (FORBIDDEN_KEY_SET.has(lower)) {
        out[k] = "[redacted]";
      } else {
        const v = val[k];
        if (v !== undefined) {
          out[k] = walk(v, depth + 1);
        }
      }
      count += 1;
    }
    return out;
  }

  if (value === undefined || value === null) return undefined;
  return walk(value, 0);
}

/**
 * Normalize a raw log entry to the canonical schema.
 */
export function normalizeLogEntry(raw, fallbackMod = "", opts = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const tsNum = Number(raw.ts);
  const ts = Number.isFinite(tsNum) && tsNum > 0 ? Math.trunc(tsNum) : Date.now();
  const seqNum = Number(raw.seq);
  const seq = Number.isFinite(seqNum) && seqNum >= 0 ? Math.trunc(seqNum) : 0;
  const mod = redactString(raw.mod || fallbackMod || "unknown", { maskHomeDir: false, maxLen: 64 });
  const level = VALID_LEVELS.has(raw.level) ? raw.level : "info";
  const event = redactString(raw.event || "event", { maskHomeDir: false, maxLen: 120 });

  const entry = { ts, seq, mod, level, event };
  if (raw.durationMs !== undefined && Number.isFinite(Number(raw.durationMs))) {
    entry.durationMs = Math.max(0, Math.round(Number(raw.durationMs)));
  }
  if (raw.data !== undefined && raw.data !== null) {
    entry.data = sanitizeLogPayload(raw.data, opts);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "error") && raw.error !== undefined) {
    entry.error =
      raw.error !== null && typeof raw.error === "object" && typeof raw.error.type === "string" && typeof raw.error.name === "string"
        ? {
            type: String(raw.error.type),
            name: redactString(raw.error.name, { maskHomeDir: opts.maskHomeDir !== false, maxLen: 120 }),
            message: redactString(raw.error.message || "", { maskHomeDir: opts.maskHomeDir !== false, maxLen: DEFAULT_MAX_STRING_LEN }),
            stack: redactString(raw.error.stack || "", { maskHomeDir: opts.maskHomeDir !== false, maxLen: DEFAULT_MAX_STACK_LEN }),
            ...(raw.error.code ? { code: redactString(raw.error.code, { maskHomeDir: false, maxLen: 64 }) } : {}),
          }
        : serializeError(raw.error, opts);
  }
  return entry;
}

/**
 * Bounded FIFO ring buffer for in-memory per-mod log retention.
 */
export function createRingBuffer(maxEntries = DEFAULT_MAX_RING_ENTRIES) {
  const cap = Number.isFinite(Number(maxEntries)) && Number(maxEntries) > 0
    ? Math.trunc(Number(maxEntries))
    : DEFAULT_MAX_RING_ENTRIES;
  let items = [];

  return {
    capacity: cap,
    push(entry) {
      if (!entry) return;
      items.push(entry);
      if (items.length > cap) {
        items = items.slice(items.length - cap);
      }
    },
    load(list) {
      if (!Array.isArray(list)) return;
      items = list.filter(Boolean).slice(-cap);
    },
    toArray() {
      return items.slice();
    },
    size() {
      return items.length;
    },
    clear() {
      items = [];
    },
  };
}

/**
 * Deduplicate and merge an existing per-mod log list (e.g. from disk or a sibling view instance)
 * with a current in-memory ring buffer so reloads and multi-view mods never wipe prior errors.
 */
export function mergeModLogEntries(existingEntries, currentEntries, opts = {}) {
  const maxEntries = Number.isFinite(Number(opts.maxEntries)) && Number(opts.maxEntries) > 0
    ? Math.trunc(Number(opts.maxEntries))
    : DEFAULT_MAX_RING_ENTRIES;
  const fallbackMod = opts.mod || "";
  const seen = new Set();
  const combined = [];

  const pushAll = (list) => {
    for (const raw of Array.isArray(list) ? list : []) {
      const norm = normalizeLogEntry(raw, fallbackMod, opts);
      if (!norm) continue;
      const errKey = norm.error ? `${norm.error.name || ""}:${norm.error.message || ""}` : "";
      const dedupeKey = `${norm.ts}|${norm.seq}|${norm.mod}|${norm.level}|${norm.event}|${errKey}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      combined.push(norm);
    }
  };

  pushAll(existingEntries);
  pushAll(currentEntries);

  combined.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.seq - b.seq;
  });

  if (combined.length > maxEntries) {
    return combined.slice(combined.length - maxEntries);
  }
  return combined;
}

/**
 * Merge multiple per-mod entry arrays chronologically by (ts, seq, mod),
 * capping total size to the most recent maxTotalEntries items.
 */
export function mergeDiagnosticStreams(streams, opts = {}) {
  const maxTotal = Number.isFinite(Number(opts.maxTotalEntries)) && Number(opts.maxTotalEntries) > 0
    ? Math.trunc(Number(opts.maxTotalEntries))
    : DEFAULT_MAX_MERGED_ENTRIES;

  const merged = [];
  for (const stream of Array.isArray(streams) ? streams : []) {
    const fallbackMod = stream?.mod || "";
    const entries = Array.isArray(stream) ? stream : (Array.isArray(stream?.entries) ? stream.entries : []);
    for (const raw of entries) {
      const norm = normalizeLogEntry(raw, fallbackMod, opts);
      if (norm) merged.push(norm);
    }
  }

  merged.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.mod.localeCompare(b.mod);
  });

  if (merged.length > maxTotal) {
    return merged.slice(merged.length - maxTotal);
  }
  return merged;
}

/**
 * Return true when a serialized error looks like a QuickJS out-of-memory failure.
 */
export function isProbableOomError(serializedErr, recentOom = false) {
  if (!serializedErr || typeof serializedErr !== "object") return false;
  const name = String(serializedErr.name || "");
  const msg = String(serializedErr.message || "").toLowerCase();
  if (name === "InternalError" && (msg.includes("out of memory") || msg === "")) {
    return true;
  }
  if (recentOom && name === "NullException") {
    return true;
  }
  return false;
}

/**
 * Format a compact, sanitized single-line JSONL crash record safe to write even under memory pressure.
 */
export function formatCrashRecord({
  ts = Date.now(),
  mod = "unknown",
  event = "error",
  phase = "",
  workspaceRoot = "",
  activeWatchers = 0,
  recentSpawns10s = 0,
  probableOom = false,
  error = null,
  data = undefined,
} = {}) {
  const serErr = error && typeof error === "object" && typeof error.type === "string" && typeof error.name === "string"
    ? error
    : serializeError(error);
  const record = {
    ts: Number.isFinite(Number(ts)) ? Math.trunc(Number(ts)) : Date.now(),
    mod: redactString(mod || "unknown", { maskHomeDir: false, maxLen: 64 }),
    event: redactString(event || "error", { maskHomeDir: false, maxLen: 120 }),
    ...(phase ? { phase: redactString(phase, { maskHomeDir: false, maxLen: 64 }) } : {}),
    ...(workspaceRoot ? { workspaceRoot: redactString(workspaceRoot, { maskHomeDir: true, maxLen: 256 }) } : {}),
    activeWatchers: Number(activeWatchers) || 0,
    recentSpawns10s: Number(recentSpawns10s) || 0,
    ...(probableOom ? { probableOom: true } : {}),
    error: {
      type: String(serErr.type || "error"),
      name: redactString(serErr.name || "Error", { maskHomeDir: true, maxLen: 120 }),
      message: redactString(serErr.message || "", { maskHomeDir: true, maxLen: 300 }),
      stack: redactString(serErr.stack || "", { maskHomeDir: true, maxLen: 1024 }),
    },
  };
  if (data !== undefined && data !== null) {
    const cleanData = sanitizeLogPayload(data, { maskHomeDir: true, maxDepth: 2, maxKeys: 12, maxArrayLen: 8 });
    if (cleanData !== undefined) record.data = cleanData;
  }
  return JSON.stringify(record);
}

/**
 * Summarize performance events, slow operations, spawn storms, watcher warnings, and event-loop stalls.
 */
export function summarizePerformanceMetrics(timeline) {
  const list = Array.isArray(timeline) ? timeline : [];
  let perfEventCount = 0;
  let eventLoopStalls = 0;
  let spawnStorms = 0;
  let watcherWarnings = 0;
  const slowOps = [];

  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    if (e.level === "perf") {
      perfEventCount += 1;
      if (e.event === "perf.eventLoopStall") eventLoopStalls += 1;
      if (Number(e.durationMs) > 0) {
        slowOps.push({
          ts: e.ts,
          mod: e.mod,
          event: e.event,
          durationMs: Number(e.durationMs),
          ...(e.data ? { data: e.data } : {}),
        });
      }
    } else if (e.level === "warn") {
      if (e.event === "perf.spawnStorm") spawnStorms += 1;
      else if (e.event === "perf.watcherHigh") watcherWarnings += 1;
    }
  }

  slowOps.sort((a, b) => (b.durationMs - a.durationMs) || (b.ts - a.ts));
  return {
    perfEventCount,
    slowOpsCount: slowOps.length,
    eventLoopStalls,
    spawnStorms,
    watcherWarnings,
    topSlowOps: slowOps.slice(0, 10),
  };
}

/**
 * Assemble a self-contained, sanitized diagnostic JSON report suitable for bug reports.
 */
export function buildDiagnosticReport({
  trigger = "manual",
  environment = {},
  stateSnapshot = {},
  streams = [],
  exportedAt = new Date().toISOString(),
  maskHomeDir = true,
  maxTotalEntries = DEFAULT_MAX_MERGED_ENTRIES,
} = {}) {
  const timeline = mergeDiagnosticStreams(streams, { maskHomeDir, maxTotalEntries });
  const errors = timeline.filter((e) => e.level === "error");
  const warnCount = timeline.reduce((n, e) => n + (e.level === "warn" ? 1 : 0), 0);
  const perfCount = timeline.reduce((n, e) => n + (e.level === "perf" ? 1 : 0), 0);
  const modsIncluded = Array.from(new Set(timeline.map((e) => e.mod).filter(Boolean))).sort();
  const performance = summarizePerformanceMetrics(timeline);

  return {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    exportedAt: String(exportedAt || new Date().toISOString()),
    trigger: redactString(trigger || "manual", { maskHomeDir: false, maxLen: 64 }),
    environment: sanitizeLogPayload(environment, { maskHomeDir, maxDepth: 3 }) || {},
    stateSnapshot: sanitizeLogPayload(stateSnapshot, { maskHomeDir, maxDepth: 4 }) || {},
    summary: {
      totalEvents: timeline.length,
      errorCount: errors.length,
      warnCount,
      perfCount,
      modsIncluded,
    },
    performance,
    errors,
    timeline,
  };
}

/**
 * Format deterministic diagnostic report filename: cognivisor-report-YYYYMMDD-HHmmss.json
 */
export function formatReportFilename(dateInput = new Date(), prefix = "cognivisor-report") {
  const d = dateInput instanceof Date && Number.isFinite(dateInput.getTime()) ? dateInput : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const cleanPrefix = String(prefix || "cognivisor-report").replace(/[^a-zA-Z0-9._-]+/g, "-") || "cognivisor-report";
  return `${cleanPrefix}-${stamp}.json`;
}

/**
 * Select expired or excess report files to prune.
 * Input entries: Array<{ name: string, mtimeMs?: number }>
 */
export function selectReportsToPrune(
  fileEntries,
  { maxFiles = DEFAULT_MAX_REPORT_FILES, maxAgeMs = DEFAULT_REPORT_MAX_AGE_MS, now = Date.now() } = {},
) {
  if (!Array.isArray(fileEntries) || fileEntries.length === 0) return [];
  const cap = Number.isFinite(Number(maxFiles)) && Number(maxFiles) > 0 ? Math.trunc(Number(maxFiles)) : DEFAULT_MAX_REPORT_FILES;
  const ageLimit = Number.isFinite(Number(maxAgeMs)) && Number(maxAgeMs) > 0 ? Number(maxAgeMs) : DEFAULT_REPORT_MAX_AGE_MS;
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();

  const jsonReports = fileEntries
    .filter((f) => f && typeof f.name === "string" && (f.name.startsWith("cognivisor-report-") || f.name.startsWith("cognivisor-crash-")) && f.name.endsWith(".json"))
    .slice()
    .sort((a, b) => {
      const mDiff = (Number(b.mtimeMs) || 0) - (Number(a.mtimeMs) || 0);
      if (mDiff !== 0) return mDiff;
      return b.name.localeCompare(a.name);
    });

  const toDelete = [];
  for (let i = 0; i < jsonReports.length; i += 1) {
    const item = jsonReports[i];
    const mtime = Number(item.mtimeMs) || 0;
    const isExpired = mtime > 0 && (nowMs - mtime) > ageLimit;
    if (i >= cap || isExpired) {
      toDelete.push(item.name);
    }
  }
  return toDelete;
}
