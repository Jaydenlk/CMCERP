// `SmsAdapter` 接口 — 逐字对齐《架构》§3.5 代码块，本任务（T34）仅建抽象与
// 路由挂钩，真实 Twilio/Telnyx 实现留 T36（《任务卡》T34 禁止触碰清单/step3：
// "本任务只需保证路由逻辑对 'none' 分支的处理，实际 sms adapter 留 T36 对接"）。
export type E164PhoneNumber = string;

export interface SmsAdapter {
  send(
    to: E164PhoneNumber,
    body: string,
  ): Promise<{ success: boolean; messageId?: string; errorCode?: string }>;
}

export const SMS_ADAPTER = Symbol("SMS_ADAPTER");

/**
 * 供应商选择 — `.env SMS_PROVIDER`（《架构》§7），本任务范围内恒定支持
 * `'none'` 分支（静默跳过短信，不报错）；`'twilio'`/`'telnyx'` 两值在
 * `SmsAdapter` 真实绑定前（T36 落地前）同样按"当前不可用"处理，自动跳过
 * 而非报错——与 `dingtalk`/`wecom` 两个 IM 渠道在 T37 前的处理方式一致。
 */
export type SmsProvider = "none" | "twilio" | "telnyx";

export function resolveSmsProvider(): SmsProvider {
  const value = process.env.SMS_PROVIDER;
  if (value === "twilio" || value === "telnyx") return value;
  return "none";
}
