/**
 * 钉钉 / 企业微信回调加解密共用算法（《任务卡》T37）。
 *
 * 两个渠道的官方回调加解密方案在字段级别完全一致（钉钉官方参考实现
 * `open-dingtalk/dingtalk-callback-Crypto` 的 `DingCallbackCrypto.java` 与
 * 企业微信官方文档《加解密方案说明》
 * https://developer.work.weixin.qq.com/document/path/91144 逐字段核对一致，
 * 钉钉该库本身即从微信开放平台加解密方案移植而来）。抽成本文件供
 * `dingtalk/`、`wecom/` 两个子模块共用，避免同一算法在两处各自实现一份、
 * 后续修 bug 只改一处漏改另一处（单一职责原则）。
 *
 * 算法（两处引用来源逐字段一致）：
 * 1. 签名：`msg_signature` = SHA1(sort([token, timestamp, nonce, encrypt]).join(''))，
 *    十六进制小写。用于 GET echostr 挑战应答时，`encrypt` 位置传入 `echostr` 本身。
 * 2. AES 密钥：`Base64Decode(encodingAesKey + "=")` 得到 32 字节 AESKey；
 *    IV = AESKey 前 16 字节；AES-256-CBC 模式。
 * 3. 加密前明文结构：`random(16B) + msgLen(4B 网络字节序/大端) + msg + receiveId`，
 *    PKCS7 填充至 32 字节的倍数（企微官方文档原文措辞，两个官方来源一致）。
 * 4. 解密失败（非法 base64/密文损坏/密钥错误）一律返回 `null`，不抛异常，
 *    由调用方按校验失败处理（危险区 fail-closed 惯例，对齐 T08 飞书适配器）。
 */
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";

/** 四字段排序后拼接 SHA1（企微/钉钉回调签名算法，字段值按字典序排序，无分隔符拼接）。 */
export function computeMsgSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encryptOrEchostr: string,
): string {
  const sorted = [token, timestamp, nonce, encryptOrEchostr].sort();
  return createHash("sha1").update(sorted.join(""), "utf8").digest("hex");
}

function deriveAesKeyAndIv(encodingAesKey: string): { key: Buffer; iv: Buffer } {
  const key = Buffer.from(`${encodingAesKey}=`, "base64");
  const iv = key.subarray(0, 16);
  return { key, iv };
}

function pkcs7Pad(data: Buffer, blockSize: number): Buffer {
  const padLength = blockSize - (data.length % blockSize);
  const pad = Buffer.alloc(padLength, padLength);
  return Buffer.concat([data, pad]);
}

function pkcs7Unpad(data: Buffer): Buffer | null {
  if (data.length === 0) {
    return null;
  }
  const padLength: number | undefined = data[data.length - 1];
  if (padLength === undefined || padLength < 1 || padLength > 32 || padLength > data.length) {
    return null;
  }
  return data.subarray(0, data.length - padLength);
}

/**
 * 加密：构造 `random(16B) + msgLen(4B大端) + msg + receiveId` 明文，PKCS7 填充至 32
 * 字节倍数后 AES-256-CBC 加密，返回 base64 密文（对应回调请求体 `encrypt` 字段的值）。
 * 主要供测试用例构造合法密文，与 T08 `im-signature.spec.ts` 的
 * `encryptForFeishu` 手工构造密文的验证方式一致（不 mock 加密算法本身）。
 */
export function encryptWechatStylePayload(
  encodingAesKey: string,
  msg: string,
  receiveId: string,
  randomBytes: Buffer = Buffer.from("0123456789abcdef", "utf8"),
): string {
  const { key, iv } = deriveAesKeyAndIv(encodingAesKey);
  const msgBuffer = Buffer.from(msg, "utf8");
  const lenBuffer = Buffer.alloc(4);
  lenBuffer.writeUInt32BE(msgBuffer.length, 0);
  const receiveIdBuffer = Buffer.from(receiveId, "utf8");
  const plain = Buffer.concat([randomBytes, lenBuffer, msgBuffer, receiveIdBuffer]);
  const padded = pkcs7Pad(plain, 32);

  const cipher = createCipheriv("aes-256-cbc", key, iv);
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  return encrypted.toString("base64");
}

export interface DecryptedWechatStylePayload {
  msg: string;
  receiveId: string;
}

/**
 * 解密：base64 解码 → AES-256-CBC 解密 → 去 PKCS7 填充 → 按
 * `random(16B) + msgLen(4B) + msg + receiveId` 结构切分。
 * 任一步骤失败（非法 base64、密文长度非 16 的倍数、填充非法、密钥错误导致乱码）
 * 一律返回 `null`，不抛异常。
 */
export function decryptWechatStylePayload(
  encodingAesKey: string,
  encryptedBase64: string,
): DecryptedWechatStylePayload | null {
  let encrypted: Buffer;
  try {
    encrypted = Buffer.from(encryptedBase64, "base64");
  } catch {
    return null;
  }
  // 明文最短需 20 字节（16B random + 4B msgLen）才可能是合法密文，且 CBC 密文
  // 必须是块大小(16B)的整数倍；`< 16` 已隐含排除 0 字节（简化：不必再单独判 0）。
  if (encrypted.length < 16 || encrypted.length % 16 !== 0) {
    return null;
  }

  const { key, iv } = deriveAesKeyAndIv(encodingAesKey);
  let padded: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-cbc", key, iv);
    decipher.setAutoPadding(false);
    padded = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch {
    return null;
  }

  const plain = pkcs7Unpad(padded);
  if (!plain || plain.length < 20) {
    return null;
  }

  // `readUInt32BE` 恒为非负（无符号 32 位读取），故只需校验上界。
  const msgLen = plain.readUInt32BE(16);
  if (20 + msgLen > plain.length) {
    return null;
  }

  const msg = plain.subarray(20, 20 + msgLen).toString("utf8");
  const receiveId = plain.subarray(20 + msgLen).toString("utf8");
  return { msg, receiveId };
}
