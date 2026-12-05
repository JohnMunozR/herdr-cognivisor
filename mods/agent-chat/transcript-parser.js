// Pure incremental JSONL transcript parsers for Claude Code and Antigravity CLI (agy),
// plus ANSI-stripped terminal fallback. Zero GPUI/Herdr/FS imports.

import {
  classifyToolCategory,
  extractToolFilePath,
  stripAnsi,
  summarizeToolCall,
  truncatePreview,
} from "./chat-logic.js";

export function createParserState(kind = "claude") {
  return {
    kind,
    items: [],
    openTools: new Map(), // toolId -> ToolCallItem reference inside items
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      model: "",
    },
    agy: {
      slot: new Map(),     // resultStepIndex -> toolId
      slotOf: new Map(),   // toolId -> resultStepIndex
      early: new Map(),    // resultStepIndex -> { text, error }
      injected: new Set(), // step indices that are neither USER_INPUT, PLANNER_RESPONSE, nor GENERIC
      callStep: new Map(), // toolId -> planner step_index
    },
    seq: 0,
    partialLine: "",
    byteOffset: 0,
  };
}

function parseTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function formatJsonPreview(obj) {
  if (obj === undefined || obj === null) return "";
  if (typeof obj === "string") return truncatePreview(obj);
  try {
    return truncatePreview(JSON.stringify(obj, null, 2));
  } catch {
    return truncatePreview(String(obj));
  }
}

/**
 * Feed an incremental UTF-8 text chunk into the parser state.
 * Buffers incomplete trailing lines across chunk boundaries.
 */
export function feedTranscriptChunk(state, chunkText) {
  if (!state || typeof chunkText !== "string" || chunkText.length === 0) return state;
  const combined = state.partialLine + chunkText;
  const lines = combined.split("\n");
  state.partialLine = lines.pop() ?? "";

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object") continue;
    feedTranscriptObject(state, obj);
  }
  return state;
}

export function feedTranscriptObject(state, obj) {
  if (isAgyRecord(obj)) {
    feedAgyObject(state, obj);
  } else {
    feedClaudeObject(state, obj);
  }
}

export function isAgyRecord(obj) {
  return (
    obj &&
    obj.uuid === undefined &&
    typeof obj.step_index === "number" &&
    typeof obj.type === "string" &&
    typeof obj.source === "string"
  );
}

// ---------------------------------------------------------------------------
// Claude Code JSONL adapter
// ---------------------------------------------------------------------------

function extractTextFromBlocks(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

function extractToolResultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return formatJsonPreview(content);
  return content
    .map((b) => {
      if (typeof b === "string") return b;
      if (b?.type === "text" && typeof b.text === "string") return b.text;
      return formatJsonPreview(b);
    })
    .join("\n");
}

function feedClaudeObject(state, obj) {
  const ts = parseTimestamp(obj.timestamp);
  const msg = obj.message && typeof obj.message === "object" ? obj.message : null;

  if (msg?.model && typeof msg.model === "string") {
    state.usage.model = msg.model;
  }
  if (msg?.usage && typeof msg.usage === "object") {
    if (typeof msg.usage.input_tokens === "number") state.usage.inputTokens = msg.usage.input_tokens;
    if (typeof msg.usage.output_tokens === "number") state.usage.outputTokens = msg.usage.output_tokens;
    if (typeof msg.usage.cache_read_input_tokens === "number") {
      state.usage.cacheReadTokens = msg.usage.cache_read_input_tokens;
    }
  }

  if (obj.type === "user" && msg) {
    const content = msg.content;
    if (Array.isArray(content)) {
      const userTexts = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "tool_result" && block.tool_use_id) {
          const open = state.openTools.get(block.tool_use_id);
          if (open) {
            open.outputPreview = truncatePreview(extractToolResultText(block.content));
            open.status = block.is_error ? "error" : "done";
            state.openTools.delete(block.tool_use_id);
          }
        } else if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          userTexts.push(block.text.trim());
        }
      }
      if (userTexts.length > 0 && !obj.isMeta) {
        state.seq += 1;
        state.items.push({
          id: obj.uuid || `u-${state.seq}`,
          kind: "user",
          text: userTexts.join("\n\n"),
          ts,
        });
      }
    } else if (typeof content === "string" && content.trim() && !obj.isMeta) {
      state.seq += 1;
      state.items.push({
        id: obj.uuid || `u-${state.seq}`,
        kind: "user",
        text: content.trim(),
        ts,
      });
    }
    return;
  }

  if (obj.type === "assistant" && msg) {
    const content = msg.content;
    if (typeof content === "string" && content.trim()) {
      state.seq += 1;
      state.items.push({
        id: obj.uuid || `a-${state.seq}`,
        kind: "assistant",
        markdown: content.trim(),
        ts,
        model: state.usage.model || undefined,
      });
      return;
    }
    if (!Array.isArray(content)) return;

    for (let i = 0; i < content.length; i += 1) {
      const block = content[i];
      if (!block || typeof block !== "object") continue;

      if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        state.seq += 1;
        state.items.push({
          id: `${obj.uuid || "t"}-th-${i}-${state.seq}`,
          kind: "thinking",
          text: block.thinking.trim(),
          ts,
        });
      } else if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        state.seq += 1;
        state.items.push({
          id: `${obj.uuid || "a"}-tx-${i}-${state.seq}`,
          kind: "assistant",
          markdown: block.text.trim(),
          ts,
          model: state.usage.model || undefined,
        });
      } else if (block.type === "tool_use") {
        state.seq += 1;
        const toolId = block.id || `tc-${state.seq}`;
        const toolName = String(block.name || "Tool");
        const args = block.input && typeof block.input === "object" ? block.input : {};
        const item = {
          id: toolId,
          kind: "tool_call",
          toolName,
          category: classifyToolCategory(toolName),
          summary: summarizeToolCall(toolName, args),
          filePath: extractToolFilePath(toolName, args),
          inputPreview: formatJsonPreview(args),
          outputPreview: "",
          status: "running",
          ts,
        };
        state.items.push(item);
        state.openTools.set(toolId, item);
      }
    }
    return;
  }

  if (obj.type === "summary" && typeof obj.summary === "string" && obj.summary.trim()) {
    state.seq += 1;
    state.items.push({
      id: `sum-${state.seq}`,
      kind: "status",
      text: `Context compacted: ${obj.summary.trim()}`,
      ts,
    });
  }
}

// ---------------------------------------------------------------------------
// Antigravity CLI (agy) JSONL adapter
// ---------------------------------------------------------------------------

export function extractAgyUserRequest(content) {
  const s = String(content || "");
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(s);
  if (match) return match[1].trim();
  const stripped = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "").trim();
  return stripped;
}

function closeOpenAgyCalls(state, beforeStep) {
  for (const [toolId, resultStep] of Array.from(state.agy.slotOf.entries())) {
    if (beforeStep !== null && resultStep >= beforeStep) continue;
    const item = state.openTools.get(toolId);
    if (item && item.status === "running") {
      item.status = "denied";
    }
    state.openTools.delete(toolId);
    state.agy.slotOf.delete(toolId);
    state.agy.slot.delete(resultStep);
    state.agy.callStep.delete(toolId);
  }
}

function injectAgyStep(state, step) {
  if (state.agy.injected.has(step)) return;
  state.agy.injected.add(step);
  // Shift any open call slots >= step forward by 1
  const shifted = [];
  for (const [resultStep, toolId] of Array.from(state.agy.slot.entries())) {
    if (resultStep >= step) {
      state.agy.slot.delete(resultStep);
      shifted.push([resultStep + 1, toolId]);
    }
  }
  for (const [newStep, toolId] of shifted) {
    state.agy.slot.set(newStep, toolId);
    state.agy.slotOf.set(toolId, newStep);
  }
}

function applyAgyResult(state, toolId, result) {
  const item = state.openTools.get(toolId);
  if (!item) return;
  item.outputPreview = truncatePreview(result.text);
  item.status = result.error ? "error" : "done";
  state.openTools.delete(toolId);
  const slotStep = state.agy.slotOf.get(toolId);
  if (slotStep !== undefined) {
    state.agy.slot.delete(slotStep);
    state.agy.slotOf.delete(toolId);
  }
  state.agy.callStep.delete(toolId);
}

function openAgySlot(state, toolId, resultStep, plannerStep) {
  state.agy.slot.set(resultStep, toolId);
  state.agy.slotOf.set(toolId, resultStep);
  state.agy.callStep.set(toolId, plannerStep);
  if (state.agy.early.has(resultStep)) {
    const early = state.agy.early.get(resultStep);
    state.agy.early.delete(resultStep);
    applyAgyResult(state, toolId, early);
  }
}

function feedAgyObject(state, obj) {
  const step = obj.step_index;
  const bid = `ag-${step}`;
  const ts = parseTimestamp(obj.created_at);
  const content = typeof obj.content === "string" ? obj.content : "";
  const type = obj.type;

  if (type !== "GENERIC") {
    closeOpenAgyCalls(state, type === "USER_INPUT" ? null : step);
  }
  if (type !== "GENERIC" && type !== "USER_INPUT" && type !== "PLANNER_RESPONSE") {
    injectAgyStep(state, step);
  }

  if (type === "USER_INPUT") {
    const text = extractAgyUserRequest(content);
    if (!text) return;
    state.items.push({
      id: bid,
      kind: "user",
      text,
      ts,
    });
    return;
  }

  if (type === "PLANNER_RESPONSE") {
    if (typeof obj.model === "string" && obj.model) {
      state.usage.model = obj.model;
    }
    if (typeof obj.input_tokens === "number") state.usage.inputTokens = obj.input_tokens;
    if (typeof obj.output_tokens === "number") state.usage.outputTokens = obj.output_tokens;
    if (typeof obj.cache_read_tokens === "number") state.usage.cacheReadTokens = obj.cache_read_tokens;

    if (typeof obj.thinking === "string" && obj.thinking.trim()) {
      state.items.push({
        id: `${bid}-think`,
        kind: "thinking",
        text: obj.thinking.trim(),
        ts,
      });
    }
    const text = content.trim();
    if (text) {
      state.items.push({
        id: bid,
        kind: "assistant",
        markdown: text,
        ts,
      });
    }
    const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
    let at = step;
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (!c || typeof c !== "object") continue;
      at += 1;
      while (state.agy.injected.has(at)) at += 1;

      const toolId = `${bid}-c${i}`;
      const rawName = String(c.name || "tool");
      const args = c.args && typeof c.args === "object" ? c.args : {};

      if (rawName === "ask_question" && Array.isArray(args.questions) && args.questions.length > 0) {
        const firstQ = args.questions[0];
        const qItem = {
          id: `q-${toolId}`,
          kind: "question",
          ts,
          question: {
            title: "Agent question",
            prompt: String(firstQ.question || ""),
            options: (Array.isArray(firstQ.options) ? firstQ.options : []).map((opt, idx) => ({
              index: idx + 1,
              label: String(opt),
              recommended: String(opt).toLowerCase().includes("(recommended)"),
              submitKeys: [String(idx + 1), "Enter"],
            })),
            allowCustom: true,
          },
        };
        state.items.push(qItem);
        state.openTools.set(toolId, qItem);
        openAgySlot(state, toolId, at, step);
        continue;
      }

      const item = {
        id: toolId,
        kind: "tool_call",
        toolName: rawName,
        category: classifyToolCategory(rawName),
        summary: summarizeToolCall(rawName, args),
        filePath: extractToolFilePath(rawName, args),
        inputPreview: formatJsonPreview(args),
        outputPreview: "",
        status: "running",
        ts,
      };
      state.items.push(item);
      state.openTools.set(toolId, item);
      openAgySlot(state, toolId, at, step);
    }
    return;
  }

  if (type === "GENERIC") {
    const isError =
      String(obj.status || "").toUpperCase().includes("ERROR") ||
      String(obj.status || "").toUpperCase().includes("FAIL");
    const result = { text: content, error: isError };
    const toolId = state.agy.slot.get(step);
    if (toolId) {
      applyAgyResult(state, toolId, result);
    } else {
      state.agy.early.set(step, result);
    }
    return;
  }

  if (type === "CHECKPOINT") {
    state.items.push({
      id: bid,
      kind: "status",
      text: "Earlier conversation checkpointed",
      ts,
    });
  }
}

// ---------------------------------------------------------------------------
// Generic terminal fallback
// ---------------------------------------------------------------------------

export function parseFallbackTerminalText(rawText) {
  const clean = stripAnsi(rawText || "").trim();
  if (!clean) return [];
  return [
    {
      id: "fallback-term",
      kind: "assistant",
      markdown: "```text\n" + truncatePreview(clean, 12000) + "\n```",
      ts: 0,
    },
  ];
}
