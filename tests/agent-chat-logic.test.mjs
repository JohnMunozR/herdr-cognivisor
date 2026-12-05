import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveMainStackTarget,
  toggleTabChatMode,
  computeBreathingDotFrame,
  computeComposerHeight,
  describeWorkingActivity,
  detectAgentKind,
  groupChatItems,
  estimateChatRowHeight,
  extractFirstPromptFromTranscriptHead,
  extractSlashCommandTerminalOutput,
  filterSlashCommands,
  extractToolFilePath,
  formatMessageWithAttachments,
  formatRelativeAge,
  formatTokenCount,
  getModelPresetsForAgent,
  isSlashCommandMessage,
  normalizeAttachedPaths,
  parseAgyModelsOutput,
  parseAgyUsageOutput,
  parseChatMarkdownBlocks,
  parseClipboardFileUris,
  removeAttachedPath,
  stripSubmitNewline,
  summarizeSessionUsage,
} from "../mods/agent-chat/chat-logic.js";

import {
  encodeClaudeProjectDir,
  parseClaudePidSession,
  extractAgyConversationIdFromPath,
  resolveClaudeSessionFile,
  resolveAgySessionFile,
  extractPidsFromHcGet,
} from "../mods/agent-chat/session-locator.js";

import {
  createParserState,
  feedTranscriptChunk,
  extractAgyUserRequest,
  parseFallbackTerminalText,
} from "../mods/agent-chat/transcript-parser.js";

import { parseBlockedCard } from "../mods/agent-chat/card-parser.js";
import {
  normalizeLayoutSettings,
  parseInstalledFontFamilies,
  filterFontFamilies,
  formatChatFontPillLabel,
} from "../mods/foundry-modals/modals-logic.js";

// ---------------------------------------------------------------------------
// Auto-switch & override state machine
// ---------------------------------------------------------------------------

test("resolveMainStackTarget auto-switches to main-chat for single-pane agent tab", () => {
  const res = resolveMainStackTarget({
    activeTab: { id: "tb1", panes: 1 },
    panes: [{ tab: "tb1", terminal: "t1" }],
    agents: [{ address: "t1", tab: "tb1", app: "claude-code", focused: true }],
    chatViewOverrides: {},
  });
  assert.equal(res.target, "main-chat");
  assert.equal(res.eligible, true);
  assert.equal(res.agent.address, "t1");
});

test("resolveMainStackTarget stays on main-terminal for shell, split, viewer, runner, or terminal override", () => {
  // Plain shell (no agents)
  assert.equal(
    resolveMainStackTarget({
      activeTab: { id: "tb1", panes: 1 },
      panes: [{ tab: "tb1", terminal: "t1" }],
      agents: [],
    }).target,
    "main-terminal",
  );

  // Split tab (panes > 1)
  assert.equal(
    resolveMainStackTarget({
      activeTab: { id: "tb1", panes: 2 },
      panes: [{ tab: "tb1", terminal: "t1" }, { tab: "tb1", terminal: "t2" }],
      agents: [{ address: "t1", tab: "tb1", app: "claude-code" }],
    }).target,
    "main-terminal",
  );

  // Viewer tab (changes-review)
  assert.equal(
    resolveMainStackTarget({
      activeTab: { id: "tb2", panes: 1 },
      panes: [{ tab: "tb2", mod: "changes-review" }],
      agents: [{ address: "t1", tab: "tb2", app: "claude-code" }],
    }).target,
    "main-terminal",
  );

  // Foundry runner terminal excluded
  assert.equal(
    resolveMainStackTarget({
      activeTab: { id: "tb1", panes: 1 },
      panes: [{ tab: "tb1", terminal: "t9" }],
      agents: [{ address: "t9", tab: "tb1", app: "claude-code" }],
      terminals: [{ address: "t9", labels: { foundryRunner: "true" } }],
    }).target,
    "main-terminal",
  );

  // Manual override to terminal
  const overridden = resolveMainStackTarget({
    activeTab: { id: "tb1", panes: 1 },
    panes: [{ tab: "tb1", terminal: "t1" }],
    agents: [{ address: "t1", tab: "tb1", app: "claude-code" }],
    chatViewOverrides: { tb1: { mode: "terminal", updatedAt: 100 } },
  });
  assert.equal(overridden.target, "main-terminal");
  assert.equal(overridden.eligible, true);
  assert.equal(overridden.mode, "terminal");
});

test("toggleTabChatMode flips between terminal and chat cleanly", () => {
  const after1 = toggleTabChatMode({}, "tb1", "main-chat", 1000);
  assert.equal(after1.tb1.mode, "terminal");
  const after2 = toggleTabChatMode(after1, "tb1", "main-terminal", 2000);
  assert.equal(after2.tb1.mode, "chat");
});

test("detectAgentKind identifies Claude Code, Antigravity, and generic agents", () => {
  assert.equal(detectAgentKind({ app: "claude-code" }), "claude");
  assert.equal(detectAgentKind({ program: { name: "Antigravity CLI" } }), "agy");
  assert.equal(detectAgentKind({ app: "agy" }), "agy");
  assert.equal(detectAgentKind({ app: "codex" }), "other");
});

// ---------------------------------------------------------------------------
// Session Locator
// ---------------------------------------------------------------------------

test("session-locator resolves Claude Code session via PID file and cwd fallback", async () => {
  assert.equal(encodeClaudeProjectDir("/home/nmr/Projects/herdr-foundry"), "-home-nmr-Projects-herdr-foundry");
  assert.deepEqual(extractPidsFromHcGet({ pid: 100, foreground: { pid: 205 } }), [205, 100]);

  const parsed = parseClaudePidSession(JSON.stringify({ pid: 205, sessionId: "sess-abc", cwd: "/repo" }));
  assert.equal(parsed.sessionId, "sess-abc");

  const existing = new Set(["/claude/projects/-repo/sess-abc.jsonl"]);
  const hit = await resolveClaudeSessionFile({
    pids: [205],
    cwd: "/repo",
    claudeSessionsDir: "/claude/sessions",
    claudeProjectsDir: "/claude/projects",
    readFile: async (p) => (p === "/claude/sessions/205.json" ? JSON.stringify({ pid: 205, sessionId: "sess-abc", cwd: "/repo" }) : Promise.reject(new Error("ENOENT"))),
    readdir: async () => [],
    stat: async (p) => (existing.has(p) ? { mtimeMs: 500 } : Promise.reject(new Error("ENOENT"))),
  });
  assert.deepEqual(hit, {
    path: "/claude/projects/-repo/sess-abc.jsonl",
    sessionId: "sess-abc",
    source: "pid",
  });
});

test("session-locator resolves Antigravity CLI session via /proc/<pid>/fd presence lock", async () => {
  assert.equal(
    extractAgyConversationIdFromPath("/home/nmr/.gemini/antigravity-cli/presence/645bdf17-3232.lock"),
    "645bdf17-3232",
  );

  const expected = "/home/nmr/.gemini/antigravity-cli/brain/645bdf17-3232/.system_generated/logs/transcript_full.jsonl";
  const hit = await resolveAgySessionFile({
    pids: [4242],
    agyDir: "/home/nmr/.gemini/antigravity-cli",
    exists: async (p) => p === expected,
    listOpenFiles: async (pid) =>
      pid === 4242
        ? ["/dev/null", "/home/nmr/.gemini/antigravity-cli/presence/645bdf17-3232.lock"]
        : [],
  });
  assert.deepEqual(hit, {
    path: expected,
    sessionId: "645bdf17-3232",
    source: "presence-lock",
  });

  // Regression: brand-new session with presence lock but no transcript file yet must NOT steal another old conversation
  const brandNewAgy = await resolveAgySessionFile({
    pids: [5555],
    agyDir: "/home/nmr/.gemini/antigravity-cli",
    exists: async (p) => p === "/home/nmr/.gemini/antigravity-cli/brain/old-unrelated/.system_generated/logs/transcript_full.jsonl",
    readdir: async () => ["old-unrelated"],
    listOpenFiles: async () => ["/home/nmr/.gemini/antigravity-cli/presence/new-empty-conv.lock"],
  });
  assert.deepEqual(brandNewAgy, {
    path: null,
    sessionId: "new-empty-conv",
    source: "presence-lock-empty",
  });

  // Regression: brand-new Claude session with PID file but no JSONL yet must NOT steal an older cwd session
  const brandNewClaude = await resolveClaudeSessionFile({
    pids: [7777],
    cwd: "/repo",
    claudeSessionsDir: "/claude/sessions",
    claudeProjectsDir: "/claude/projects",
    readFile: async () => JSON.stringify({ pid: 7777, sessionId: "brand-new-sess", cwd: "/repo" }),
    exists: async (p) => p === "/claude/projects/-repo/old-unrelated.jsonl",
    readdir: async () => ["old-unrelated.jsonl"],
  });
  assert.deepEqual(brandNewClaude, {
    path: null,
    sessionId: "brand-new-sess",
    source: "pid-empty",
  });
});

// ---------------------------------------------------------------------------
// Claude Code & Antigravity Transcript Parsers
// ---------------------------------------------------------------------------

test("Claude Code incremental JSONL parser handles partial chunks, thinking, tool_use/tool_result pairing, and grouping", () => {
  const state = createParserState("claude");
  const lines = [
    JSON.stringify({ type: "user", uuid: "u1", timestamp: "2026-12-04T10:00:00Z", message: { content: "Fix the bug in app.js" } }),
    JSON.stringify({
      type: "assistant",
      uuid: "a1",
      timestamp: "2026-12-04T10:00:05Z",
      message: {
        model: "claude-sonnet-4-5",
        usage: { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 5000 },
        content: [
          { type: "thinking", thinking: "Let me inspect app.js first." },
          { type: "tool_use", id: "tu1", name: "Read", input: { file_path: "/repo/src/app.js" } },
          { type: "tool_use", id: "tu2", name: "Edit", input: { file_path: "/repo/src/app.js", old_string: "a", new_string: "b" } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      uuid: "u2",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "tu1", content: "const x = 1;" },
          { type: "tool_result", tool_use_id: "tu2", content: "Updated successfully" },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      uuid: "a2",
      message: { content: [{ type: "text", text: "Done! Fixed the issue in `src/app.js`." }] },
    }),
  ].join("\n") + "\n";

  // Feed in two arbitrary split chunks to test partialLine buffering
  feedTranscriptChunk(state, lines.slice(0, 140));
  feedTranscriptChunk(state, lines.slice(140));

  assert.equal(state.usage.model, "claude-sonnet-4-5");
  assert.equal(state.usage.inputTokens, 1200);
  assert.equal(state.openTools.size, 0);

  const grouped = groupChatItems(state.items);
  assert.equal(grouped.length, 4); // user, thinking, tool_group, assistant
  assert.equal(grouped[0].kind, "user");
  assert.equal(grouped[1].kind, "thinking");
  assert.equal(grouped[2].kind, "tool_group");
  assert.equal(grouped[2].calls.length, 2);
  assert.equal(grouped[2].summary, "Read 1 file · Edited 1 file");
  assert.equal(grouped[2].calls[0].filePath, "/repo/src/app.js");
  assert.equal(grouped[2].calls[0].status, "done");
  assert.equal(grouped[3].kind, "assistant");
  assert.match(grouped[3].markdown, /Fixed the issue/);
});

test("Antigravity CLI JSONL parser handles USER_REQUEST, out-of-order GENERIC results, injected SYSTEM_MESSAGE, ask_question, and denied calls", () => {
  assert.equal(
    extractAgyUserRequest("<USER_REQUEST>\nPlan the chat feature\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"),
    "Plan the chat feature",
  );

  const state = createParserState("agy");
  const lines = [
    JSON.stringify({ step_index: 1, source: "USER", type: "USER_INPUT", content: "<USER_REQUEST>\nCheck tests\n</USER_REQUEST>" }),
    // Out-of-order GENERIC result arriving before PLANNER_RESPONSE!
    JSON.stringify({ step_index: 3, source: "SYSTEM", type: "GENERIC", status: "DONE", content: "all 10 tests passed" }),
    JSON.stringify({
      step_index: 2,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      thinking: "Running npm test",
      content: "I will run the tests now.",
      tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }],
    }),
    // Planner asks a question and has a denied call before next USER_INPUT
    JSON.stringify({
      step_index: 4,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      content: "",
      tool_calls: [
        { name: "ask_question", args: { questions: [{ question: "Which mode?", options: ["(Recommended) Auto", "Manual"] }] } },
        { name: "write_file", args: { Path: "/repo/foo.js", Content: "x" } },
      ],
    }),
    JSON.stringify({ step_index: 7, source: "USER", type: "USER_INPUT", content: "<USER_REQUEST>\nAuto\n</USER_REQUEST>" }),
  ].join("\n") + "\n";

  feedTranscriptChunk(state, lines);

  const grouped = groupChatItems(state.items);
  const runCall = state.items.find((i) => i.kind === "tool_call" && i.toolName === "run_command");
  assert.equal(runCall.status, "done");
  assert.equal(runCall.outputPreview, "all 10 tests passed");

  const deniedCall = state.items.find((i) => i.kind === "tool_call" && i.toolName === "write_file");
  assert.equal(deniedCall.status, "denied");

  const questionItem = grouped.find((i) => i.kind === "question");
  assert.ok(questionItem);
  assert.equal(questionItem.question.options.length, 2);
  assert.equal(questionItem.question.options[0].recommended, true);
});

test("parseFallbackTerminalText strips ANSI escapes cleanly", () => {
  const items = parseFallbackTerminalText("\x1b[32mHello\x1b[0m world");
  assert.equal(items.length, 1);
  assert.match(items[0].markdown, /Hello world/);
  assert.ok(!items[0].markdown.includes("\x1b"));
});

// ---------------------------------------------------------------------------
// Blocked Approval & Question Card Parser
// ---------------------------------------------------------------------------

test("parseBlockedCard parses Claude Code approval prompts and numbered questions", () => {
  const approvalScreen = [
    "────────────────────────────────────",
    "Bash command",
    "  npm test",
    "Do you want to proceed?",
    "❯ 1. Yes",
    "  2. Yes, and don't ask again for npm test",
    "  3. No",
  ].join("\n");

  const card = parseBlockedCard(approvalScreen, "claude");
  assert.equal(card.kind, "approval");
  assert.equal(card.title, "Bash command");
  assert.match(card.command, /npm test/);
  assert.equal(card.options.length, 3);
  assert.equal(card.options[0].style, "primary");
  assert.equal(card.options[2].style, "danger");
  assert.deepEqual(card.options[0].submitKeys, ["1", "Enter"]);

  const questionScreen = [
    "Which agent parser should be prioritized?",
    "❯ 1. (Recommended) Claude Code & Antigravity",
    "  2. Codex",
    "  3. Type something else",
  ].join("\n");

  const qCard = parseBlockedCard(questionScreen, "agy");
  assert.equal(qCard.kind, "question");
  assert.equal(qCard.options.length, 3);
  assert.equal(qCard.options[0].recommended, true);
  assert.equal(qCard.allowCustom, true);
});

// ---------------------------------------------------------------------------
// Helpers: slash commands, row height, file paths, token formatting
// ---------------------------------------------------------------------------

test("helpers filter slash commands, extract file paths, estimate heights, and format tokens", () => {
  const cmds = filterSlashCommands("claude", "/comp");
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].name, "/compact");

  assert.equal(extractToolFilePath("edit_file", { Path: "/a/b/c.js" }), "/a/b/c.js");
  assert.equal(formatTokenCount(14500), "15k");
  assert.equal(formatTokenCount(1_250_000), "1.25M");

  const hCollapsed = estimateChatRowHeight(
    { id: "tg-1", kind: "tool_group", calls: [{ id: "c1", inputPreview: "a\nb\nc\nd\ne" }] },
    700,
    new Set(),
  );
  const hExpanded = estimateChatRowHeight(
    { id: "tg-1", kind: "tool_group", calls: [{ id: "c1", inputPreview: "a\nb\nc\nd\ne" }] },
    700,
    new Set(["tg-1"]),
  );
  assert.ok(hExpanded > hCollapsed);

  assert.equal(stripSubmitNewline("hello\n", "hello"), "hello");
  assert.equal(stripSubmitNewline("hel\nlo", "hello"), "hello");
  assert.equal(stripSubmitNewline("line1\nline2", "line1"), "line1\nline2");
});

test("layout-settings font discovery, filtering, and normalization", () => {
  const parsed = parseInstalledFontFamilies(
    "JetBrainsMono Nerd Font,JetBrainsMono NF\nFira Code\njetbrainsmono nerd font\n.HiddenFont\nInter\n",
  );
  assert.deepEqual(parsed, ["Fira Code", "Inter", "JetBrainsMono Nerd Font", "JetBrainsMono NF"]);
  assert.deepEqual(filterFontFamilies(parsed, "jetbrains"), [
    "JetBrainsMono Nerd Font",
    "JetBrainsMono NF",
  ]);

  const normalized = normalizeLayoutSettings({
    chatFont: "  JetBrainsMono NF ",
    uiFont: " Inter ",
    chatFontSize: 14,
    autoSwitchChat: false,
  });
  assert.deepEqual(normalized, {
    chatFont: "JetBrainsMono NF",
    uiFont: "Inter",
    chatFontSize: 14,
    autoSwitchChat: false,
  });

  const clamped = normalizeLayoutSettings({ chatFontSize: 99 });
  assert.equal(clamped.chatFontSize, 13);
  assert.equal(clamped.autoSwitchChat, true);

  assert.equal(formatChatFontPillLabel(""), "Default");
  assert.equal(formatChatFontPillLabel("JetBrainsMono NF"), "JetBrainsMono NF");
  assert.equal(formatChatFontPillLabel("Noto Sans Armenian Condensed Black", 22), "Noto Sans Armenian Co…");

  const mdBlocks = parseChatMarkdownBlocks("## Title\n\nHello world\n\n- Item 1\n- Item 2\n\n```js\nconst x = 1;\n```\n\n> Note");
  assert.deepEqual(
    mdBlocks.map((b) => b.kind),
    ["heading", "paragraph", "list", "code", "quote"],
  );
  assert.equal(mdBlocks[3].lang, "js");
  assert.equal(mdBlocks[3].code, "const x = 1;");

  const working = describeWorkingActivity({
    agent: { app: "antigravity", status: "working", since: 10_000 },
    groupedItems: [
      { kind: "tool_group", calls: [{ summary: "Edited main.js", status: "running" }] },
    ],
    now: 17_000,
  });
  assert.equal(working.active, true);
  assert.equal(working.label, "Running · Edited main.js");
  assert.equal(working.elapsedSec, 7);

  assert.equal(describeWorkingActivity({ agent: { app: "claude-code", status: "idle" } }), null);

  const attached = normalizeAttachedPaths(["/a/foo.js"], ["/a/foo.js", "/b/my file.png"]);
  assert.deepEqual(attached, ["/a/foo.js", "/b/my file.png"]);
  assert.deepEqual(removeAttachedPath(attached, "/a/foo.js"), ["/b/my file.png"]);
  assert.equal(
    formatMessageWithAttachments("Check this", attached),
    'Check this\n/a/foo.js "/b/my file.png"',
  );

  assert.deepEqual(
    parseClipboardFileUris("copy\nfile:///home/nmr/my%20file.png\n# comment\nfile://localhost/tmp/a.txt\n"),
    ["/home/nmr/my file.png", "/tmp/a.txt"],
  );
});

test("slash command terminal output capture extracts new output and interactive TUI menus", () => {
  assert.equal(isSlashCommandMessage("/status"), true);
  assert.equal(isSlashCommandMessage("  /model sonnet"), true);
  assert.equal(isSlashCommandMessage("hello /status"), false);

  const before = ["Previous turn line 1", "Previous turn line 2", "❯ "];
  const after = [
    "Previous turn line 1",
    "Previous turn line 2",
    "❯ /status",
    "\x1b[36mModel:\x1b[0m claude-opus-4",
    "Context: 12% used",
    "❯ ",
  ];
  const res = extractSlashCommandTerminalOutput(before, after, "/status");
  assert.equal(res.isInteractiveMenu, false);
  assert.equal(res.output, "Model: claude-opus-4\nContext: 12% used");
  assert.equal(res.lineCount, 2);

  const menuAfter = [
    "Select model",
    "❯ 1. Sonnet 4.5",
    "  2. Opus 4.1",
    "  3. Haiku 4",
    "Enter to select · Esc to cancel",
  ];
  const menuRes = extractSlashCommandTerminalOutput(before, menuAfter, "/model");
  assert.equal(menuRes.isInteractiveMenu, true);
  assert.equal(menuRes.menuOptions.length, 3);
  assert.equal(menuRes.menuOptions[0].selected, true);
  assert.deepEqual(menuRes.menuOptions[0].submitKeys, ["Enter"]);
  assert.deepEqual(menuRes.menuOptions[2].submitKeys, ["Down", "Down", "Enter"]);

  const rowH = estimateChatRowHeight({
    id: "slash-1",
    kind: "slash_output",
    command: "/model",
    output: menuRes.output,
    isInteractiveMenu: true,
    menuOptions: menuRes.menuOptions,
  });
  assert.ok(rowH > 150);
});

test("model presets, usage summary, and resume transcript title extraction work cleanly", () => {
  const agyModels = getModelPresetsForAgent("agy");
  assert.ok(agyModels.some((m) => m.id === "gemini-4-neon-medium"));
  const claudeModels = getModelPresetsForAgent("claude");
  assert.ok(claudeModels.some((m) => m.id === "sonnet"));

  const stats = summarizeSessionUsage(
    { usage: { model: "gemini-4-neon-medium", inputTokens: 3200, outputTokens: 900 } },
    [
      { kind: "user", text: "Hi" },
      { kind: "tool_group", calls: [{ id: "1" }, { id: "2" }] },
      { kind: "assistant", markdown: "Hello" },
    ],
  );
  assert.equal(stats.totalTokens, 4100);
  assert.equal(stats.userTurns, 1);
  assert.equal(stats.assistantTurns, 1);
  assert.equal(stats.toolCalls, 2);

  const claudeHead = JSON.stringify({ type: "user", message: { content: "Fix sidebar layout" } });
  assert.equal(extractFirstPromptFromTranscriptHead(claudeHead), "Fix sidebar layout");

  const agyHead = JSON.stringify({
    parts: [{ text: "<USER_REQUEST>\nRedesign Foundry\n</USER_REQUEST>" }],
  });
  assert.equal(extractFirstPromptFromTranscriptHead(agyHead), "Redesign Foundry");

  const now = 20_000_000;
  assert.equal(formatRelativeAge(now - 30_000, now), "just now");
  assert.equal(formatRelativeAge(now - 5 * 60_000, now), "5m ago");
  assert.equal(formatRelativeAge(now - 3 * 3600_000, now), "3h ago");

  const models = parseAgyModelsOutput(
    "\r⠋ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)\nclaude-opus-5-5-high           Claude Opus 5.5 (High)\n",
  );
  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    id: "gemini-4-neon-high",
    label: "Gemini 4 Neon (High)",
    desc: "gemini-4-neon-high",
  });
  assert.equal(models[1].id, "claude-opus-5-5-high");

  const quotas = parseAgyUsageOutput(
    "\r⠙ Fetching usage...\rQuota:\nGemini Models          Weekly Limit Remaining     59%   2026-12-08 10:10 -05\nClaude and GPT models  Weekly Limit Remaining     100%  1969-12-31 19:00 -05\n",
  );
  assert.equal(quotas.length, 2);
  assert.equal(quotas[0].remainingPct, 59);
  assert.equal(quotas[0].resetAt, "2026-12-08 10:10 -05");
  assert.equal(quotas[1].remainingPct, 100);
  assert.equal(quotas[1].resetAt, "");

  // Composer grows cleanly 1 -> 2 -> 3 lines max and caps at 3 lines
  const h1 = computeComposerHeight("hi", 720, 14, 3);
  const h2 = computeComposerHeight("line1\nline2", 720, 14, 3);
  const h3 = computeComposerHeight("line1\nline2\nline3", 720, 14, 3);
  const h5 = computeComposerHeight("1\n2\n3\n4\n5", 720, 14, 3);
  assert.ok(h2 > h1 && h3 > h2);
  assert.equal(h5, h3);

  // Blank lines in markdown do not inflate assistant row height into empty voids
  const hCompact = estimateChatRowHeight({ id: "a1", kind: "assistant", markdown: "Para 1\nPara 2" }, 720, null, 14);
  const hSpaced = estimateChatRowHeight({ id: "a2", kind: "assistant", markdown: "Para 1\n\n\n\nPara 2" }, 720, null, 14);
  assert.ok(Math.abs(hSpaced - hCompact) <= 10);

  // Breathing working dot expands at pi and contracts at 0/2pi cleanly
  const minDot = computeBreathingDotFrame(0, 16);
  const maxDot = computeBreathingDotFrame(Math.PI, 16);
  assert.equal(minDot.box, 16);
  assert.ok(maxDot.coreSize > minDot.coreSize);
  assert.ok(maxDot.haloSize > minDot.haloSize);
  assert.match(maxDot.haloAlpha, /^[0-9a-f]{2}$/);
});
