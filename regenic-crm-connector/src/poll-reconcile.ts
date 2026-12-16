import type { ConnectorCursor, IngestRecord, PollResult } from "@regenic/domain";
import {
  omitSeenIds,
  peekDurableOpenWindowReleases,
  takeDurableOpenWindowReleases,
  uniqueIds,
  type OpenWindowLedger,
} from "./open-window";
import {
  formatSeenCursor,
  parseSeenCursorState,
  toPollResult,
  type LiveReconcileItem,
  reconcileRecords,
} from "./reconcile";
import type { CrmScope } from "./locators";
import type { HideThread } from "./list-fold";
import { foldGoneIds } from "./list-fold";

/**
 * Core still runs one history poll after the first push when the install
 * backfills. This queue has no older pages. Returning the push watermark
 * without listing or draining leaves live releases on the watermark the
 * tail resumes.
 */
/** Keep the previous watermark. Used when the tail has already dropped this poll. */
export function unchangedPoll(input: {
  cursor: ConnectorCursor | null;
  connectorId: string;
  orgId: string;
  receivedAt: string;
}): PollResult {
  return toPollResult({
    connectorId: input.connectorId,
    orgId: input.orgId,
    receivedAt: input.receivedAt,
    cursor: input.cursor?.value,
    nextCursor: input.cursor?.value ?? "",
    records: [],
  });
}

export function caughtUpHistoryPoll(input: {
  older?: boolean;
  cursor: ConnectorCursor | null;
  pushWatermark?: string;
  connectorId: string;
  orgId: string;
  receivedAt: string;
}): PollResult | undefined {
  if (input.older !== true) {
    return undefined;
  }
  const watermark = input.pushWatermark?.trim() || input.cursor?.value?.trim() || "";
  return toPollResult({
    connectorId: input.connectorId,
    orgId: input.orgId,
    receivedAt: input.receivedAt,
    cursor: input.cursor?.value,
    nextCursor: watermark,
    records: [],
  });
}

export async function collectPendingReleases(input: {
  cursor: ConnectorCursor | null;
  scope: CrmScope;
  storeKey: string;
  ledger?: OpenWindowLedger;
}): Promise<string[]> {
  const state = parseSeenCursorState(input.cursor, input.scope);
  return uniqueIds([
    ...state.pendingRelease,
    ...Array.from(peekDurableOpenWindowReleases(input.storeKey)),
    ...Array.from(input.ledger?.peek() ?? []),
  ]);
}

export function nextListPage(page: number, listedLength: number, pageSize: number): number {
  return listedLength < pageSize ? 0 : page + 1;
}

function peekLiveReleases(storeKey: string, ledger?: OpenWindowLedger): string[] {
  return uniqueIds([
    ...Array.from(peekDurableOpenWindowReleases(storeKey)),
    ...Array.from(ledger?.peek() ?? []),
  ]);
}

export async function finalizeOpenWindowPoll<T extends { id: string }>(input: {
  cursor: ConnectorCursor | null;
  scope: CrmScope;
  storeKey: string;
  seen: Record<string, string>;
  ledger?: OpenWindowLedger;
  preDrop: string[];
  listed: T[];
  listOk: boolean;
  listPage: number;
  pageSize: number;
  occupies: (item: T) => boolean;
  skipOccupying: ReadonlySet<string>;
  confirmMaybeGone: (ids: string[]) => Promise<string[]>;
  toLiveItems: (live: T[]) => LiveReconcileItem[];
  foldThreadId: (id: string) => string;
  hideThread?: HideThread;
  connectorId: string;
  orgId: string;
  receivedAt: string;
  /** Directory for an oversized cursor. Separate from the release ledger key. */
  cursorOwner?: string;
  /** From `beginCursorPoll`. An older poll must not publish over a newer one. */
  pollGeneration?: number;
  signal?: AbortSignal;
  selectListedLive: typeof import("./reconcile").selectListedLive;
  toPollResult: typeof import("./reconcile").toPollResult;
}) {
  const drop = uniqueIds([...input.preDrop, ...peekLiveReleases(input.storeKey, input.ledger)]);
  const abandoned = () => {
    if (!input.signal?.aborted) {
      return undefined;
    }
    // The live tail already dropped this attempt. Resolving avoids an
    // unhandled rejection, and skipping the write leaves the acked body.
    return unchangedPoll(input);
  };
  const finish = async (nextSeen: Record<string, string>, records: IngestRecord[], page: number) => {
    const stopped = abandoned();
    if (stopped) {
      return stopped;
    }
    const already = new Set(drop);
    const late = peekLiveReleases(input.storeKey, input.ledger).filter((id) => !already.has(id));
    const applied = uniqueIds([...drop, ...late]);
    const seenAfterLate = omitSeenIds(nextSeen, late);
    if (late.length > 0) {
      await foldGoneIds(late, input.hideThread, input.foldThreadId);
    }
    const stoppedLate = abandoned();
    if (stoppedLate) {
      return stoppedLate;
    }
    const stillPending = uniqueIds(
      applied.filter((id) => seenAfterLate[id] !== undefined),
    );
    const nextCursor = formatSeenCursor(
      input.scope,
      seenAfterLate,
      stillPending,
      page,
      input.cursorOwner ?? input.storeKey,
      input.pollGeneration,
    );
    takeDurableOpenWindowReleases(input.storeKey);
    input.ledger?.drain();
    return input.toPollResult({
      connectorId: input.connectorId,
      orgId: input.orgId,
      receivedAt: input.receivedAt,
      cursor: input.cursor?.value,
      nextCursor,
      records,
    });
  };

  if (!input.listOk) {
    const nextSeen = omitSeenIds(input.seen, drop);
    await foldGoneIds(drop, input.hideThread, input.foldThreadId);
    return finish(nextSeen, [], input.listPage);
  }

  const dropSet = new Set(drop);
  const listed = input.listed.filter((item) => !dropSet.has(item.id));
  const seenAfterPreDrop = omitSeenIds(input.seen, drop);
  const { live, maybeGone, releaseFromSeen } = input.selectListedLive(
    listed,
    seenAfterPreDrop,
    input.occupies,
    new Set([...input.skipOccupying, ...dropSet]),
  );
  const dropFromSeen = uniqueIds([...drop, ...releaseFromSeen]);
  const confirmedGone = await input.confirmMaybeGone(maybeGone);
  const disappeared = uniqueIds([...confirmedGone, ...dropFromSeen]);
  await foldGoneIds(disappeared, input.hideThread, input.foldThreadId);
  const reconciled = reconcileRecords({
    seen: input.seen,
    live: input.toLiveItems(live),
    disappeared: disappeared.map((id) => ({ id })),
  });
  return finish(
    reconciled.nextSeen,
    reconciled.records,
    nextListPage(input.listPage, input.listed.length, input.pageSize),
  );
}
