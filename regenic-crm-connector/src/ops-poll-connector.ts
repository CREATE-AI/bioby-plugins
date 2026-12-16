import type { ConnectorCursor, PollResult } from "@regenic/domain";
import {
  CRM_LIST_PAGE_SIZE,
  CrmApiError,
  occupiesOpsWindow,
  type CrmClient,
  type CrmOpsTask,
  isEmailSubmitPending,
} from "./crm-client";
import { uniqueIds, type OpenWindowLedger, openWindowStoreKey } from "./open-window";
import { CRM_SOURCE, crmScopeOf, opsTaskThreadId } from "./locators";
import { opsTaskRecord } from "./records";
import {
  caughtUpHistoryPoll,
  collectPendingReleases,
  finalizeOpenWindowPoll,
  unchangedPoll,
} from "./poll-reconcile";
import { beginCursorPoll } from "./cursor-watermark";
import {
  parseSeenCursorState,
  revisionOf,
  selectListedLive,
  toPollResult,
} from "./reconcile";
import type { HideThread } from "./list-fold";

export interface CrmOpsPollConnectorOptions {
  connector_id: string;
  org_id: string;
  now?: () => string;
  hideThread?: HideThread;
  openWindowLedger?: OpenWindowLedger;
}

export class CrmOpsPollConnector {
  readonly source = CRM_SOURCE;
  private readonly now: () => string;

  constructor(
    private readonly client: CrmClient,
    private readonly options: CrmOpsPollConnectorOptions,
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async poll(
    cursor: ConnectorCursor | null,
    options?: { older?: boolean; signal?: AbortSignal; push_watermark?: string },
  ): Promise<PollResult> {
    const caughtUp = caughtUpHistoryPoll({
      older: options?.older,
      cursor,
      pushWatermark: options?.push_watermark,
      connectorId: this.options.connector_id,
      orgId: this.options.org_id,
      receivedAt: this.now(),
    });
    if (caughtUp) {
      return caughtUp;
    }
    const scope = crmScopeOf(this.client.hasToken);
    const storeKey = openWindowStoreKey(this.options.connector_id, scope, "ops");
    const cursorOwner = `${storeKey}:${options?.older ? "history" : "live"}`;
    const pollGeneration = beginCursorPoll(cursorOwner);
    const { seen, listPage } = parseSeenCursorState(cursor, scope);
    const pendingRelease = await collectPendingReleases({
      cursor,
      scope,
      storeKey,
      ledger: this.options.openWindowLedger,
    });
    const preDrop = uniqueIds(pendingRelease);
    let listed: CrmOpsTask[] = [];
    let listOk = false;
    try {
      listed = await this.client.listPendingOpsTasks({
        page: listPage,
        size: CRM_LIST_PAGE_SIZE,
        signal: options?.signal,
      });
      listOk = true;
    } catch (error) {
      if (options?.signal?.aborted) {
        return unchangedPoll({
          cursor,
          connectorId: this.options.connector_id,
          orgId: this.options.org_id,
          receivedAt: this.now(),
        });
      }
      if (error instanceof CrmApiError && error.status === 401) {
        throw error;
      }
    }
    return finalizeOpenWindowPoll({
      cursor,
      scope,
      storeKey,
      seen,
      ledger: this.options.openWindowLedger,
      preDrop,
      listed,
      listOk,
      listPage,
      pageSize: CRM_LIST_PAGE_SIZE,
      occupies: occupiesOpsWindow,
      skipOccupying: new Set(preDrop),
      confirmMaybeGone: (ids) => this.confirmGone(ids, options?.signal),
      toLiveItems: (live) =>
        live.map((task) => {
          const revision = revisionOf(task);
          return {
            id: task.id,
            revision,
            create: () => opsTaskRecord(task, "create", revision),
            revise: () => opsTaskRecord(task, "revise", revision),
          };
        }),
      foldThreadId: opsTaskThreadId,
      hideThread: this.options.hideThread,
      cursorOwner,
      pollGeneration,
      signal: options?.signal,
      connectorId: this.options.connector_id,
      orgId: this.options.org_id,
      receivedAt: this.now(),
      selectListedLive,
      toPollResult,
    });
  }

  private async confirmGone(ids: string[], signal?: AbortSignal): Promise<string[]> {
    const fold: string[] = [];
    for (const id of ids) {
      if (signal?.aborted) {
        return fold;
      }
      try {
        const task = await this.client.getOpsTask(id, signal);
        if (!isEmailSubmitPending(task) || !occupiesOpsWindow(task)) {
          fold.push(id);
        }
      } catch (error) {
        if (signal?.aborted) {
          return fold;
        }
        if (error instanceof CrmApiError && (error.status === 404 || error.status === 409)) {
          fold.push(id);
          continue;
        }
        throw error;
      }
    }
    return fold;
  }
}
