// 飞书日历同步的抽象端口 — 与 `../auth/strategies/feishu-http-client.interface.ts`
// （T03，飞书 OAuth 抽象）同一思路：真实网络调用与业务逻辑解耦。
//
// 《任务卡》T26 禁止触碰清单原文："飞书日历同步失败时本地日程仍可查看，
// 禁止因外部依赖阻断核心功能"（《接口》§3.9 `GET /schedule/my-calendar`
// 行）。本接口的调用方 `schedule.service.ts getMyCalendar()` 必须把本接口
// 抛出的任何异常捕获后降级为"本地数据 + syncFailed 标记"返回，不得让异常
// 冒泡到 HTTP 层变成 5xx（同 `《接口》§3.7 knowledge/` 队列排队"不报错"的
// 降级处理精神，但本场景是"读取降级"而非"排队"）。
//
// 当前仓库无真实飞书日历应用凭证（同 T03 EXT2 处理先例），真实实现留待
// 用户提供凭证后按此接口接入，测试期用 fake client 驱动正常/失败两条分支。
export interface FeishuCalendarEvent {
  feishuEventId: string;
  title: string;
  startAt: Date;
  endAt: Date;
}

export interface FeishuCalendarClient {
  /**
   * 写入任务/拍摄安排到飞书日历并提醒（PRD §4.11"与飞书日历同步：任务/拍摄
   * 安排写入日历并提醒"）。
   */
  upsertEvent(memberId: string, event: FeishuCalendarEvent): Promise<void>;

  /** 拉取某成员在指定范围内的飞书日历事件，供个人日程视图叠加展示。 */
  listEvents(
    memberId: string,
    rangeStart: Date,
    rangeEnd: Date,
  ): Promise<FeishuCalendarEvent[]>;
}
