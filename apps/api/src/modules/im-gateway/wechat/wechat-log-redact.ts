// 微信 ClawBot 敏感凭据脱敏工具 — `bot_token`/`context_token` 是 bearer
// capability（docs/26 W-D9 精神延伸："等于替成员保管其微信凭据"），**禁止**
// 以明文形式出现在日志/异常堆栈（本卡质量红线，见 `DELIVERY-W1.md`）。
//
// 本项目此前没有"敏感字段日志脱敏"的通用基础设施先例（W-D9 原文"现状代码
// 零处理"），本文件只解决本模块自身的脱敏需要，不冒充全项目通用方案。
import { createHash } from "node:crypto";

/** sha256 前 10 位十六进制，仅用于"是不是同一个 token"的日志内比对，不可逆推原值。 */
export function fingerprintWechatSecret(secret: string | undefined | null): string {
  if (!secret) return "(none)";
  return createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 10);
}

/** 供 Logger 调用点直接拼接的脱敏展示："长度+指纹"，不还原前缀（比探针版更保守——
 * 探针面向本机终端一次性排障，本文件面向可能被集中采集/长期保留的生产日志）。 */
export function redactWechatSecretForLog(secret: string | undefined | null): string {
  if (!secret) return "(none)";
  return `(len=${secret.length},fp=${fingerprintWechatSecret(secret)})`;
}
