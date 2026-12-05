// Pure/injectable session locator for Claude Code and Antigravity CLI (agy) transcripts.
// Compatible with Herdr QuickJS `fs/promises` (exists, readFile, readdir) without requiring fs.stat/fs.readlink.

/**
 * Claude Code encodes a workspace path into a project folder name under ~/.claude/projects/
 * by replacing path separators and non-alphanumeric characters with '-'.
 */
export function encodeClaudeProjectDir(cwd) {
  const normalized = String(cwd || "").trim().replace(/[\\/]+$/, "");
  if (!normalized) return "";
  return normalized.replace(/[^a-zA-Z0-9-]/g, "-");
}

export function parseClaudePidSession(jsonText) {
  if (!jsonText || typeof jsonText !== "string") return null;
  try {
    const obj = JSON.parse(jsonText);
    const sessionId = typeof obj?.sessionId === "string" ? obj.sessionId.trim() : "";
    if (!sessionId) return null;
    return {
      pid: typeof obj.pid === "number" ? obj.pid : null,
      sessionId,
      cwd: typeof obj.cwd === "string" ? obj.cwd.trim() : "",
      startedAt: obj.startedAt ?? obj.procStart ?? null,
    };
  } catch {
    return null;
  }
}

export function extractAgyConversationIdFromPath(linkTarget) {
  const s = String(linkTarget || "").replace(/\\/g, "/");
  const match = /\/presence\/([a-zA-Z0-9_-]+)\.lock$/.exec(s);
  return match ? match[1] : null;
}

export function buildAgyTranscriptPaths(agyDir, conversationId) {
  const root = String(agyDir || "").replace(/[\\/]+$/, "");
  const id = String(conversationId || "").trim();
  if (!root || !id) return [];
  const base = `${root}/brain/${id}/.system_generated/logs`;
  return [`${base}/transcript_full.jsonl`, `${base}/transcript.jsonl`];
}

export function extractPidsFromHcGet(hcJson) {
  const pids = [];
  const push = (v) => {
    const n = Number(v);
    if (Number.isInteger(n) && n > 1 && !pids.includes(n)) pids.push(n);
  };
  if (!hcJson || typeof hcJson !== "object") return pids;
  push(hcJson.foreground?.pid);
  push(hcJson.pid);
  if (Array.isArray(hcJson.pids)) {
    for (const p of hcJson.pids) push(p);
  }
  if (Array.isArray(hcJson.foreground?.pids)) {
    for (const p of hcJson.foreground.pids) push(p);
  }
  return pids;
}

async function checkExists(path, { exists, stat }) {
  if (typeof exists === "function") {
    try {
      return Boolean(await exists(path));
    } catch {
      return false;
    }
  }
  if (typeof stat === "function") {
    try {
      return Boolean(await stat(path));
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Resolve Claude Code JSONL transcript path for a terminal's PIDs / cwd.
 */
export async function resolveClaudeSessionFile({
  pids = [],
  cwd = "",
  claudeSessionsDir,
  claudeProjectsDir,
  exists,
  readFile,
  readdir,
  stat,
  listNewestJsonl,
  claimedPaths = new Set(),
} = {}) {
  // 1. Primary: ~/.claude/sessions/<pid>.json -> sessionId + cwd
  if (claudeSessionsDir && typeof readFile === "function") {
    for (const pid of pids) {
      const pidFile = `${claudeSessionsDir}/${pid}.json`;
      let raw = null;
      try {
        raw = await readFile(pidFile, "utf8");
      } catch {
        continue;
      }
      const parsed = parseClaudePidSession(raw);
      if (!parsed) continue;
      const targetCwd = parsed.cwd || cwd;
      const slug = encodeClaudeProjectDir(targetCwd);
      if (slug && claudeProjectsDir) {
        const exact = `${claudeProjectsDir}/${slug}/${parsed.sessionId}.jsonl`;
        if (await checkExists(exact, { exists, stat })) {
          return { path: exact, sessionId: parsed.sessionId, source: "pid" };
        }
      }
      if (claudeProjectsDir && typeof readdir === "function") {
        try {
          const dirs = await readdir(claudeProjectsDir);
          for (const d of dirs) {
            const candidate = `${claudeProjectsDir}/${d}/${parsed.sessionId}.jsonl`;
            if (await checkExists(candidate, { exists, stat })) {
              return { path: candidate, sessionId: parsed.sessionId, source: "pid-scan" };
            }
          }
        } catch {
          // ignore
        }
      }
      // PID file named an exact sessionId, but its JSONL has not been written yet (0 turns).
      // Fail closed: never steal an older session from the same cwd!
      return { path: null, sessionId: parsed.sessionId, source: "pid-empty" };
    }
  }

  return null;
}

/**
 * Resolve Antigravity CLI (agy) JSONL transcript path via open presence/<id>.lock
 * (listOpenFiles callback or /proc/<pid>/fd readlink).
 * Fails closed (returns null or { path: null }) rather than stealing an unrelated old brain/<id> conversation.
 */
export async function resolveAgySessionFile({
  pids = [],
  agyDir,
  exists,
  readdir,
  readlink,
  stat,
  listOpenFiles,
} = {}) {
  for (const pid of pids) {
    let openTargets = [];
    if (typeof listOpenFiles === "function") {
      try {
        openTargets = (await listOpenFiles(pid)) || [];
      } catch {
        openTargets = [];
      }
    } else if (typeof readdir === "function" && typeof readlink === "function") {
      const fdDir = `/proc/${pid}/fd`;
      try {
        const fds = await readdir(fdDir);
        for (const fd of fds) {
          try {
            openTargets.push(await readlink(`${fdDir}/${fd}`));
          } catch {
            // ignore closed fd
          }
        }
      } catch {
        // ignore
      }
    }

    for (const target of openTargets) {
      const convId = extractAgyConversationIdFromPath(target);
      if (!convId) continue;
      for (const candidate of buildAgyTranscriptPaths(agyDir, convId)) {
        if (await checkExists(candidate, { exists, stat })) {
          return { path: candidate, sessionId: convId, source: "presence-lock" };
        }
      }
      // Presence lock exists for this brand-new conversation, but transcript_full.jsonl has not been written yet.
      return { path: null, sessionId: convId, source: "presence-lock-empty" };
    }
  }

  return null;
}
