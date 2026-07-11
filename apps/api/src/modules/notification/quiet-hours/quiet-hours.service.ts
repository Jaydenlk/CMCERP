// 免打扰时段判定 — PRD §4.12"免打扰时段 + 每日聚合简报（减少打扰）+ 关键
// 事件实时"；《架构》§3.6 `quiet-hours/` 目录。
//
// G16（《14》公测前修缮总计划）返修：免打扰起止时刻改读环境变量
// `NOTIFICATION_QUIET_HOURS`（格式 `HH:MM-HH:MM`，如 `22:00-08:00`，跨零点
// 窗口）。**未配置或格式非法时默认值恒为 22:00–08:00（服务器本地时区），
// 与本文件此前硬编码行为逐位一致**——沿用同目录 `escalation.service.ts`
// `getThresholdHours()` 既有"parse+校验+非法回退默认值"写法（不新造模式）。
// 只使用小时:分钟做窗口边界比较（分钟粒度），不引入时区转换。
import { Injectable } from "@nestjs/common";

const DEFAULT_QUIET_HOURS_START_MINUTES = 22 * 60; // 22:00
const DEFAULT_QUIET_HOURS_END_MINUTES = 8 * 60; // 08:00

const HH_MM_PATTERN = /^([0-1]?\d|2[0-3]):([0-5]\d)$/;

function parseHhMmToMinutes(value: string): number | null {
  const match = HH_MM_PATTERN.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour * 60 + minute;
}

interface QuietHoursWindow {
  startMinutes: number;
  endMinutes: number;
}

/**
 * 解析 `NOTIFICATION_QUIET_HOURS`（`HH:MM-HH:MM`）。未配置（`undefined`/空
 * 字符串）或格式非法 → 返回默认窗口 22:00–08:00（与本文件返修前的硬编码
 * 行为一致，不改变默认语义）。
 */
function resolveQuietHoursWindow(): QuietHoursWindow {
  const raw = process.env.NOTIFICATION_QUIET_HOURS;
  if (!raw) {
    return {
      startMinutes: DEFAULT_QUIET_HOURS_START_MINUTES,
      endMinutes: DEFAULT_QUIET_HOURS_END_MINUTES,
    };
  }

  const parts = raw.trim().split("-");
  const [startRaw, endRaw] = parts;
  if (parts.length === 2 && startRaw !== undefined && endRaw !== undefined) {
    const startMinutes = parseHhMmToMinutes(startRaw);
    const endMinutes = parseHhMmToMinutes(endRaw);
    if (startMinutes !== null && endMinutes !== null) {
      return { startMinutes, endMinutes };
    }
  }

  // 格式非法：回退默认值，不抛错（免打扰只是"延后发送"的降级判断，配置错误
  // 不应连累通知主链路失败）。
  return {
    startMinutes: DEFAULT_QUIET_HOURS_START_MINUTES,
    endMinutes: DEFAULT_QUIET_HOURS_END_MINUTES,
  };
}

@Injectable()
export class QuietHoursService {
  /** @param now 供测试注入固定时间，默认当前时间 */
  isWithinQuietHours(now: Date = new Date()): boolean {
    const { startMinutes, endMinutes } = resolveQuietHoursWindow();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    if (startMinutes === endMinutes) {
      // 起止相同：约定为“全天不免打扰”（空窗口），而非“全天免打扰”，避免
      // 配置误填导致通知整体哑掉。
      return false;
    }

    if (startMinutes < endMinutes) {
      // 不跨零点的窗口（如 01:00-05:00）。
      return nowMinutes >= startMinutes && nowMinutes < endMinutes;
    }

    // 跨零点窗口（如 22:00 当天 ~ 次日 08:00）。
    return nowMinutes >= startMinutes || nowMinutes < endMinutes;
  }
}
