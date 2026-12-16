const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { describe, it, after } = require("node:test");
const { formatSeenCursor, parseSeenCursorState } = require("../dist");
const { forgetSeenCursorMemory, PUSH_WATERMARK_MAX } = require("../dist/cursor-watermark");

const previousDir = process.env.REGENIC_CRM_CURSOR_DIR;
const directory = mkdtempSync(path.join(tmpdir(), "crm-cursor-"));
process.env.REGENIC_CRM_CURSOR_DIR = directory;

after(() => {
  if (previousDir === undefined) {
    delete process.env.REGENIC_CRM_CURSOR_DIR;
  } else {
    process.env.REGENIC_CRM_CURSOR_DIR = previousDir;
  }
  rmSync(directory, { recursive: true, force: true });
});

describe("push watermark cursor", () => {
  it("keeps a short seen set inline", () => {
    const cursor = formatSeenCursor("all", { "task-1": "rev-1" }, [], 0, "ops-1:ops:all");
    assert.ok(cursor.length <= PUSH_WATERMARK_MAX);
    assert.match(cursor, /"task-1"/);
    assert.equal(parseSeenCursorState({ value: cursor }, "all").seen["task-1"], "rev-1");
  });

  it("stores an oversized seen set behind a pointer that survives restart", () => {
    const seen = {};
    for (let index = 0; index < 100; index += 1) {
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      seen[id] = "a".repeat(32);
    }
    const cursor = formatSeenCursor("all", seen, ["task-held"], 2, "ops-1:ops:all");
    assert.ok(cursor.length <= PUSH_WATERMARK_MAX);
    assert.equal(cursor.includes("00000000-0000-4000-8000-"), false);
    const parsed = JSON.parse(cursor);
    assert.equal(parsed.v, 4);
    assert.equal(parsed.owner, "ops-1:ops:all");

    const restored = parseSeenCursorState({ value: cursor }, "all");
    assert.equal(Object.keys(restored.seen).length, 100);
    assert.equal(restored.seen["00000000-0000-4000-8000-000000000000"], "a".repeat(32));
    assert.deepEqual(restored.pendingRelease, ["task-held"]);
    assert.equal(restored.listPage, 2);

    forgetSeenCursorMemory();
    const fromDisk = parseSeenCursorState({ value: cursor }, "all");
    assert.equal(fromDisk.seen["00000000-0000-4000-8000-000000000099"], "a".repeat(32));
    assert.equal(parseSeenCursorState({ value: cursor }, "scoped").seen["00000000-0000-4000-8000-000000000000"], undefined);
  });
});
