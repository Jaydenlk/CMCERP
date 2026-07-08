// 创意视频双审超时升级 — PRD §4.2.1/§4.2.10"若审核超过 48 小时未完成，
// 系统自动提醒并升级通知主席跟进"。
//
// [待T34补充]（《任务卡》T13 STOP 点明文授权）：真正的 `EscalationRecord`
// 持久化实体归属 T34（notification 核心）交付物，T13 执行时 T34 尚未建成，
// 无法把升级事件写入该表。按 T13 STOP 点"允许标注 [待T34补充] 并用最简
// 日志记录代替"，本文件用领域事件类 `ApprovalEscalationEvent`
// 承载升级事实（可断言的桩记录，非仅日志字符串），供
// `../approval.service.ts` `scanOverdueCreativeVideoReviews()` 返回、供
// 测试断言、供未来 T34 完成后的定时任务消费并转写为真实
// `EscalationRecord` 行——T34 落地后必须回填为真实写入并消除本注释标记，
// 否则 T34 残留扫描判违规。
//
// 触发定时扫描本身（真正接入 `@nestjs/schedule` 的 `@Cron` 装饰器、真正
// 查询 `Task`/`TaskType` 判断"哪些任务已进入 pending_review 超 48 小时"）
// 不在本文件职责范围——`ApprovalModule` 未被任何模块的定时任务持有，且
// `app.module.ts` 零改动是本任务 worktree 纪律的显式要求，真正的调度接线
// 留给后续把业务模块整体接入 `AppModule` 的收口任务。本文件只负责"给定一批
// 候选任务的'进入 pending_review 时间'，判断是否超时未完成双审、若超时则
// 产出可断言的事件"这一纯计算职责，调用方（未来的定时任务/本任务
// `task.spec.ts` 的集成测试）自行组装候选列表。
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
