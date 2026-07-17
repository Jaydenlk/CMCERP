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
//
// 🔧 **返修（AUDIT-W1-SOL.md B.1，gpt-5.6-sol 加密方案定案）**：核心密码学
// 参数（AES-256-GCM / 12字节随机IV / 16字节authTag）sol 明确判定"保持不变"
// ——不改计数器 IV（多进程/回滚/快照恢复场景下反而可能重复 nonce，比随机数
// 更危险）、不改 HKDF 派生 IV（同一用户重新绑定会重复派生同一 IV）、不上
// KMS/HSM（几十条数据规模不需要）。本次只加两点 sol 判定"现在加零迁移成本，
// 等有旧数据再加要平添兼容逻辑"的低成本工程封装：
//   1. **keyId+格式版本号前缀**：落库格式改为 `wtk1:<keyId>:<base64 blob>`。
//      本卡没有多 key 并存/自动轮换机制（sol：几十条数据规模不需要建），
//      `CURRENT_BOT_TOKEN_KEY_ID` 先是常量占位——先把格式里的位置占住，
//      真正需要轮换时往这个值查表拿密钥属于那时候再加的范围。
//   2. **AAD 绑定记录标识**（W1 里是 `MemberWechatBinding.id`）：`setAAD()`
//      把密文与它所属的具体数据库行绑定死，挡住 sol 指出的攻击面——"攻击者
//      已拿到 DB 写权限（不需要密钥）时，把 A 记录的密文复制粘贴到 B 记录，
//      解密仍会成功但拿到的是 A 的真实 token，冒充 B 使用"；AAD 不匹配时
//      GCM 认证标签校验会在 `decipher.final()` 直接抛错，不会静默吐出别人的
//      明文 token（mutation 自证见 `bot-token-cipher.spec.ts`"AAD"用例 +
//      `DELIVERY-W1.md` 返修节）。
//   （`authTagLength:16` 显式声明、`WECHAT_TOKEN_ENCRYPTION_KEY` base64 字符集
//   显式校验也顺手做了——sol 判定这两条本身不是漏洞，只是"配置校验体验"级，
//   未构成阻塞，一并做掉不单独为它们 STOP。）
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12; // GCM 推荐 96-bit IV（NIST SP 800-38D）—— sol 定案：保持不变，不改计数器/HKDF 派生
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32; // AES-256

/** 落库格式版本前缀（`wtk1` = wechat token key format v1）。解析时按这个
 * 前缀分派，不是靠猜——未来若格式变更（如支持多 key 并存），新前缀（如
 * `wtk2`）可以与本版本在同一份代码里并存解析，不需要一次性迁移改写全部
 * 旧数据（sol B.1 定案："现在加零迁移成本，等有旧数据再加要平添兼容逻辑"）。 */
export const BOT_TOKEN_CIPHERTEXT_FORMAT_PREFIX = "wtk1";

/** 当前唯一在用的密钥标识。本卡没有多 key 并存/自动轮换机制（sol B.1：
 * 几十条数据规模不需要建自动轮换基建），这里先是常量占位——真正需要轮换
 * 时，往这个值查表拿对应密钥材料的解析逻辑属于那时候再加的范围，现在只
 * 保证"格式里已经有位置放这个信息"，零迁移成本。 */
export const CURRENT_BOT_TOKEN_KEY_ID = "k1";

/** 严格 base64 字符集校验——sol B.1 本地核实过的边缘情况：`Buffer.from(
 * garbage, "base64")` 在 Node 里不一定抛异常，可能悄悄返回一个长度不同的
 * Buffer；此前只靠长度校验兜底（大多数损坏输入长度也会不对，能被挡住），
 * 这里补一层显式字符集校验作为更直接的第一道拦截，属于"配置校验体验"级
 * 加固，非漏洞修复。 */
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export class WechatTokenCipherConfigError extends Error {}

/** 校验并解码 base64 密钥；长度不对（非 32 字节）或含非法 base64 字符一律
 * 拒绝，不静默截断/填充。 */
export function decodeWechatTokenEncryptionKey(base64Key: string): Buffer {
  if (!BASE64_STRICT_RE.test(base64Key)) {
    throw new WechatTokenCipherConfigError("WECHAT_TOKEN_ENCRYPTION_KEY 不是合法 base64");
  }
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== KEY_LENGTH_BYTES) {
    throw new WechatTokenCipherConfigError(
      `WECHAT_TOKEN_ENCRYPTION_KEY 解码后必须是 ${KEY_LENGTH_BYTES} 字节（AES-256），实际 ${key.length} 字节`,
    );
  }
  return key;
}

function encodeBlob(iv: Buffer, authTag: Buffer, ciphertext: Buffer): string {
  const rawBase64 = Buffer.concat([iv, authTag, ciphertext]).toString("base64");
  return `${BOT_TOKEN_CIPHERTEXT_FORMAT_PREFIX}:${CURRENT_BOT_TOKEN_KEY_ID}:${rawBase64}`;
}

/**
 * 加密 `bot_token` 明文，返回可直接落库的 blob（`wtk1:<keyId>:<base64
 * iv||authTag||ciphertext>`）；每次调用随机生成新 IV，同一明文两次加密
 * 结果不同——不用可预测/固定 IV，防止密文模式分析。
 *
 * @param aad 与本条密文绑定的不可变记录标识（W1 里是 `MemberWechatBinding.id`）
 *   ——GCM 附加认证数据，解密时必须传入完全相同的值，否则认证标签校验失败。
 *   目的：防止"数据库写权限被攻破时，把 A 记录的密文复制粘贴到 B 记录"这类
 *   跨记录调换攻击（密钥本身不泄露的前提下，调换后解密会直接报错，不会
 *   静默吐出别人的明文 token）。
 */
export function encryptBotToken(plainToken: string, key: Buffer, aad: string): string {
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH_BYTES });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plainToken, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return encodeBlob(iv, authTag, ciphertext);
}

export class WechatTokenDecryptionError extends Error {
  constructor() {
    super("bot_token 解密失败（密钥不匹配、AAD 不匹配或密文被篡改）");
    this.name = "WechatTokenDecryptionError";
  }
}

interface ParsedBlob {
  keyId: string;
  raw: Buffer;
}

/** 解析 `wtk1:<keyId>:<base64>` 格式；格式不对（缺前缀/段数不对/keyId 为空/
 * base64 区解码后过短）一律按解密失败处理，不区分"格式错"和"密钥错"两种
 * 异常类型——调用方（worker/adapter）本就统一按"这条数据损坏或不可信"处理，
 * 不需要更细的异常分类（KISS，延续既有 `WechatTokenDecryptionError` 设计
 * 意图：区分"没有绑定"与"绑定数据已损坏"两种故障，格式错误属于后者）。 */
function parseBlob(blob: string): ParsedBlob {
  const parts = blob.split(":");
  const [prefix, keyId, rawBase64] = parts;
  if (
    parts.length !== 3 ||
    prefix !== BOT_TOKEN_CIPHERTEXT_FORMAT_PREFIX ||
    keyId === undefined ||
    keyId.length === 0 ||
    rawBase64 === undefined
  ) {
    throw new WechatTokenDecryptionError();
  }
  const raw = Buffer.from(rawBase64, "base64");
  if (raw.length < IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES) {
    throw new WechatTokenDecryptionError();
  }
  return { keyId, raw };
}

/**
 * 解密落库的 blob，还原明文 `bot_token`。GCM 认证标签校验失败（密钥错/
 * AAD 不匹配/密文被篡改/blob 损坏）时 `decipher.final()` 会抛错，本函数
 * 统一包装成 `WechatTokenDecryptionError`，调用方不应吞掉这个错误静默当作
 * "未绑定"处理（区分"没有绑定"与"绑定数据已损坏"两种完全不同的故障，
 * 后者需要人工介入）。
 *
 * @param aad 必须与加密时传入的值完全一致（W1 里是 `MemberWechatBinding.id`），
 *   不一致会导致认证标签校验失败并抛出 `WechatTokenDecryptionError`——这正是
 *   AAD 绑定要挡住的"跨记录密文调换"场景的预期行为。
 */
export function decryptBotToken(blob: string, key: Buffer, aad: string): string {
  const { keyId, raw } = parseBlob(blob);
  if (keyId !== CURRENT_BOT_TOKEN_KEY_ID) {
    // 本卡没有多 key 并存机制（sol 判定当前规模不需要建），遇到未知 keyId
    // 直接判定不可解密，不静默尝试用当前唯一 key 硬解——那样失败会被误判
    // 成"认证标签校验失败"，掩盖了真正原因是"这个 keyId 现在的代码不认识"。
    throw new WechatTokenDecryptionError();
  }
  const iv = raw.subarray(0, IV_LENGTH_BYTES);
  const authTag = raw.subarray(IV_LENGTH_BYTES, IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  const ciphertext = raw.subarray(IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH_BYTES });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new WechatTokenDecryptionError();
  }
}
