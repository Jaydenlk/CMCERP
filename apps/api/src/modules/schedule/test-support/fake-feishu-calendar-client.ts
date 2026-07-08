// `schedule.spec.ts` 专用测试替身 — 驱动《任务卡》T26 禁止触碰清单要求的
// "飞书日历同步失败时本地日程仍可查看"降级分支，同时提供正常同步分支。
import {
  FeishuCalendarClient,
  FeishuCalendarEvent,
} from "../feishu-calendar-client.interface";

export class FakeFeishuCalendarClient implements FeishuCalendarClient {
  events: Map<string, FeishuCalendarEvent[]> = new Map();
  /** 测试用开关：置 `true` 时 `listEvents`/`upsertEvent` 均抛错，模拟外部依赖不可用。 */
  shouldFail = false;

  async upsertEvent(memberId: string, event: FeishuCalendarEvent): Promise<void> {
    if (this.shouldFail) {
      throw new Error("[fake] 飞书日历同步失败（测试模拟）");
    }
    const list = this.events.get(memberId) ?? [];
    list.push(event);
    this.events.set(memberId, list);
  }

  async listEvents(memberId: string): Promise<FeishuCalendarEvent[]> {
    if (this.shouldFail) {
      throw new Error("[fake] 飞书日历读取失败（测试模拟）");
    }
    return this.events.get(memberId) ?? [];
  }
}
