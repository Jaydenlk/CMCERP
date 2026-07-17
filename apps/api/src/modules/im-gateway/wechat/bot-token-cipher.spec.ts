import "reflect-metadata";
import { randomBytes } from "node:crypto";
import {
  decodeWechatTokenEncryptionKey,
  decryptBotToken,
  encryptBotToken,
  WechatTokenCipherConfigError,
  WechatTokenDecryptionError,
} from "./bot-token-cipher";

describe("bot-token-cipher（W1 token 加密存取）", () => {
  const key = randomBytes(32);

  it("[正常] 加密后解密还原原始明文 bot_token", () => {
    const plain = "ilink-bot-token-example-value-1234567890";
    const blob = encryptBotToken(plain, key);
    expect(blob).not.toContain(plain);
    expect(decryptBotToken(blob, key)).toBe(plain);
  });

  it("[正常] 同一明文两次加密结果不同（随机 IV，非确定性密文）", () => {
    const plain = "same-plaintext-token";
    const blobA = encryptBotToken(plain, key);
    const blobB = encryptBotToken(plain, key);
    expect(blobA).not.toBe(blobB);
    expect(decryptBotToken(blobA, key)).toBe(plain);
    expect(decryptBotToken(blobB, key)).toBe(plain);
  });

  it("[核心] 错误密钥解密 → WechatTokenDecryptionError（GCM 认证标签校验失败，不静默返回垃圾明文）", () => {
    const plain = "some-bot-token";
    const blob = encryptBotToken(plain, key);
    const wrongKey = randomBytes(32);
    expect(() => decryptBotToken(blob, wrongKey)).toThrow(WechatTokenDecryptionError);
  });

  it("[核心] 密文被篡改 → WechatTokenDecryptionError（防篡改，非仅加密）", () => {
    const plain = "some-bot-token";
    const blob = encryptBotToken(plain, key);
    const raw = Buffer.from(blob, "base64");
    // 翻转密文区最后一字节（IV(12)+authTag(16) 之后的部分）。
    raw[raw.length - 1] = raw[raw.length - 1] ^ 0xff;
    const tampered = raw.toString("base64");
    expect(() => decryptBotToken(tampered, key)).toThrow(WechatTokenDecryptionError);
  });

  it("[异常] 损坏/过短的 blob → WechatTokenDecryptionError（不抛出未分类异常）", () => {
    expect(() => decryptBotToken("not-a-valid-blob", key)).toThrow(WechatTokenDecryptionError);
    expect(() => decryptBotToken("", key)).toThrow(WechatTokenDecryptionError);
  });

  describe("decodeWechatTokenEncryptionKey", () => {
    it("[正常] 合法 32 字节 base64 密钥解码成功", () => {
      const decoded = decodeWechatTokenEncryptionKey(key.toString("base64"));
      expect(decoded.length).toBe(32);
      expect(decoded.equals(key)).toBe(true);
    });

    it("[异常] 长度不是 32 字节 → WechatTokenCipherConfigError（不静默截断/填充）", () => {
      const shortKey = randomBytes(16).toString("base64");
      expect(() => decodeWechatTokenEncryptionKey(shortKey)).toThrow(WechatTokenCipherConfigError);
    });

    it("[异常] 空字符串 → WechatTokenCipherConfigError", () => {
      expect(() => decodeWechatTokenEncryptionKey("")).toThrow(WechatTokenCipherConfigError);
    });
  });
});
