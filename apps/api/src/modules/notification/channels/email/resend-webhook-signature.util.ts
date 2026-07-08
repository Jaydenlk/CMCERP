// Resend Webhook 签名校验 — 占位实现 + TODO（《任务卡》T35 STOP 点原文：
// "若 Resend Webhook 签名校验的具体请求头字段名在实现期仍无法从公开文档
// 确认（《接口》§7 open_questions 第2条已登记）→ 允许先用占位实现+TODO，
// 不构成 STOP，真实签名校验留 EXT5 验证补齐"）。
//
// 《接口设计》§5.4 原文对应行："校验 Resend 签名头（按 Resend 官方 Webhook
// 签名机制，具体字段名见 open_questions，需联调期查证）"；《接口设计》§7
// open_questions 第2条原文："Resend Webhook 签名校验的具体请求头字段名与
// 算法（如 `svix-signature` 或 Resend 专属机制）未在本轮查证中确认，需在
// 联调阶段以 Resend 官方 Webhook 文档实测确认，届时更新本文档 §5.4"。
//
// TODO(EXT5/联调确认): Resend 官方文档记载其 Webhook 签名机制基于 Svix
// （`svix-id`/`svix-timestamp`/`svix-signature` 三个请求头 + HMAC 校验），
// 但本任务执行期未能对公开文档做实测确认，故本函数暂不做真实密码学校验，
// 仅做"签名头是否存在"的占位判断；真实校验算法接入前，禁止仅凭本函数返回
// `true` 就认定请求来源可信，`RESEND_WEBHOOK_SECRET` 环境变量与算法本身
// 留待 EXT5/联调阶段补齐。
export interface ResendWebhookHeaders {
  /** 占位字段名，真实字段名见上方 TODO，联调期确认后需同步改这里。 */
  "svix-signature"?: string;
  "svix-id"?: string;
  "svix-timestamp"?: string;
}

export function verifyResendWebhookSignaturePlaceholder(
  headers: ResendWebhookHeaders,
): boolean {
  // 占位校验：仅要求签名相关头存在，不做真实 HMAC 运算（TODO 见上）。
  return Boolean(headers["svix-signature"]);
}
