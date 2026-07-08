// 创意视频双审超时升级 — PRD §4.2.1/§4.2.10"若审核超过 48 小时未完成，
// 系统自动提醒并升级通知主席跟进"。
//
// 【fin6 对接收口】T13 落地时 T34（`EscalationRecord` 持久化实体）尚未建成，
// 本文件曾以一处授权标注的桩记录标记 + 桩事件类 `ApprovalEscalationEvent`
// 代替真实落库（见 dev@9b20953 之前的历史版本）。T34 合并后按其 seam 设计（
// `../notification/escalation/escalation.service.ts` 头部注释"T13 落地并
// 合并后……只需调用本文件已导出的 `checkAndEscalate()` 通用原语即可完成真正
// 的收口对接，无需改动本文件"）完成对接：`../approval.service.ts`
// `scanOverdueCreativeVideoReviews()` 现在对每个真正超时的候选任务额外调用
// 注入的 `EscalationService.checkAndEscalate()`，真实写入
// `notification` 域的 `EscalationRecord` 并经 `NotificationService.notify()`
// 派发通知；本文件的 `ApprovalEscalationEvent` 领域事件类保留，继续承载
// "本次扫描产出了哪些升级事实"这一可断言的返回值（供调用方/测试读取
// `taskId`/`missingReviewRounds`/`hoursOverdue`），与已落库的 `EscalationRecord`
// 是同一升级事实的两种表示，不是重复的两套真相源——`EscalationRecord` 才是
// 持久化记录，`ApprovalEscalationEvent` 只是本次扫描的内存返回值。
//
// 触发定时扫描本身（真正接入 `@nestjs/schedule` 的 `@Cron` 装饰器、真正
// 查询 `Task`/`TaskType` 判断"哪些任务已进入 pending_review 超 48 小时"）
// 仍不在本文件职责范围——`ApprovalModule` 未被任何模块的定时任务持有，且
// `app.module.ts` 零改动是本任务 worktree 纪律的显式要求，真正的调度接线
// 留给后续把业务模块整体接入 `AppModule` 的收口任务。本文件只负责"给定一批
// 候选任务的'进入 pending_review 时间'，判断是否超时未完成双审、若超时则
// 产出可断言的事件并对接真实升级记录"这一职责，调用方（未来的定时任务/
// `task.spec.ts`/`approval.spec.ts` 的集成测试）自行组装候选列表。
export const CREATIVE_VIDEO_DUAL_REVIEW_ESCALATION_HOURS = 48;

/** `final_by_department_head`/`final_by_instructor_or_chair_deputy` 两轮中尚未 `approved` 的轮次。 */
export type MissingCreativeVideoReviewRound =
  | "final_by_department_head"
  | "final_by_instructor_or_chair_deputy";

export class ApprovalEscalationEvent {
  readonly subjectType = "creative_video_dual_review" as const;

  constructor(
    /** `Task.id`（本任务范围内唯一消费场景，其余 subjectType 的超时升级留待各自任务补齐）。 */
    public readonly taskId: string,
    /** `ApprovalRecord.subjectId`，此场景下等于 `taskId`，两字段并存供调用方直接对齐 `ApprovalRecord` 查询口径。 */
    public readonly subjectId: string,
    public readonly missingReviewRounds: readonly MissingCreativeVideoReviewRound[],
    public readonly enteredPendingReviewAt: Date,
    public readonly escalatedAt: Date,
  ) {}

  get hoursOverdue(): number {
    return (this.escalatedAt.getTime() - this.enteredPendingReviewAt.getTime()) / (60 * 60 * 1000);
  }
}
