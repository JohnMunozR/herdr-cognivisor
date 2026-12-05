// Pure viewport prompt parser for Approval & Question Cards when agent.status === "blocked".
// Zero GPUI/Herdr/FS imports.

import { stripAnsi, truncatePreview } from "./chat-logic.js";

const OPTION_LINE_RE = /^\s*(?:[❯>›●•*]\s*)?(\d+)\.\s+(.+)$/;
const APPROVAL_HEADER_RE = /(?:do you want to (?:proceed|run|allow|make this edit)|wants to run|allow\s+(?:this|command|tool)|permission required|approve)/i;

/**
 * Parse terminal viewport lines (from terminalRows or `hc read --lines 0`) into an
 * actionable Approval Card or Question Card when the agent is waiting for user input.
 */
export function parseBlockedCard(viewportTextOrLines, agentKind = "claude") {
  const rawLines = Array.isArray(viewportTextOrLines)
    ? viewportTextOrLines.map((l) => stripAnsi(l))
    : stripAnsi(viewportTextOrLines || "").split("\n");

  const lines = rawLines.map((l) => l.replace(/\s+$/, ""));
  // Focus on the bottom 45 non-empty-ish lines where active prompts live
  const tail = lines.slice(-45);

  const numbered = [];
  for (let i = 0; i < tail.length; i += 1) {
    const m = OPTION_LINE_RE.exec(tail[i]);
    if (m) {
      numbered.push({
        lineIdx: i,
        index: Number(m[1]),
        label: m[2].trim(),
        selected: /^\s*[❯>›]/.test(tail[i]),
      });
    }
  }

  // Keep only the last contiguous/near-contiguous numbered block starting at 1
  const block = extractLastOptionBlock(numbered);
  if (block.length >= 2) {
    const firstIdx = block[0].lineIdx;
    const headerLines = tail
      .slice(Math.max(0, firstIdx - 12), firstIdx)
      .map((l) => l.trim())
      .filter((l) => l && !/^[─━═\-_╭╮╰╯│┌┐└┘]+$/.test(l));

    const headerText = headerLines.join("\n");
    const labelsJoined = block.map((o) => o.label).join(" | ");
    const isApproval =
      APPROVAL_HEADER_RE.test(headerText) ||
      (/\b(?:yes|allow)\b/i.test(labelsJoined) && /\b(?:no|deny|cancel|reject)\b/i.test(labelsJoined));

    if (isApproval) {
      const title = pickApprovalTitle(headerLines, agentKind);
      const command = headerLines
        .filter((l) => l !== title && !APPROVAL_HEADER_RE.test(l))
        .join("\n");

      return {
        kind: "approval",
        title,
        command: truncatePreview(command, 1200),
        options: block.map((o) => ({
          index: o.index,
          label: o.label,
          style: classifyOptionStyle(o.label, o.index),
          submitKeys: [String(o.index), "Enter"],
        })),
      };
    }

    const promptLine = headerLines[headerLines.length - 1] || "Choose an option";
    const allowCustom = block.some((o) => /type something|other|custom/i.test(o.label));
    return {
      kind: "question",
      title: "Agent question",
      prompt: promptLine,
      options: block.map((o) => ({
        index: o.index,
        label: o.label,
        recommended: /\(recommended\)/i.test(o.label),
        submitKeys: [String(o.index), "Enter"],
      })),
      allowCustom,
    };
  }

  // Fallback: simple [y/N] or (y/n) approval line
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const line = tail[i].trim();
    if (!line) continue;
    if (/\[(y\/n|Y\/n|y\/N)\]|\((y\/n|Y\/n|y\/N)\)/.test(line)) {
      return {
        kind: "approval",
        title: "Permission required",
        command: truncatePreview(line, 400),
        options: [
          { index: 1, label: "Allow (y)", style: "primary", submitKeys: ["y", "Enter"] },
          { index: 2, label: "Deny (n)", style: "danger", submitKeys: ["n", "Enter"] },
        ],
      };
    }
  }

  return null;
}

function extractLastOptionBlock(numbered) {
  if (numbered.length === 0) return [];
  let start = -1;
  for (let i = numbered.length - 1; i >= 0; i -= 1) {
    if (numbered[i].index === 1) {
      start = i;
      break;
    }
  }
  if (start < 0) return [];
  const block = [numbered[start]];
  for (let i = start + 1; i < numbered.length; i += 1) {
    const prev = block[block.length - 1];
    const curr = numbered[i];
    if (curr.index === prev.index + 1 && curr.lineIdx - prev.lineIdx <= 3) {
      block.push(curr);
    } else {
      break;
    }
  }
  return block;
}

function pickApprovalTitle(headerLines, agentKind) {
  for (const line of headerLines) {
    if (/\b(?:bash|command|edit|write|read|tool|mcp)\b/i.test(line) && line.length <= 80) {
      return line;
    }
  }
  return agentKind === "agy" ? "Antigravity wants permission" : "Permission required";
}

function classifyOptionStyle(label, index) {
  const low = String(label || "").toLowerCase();
  if (/^\s*(?:no\b|deny|reject|cancel)/.test(low)) return "danger";
  if (index === 1 || /^\s*(?:yes\b|allow\s+once)/.test(low)) return "primary";
  return "secondary";
}
