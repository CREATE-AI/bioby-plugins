import {
  ChannelDriverError,
  INGEST_SCHEMA_VERSION,
  readInstallSecret,
  type ChannelDriver,
  type ConnectorHost,
  type ConnectorInstallation,
  type IngestBatch,
  type JsonValue,
  type PollResult,
  type SyncSource,
} from "@regenic/domain";
import { createHash } from "node:crypto";
import {
  deliveryCursorKey,
  rememberDeliveryCursor,
  selectStoredCursor,
} from "./cursor-store";
import { refreshInstallationsFromKernel, rememberedInstallation } from "./installation-snapshot";
import {
  deliveryDirectoryState,
  deliveryMemberLabel,
  listDirectoryPage,
  markDeliveryEndWritten,
  pageSelectedHeads,
  rememberDirectoryState,
  type DirectoryMemory,
} from "./directory";
import { deliveryLocaleTables } from "./locales";
import {
  CONNECTOR_TYPE,
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  DEFAULT_RECENT,
  DEFAULT_REFRESH_MS,
  ORDER_PAGE_SIZE,
  SOURCE,
  streamKey,
  subjectCatalog as deliverySubjectCatalog,
  threadId,
} from "./locators";
import { ALL_SCOPE, allBrandChoice, brandIdsOf, brandQueryIds, pageChoices, projectIdsOf, projectQueryIds, selectsAll, uniqueStrings, wantsEveryBrand, wantsEveryProject } from "./brands";
import { listBrandChoices, listBrandChoicesByIds, listChooserHeads, listOrderHeadsByIds, listProjectChoices, listProjectChoicesByIds, mongoStore } from "./mongo-store";
import { bindPushWebhook, clearPushArmed, forgetPushHost, kickPush, markPushArmed, pushArmed, readPushProgress, rememberPushHost, startDeliveryPush, stopPush, type GoneAction } from "./push";
import type { DeliveryStore, OpenOrderHead } from "./model";
import { DELIVERY_STATUS_CODES, deliveryStatusText, isEndedStatus, statusCode, statusCopyKey } from "./status";
import { advanceDelivery, parseOrderCursor } from "./sync";

export const crmDeliverySyncDriver: ChannelDriver = {
  connector_type: CONNECTOR_TYPE,
  source: SOURCE,
  source_mode: "webhook",

  install(input) {
    return {
      id: input.id,
      org_id: input.org_id,
      connector_type: CONNECTOR_TYPE,
      status: "enabled",
      config: installConfig(input.config),
      created_at: input.now,
    };
  },

  matchesThread(installation, thread) {
    return (
      installation.status === "enabled" &&
      thread.source === SOURCE &&
      thread.target.trim().length > 0 &&
      !thread.target.startsWith("order:") &&
      !thread.target.startsWith("ops_task:")
    );
  },

  ownsThread(installation, thread) {
    return this.matchesThread(installation, thread);
  },

  async startInstallation(installation, host) {
    markPushArmed(installation.id);
    rememberPushHost(installation.id, host);
    startDeliveryPush(deliveryPushInput(installation, () => openStore(installation, host)));
  },

  async stopInstallation(installation, _host, context) {
    stopPush(installation.id);
    forgetPushHost(installation.id);
    if (context?.reason === "delete") {
      clearPushArmed(installation.id);
    }
  },

  bindWebhook(installation) {
    kickPush(installation.id);
    return Promise.resolve(bindPushWebhook(installation, SOURCE));
  },

  capabilities(installation) {
    if (installation.status !== "enabled") {
      return { sync: false, reply: false, create: false };
    }
    return {
      sync: true,
      reply: false,
      create: false,
      list_title: "conversation",
    };
  },

  async resolveStreams() {
    return [];
  },

  async bindSyncSource(installation, host): Promise<SyncSource> {
    let selected: OpenOrderHead[] | null = null;
    let selectedKey = "";
    return {
      async listDirectory(cursor) {
        try {
          const store = await openStore(installation, host);
          const mode = selectionOf(installation.config);
          const brands = brandQueryIds(installation.config);
          const projects = projectQueryIds(installation.config);
          const key = `${mode}:${brands ? brands.join(",") : ALL_SCOPE}:${projects.join(",")}:${mode === "pick"
            ? orderIdsOf(installation.config).join(",")
            : mode === "recent"
              ? String(recentOf(installation.config))
              : mode === "status"
                ? statusCodesOf(installation.config).join(",")
                : "all"}`;
          const state = deliveryDirectoryState(installation.id);
          try {
            return await listDirectoryPage({
              cursor,
              concurrency: concurrencyOf(installation),
              now: Date.now(),
              memory: state,
              // 指定状态：未选的进行中状态留在目录里。
              // 最新、自选、全部：还开着的订单离开名单不卡住目录。
              // 已外提以后：提报状态仍是审核中的，同样不卡住。推送不会给它写结束。
              // 已结束、删除、两个视图都离开、或库里没有的，都要等结束步骤写完。
              needsEnd: mode === "status"
                ? (missing) => ordersAwaitingEnd(store, installation.config, missing, state)
                : (missing) => ordersBlockingDirectory(store, missing, mode === "after_external"),
              retain: mode === "status"
                ? (missing) => ordersToRetain(store, installation.config, missing, state)
                : undefined,
              labelIds: mode === "status" ? (ids) => deliveryMemberLabels(store, ids) : undefined,
              listOpenIds: async (afterId, limit) => {
                if (mode === "all" || mode === "after_external" || mode === "status") {
                  return store.listOpenIds(
                    afterId,
                    limit,
                    brands,
                    mode === "after_external" ? "after_external" : "delivery",
                    projects,
                    mode === "status" ? statusCodesOf(installation.config) : undefined,
                  );
                }
                if (!selected || selectedKey !== key || !afterId) {
                  selectedKey = key;
                  selected = mode === "pick"
                    ? await store.listHeadsByIds(orderIdsOf(installation.config), brands, projects)
                    : await store.listRecentHeads(recentOf(installation.config), brands, projects);
                }
                return pageSelectedHeads(selected, afterId, limit);
              },
            });
          } finally {
            rememberDirectoryState(installation.id);
          }
        } catch (error) {
          throw asSyncError(error);
        }
      },
    };
  },

  async resolveThreadStream(installation, thread, host) {
    const orderId = thread.target.trim();
    const refresh = refreshOf(installation);
    return {
      stream_key: streamKey(orderId),
      thread_id: threadId(orderId),
      label: orderId,
      pace: { idle_ms: refresh },
      connector: {
        source: SOURCE,
        poll: async (cursor) => {
          try {
            const store = await openStore(installation, host);
            const order = await store.readOrder(orderId);
            const project = order?.projectId ? await store.readProject(order.projectId) : null;
            const now = new Date().toISOString();
            const cursorKey = deliveryCursorKey(installation.id, orderId);
            const selected = selectStoredCursor(cursorKey, cursor?.value);
            const advanced = await advanceDelivery({
              orderId,
              order,
              project,
              store,
              cursor: parseOrderCursor(selected),
              pageSize: ORDER_PAGE_SIZE,
              now,
              keepExternalSubmit: selectionOf(installation.config) === "after_external",
            });
            if (advanced.wroteEnd) {
              markDeliveryEndWritten(installation.id, orderId);
            }
            const nextCursor = JSON.stringify(advanced.cursor);
            rememberDeliveryCursor(cursorKey, nextCursor);
            return pollResult({
              installation,
              cursor: selected,
              nextCursor,
              records: advanced.records,
              hasMore: advanced.hasMore,
              now,
            });
          } catch (error) {
            throw asSyncError(error);
          }
        },
      },
    };
  },

  locales() {
    return deliveryLocaleTables;
  },

  subjectCatalog() {
    return deliverySubjectCatalog();
  },

  installCatalog() {
    return {
      form_version: 2 as const,
      title: "catalog.title",
      channel_label: "catalog.channelLabel",
      description: "catalog.description",
      credential_hint: "catalog.credentialHint",
      singleton: true,
      fields: [
        {
          key: "mongo_uri",
          type: "string" as const,
          widget: "text" as const,
          label: "field.mongoUri",
          description: "field.mongoUri.description",
          group: "group.connection",
          required: false,
          placeholder: "field.mongoUri.placeholder",
        },
        {
          key: "mongo_db",
          type: "string" as const,
          widget: "text" as const,
          label: "field.mongoDb",
          description: "field.mongoDb.description",
          group: "group.connection",
          required: false,
          placeholder: "field.mongoDb.placeholder",
        },
        {
          key: "brand_ids",
          type: "string_array" as const,
          widget: "multi_select" as const,
          label: "field.brands",
          description: "field.brands.description",
          group: "group.scope",
          required: false,
          multiple: true,
          dynamic_options: true,
          options_depends_on: ["mongo_uri", "mongo_db", "brand_ids"],
          option_labels_key: "brand_names",
          placeholder: "field.brands.placeholder",
        },
        {
          key: "project_ids",
          type: "string_array" as const,
          widget: "multi_select" as const,
          label: "field.projects",
          description: "field.projects.description",
          group: "group.scope",
          required: false,
          multiple: true,
          dynamic_options: true,
          options_depends_on: ["mongo_uri", "mongo_db", "brand_ids", "project_ids"],
          option_labels_key: "project_names",
          placeholder: "field.projects.placeholder",
        },
        {
          key: "selection",
          type: "string" as const,
          widget: "select" as const,
          label: "field.selection",
          description: "field.selection.description",
          group: "group.scope",
          required: true,
          default: "all",
          options: [
            { value: "pick", label: "option.selection.pick" },
            { value: "recent", label: "option.selection.recent" },
            { value: "all", label: "option.selection.all" },
            { value: "after_external", label: "option.selection.afterExternal" },
            { value: "status", label: "option.selection.status" },
          ],
        },
        {
          key: "status_codes",
          type: "string_array" as const,
          widget: "multi_select" as const,
          label: "field.statuses",
          description: "field.statuses.description",
          group: "group.scope",
          required: true,
          multiple: true,
          options: DELIVERY_STATUS_CODES.filter((code) => code !== "DELETED").map((code) => ({
            value: code,
            label: statusCopyKey(code),
          })),
          visible_when: { field: "selection", value: "status" },
        },
        {
          key: "order_ids",
          type: "string_array" as const,
          widget: "multi_select" as const,
          label: "field.orderIds",
          description: "field.orderIds.description",
          group: "group.scope",
          required: true,
          multiple: true,
          dynamic_options: true,
          options_depends_on: ["mongo_uri", "mongo_db", "brand_ids", "project_ids"],
          placeholder: "field.orderIds.placeholder",
          option_labels_key: "order_names",
          visible_when: { field: "selection", value: "pick" },
        },
        {
          key: "recent_limit",
          type: "number" as const,
          widget: "number" as const,
          label: "field.recentLimit",
          description: "field.recentLimit.description",
          group: "group.scope",
          required: false,
          default: DEFAULT_RECENT,
          min: 1,
          max: 200,
          visible_when: { field: "selection", value: "recent" },
        },
        {
          key: "refresh_interval_ms",
          type: "number" as const,
          widget: "number" as const,
          label: "field.refresh",
          description: "field.refresh.description",
          group: "group.advanced",
          advanced: true,
          required: false,
          default: DEFAULT_REFRESH_MS,
          min: 5_000,
          max: 3_600_000,
        },
        {
          key: "sync_concurrency",
          type: "number" as const,
          widget: "number" as const,
          label: "field.concurrency",
          description: "field.concurrency.description",
          group: "group.advanced",
          advanced: true,
          required: false,
          default: DEFAULT_CONCURRENCY,
          min: 1,
          max: MAX_CONCURRENCY,
        },
      ],
      install_confirm: {
        when: { field: "selection", value: "all" },
        warning: "confirm.all.warning",
        ack: "confirm.all.ack",
      },
    };
  },

  async listCatalogFieldOptions() {
    return { order_ids: [] };
  },

  async listCatalogFieldOptionsPage({ env, field, query, cursor, limit, values }) {
    const saved = connectionFromFormValues(values) ?? await readSavedMongo(env, [CONNECTOR_TYPE, "crm-project-sync"]);
    if (!saved) {
      return { options: [] };
    }
    try {
      if (field === "brand_ids") {
        const selected = await savedChoiceIds(env, values, "brand_ids", CONNECTOR_TYPE);
        if (selectsAll(selected)) {
          return { options: [allChoice("brands")] };
        }
        const listed = [allChoice("brands"), ...await cachedBrandOptions(saved)];
        return pageChoices(
          await withMissingBrands(saved, listed, selected),
          query, cursor, limit, selected,
        );
      }
      if (field === "project_ids") {
        const brands = brandQueryIds(scopeOf(values));
        const selected = await savedChoiceIds(env, values, "project_ids", CONNECTOR_TYPE);
        if (brands && brands.length === 0) {
          return { options: [] };
        }
        if (selectsAll(selected)) {
          return { options: [allChoice("projects")] };
        }
        const listed = [allChoice("projects"), ...await cachedProjectOptions(saved, brands)];
        return pageChoices(
          await withMissingProjects(saved, listed, selected),
          query, cursor, limit, selected,
        );
      }
      if (field === "order_ids") {
        const brands = brandQueryIds(scopeOf(values));
        const projects = projectQueryIds(scopeOf(values));
        const selected = await savedChoiceIds(env, values, "order_ids", CONNECTOR_TYPE);
        const listed = await cachedOrderOptions(saved, brands, projects);
        return pageChoices(
          await withMissingOrders(saved, listed, selected),
          query, cursor, limit, selected,
        );
      }
      return { options: [] };
    } catch {
      throw new ChannelDriverError("sync_failed", "读取选项失败");
    }
  },

  presentInstall(installation) {
    const db = stringOf(installation.config.mongo_db);
    return {
      label: "present.delivery",
      detail: db ? { literal: db } : null,
    };
  },

  async probeCatalog() {
    return {
      services: {
        mongo: { ready: true, hint: "probe.loaded" },
      },
    };
  },
};

Object.assign(crmDeliverySyncDriver, {
  readPushProgress: (installationId: string) => readPushProgress(installationId, SOURCE),
  pushArmed,
});

export function installConfig(config: Record<string, unknown>): Record<string, JsonValue> {
  const uri = stringOf(config.mongo_uri);
  if (uri && !/^mongodb(\+srv)?:\/\//.test(uri)) {
    throw new ChannelDriverError("invalid_config", "MongoDB 连接串不对");
  }
  const db = stringOf(config.mongo_db) || (uri ? databaseFromUri(uri) : "");
  const selection = selectionOf(config);
  const everyBrand = wantsEveryBrand(config);
  const everyProject = wantsEveryProject(config);
  const brandIds = everyBrand ? [ALL_SCOPE] : brandIdsOf(config);
  const projectIds = everyProject ? [ALL_SCOPE] : projectIdsOf(config);
  const stored: Record<string, JsonValue> = {
    ...(uri ? { mongo_uri: uri } : {}),
    ...(db ? { mongo_db: db } : {}),
    refresh_interval_ms: boundedInt(config.refresh_interval_ms, DEFAULT_REFRESH_MS, 5_000, 3_600_000),
    sync_concurrency: boundedInt(config.sync_concurrency, DEFAULT_CONCURRENCY, 1, MAX_CONCURRENCY),
    selection,
    ...(everyBrand ? { all_brands: true } : {}),
    brand_ids: brandIds,
    ...(everyProject ? { all_projects: true } : {}),
    project_ids: projectIds,
  };
  const brandNames = everyBrand ? ["全部品牌"] : csvList(config.brand_names);
  if (brandNames.length > 0 && brandNames.length === brandIds.length) {
    stored.brand_names = brandNames;
  }
  const projectNames = everyProject ? ["全部项目"] : csvList(config.project_names);
  if (projectNames.length > 0 && projectNames.length === projectIds.length) {
    stored.project_names = projectNames;
  }
  if (selection === "recent") {
    stored.recent_limit = recentOf(config);
  }
  if (selection === "status") {
    const statuses = statusCodesOf(config);
    if (statuses.length === 0) {
      throw new ChannelDriverError("invalid_config", "指定交付状态时至少选一个");
    }
    stored.status_codes = statuses;
  }
  if (selection === "pick") {
    const orderIds = orderIdsOf(config);
    if (orderIds.length === 0) {
      throw new ChannelDriverError("invalid_config", "自选订单时至少选一张");
    }
    stored.order_ids = orderIds;
    const names = csvList(config.order_names);
    if (names.length === orderIds.length) {
      stored.order_names = names;
    }
  }
  return stored;
}

async function listScopedOrderHeads(
  store: DeliveryStore,
  config: Record<string, unknown>,
): Promise<OpenOrderHead[]> {
  const brands = brandQueryIds(config);
  if (brands && brands.length === 0) {
    return [];
  }
  const projects = projectQueryIds(config);
  const mode = selectionOf(config);
  if (mode === "pick") {
    return store.listHeadsByIds(orderIdsOf(config), brands, projects);
  }
  if (mode === "recent") {
    return store.listRecentHeads(recentOf(config), brands, projects);
  }
  const scope = mode === "after_external" ? "after_external" : "delivery";
  const statuses = mode === "status" ? statusCodesOf(config) : undefined;
  const all: OpenOrderHead[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await store.listOpenIds(after, 500, brands, scope, projects, statuses);
    all.push(...page);
    if (page.length < 500) {
      return all;
    }
    after = page[page.length - 1]?.id ?? null;
    if (!after) {
      return all;
    }
  }
}

async function openStore(installation: ConnectorInstallation, host: ConnectorHost) {
  const { uri, db } = await readConnection(CONNECTOR_TYPE, installation, host);
  return mongoStore(uri, db, concurrencyOf(installation));
}

export function resumeDeliveryPush(installation: ConnectorInstallation): void {
  startDeliveryPush(deliveryPushInput(installation, async () => {
    const { uri, db } = connectionFromConfig(installation.config);
    return mongoStore(uri, db, concurrencyOf(installation));
  }));
}

function deliveryPushInput(
  installation: ConnectorInstallation,
  open: () => Promise<DeliveryStore>,
) {
  return {
    installation,
    intervalMs: refreshOf(installation),
    concurrency: concurrencyOf(installation),
    pageSize: ORDER_PAGE_SIZE,
    keepExternalSubmit: selectionOf(installation.config) === "after_external",
    skipGone: async (orderId: string) => {
      const config = installation.config;
      const selection = selectionOf(config);
      const brands = brandQueryIds(config);
      if (selection !== "status") {
        return "sync";
      }
      if (brands && brands.length === 0) {
        return "drop";
      }
      const store = await open();
      const scope = await store.orderBrandProject(orderId, brands, projectQueryIds(config));
      const order = scope === "missing" ? null : await store.readOrder(orderId);
      return goneAction({
        selection,
        brandIds: brands,
        scope,
        order,
        selected: statusCodesOf(config),
      });
    },
    listHeads: async () => {
      const brands = brandQueryIds(installation.config);
      if (brands && brands.length === 0) {
        return [];
      }
      return listScopedOrderHeads(await open(), installation.config);
    },
    readOrder: async (orderId: string) => {
      const store = await open();
      const order = await store.readOrder(orderId);
      const project = order?.projectId ? await store.readProject(order.projectId) : null;
      return { order, project, store };
    },
  };
}

export function connectionFromConfig(config: Record<string, unknown>): { uri: string; db: string } {
  const uri = stringOf(config.mongo_uri);
  const db = stringOf(config.mongo_db) || (uri ? databaseFromUri(uri) : "");
  if (!/^mongodb(\+srv)?:\/\//.test(uri) || !db) {
    throw new ChannelDriverError("missing_credentials", "没有 MongoDB 连接串");
  }
  return { uri, db };
}

export async function readConnection(
  connectorType: string,
  installation: ConnectorInstallation,
  host: ConnectorHost,
): Promise<{ uri: string; db: string }> {
  const uri = await readUri(connectorType, installation, host);
  const db = stringOf(installation.config.mongo_db) || databaseFromUri(uri);
  if (!db) {
    throw new ChannelDriverError("invalid_config", "没有库名");
  }
  return { uri, db };
}

/** 每读一次钥匙串都要起一个 security 进程。会话多了一起读会把文件句柄用光，所以留一分钟。 */
const URI_CACHE_MS = 60_000;
const uriCache = new Map<string, { at: number; uri: Promise<string | undefined> }>();

async function readUri(
  connectorType: string,
  installation: ConnectorInstallation,
  host: ConnectorHost,
): Promise<string> {
  const fromConfig = stringOf(installation.config.mongo_uri);
  if (fromConfig) {
    return fromConfig;
  }
  const key = `${connectorType}\u0000${installation.id}`;
  const now = Date.now();
  let cached = uriCache.get(key);
  if (!cached || now - cached.at >= URI_CACHE_MS) {
    cached = { at: now, uri: host.secrets.read(connectorType, installation.id, "mongo_uri") };
    uriCache.set(key, cached);
    cached.uri.catch(() => uriCache.delete(key));
  }
  const stored = await cached.uri;
  const uri = stringOf(installation.config.mongo_uri) || stored?.trim();
  if (!uri) {
    uriCache.delete(key);
    throw new ChannelDriverError("missing_credentials", "没有 MongoDB 连接串");
  }
  return uri;
}

export function pollResult(input: {
  installation: ConnectorInstallation;
  cursor: string | undefined;
  nextCursor: string;
  records: PollResult["batch"]["records"];
  hasMore: boolean;
  now: string;
}): PollResult {
  const batch: IngestBatch = {
    schema_version: INGEST_SCHEMA_VERSION,
    connector_id: input.installation.id,
    org_id: input.installation.org_id,
    delivery_id: deliveryId(input.installation.id, input.cursor, input.nextCursor, input.records),
    received_at: input.now,
    next_cursor: input.nextCursor,
    records: input.records,
  };
  return {
    batch,
    next_cursor: input.nextCursor,
    has_more: input.hasMore,
    poll_hint: deliveryPollHint(input.hasMore),
  };
}

/**
 * 这一页已经写进会话，就告诉内核可以离开「还没开始」。
 * 后面还有历史时标 history_pending，拉完再关掉，卡片上的「已跟上」才会加一。
 */
export function deliveryPollHint(hasMore: boolean): { live_seeded: boolean; history_pending: boolean } {
  return {
    live_seeded: true,
    history_pending: hasMore,
  };
}

export {
  rememberDeliveryCursor,
  resetDeliveryCursorMemory,
  selectStoredCursor,
  setDeliveryCursorDir,
} from "./cursor-store";

function deliveryId(
  connectorId: string,
  cursor: string | undefined,
  nextCursor: string,
  records: PollResult["batch"]["records"],
): string {
  const identity = [
    connectorId,
    cursor ?? "initial",
    nextCursor,
    ...records.map((record) => `${record.operation}:${record.external_id}:${record.revision_id ?? ""}`),
  ].join("\u0000");
  return `crm-delivery:${createHash("sha256").update(identity).digest("hex")}`;
}

export function asSyncError(error: unknown): ChannelDriverError {
  if (error instanceof ChannelDriverError) {
    return error;
  }
  const message = error instanceof Error ? error.message : "读取 CRM 失败";
  return new ChannelDriverError("sync_failed", message);
}

function refreshOf(installation: ConnectorInstallation): number {
  return boundedInt(installation.config.refresh_interval_ms, DEFAULT_REFRESH_MS, 5_000, 3_600_000);
}

function concurrencyOf(installation: ConnectorInstallation): number {
  return boundedInt(installation.config.sync_concurrency, DEFAULT_CONCURRENCY, 1, MAX_CONCURRENCY);
}

export function selectionOf(config: Record<string, unknown>): "all" | "recent" | "pick" | "after_external" | "status" {
  const value = stringOf(config.selection);
  if (value === "recent" || value === "pick" || value === "after_external" || value === "status") {
    return value;
  }
  return "all";
}

function recentOf(config: Record<string, unknown>): number {
  return boundedInt(config.recent_limit, DEFAULT_RECENT, 1, 200);
}

function orderIdsOf(config: Record<string, unknown>): string[] {
  return csvList(config.order_ids);
}

/** 库里没有、已删除、离开交付视图，或交付状态已经结束。这种要写结束步骤。 */
export function orderNeedsClose(
  order: { status?: string; isDeleted?: boolean; inDeliveryView?: boolean } | null,
): boolean {
  if (!order || order.isDeleted === true || order.inDeliveryView !== true) {
    return true;
  }
  return isEndedStatus(order.status);
}

/** 离开名单后是否还留在目录里。结束标记已经写过的，不再留下。 */
export function keepInDirectory(input: {
  action: GoneAction;
  order: { status?: string; isDeleted?: boolean; inDeliveryView?: boolean } | null;
  endWritten: boolean;
}): boolean {
  if (input.action === "watch") {
    return true;
  }
  if (input.action !== "sync" || input.endWritten) {
    return false;
  }
  return orderNeedsClose(input.order);
}

async function classifyLeft(
  store: DeliveryStore,
  config: Record<string, unknown>,
  ids: string[],
): Promise<Array<{ id: string; action: GoneAction; order: { status?: string; isDeleted?: boolean; inDeliveryView?: boolean } | null }>> {
  const brands = brandQueryIds(config);
  if (brands && brands.length === 0) {
    return [];
  }
  const selected = statusCodesOf(config);
  const projects = projectQueryIds(config);
  const rows = [];
  for (const row of await store.listOrderLeaves(ids, brands, projects)) {
    if (row.scope === "out") {
      continue;
    }
    rows.push({
      id: row.id,
      order: row.order,
      action: goneAction({
        selection: "status",
        brandIds: brands,
        scope: row.scope,
        order: row.order,
        selected,
      }),
    });
  }
  return rows;
}

/**
 * 还开着的订单离开名单不挡目录。要写结束的才留下等。
 * 已外提以后，提报状态仍是审核中的订单推送会继续开着，交付状态没结束就不挡。
 */
export function orderBlocksDirectory(
  order: { status?: string; isDeleted?: boolean; inDeliveryView?: boolean; inExternalSubmit?: boolean } | null,
  keepExternalSubmit: boolean,
): boolean {
  if (!order || order.isDeleted === true) {
    return true;
  }
  if (order.inDeliveryView === true || (keepExternalSubmit && order.inExternalSubmit === true)) {
    return isEndedStatus(order.status);
  }
  return true;
}

export async function ordersBlockingDirectory(
  store: Pick<DeliveryStore, "listOrderLeaves">,
  ids: string[],
  keepExternalSubmit = false,
): Promise<string[]> {
  if (ids.length === 0) {
    return [];
  }
  const waiting: string[] = [];
  for (const row of await store.listOrderLeaves(ids, undefined, [])) {
    if (orderBlocksDirectory(row.order, keepExternalSubmit)) {
      waiting.push(row.id);
    }
  }
  return waiting;
}

async function deliveryMemberLabels(store: DeliveryStore, ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0))];
  const labels: Record<string, string> = {};
  if (unique.length === 0) {
    return labels;
  }
  for (const head of await store.listHeadsByIds(unique)) {
    labels[head.id] = deliveryMemberLabel(head);
  }
  for (const id of unique) {
    if (labels[id]) {
      continue;
    }
    const order = await store.readOrder(id);
    if (!order) {
      continue;
    }
    const project = order.projectId ? await store.readProject(order.projectId) : null;
    labels[id] = deliveryMemberLabel({ id, nickname: order.nickname, projectName: project?.name });
  }
  return labels;
}

async function ordersToRetain(
  store: DeliveryStore,
  config: Record<string, unknown>,
  ids: string[],
  state: DirectoryMemory,
): Promise<string[]> {
  const endWritten = state.endWritten;
  const retained: string[] = [];
  for (const row of await classifyLeft(store, config, ids)) {
    if (row.action === "watch") {
      endWritten.delete(row.id);
    }
    if (keepInDirectory({ action: row.action, order: row.order, endWritten: endWritten.has(row.id) })) {
      retained.push(row.id);
    }
  }
  return retained;
}

async function ordersAwaitingEnd(
  store: DeliveryStore,
  config: Record<string, unknown>,
  ids: string[],
  state: DirectoryMemory,
): Promise<string[]> {
  const endWritten = state.endWritten;
  const waiting: string[] = [];
  for (const row of await classifyLeft(store, config, ids)) {
    if (row.action === "sync" && orderNeedsClose(row.order) && !endWritten.has(row.id)) {
      waiting.push(row.id);
    }
  }
  return waiting;
}

/**
 * 离开所选状态名单之后：继续留在目录里、丢掉，还是照常推进。
 * watch 的订单不在这一轮名单上，推送仍按订单 id 写入新状态和跟进。
 */
export function goneAction(input: {
  selection: string;
  brandIds: string[] | undefined;
  scope: "missing" | "in" | "out";
  order: { status?: string; isDeleted?: boolean; inDeliveryView?: boolean } | null;
  selected: readonly string[];
}): GoneAction {
  if (input.selection !== "status") {
    return "sync";
  }
  if ((input.brandIds && input.brandIds.length === 0) || input.scope === "out") {
    return "drop";
  }
  if (stillOpenOutsideStatus(input.order, input.selected)) {
    return "watch";
  }
  return "sync";
}

/** 还在交付视图里、状态仍在进行、只是不在所选范围。已结束的状态要照常写结束步骤。 */
export function stillOpenOutsideStatus(
  order: { status?: string; isDeleted?: boolean; inDeliveryView?: boolean } | null,
  selected: readonly string[],
): boolean {
  if (!order || order.isDeleted === true || order.inDeliveryView !== true || isEndedStatus(order.status)) {
    return false;
  }
  const code = statusCode(order.status);
  return !code || !selected.includes(code);
}

function statusCodesOf(config: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of csvList(config.status_codes)) {
    const code = statusCode(item);
    if (!code || code === "DELETED" || !DELIVERY_STATUS_CODES.includes(code) || seen.has(code)) {
      continue;
    }
    seen.add(code);
    out.push(code);
  }
  return out;
}

function csvList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => stringOf(item)).filter((item) => item.length > 0);
  }
  return stringOf(value).split(",").map((item) => item.trim()).filter((item) => item.length > 0);
}

const ORDER_OPTION_CACHE_MS = 15_000;
let brandOptionCache: {
  key: string;
  at: number;
  options: Array<{ value: string; label: { literal: string }; title?: string }>;
} | undefined;
let projectOptionCache: {
  key: string;
  at: number;
  options: Array<{ value: string; label: { literal: string }; title?: string }>;
} | undefined;
let orderOptionCache: {
  key: string;
  at: number;
  options: Array<{ value: string; label: { literal: string }; title: string }>;
} | undefined;

export async function readSavedMongo(
  env: NodeJS.ProcessEnv,
  connectorTypes: string[],
): Promise<{ uri: string; db: string } | undefined> {
  for (const connectorType of connectorTypes) {
    const saved = await readSavedInstallation(env, connectorType);
    if (saved) {
      return saved;
    }
  }
  return undefined;
}

async function readSavedInstallation(
  env: NodeJS.ProcessEnv,
  connectorType: string,
): Promise<{ uri: string; db: string } | undefined> {
  let saved = rememberedInstallation(connectorType);
  if (!saved) {
    await refreshInstallationsFromKernel(env);
    saved = rememberedInstallation(connectorType);
  }
  if (!saved) {
    return undefined;
  }
  try {
    const fromConfig = stringOf(saved.config.mongo_uri);
    const stored = fromConfig ? undefined : await readInstallSecret(connectorType, saved.id, "mongo_uri");
    const uri = fromConfig || stored?.trim() || "";
    const db = stringOf(saved.config.mongo_db) || databaseFromUri(uri);
    if (!uri || !db) {
      return undefined;
    }
    return { uri, db };
  } catch {
    return undefined;
  }
}

function scopeOf(values: Record<string, unknown> | undefined): Record<string, unknown> {
  return {
    all_brands: values?.all_brands,
    all_projects: values?.all_projects,
    brand_ids: values?.brand_ids,
    project_ids: values?.project_ids,
  };
}

function allChoice(kind: "brands" | "projects"): {
  value: string;
  label: { key: string };
  title: string;
  kind: "all";
} {
  if (kind === "brands") {
    return allBrandChoice();
  }
  return { value: ALL_SCOPE, label: { key: "option.projects.all" }, title: "全部项目 all projects", kind: "all" };
}

async function cachedBrandOptions(saved: { uri: string; db: string }): Promise<Array<{
  value: string;
  label: { literal: string };
  title?: string;
}>> {
  const key = createHash("sha256").update(`brand\u0000${saved.db}\u0000${saved.uri}`).digest("hex");
  const now = Date.now();
  if (brandOptionCache && brandOptionCache.key === key && now - brandOptionCache.at < ORDER_OPTION_CACHE_MS) {
    return brandOptionCache.options;
  }
  const options = await listBrandChoices(saved.uri, saved.db);
  brandOptionCache = { key, at: now, options };
  return options;
}

async function cachedProjectOptions(
  saved: { uri: string; db: string },
  brandIds: string[] | undefined,
): Promise<Array<{ value: string; label: { literal: string }; title?: string }>> {
  if (brandIds && brandIds.length === 0) {
    return [];
  }
  const scope = brandIds ? brandIds.join(",") : ALL_SCOPE;
  const key = createHash("sha256").update(`project\u0000${saved.db}\u0000${saved.uri}\u0000${scope}`).digest("hex");
  const now = Date.now();
  if (projectOptionCache && projectOptionCache.key === key && now - projectOptionCache.at < ORDER_OPTION_CACHE_MS) {
    return projectOptionCache.options;
  }
  const options = brandIds
    ? await listProjectChoices(saved.uri, saved.db, brandIds)
    : await listProjectChoices(saved.uri, saved.db, [], true);
  projectOptionCache = { key, at: now, options };
  return options;
}

async function cachedOrderOptions(
  saved: { uri: string; db: string },
  brandIds: string[] | undefined,
  projectIds: string[],
): Promise<Array<{
  value: string;
  label: { literal: string };
  title: string;
}>> {
  if (brandIds && brandIds.length === 0) {
    return [];
  }
  const key = createHash("sha256")
    .update(`${saved.db}\u0000${saved.uri}\u0000${brandIds ? brandIds.join(",") : ALL_SCOPE}\u0000${projectIds.join(",")}`)
    .digest("hex");
  const now = Date.now();
  if (orderOptionCache && orderOptionCache.key === key && now - orderOptionCache.at < ORDER_OPTION_CACHE_MS) {
    return orderOptionCache.options;
  }
  const heads = await listChooserHeads(mongoStore(saved.uri, saved.db), brandIds, projectIds);
  const options = heads.map((row) => ({
    value: row.id,
    label: { literal: chooserLabel(row) },
    title: chooserTitle(row),
  }));
  orderOptionCache = { key, at: now, options };
  return options;
}

export function chooserLabel(row: OpenOrderHead): string {
  const nick = row.nickname?.trim();
  const project = row.projectName?.trim();
  const name = nick && project ? `${nick} · ${project}` : nick || project || row.id;
  const owner = row.deliveryOwner?.trim();
  const parts = [name];
  if (owner) {
    parts.push(`交付：${owner}`);
  }
  if (row.status?.trim()) {
    parts.push(deliveryStatusText(row.status, row.awaitingCustomerFeedback));
  }
  const selected = selectedClock(row.selectedTime);
  if (selected) {
    parts.push(`选中：${selected}`);
  }
  const link = bloggerLinkLabel(row.bloggerLink);
  if (link) {
    parts.push(link);
  }
  return parts.join(" · ");
}

function chooserTitle(row: OpenOrderHead): string {
  const owner = row.deliveryOwner?.trim();
  const selected = selectedClock(row.selectedTime);
  return [
    row.nickname,
    row.projectName,
    owner ? `交付：${owner}` : undefined,
    row.status?.trim() ? deliveryStatusText(row.status, row.awaitingCustomerFeedback) : undefined,
    selected ? `选中：${selected}` : undefined,
    row.bloggerLink,
  ]
    .filter((item) => item?.trim())
    .join(" ");
}

function bloggerLinkLabel(value: string | undefined): string {
  const link = value?.trim().replace(/^https?:\/\//, "") ?? "";
  if (!link) {
    return "";
  }
  return link.length > 48 ? `${link.slice(0, 45)}…` : link;
}

/** 和 CRM 详情里的选中时间同一套数字：库里的墙上时钟，不另加 8 小时。 */
function selectedClock(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getUTCFullYear()}-${pad(parsed.getUTCMonth() + 1)}-${pad(parsed.getUTCDate())} ${pad(parsed.getUTCHours())}:${pad(parsed.getUTCMinutes())}`;
}

/** 表单里已经记住的编号。这一页没带时，再用上次保存的安装配置。 */
export async function savedChoiceIds(
  env: NodeJS.ProcessEnv,
  values: Record<string, unknown> | undefined,
  key: string,
  connectorType: string,
): Promise<string[]> {
  if (values && Object.prototype.hasOwnProperty.call(values, key)) {
    return uniqueStrings(values[key]).slice(0, 200);
  }
  await refreshInstallationsFromKernel(env);
  return uniqueStrings(rememberedInstallation(connectorType)?.config[key]).slice(0, 200);
}

export async function withMissingProjects<T extends { value: string }>(
  saved: { uri: string; db: string },
  listed: T[],
  selected: readonly string[],
): Promise<T[]> {
  const have = new Set(listed.map((option) => option.value));
  const missing = selected.filter((id) => id !== ALL_SCOPE && !have.has(id));
  if (missing.length === 0) {
    return listed;
  }
  const extras = await listProjectChoicesByIds(saved.uri, saved.db, missing);
  return [...extras, ...listed] as T[];
}

export async function withMissingBrands<T extends { value: string }>(
  saved: { uri: string; db: string },
  listed: T[],
  selected: readonly string[],
): Promise<T[]> {
  const have = new Set(listed.map((option) => option.value));
  const missing = selected.filter((id) => id !== ALL_SCOPE && !have.has(id));
  if (missing.length === 0) {
    return listed;
  }
  const extras = await listBrandChoicesByIds(saved.uri, saved.db, missing);
  return [...extras, ...listed] as T[];
}

async function withMissingOrders(
  saved: { uri: string; db: string },
  listed: Array<{ value: string; label: { literal: string }; title: string }>,
  selected: readonly string[],
): Promise<Array<{ value: string; label: { literal: string }; title: string }>> {
  const have = new Set(listed.map((option) => option.value));
  const missing = selected.filter((id) => !have.has(id));
  if (missing.length === 0) {
    return listed;
  }
  const heads = await listOrderHeadsByIds(saved.uri, saved.db, missing);
  return [
    ...heads.map((row) => ({
      value: row.id,
      label: { literal: chooserLabel(row) },
      title: chooserTitle(row),
    })),
    ...listed,
  ];
}

export function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

/** 安装页上刚填的地址优先。输入框空着时，再用已经保存的连接。 */
export function connectionFromFormValues(
  values: Record<string, unknown> | undefined,
): { uri: string; db: string } | undefined {
  const uri = typeof values?.mongo_uri === "string" ? values.mongo_uri.trim() : "";
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    return undefined;
  }
  const named = typeof values?.mongo_db === "string" ? values.mongo_db.trim() : "";
  const db = named || databaseFromUri(uri);
  if (!db) {
    return undefined;
  }
  return { uri, db };
}

export function databaseFromUri(uri: string): string {
  const match = uri.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
