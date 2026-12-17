import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Core rejects a push watermark longer than this. Zod max is inclusive. */
export const PUSH_WATERMARK_MAX = 4096;

const REF = /^[a-f0-9]{32}$/;
const OWNER = /^[A-Za-z0-9._:-]{1,200}$/;

const memory = new Map<string, string>();
/**
 * Bodies a later poll must not delete: the cursor this process last resumed,
 * and the recent watermarks it already published. One published body is not
 * enough — a poll that resumed an older cursor can finish after a newer
 * watermark was stored.
 */
const RECENT_PUBLISHED = 8;
const holds = new Map<string, { loaded?: string; written: string[] }>();
/** Latest poll started for an owner. An older poll must not publish or delete. */
const pollGeneration = new Map<string, number>();

export class CursorWatermarkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CursorWatermarkError";
  }
}

/**
 * The live tail stores `next_cursor` as the push watermark. A pending-queue
 * seen set does not fit in 4096 characters, so the watermark keeps a short
 * pointer and the body stays beside it.
 * A pointer is returned only after the body is durable. A missing body throws
 * so the poll keeps the previous watermark instead of clearing `seen`.
 */
export function beginCursorPoll(owner: string | undefined): number {
  const safeOwner = ownerKey(owner);
  const next = (pollGeneration.get(safeOwner) ?? 0) + 1;
  pollGeneration.set(safeOwner, next);
  return next;
}

export function watermarkCursor(
  owner: string | undefined,
  body: string,
  generation?: number,
): string {
  if (body.length <= PUSH_WATERMARK_MAX) {
    return body;
  }
  const safeOwner = ownerKey(owner);
  assertCurrentPoll(safeOwner, generation);
  const ref = createHash("sha256").update(`${safeOwner}\0${body}`).digest("hex").slice(0, 32);
  remember(safeOwner, ref, body, generation);
  return JSON.stringify({ v: 4, owner: safeOwner, ref });
}

export function resolveWatermarkCursor(cursor: string): string | undefined {
  const pointer = readPointer(cursor);
  if (!pointer) {
    return undefined;
  }
  const body = load(pointer.owner, pointer.ref);
  if (!body) {
    throw new CursorWatermarkError(
      `CRM cursor ${pointer.ref} is missing; refusing to clear the seen set`,
    );
  }
  return body;
}

/** Drop the in-process copy so the next read has to use the stored body. */
export function forgetSeenCursorMemory(): void {
  memory.clear();
  holds.clear();
  pollGeneration.clear();
}

function remember(
  owner: string,
  ref: string,
  body: string,
  generation: number | undefined,
): void {
  assertCurrentPoll(owner, generation);
  const dir = path.join(cursorDirectory(), directoryName(owner));
  const target = path.join(dir, `${ref}.json`);
  const temporary = path.join(dir, `.${ref}.${process.pid}.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(temporary, body, "utf8");
    renameSync(temporary, target);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The failed write must not leave a pointer either way.
    }
    const detail = error instanceof Error ? error.message : "unknown write error";
    throw new CursorWatermarkError(`cannot store CRM cursor ${ref}: ${detail}`);
  }
  assertCurrentPoll(owner, generation);
  const hold = holds.get(owner) ?? { written: [] };
  const written = hold.written ?? [];
  hold.written = [...written.filter((item) => item !== ref), ref].slice(-RECENT_PUBLISHED);
  holds.set(owner, hold);
  memory.set(cacheKey(owner, ref), body);
  try {
    retainSnapshots(dir, owner);
  } catch (error) {
    if (error instanceof CursorWatermarkError) {
      throw error;
    }
    // The new body is already on disk. Cleanup can wait for the next poll.
  }
}

function assertCurrentPoll(owner: string, generation: number | undefined): void {
  if (generation === undefined) {
    return;
  }
  if (pollGeneration.get(owner) !== generation) {
    throw new CursorWatermarkError("stale CRM poll; keeping the current cursor");
  }
}

function load(owner: string, ref: string): string | undefined {
  const key = cacheKey(owner, ref);
  const cached = memory.get(key);
  if (cached) {
    noteLoaded(owner, ref);
    return cached;
  }
  const file = path.join(cursorDirectory(), directoryName(owner), `${ref}.json`);
  let body: string;
  try {
    body = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  if (!body.trim()) {
    return undefined;
  }
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch {
    // The body was read. A failed timestamp must not look like a missing cursor.
  }
  memory.set(key, body);
  noteLoaded(owner, ref);
  return body;
}

function noteLoaded(owner: string, ref: string): void {
  const hold = holds.get(owner) ?? { written: [] };
  hold.loaded = ref;
  holds.set(owner, hold);
}

function retainSnapshots(dir: string, owner: string): void {
  const hold = holds.get(owner);
  const keep = new Set<string>(hold?.written ?? []);
  if (hold?.loaded) {
    keep.add(hold.loaded);
  }
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const ref = name.slice(0, -".json".length);
    if (keep.has(ref)) {
      continue;
    }
    rmSync(path.join(dir, name), { force: true });
    memory.delete(cacheKey(owner, ref));
  }
}

function readPointer(cursor: string): { owner: string; ref: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (record.v !== 4 || typeof record.ref !== "string" || !REF.test(record.ref)) {
    return undefined;
  }
  const owner = typeof record.owner === "string" ? ownerKey(record.owner) : "shared";
  return { owner, ref: record.ref };
}

function cacheKey(owner: string, ref: string): string {
  return `${owner}\0${ref}`;
}

function ownerKey(owner: string | undefined): string {
  const trimmed = owner?.trim() ?? "";
  return OWNER.test(trimmed) ? trimmed : "shared";
}

function directoryName(owner: string): string {
  return owner.replace(/:/g, "_");
}

function cursorDirectory(): string {
  const override = process.env.REGENIC_CRM_CURSOR_DIR?.trim();
  if (override) {
    return override;
  }
  return path.join(homedir(), ".regenic", "crm-connector", "cursors");
}
