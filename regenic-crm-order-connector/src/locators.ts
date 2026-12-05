import type { SubjectCatalog } from "@regenic/domain";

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
      { key: "delivery_status", label: "attribute.deliveryStatus" },
      { key: "collection_status", label: "attribute.collectionStatus" },
      { key: "creator_name", label: "attribute.creatorName" },
      { key: "creator_url", label: "attribute.creatorUrl" },
      { key: "selected_on", label: "attribute.selectedOn" },
    ],
  };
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
      { key: "project_level", label: "attribute.projectLevel" },
      { key: "response_level", label: "attribute.responseLevel" },
      { key: "project_status", label: "attribute.projectStatus" },
    ],
  };
}
