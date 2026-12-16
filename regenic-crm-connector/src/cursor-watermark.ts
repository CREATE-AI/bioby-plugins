import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Core rejects a push watermark longer than this. Zod max is inclusive. */
export const PUSH_WATERMARK_MAX = 4096;

const REF = /^[a-f0-9]{32}$/;
const OWNER = /^[A-Za-z0-9._:-]{1,200}$/;
const KEPT_SNAPSHOTS = 32;

const memory = new Map<string, string>();
/** Refs the kernel has already handed back. Those files stay until a newer ack replaces them. */
const pinnedByOwner = new Map<string, Set<string>>();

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
export function watermarkCursor(owner: string | undefined, body: string): string {
  if (body.length <= PUSH_WATERMARK_MAX) {
    return body;
  }
  const safeOwner = ownerKey(owner);
  const ref = createHash("sha256").update(`${safeOwner}\0${body}`).digest("hex").slice(0, 32);
  remember(safeOwner, ref, body);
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
  pinnedByOwner.clear();
}

function remember(owner: string, ref: string, body: string): void {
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
  memory.set(cacheKey(owner, ref), body);
  try {
    retainSnapshots(dir, owner, ref);
  } catch {
    // The new body is already on disk. Cleanup can wait for the next poll.
  }
}

function load(owner: string, ref: string): string | undefined {
  const key = cacheKey(owner, ref);
  const cached = memory.get(key);
  if (cached) {
    pin(owner, ref);
    return cached;
  }
  try {
    const file = path.join(cursorDirectory(), directoryName(owner), `${ref}.json`);
    const body = readFileSync(file, "utf8");
    if (!body.trim()) {
      return undefined;
    }
    const now = new Date();
    utimesSync(file, now, now);
    memory.set(key, body);
    pin(owner, ref);
    return body;
  } catch {
    return undefined;
  }
}

function retainSnapshots(dir: string, owner: string, writtenRef: string): void {
  const pinned = pinnedByOwner.get(owner) ?? new Set<string>();
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const file = path.join(dir, name);
      return { name, file, mtime: statSync(file).mtimeMs };
    })
    .sort((left, right) => right.mtime - left.mtime);
  files.forEach((file, index) => {
    const ref = file.name.slice(0, -".json".length);
    if (ref === writtenRef || pinned.has(ref) || index < KEPT_SNAPSHOTS) {
      return;
    }
    rmSync(file.file, { force: true });
  });
}

function pin(owner: string, ref: string): void {
  const pins = pinnedByOwner.get(owner) ?? new Set<string>();
  pins.add(ref);
  pinnedByOwner.set(owner, pins);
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
