import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  BLAME_READ_GIT_FLAGS,
  BLAME_GUTTER_WIDTH,
  buildGitBlameArgs,
  parseGitBlamePorcelain,
  formatBlameDate,
  formatBlameAuthor,
  formatBlameGutterEntry,
  computeContextMenuPosition,
  createBlameCache,
} from "../shared/git-blame-logic.js";

describe("shared git-blame-logic", () => {
  it("builds lock-free git blame arguments with optional rev", () => {
    assert.deepEqual(BLAME_READ_GIT_FLAGS, [
      "--no-optional-locks",
      "-c", "core.fsmonitor=false",
      "-c", "diff.autoRefreshIndex=false",
    ]);
    assert.deepEqual(buildGitBlameArgs({ filePath: "src/app.js" }), [
      ...BLAME_READ_GIT_FLAGS,
      "blame",
      "--line-porcelain",
      "--",
      "src/app.js",
    ]);
    assert.deepEqual(buildGitBlameArgs({ rev: "origin/feat/x", filePath: "src/app.js" }), [
      ...BLAME_READ_GIT_FLAGS,
      "blame",
      "--line-porcelain",
      "origin/feat/x",
      "--",
      "src/app.js",
    ]);
  });

  it("parses git blame --line-porcelain output including uncommitted lines", () => {
    const sample = [
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2 1 1 1",
      "author John Munoz",
      "author-mail <john@example.com>",
      "author-time 1764288000",
      "author-tz -0500",
      "committer John Munoz",
      "committer-mail <john@example.com>",
      "committer-time 1764288000",
      "committer-tz -0500",
      "summary feat: add pr review",
      "filename src/app.js",
      "\tconst x = 1;",
      "0000000000000000000000000000000000000000 2 2 1",
      "author Not Committed Yet",
      "author-mail <not.committed.yet>",
      "author-time 1764291600",
      "author-tz -0500",
      "summary Version of src/app.js from index",
      "filename src/app.js",
      "\tconst y = 2;",
    ].join("\n");

    const map = parseGitBlamePorcelain(sample);
    assert.equal(map.size, 2);

    const l1 = map.get(1);
    assert.equal(l1.shortHash, "a1b2c3d");
    assert.equal(l1.author, "John Munoz");
    assert.equal(l1.authorTime, 1764288000);
    assert.equal(l1.summary, "feat: add pr review");
    assert.equal(l1.uncommitted, false);

    const l2 = map.get(2);
    assert.equal(l2.uncommitted, true);
    assert.equal(l2.author, "Not Committed Yet");
  });

  it("formats author names, YYYY-MM-DD dates, and gutter entries cleanly", () => {
    assert.equal(formatBlameAuthor("Not Committed Yet"), "Uncommitted");
    assert.equal(formatBlameAuthor("Alexandria Montgomery", 12), "Alexandria …");
    assert.match(formatBlameDate(1764288000), /^\d{4}-\d{2}-\d{2}$/);

    const committed = formatBlameGutterEntry({
      author: "John Munoz",
      authorTime: 1764288000,
      uncommitted: false,
    });
    assert.equal(committed.author, "John Munoz");
    assert.match(committed.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(committed.text, `${committed.author} · ${committed.date}`);

    const local = formatBlameGutterEntry({ uncommitted: true });
    assert.equal(local.text, "Uncommitted · local");
    assert.equal(BLAME_GUTTER_WIDTH > 120, true);
  });

  it("clamps right-click context menu coordinates inside viewport", () => {
    assert.deepEqual(
      computeContextMenuPosition({ x: 780, y: 490, containerWidth: 800, containerHeight: 500, menuWidth: 192, menuHeight: 40, margin: 8 }),
      { left: 600, top: 452 }
    );
    assert.deepEqual(
      computeContextMenuPosition({ x: -10, y: 2, containerWidth: 800, containerHeight: 500, menuWidth: 192, menuHeight: 40, margin: 8 }),
      { left: 8, top: 8 }
    );
  });

  it("evicts oldest entries in bounded LRU blame cache", () => {
    const cache = createBlameCache(2);
    const m1 = new Map([[1, { author: "A" }]]);
    const m2 = new Map([[1, { author: "B" }]]);
    const m3 = new Map([[1, { author: "C" }]]);
    cache.set("k1", m1);
    cache.set("k2", m2);
    assert.equal(cache.get("k1"), m1); // touch k1 so k2 becomes LRU
    cache.set("k3", m3);
    assert.equal(cache.size(), 2);
    assert.equal(cache.get("k2"), null);
    assert.equal(cache.get("k1"), m1);
    assert.equal(cache.get("k3"), m3);
  });

  it("stays byte-identical across consuming mods", () => {
    const src = readFileSync(resolve("shared/git-blame-logic.js"), "utf8");
    for (const rel of [
      "mods/files-search/git-blame-logic.js",
      "mods/changes-review/git-blame-logic.js",
      "mods/pr-review/git-blame-logic.js",
    ]) {
      assert.equal(readFileSync(resolve(rel), "utf8"), src, `${rel} must match shared/git-blame-logic.js`);
    }
  });
});
