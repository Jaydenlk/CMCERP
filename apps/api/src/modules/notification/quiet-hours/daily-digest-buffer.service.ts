// 每日聚合简报 — 待聚合内容缓冲区（PRD §4.12"每日聚合简报（减少打扰）"）。
//
// 设计说明（《数据模型》§11 仅登记 `NotificationRule`/`NotificationRecord`/
// `EscalationRecord` 三个实体，未给出独立的"待聚合队列"表）：`aggregationMode
// ='daily_digest'` 的触发事件不会为每次事件单独建 `NotificationRecord`
// 并立即发送，而是先把内容行缓冲在本服务（进程内 `Map`），由
// `daily-digest.service.ts` 的定时任务在 `.env DAILY_DIGEST_CRON_HOUR`
// 触发时统一取出、按收件人分组拼接成一条摘要内容，再经
// `NotificationService.notify()`（`triggerEvent='daily_digest'`，本身也是
// 14 个触发事件枚举值之一，走独立配置的 `NotificationRule`）正常发送并落一条
// `NotificationRecord`。
// 已知局限（非本任务 STOP 项，留待后续接入 Redis/BullMQ 队列时改造）：进程内
// `Map` 不持久化，服务重启会丢失当日已缓冲但未发送的摘要内容；`notification/`
// 模块本身尚未接入 `app.module.ts`（《任务卡》worktree 纪律"app.module.ts
// 零改动"），此局限与既有 `task/`/`org/` 等模块相同的"暂不接入运行期装配"
// 现状一致，不构成本任务范围内的回归。
import { Injectable } from "@nestjs/common";

@Injectable()
export class DailyDigestBufferService {
  private readonly buffer = new Map<string, string[]>();

  push(recipientMemberId: string, line: string): void {
    const lines = this.buffer.get(recipientMemberId) ?? [];
    lines.push(line);
    this.buffer.set(recipientMemberId, lines);
  }

  /** 取出并清空全部缓冲内容，返回 `memberId -> 内容行数组` 的快照。 */
  drain(): Map<string, string[]> {
    const snapshot = new Map(this.buffer);
    this.buffer.clear();
    return snapshot;
  }

  /** 仅供测试/自检使用，不改变缓冲区状态。 */
  peek(recipientMemberId: string): readonly string[] {
    return this.buffer.get(recipientMemberId) ?? [];
  }
}
