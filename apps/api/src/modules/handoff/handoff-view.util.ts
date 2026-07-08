// `handoff/` 视图映射 — 供 `handoff.service.ts` 各方法组装响应体，与
// `../task/task-view.util.ts` 同样的设计思路。
import { HandoffPacket } from "./entities/handoff-packet.entity";
import { HoldingTraceRecord } from "./entities/holding-trace-record.entity";

export function toHandoffPacketView(packet: HandoffPacket) {
  return {
    id: packet.id,
    taskId: packet.taskId,
    fromMemberId: packet.fromMemberId,
    toMemberId: packet.toMemberId,
    handoffStage: packet.handoffStage,
    progressSummary: packet.progressSummary,
    materialLocationUrl: packet.materialLocationUrl,
    completedSummary: packet.completedSummary,
    remainingSummary: packet.remainingSummary,
    notesAndPitfalls: packet.notesAndPitfalls,
    generatedByBotActionLogId: packet.generatedByBotActionLogId,
    pushedAt: packet.pushedAt,
    acknowledgedAt: packet.acknowledgedAt,
    createdAt: packet.createdAt,
  };
}

export function toHoldingTraceView(record: HoldingTraceRecord) {
  return {
    id: record.id,
    taskId: record.taskId,
    holderMemberId: record.holderMemberId,
    stageLabel: record.stageLabel,
    startAt: record.startAt,
    endAt: record.endAt,
    relatedHandoffPacketId: record.relatedHandoffPacketId,
  };
}
