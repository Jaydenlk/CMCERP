// Resend Webhook 签名校验 — 真实 Svix HMAC 实现（原占位实现见 git 历史，
// 《任务卡》T35 STOP 点原文允许先占位+TODO，真实校验留 EXT5/联调阶段补齐；
// 本文件即该 TODO 的补齐落地，修的是全项目唯一 fake-green 安全漏洞：
// 原占位实现 `verifyResendWebhookSignaturePlaceholder()` 仅
// `return Boolean(headers['svix-signature'])`，任何人带任意非空
// `svix-signature` header 即可伪造事件写库——`POST /webhooks/resend/events`
// 是 `@VisibilityScope('PUBLIC')` 端点，不挂 `JwtAuthGuard`，签名校验是
// 唯一鉴权手段）。
//
// Resend Webhook 走 Svix 标准（官方文档 https://resend.com/docs/dashboard/webhooks/introduction
// 与 Svix 官方规范 https://docs.svix.com/receiving/verifying-payloads/how-manual-implementation
// 对齐，禁止臆造格式）：
//   1. signedContent = `${svix-id}.${svix-timestamp}.${rawBody}`
//      （三段以 `.` 拼接，`rawBody` 必须是原始请求体字节，不能是重新
//      `JSON.stringify()` 后的字符串——键序/空格/转义任何差异都会导致
//      HMAC 不匹配，这也是本文件要求调用方传入原始字节而非解析后对象的
//      唯一原因）。
//   2. 密钥 `RESEND_WEBHOOK_SECRET` 形如 `whsec_<base64>`；去掉 `whsec_`
//      前缀后剩余部分是 base64 编码的原始 HMAC key（不是直接当字符串用）。
//   3. HMAC-SHA256(key, signedContent)，输出 base64。
//   4. `svix-signature` 请求头是空格分隔的候选列表，每项形如
//      `v1,<base64签名>`（Svix 支持一次轮换期内新旧两把密钥并存，故可能有
//      多个 `v1,...` 候选），任一候选的 base64 部分与本地计算值匹配即通过。
//   5. 比对用 `crypto.timingSafeEqual` 常时比较，防时序旁路攻击；比较前
//      先判断长度是否一致（`timingSafeEqual` 长度不等会直接抛错而非返回
//      false，须提前短路，短路本身不构成时序泄露——长度不等不属于需要
//      隐藏的秘密信息）。
//
// 时间戳防重放：`svix-timestamp` 是 Unix 秒级时间戳字符串，与"当前时间"
// 容差 ±5 分钟，超出拒绝（防止签名被截获后长期重放）。时间源可注入
// （项目纪律，参考 `quiet-hours.service.ts`/T34/T26 写法：`now: Date`
// 参数默认 `new Date()`，测试显式传固定值，不依赖真实墙钟）。
//
// fail-closed：`RESEND_WEBHOOK_SECRET` 未配置 → 一律拒绝并 warn 日志。
// 端点是 `@VisibilityScope('PUBLIC')`，缺密钥时"放行"等价于彻底无鉴权，
// 绝不可取——宁可误拒真实回执（记录卡在 sent 状态，可人工/后续重放补），
// 不可放过一个伪造事件写库。
import { createHmac, timingSafeEqual } from "node:crypto";
import { Logger } from "@nestjs/common";

const logger = new Logger("ResendWebhookSignature");

/** 时间戳容差：±5 分钟（秒）。 */
const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

const WHSEC_PREFIX = "whsec_";

export interface ResendWebhookHeaders {
  "svix-signature"?: string;
  "svix-id"?: string;
  "svix-timestamp"?: string;
}

export interface VerifyResendWebhookSignatureParams {
  headers: ResendWebhookHeaders;
  /** 原始请求体字节（Buffer）或原始字符串——必须是未经任何重新序列化的原文，见文件头注释。 */
  rawBody: Buffer | string;
  /** `whsec_` 前缀 + base64 编码密钥；未配置时一律拒绝（fail-closed）。 */
  secret: string | undefined;
  /** 供测试注入固定时间，默认当前时间；仅用于时间戳防重放窗口判断。 */
  now?: Date;
}

/** 从 `whsec_` 前缀密钥字符串还原出原始 HMAC key（base64 decode）。 */
function decodeSecretKey(secret: string): Buffer {
  const withoutPrefix = secret.startsWith(WHSEC_PREFIX)
    ? secret.slice(WHSEC_PREFIX.length)
    : secret;
  return Buffer.from(withoutPrefix, "base64");
}

/** 计算 signedContent 的 HMAC-SHA256，返回 base64 字符串。 */
function computeExpectedSignature(
  key: Buffer,
  svixId: string,
  svixTimestamp: string,
  rawBody: Buffer | string,
): string {
  const signedContent = Buffer.concat([
    Buffer.from(`${svixId}.${svixTimestamp}.`, "utf8"),
    Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8"),
  ]);
  return createHmac("sha256", key).update(signedContent).digest("base64");
}

/** 常时比较两个 base64 签名字符串（长度不等直接判 false，不构成时序泄露，见文件头注释）。 */
function timingSafeEqualBase64(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "base64");
  const bufB = Buffer.from(b, "base64");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * 校验 Resend（Svix 标准）Webhook 签名。
 *
 * 拒绝路径（返回 `false`）：`RESEND_WEBHOOK_SECRET` 未配置 / 缺
 * `svix-id`/`svix-timestamp`/`svix-signature` 任一请求头 / 时间戳超出
 * ±5 分钟容差 / `svix-signature` 候选列表中无一项匹配本地计算值。
 */
export function verifyResendWebhookSignature(
  params: VerifyResendWebhookSignatureParams,
): boolean {
  const { headers, rawBody, secret, now = new Date() } = params;

  if (!secret) {
    // fail-closed：端点是 PUBLIC，缺密钥绝不可放行（见文件头注释）。
    logger.warn(
      "RESEND_WEBHOOK_SECRET 未配置，Resend webhook 签名校验一律拒绝（fail-closed）",
    );
    return false;
  }

  const svixId = headers["svix-id"];
  const svixTimestamp = headers["svix-timestamp"];
  const svixSignature = headers["svix-signature"];
  if (!svixId || !svixTimestamp || !svixSignature) {
    return false;
  }

  const timestampSeconds = Number(svixTimestamp);
  if (!Number.isFinite(timestampSeconds)) {
    return false;
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > TIMESTAMP_TOLERANCE_SECONDS) {
    return false;
  }

  let key: Buffer;
  // 防御性保留（GAP-A2-1，C-6 复核）：`Buffer.from(str,'base64')` 实测对任意
  // 输入（含畸形/空字符串）宽松解码、不抛异常，此 catch 分支在当前 Node 版本
  // 理论不可达；保留仅为未来 Node base64 解码行为变化的兜底，不删除以避免
  // 无必要地缩小 fail-closed 防线（A2 独立审计 ad2c2f0e 登记，docs/14 GAP-A2-1）。
  try {
    key = decodeSecretKey(secret);
  } catch {
    logger.warn("RESEND_WEBHOOK_SECRET 格式非法（base64 decode 失败），拒绝");
    return false;
  }

  const expected = computeExpectedSignature(key, svixId, svixTimestamp, rawBody);

  // `svix-signature` 是空格分隔的 `v1,<base64>` 候选列表，任一匹配即通过。
  const candidates = svixSignature.split(" ").filter(Boolean);
  for (const candidate of candidates) {
    const commaIndex = candidate.indexOf(",");
    if (commaIndex === -1) continue;
    const version = candidate.slice(0, commaIndex);
    const value = candidate.slice(commaIndex + 1);
    if (version !== "v1") continue;
    if (timingSafeEqualBase64(value, expected)) {
      return true;
    }
  }
  return false;
}
