import { channelRecord, type IngestRecord } from "@regenic/domain";
import { externalId, SOURCE, UNIT_KIND } from "./locators";
import { shortHash } from "./time";

export type StepKind = "context" | "mail" | "note" | "log" | "status" | "notice" | "summary" | "order" | "end";
export type StepActor = "user" | "assistant" | "system";

export interface StepDraft {
  suffix: string;
  at: string;
  kind: StepKind;
  text: string;
  actor: StepActor;
  /** 会话里显示的名字。kind 用 system 时界面会把正文折起来，所以人名不要用 system。 */
  speaker: string;
  tombstone?: boolean;
  /** 这条编号已经在会话里，哪怕游标里没有指纹也按改写提交。 */
  revise?: boolean;
  /** 指纹没变也要再写一次。只给一次性补数据用。 */
  force?: boolean;
  /** 不进正文。变了才会让同一条消息改写并换发生时间。 */
  meta?: string;
  /** 写到会话上的字符串表。只放在会刷新这张表的那一步。 */
  attributes?: Record<string, string>;
}

export function stepRecord(input: {
  orderId: string;
  label: string;
  step: StepDraft;
  occurredAt: string;
  operation: "create" | "revise" | "tombstone";
  /** 项目会话用自己的来源和单元类型。不传就是订单。 */
  source?: string;
  unitKind?: string;
}): IngestRecord {
  const speaker = input.step.speaker.trim() || "系统";
  const source = input.source ?? SOURCE;
  const attributes = input.step.attributes && Object.keys(input.step.attributes).length > 0
    ? input.step.attributes
    : undefined;
  const record = channelRecord({
    channel: source,
    kind: input.step.actor,
    direction: input.step.actor === "assistant" ? "outbound" : "inbound",
    external_id: externalId(input.orderId, input.step.suffix),
    occurred_at: input.occurredAt,
    actor_id: `${source}:${input.step.actor}:${speaker}`,
    actor_label: speaker,
    scope_id: input.orderId,
    scope_name: input.label,
    unit_kind: input.unitKind ?? UNIT_KIND,
    type: "message",
    thread_id: input.orderId,
    text: input.step.tombstone ? "" : input.step.text,
  });
  if (attributes && record.content) {
    record.content = record.content.map((part) => {
      if (part.role !== "metadata" || !part.text) {
        return part;
      }
      try {
        const surface = JSON.parse(part.text) as Record<string, unknown>;
        if (surface.channel !== source) {
          return part;
        }
        return {
          ...part,
          text: JSON.stringify({ ...surface, conversation_attributes: attributes }),
        };
      } catch {
        return part;
      }
    });
  }
  if (input.step.meta && record.content) {
    record.content = [
      ...record.content,
      { role: "metadata", media_type: "application/json", text: input.step.meta },
    ];
  }
  return {
    ...record,
    operation: input.operation,
    ...(input.operation === "create"
      ? {}
      : { revision_id: shortHash(`${input.operation}:${input.step.text}:${attributes ? JSON.stringify(attributes) : ""}`) }),
  };
}
