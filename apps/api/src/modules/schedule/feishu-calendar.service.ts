// 唯一允许直连飞书开放平台日历 API 的文件（比照 T07
// `modules/llm/providers/glm.provider.ts`/T03
// `modules/auth/strategies/feishu-http.service.ts`"唯一允许直连"红线写法）。
//
// STOP点已知豁免（同 T03 EXT2 处理先例）：当前仓库无真实飞书日历应用凭证，
// 以下端点路径按飞书开放平台日历 API 公开文档核对的最佳努力实现，尚未用
// 真实凭证联调验证过实际请求/响应字段；真实凭证到位后需重新核对字段命名
// 是否与实测响应一致。今晚（《任务卡》T26）测试期一律用
// `test-support/fake-feishu-calendar-client.ts` 驱动正常/失败两条分支，不
// 依赖本文件的真实网络调用。
import { Injectable } from "@nestjs/common";
import { requiredEnv } from "../auth/env.util";
import { FeishuCalendarClient, FeishuCalendarEvent } from "./feishu-calendar-client.interface";

const CALENDAR_EVENT_URL_BASE = "https://open.feishu.cn/open-apis/calendar/v4/calendars";

@Injectable()
export class FeishuCalendarService implements FeishuCalendarClient {
  async upsertEvent(memberId: string, event: FeishuCalendarEvent): Promise<void> {
    const appToken = requiredEnv("FEISHU_TENANT_ACCESS_TOKEN");
    const calendarId = requiredEnv("FEISHU_CALENDAR_ID");

    const response = await fetch(
      `${CALENDAR_EVENT_URL_BASE}/${calendarId}/events`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${appToken}`,
        },
        body: JSON.stringify({
          summary: event.title,
          start_time: { timestamp: String(Math.floor(event.startAt.getTime() / 1000)) },
          end_time: { timestamp: String(Math.floor(event.endAt.getTime() / 1000)) },
          // 飞书日历事件不直接绑定成员 ID，实际实现需另调"日历成员"接口把
          // `memberId` 映射到对应飞书日历/参与人，此处按公开文档最佳努力
          // 占位，真实凭证到位后按 EXT2 流程核对修正。
        }),
      },
    );

    if (!response.ok) {
      throw new Error(
        `飞书日历事件写入失败（memberId=${memberId}，feishuEventId=${event.feishuEventId}）：HTTP ${response.status}`,
      );
    }
  }

  async listEvents(
    memberId: string,
    rangeStart: Date,
    rangeEnd: Date,
  ): Promise<FeishuCalendarEvent[]> {
    const appToken = requiredEnv("FEISHU_TENANT_ACCESS_TOKEN");
    const calendarId = requiredEnv("FEISHU_CALENDAR_ID");

    const query = new URLSearchParams({
      start_time: String(Math.floor(rangeStart.getTime() / 1000)),
      end_time: String(Math.floor(rangeEnd.getTime() / 1000)),
    });
    const response = await fetch(
      `${CALENDAR_EVENT_URL_BASE}/${calendarId}/events?${query.toString()}`,
      { headers: { Authorization: `Bearer ${appToken}` } },
    );

    if (!response.ok) {
      throw new Error(
        `飞书日历事件读取失败（memberId=${memberId}）：HTTP ${response.status}`,
      );
    }

    const data = (await response.json()) as {
      data?: {
        items?: Array<{
          event_id?: string;
          summary?: string;
          start_time?: { timestamp?: string };
          end_time?: { timestamp?: string };
        }>;
      };
    };

    return (data.data?.items ?? []).map((item) => ({
      feishuEventId: item.event_id ?? "",
      title: item.summary ?? "",
      startAt: new Date(Number(item.start_time?.timestamp ?? "0") * 1000),
      endAt: new Date(Number(item.end_time?.timestamp ?? "0") * 1000),
    }));
  }
}
