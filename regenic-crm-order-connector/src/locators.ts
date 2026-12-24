import type { SubjectCatalog } from "@regenic/domain";
import { DELIVERY_STATUS_CODES, statusCopyKey } from "./status";

/** 回款状态里有名字的编码。其余回款状态原样写，统计里显示编码本身。 */
export const COLLECTION_STATUS_CODES = ["COLLECTING", "COLLECTED"] as const;
export const PROJECT_LEVEL_CODES = ["LARGE", "MEDIUM", "SMALL"] as const;
export const PROJECT_STATUS_CODES = ["DRAFT", "IN_PROGRESS", "PAUSED", "ENDED"] as const;
export const REQUIRE_SAMPLE_CODES = ["YES", "NO"] as const;
export const REGENIC_PAUSED_CODES = ["YES", "NO"] as const;
export const AWAITING_FEEDBACK_CODES = ["YES", "NO"] as const;

export const SOURCE = "crm-delivery";
export const CONNECTOR_TYPE = "crm-delivery-sync";
export const UNIT_KIND = "crm-delivery.order";
export const UNIT_KIND_LABEL = "交付订单";

export const DEFAULT_REFRESH_MS = 180_000;
export const DEFAULT_CONCURRENCY = 16;
/** 同时往外推的订单数。表单和运行时都夹在 1 到这个数。 */
export const MAX_CONCURRENCY = 200;
/** 目录查询和推送共用一个连接池，池子比并发多留这几条。 */
export const POOL_SPARE = 4;
/** 归还后一直空闲的连接，过这一段就关掉。 */
export const POOL_IDLE_MS = 60_000;

/** 连接池上限。并发先夹到 1 到 200，再加上目录查询的余量。 */
export function mongoPoolSize(concurrency: number): number {
  const numeric = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const width = Math.min(MAX_CONCURRENCY, Math.max(1, numeric));
  return width + POOL_SPARE;
}
export const DEFAULT_RECENT = 30;
export const PAGE_SIZE = 20;
/** 一张订单一次写入会话的条数。项目会话仍用 PAGE_SIZE。 */
export const ORDER_PAGE_SIZE = 100;
export const RESTART_WAIT_MS = 120_000;

export function streamKey(orderId: string): string {
  return `${SOURCE}:${orderId}`;
}

export function threadId(orderId: string): string {
  return `${SOURCE}:${orderId}`;
}

export function externalId(orderId: string, step: string): string {
  return `${orderId}:${step}`;
}

export function subjectCatalog(): SubjectCatalog {
  return {
    kinds: [{ id: UNIT_KIND, label: "kind.order" }],
    conversation_fields: [
      {
        key: "delivery_status",
        label: "attribute.deliveryStatus",
        type: "enum",
        options: DELIVERY_STATUS_CODES.map((code) => ({ value: code, label: statusCopyKey(code) })),
      },
      {
        key: "collection_status",
        label: "attribute.collectionStatus",
        type: "enum",
        options: COLLECTION_STATUS_CODES.map((code) => ({ value: code, label: `collection.${code}` })),
      },
      { key: "creator_name", label: "attribute.creatorName" },
      { key: "selected_on", label: "attribute.selectedOn", type: "date" },
      {
        key: "human_review",
        label: "attribute.humanReview",
        type: "enum",
        options: [
          { value: "YES", label: "humanReview.YES" },
          { value: "NO", label: "humanReview.NO" },
        ],
      },
      {
        key: "regenic_paused",
        label: "attribute.regenicPaused",
        type: "enum",
        options: REGENIC_PAUSED_CODES.map((code) => ({ value: code, label: `regenicPaused.${code}` })),
      },
      {
        key: "delivery_human_review_cleared_at",
        label: "attribute.humanReviewClearedAt",
        type: "datetime",
      },
      {
        key: "awaiting_customer_feedback",
        label: "attribute.awaitingFeedback",
        type: "enum",
        options: AWAITING_FEEDBACK_CODES.map((code) => ({ value: code, label: `awaitingFeedback.${code}` })),
      },
    ],
  } as SubjectCatalog;
}

/** 项目会话用自己的来源。和订单共用来源时，内核分不清一条会话归哪个连接器。 */
export const PROJECT_SOURCE = "crm-project";
export const PROJECT_CONNECTOR_TYPE = "crm-project-sync";
export const PROJECT_UNIT_KIND = "crm-project.project";

export const DEFAULT_PROJECT_REFRESH_MS = 300_000;
export const DEFAULT_PROJECT_RECENT = 30;
export const PROJECT_RECENT_MAX = 600;
/** 目录一次交出的项目个数。选「全部」时不要再按十几个一页翻。 */
export const PROJECT_DIRECTORY_PAGE = 5_000;

export function projectStreamKey(projectId: string): string {
  return `${PROJECT_SOURCE}:${projectId}`;
}

export function projectThreadId(projectId: string): string {
  return `${PROJECT_SOURCE}:${projectId}`;
}

/** 收件箱里项目和交付订单混在一起。名字前面加种类，才分得开。 */
export function taggedThreadName(tag: "项目" | "交付订单", name: string): string {
  const text = name.trim();
  const prefix = `${tag}-`;
  if (text.startsWith(prefix)) {
    return text;
  }
  return `${prefix}${text}`;
}

export function projectSubjectCatalog(): SubjectCatalog {
  return {
    kinds: [{ id: PROJECT_UNIT_KIND, label: "kind.project" }],
    conversation_fields: [
      { key: "project_name", label: "attribute.projectName" },
      {
        key: "project_level",
        label: "attribute.projectLevel",
        type: "enum",
        options: PROJECT_LEVEL_CODES.map((code) => ({ value: code, label: `projectLevel.${code}` })),
      },
      // 一个项目可以有几个响应级别，写成一串文字。按单个级别筛选要等协议支持多值。
      { key: "response_level", label: "attribute.responseLevel" },
      {
        key: "project_status",
        label: "attribute.projectStatus",
        type: "enum",
        options: PROJECT_STATUS_CODES.map((code) => ({ value: code, label: `projectStatus.${code}` })),
      },
      {
        key: "require_sample",
        label: "attribute.requireSample",
        type: "enum",
        options: REQUIRE_SAMPLE_CODES.map((code) => ({ value: code, label: `requireSample.${code}` })),
      },
    ],
  } as SubjectCatalog;
}
