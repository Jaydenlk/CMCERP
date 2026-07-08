// 免打扰时段判定 — PRD §4.12"免打扰时段 + 每日聚合简报（减少打扰）+ 关键
// 事件实时"；《架构》§3.6 `quiet-hours/` 目录。
//
// 【待用户复核，非 STOP 阻塞项，详见交付报告"关键决定"一节】：PRD §4.12 与
// 《架构》§7 `.env` 配置项总表均未给出免打扰时段的具体起止时刻数值，也未
// 登记任何 `QUIET_HOURS_START`/`QUIET_HOURS_END` 类环境变量——《架构》§7
// 首行判据"禁止代码中出现本表未登记的环境变量名"，本文件不得擅自新增未
// 登记变量。按开发原则第5条"文档置信度原则"的处理方式（本项非支付/数据库
// schema/第三方 API 类别，不构成强制 STOP 触发条件，参照 T02/T11 先例"保守
// 处理+文档披露"）：暂以行业惯例固定窗口 22:00–08:00（服务器本地时区）实现，
// 供规则引擎判断是否延后发送；待产品侧给出准确数值或决定改为
// `NotificationRule` 扩展字段/新登记 `.env` 变量后，由后续任务改造本文件，
// 不影响本任务其余部分交付。
import { Injectable } from "@nestjs/common";

const QUIET_HOURS_START_HOUR = 22;
const QUIET_HOURS_END_HOUR = 8;

@Injectable()
export class QuietHoursService {
  /** @param now 供测试注入固定时间，默认当前时间 */
  isWithinQuietHours(now: Date = new Date()): boolean {
    const hour = now.getHours();
    // 跨零点窗口（22:00 当天 ~ 次日 08:00）：hour>=22 或 hour<8 均命中。
    return hour >= QUIET_HOURS_START_HOUR || hour < QUIET_HOURS_END_HOUR;
  }
}
