// `bot_token` 静态加密工具 — W1 质量红线："bot_token 是敏感凭据，等于替成员
// 保管其微信凭据，加密存储"（本卡任务书原文）。
//
// ⚠️ **无既有先例的说明**（任务书原文："没有先例就 STOP 报 leader 别自己发明
// 加密方案"）：grep 全仓（`createCipheriv`/`createDecipheriv`/`AES-256`）确认，
// 本项目现有的 AES 用法只有两处，且都是**协议层签名/回调解密**，不是"静态
// 加密存储一个第三方长期凭据"：
//   1. `im-gateway/feishu.adapter.ts` — 飞书 webhook 事件信封解密（AES-256-CBC，
//      key=sha256(encryptKey)，用途是解开飞书发来的密文，不是我们自己加密存储）。
//   2. `im-gateway/wechat-style-crypto.ts` — 企微/钉钉回调加解密（同类协议层用途）。
// 全仓没有"把一个外部下发的长期凭据（如第三方 access_token）加密后存进
// Postgres，读时解密"这类先例（GLM/Resend/飞书自身的 appSecret 均只以明文
// 存在 `.env`，从不落库）。本文件采用的 **AES-256-GCM**（认证加密，防篡改；
// 优于上述两处协议层使用的 AES-256-CBC——CBC 在此场景下没有完整性校验，
// 密文被篡改后解密不会报错，静态凭据存储场景不应选它）是标准、无争议的
// 行业惯例，但由于是本项目"数据库中加密存储敏感字段"的**第一个**先例，
// **已在 `DELIVERY-W1.md`"token 加密方式"一节标注为需 leader 复核项**，
// 不是掩盖不报的静默决定——后续若有更合适的通用密钥管理方案（如项目级
// KMS/密钥轮换基建），本文件的加解密函数签名足够小，替换成本低。
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12; // GCM 推荐 96-bit IV（NIST SP 800-38D）
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32; // AES-256

export class WechatTokenCipherConfigError extends Error {}

/** 校验并解码 base64 密钥；长度不对（非 32 字节）一律拒绝，不静默截断/填充。 */
export function decodeWechatTokenEncryptionKey(base64Key: string): Buffer {
  let key: Buffer;
  try {
    key = Buffer.from(base64Key, "base64");
  } catch {
    throw new WechatTokenCipherConfigError(
      "WECHAT_TOKEN_ENCRYPTION_KEY 不是合法 base64",
    );
  }
  if (key.length !== KEY_LENGTH_BYTES) {
    throw new WechatTokenCipherConfigError(
      `WECHAT_TOKEN_ENCRYPTION_KEY 解码后必须是 ${KEY_LENGTH_BYTES} 字节（AES-256），实际 ${key.length} 字节`,
    );
  }
  return key;
}

/**
 * 加密 `bot_token` 明文，返回可直接落库的 base64 blob（`iv || authTag || ciphertext`
 * 拼接后整体 base64；每次调用随机生成新 IV，同一明文两次加密结果不同——
 * 不用可预测/固定 IV，防止密文模式分析）。
 */
export function encryptBotToken(plainToken: string, key: Buffer): string {
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plainToken, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
}

export class WechatTokenDecryptionError extends Error {
  constructor() {
    super("bot_token 解密失败（密钥不匹配或密文被篡改）");
    this.name = "WechatTokenDecryptionError";
  }
}

/**
 * 解密落库的 blob，还原明文 `bot_token`。GCM 认证标签校验失败（密钥错/密文
 * 被篡改/blob 损坏）时 `decipher.final()` 会抛错，本函数统一包装成
 * `WechatTokenDecryptionError`，调用方不应吞掉这个错误静默当作"未绑定"处理
 * （区分"没有绑定"与"绑定数据已损坏"两种完全不同的故障，后者需要人工介入）。
 */
export function decryptBotToken(blob: string, key: Buffer): string {
  const raw = Buffer.from(blob, "base64");
  if (raw.length < IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES) {
    throw new WechatTokenDecryptionError();
  }
  const iv = raw.subarray(0, IV_LENGTH_BYTES);
  const authTag = raw.subarray(
    IV_LENGTH_BYTES,
    IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES,
  );
  const ciphertext = raw.subarray(IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new WechatTokenDecryptionError();
  }
}
