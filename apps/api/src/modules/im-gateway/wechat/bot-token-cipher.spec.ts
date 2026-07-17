import "reflect-metadata";
import { randomBytes } from "node:crypto";
import {
  BOT_TOKEN_CIPHERTEXT_FORMAT_PREFIX,
  CURRENT_BOT_TOKEN_KEY_ID,
  decodeWechatTokenEncryptionKey,
  decryptBotToken,
  encryptBotToken,
  WechatTokenCipherConfigError,
  WechatTokenDecryptionError,
} from "./bot-token-cipher";

describe("bot-token-cipher（W1 token 加密存取，返修：keyId+版本前缀 + AAD 绑定记录标识，AUDIT-W1-SOL.md B.1）", () => {
  const key = randomBytes(32);
  const AAD = "binding-aaa-1111";

  it("[正常] 加密后解密还原原始明文 bot_token", () => {
    const plain = "ilink-bot-token-example-value-1234567890";
    const blob = encryptBotToken(plain, key, AAD);
    expect(blob).not.toContain(plain);
    expect(decryptBotToken(blob, key, AAD)).toBe(plain);
  });

  it("[正常] 同一明文两次加密结果不同（随机 IV，非确定性密文）", () => {
    const plain = "same-plaintext-token";
    const blobA = encryptBotToken(plain, key, AAD);
    const blobB = encryptBotToken(plain, key, AAD);
    expect(blobA).not.toBe(blobB);
    expect(decryptBotToken(blobA, key, AAD)).toBe(plain);
    expect(decryptBotToken(blobB, key, AAD)).toBe(plain);
  });

  it("[核心] 错误密钥解密 → WechatTokenDecryptionError（GCM 认证标签校验失败，不静默返回垃圾明文）", () => {
    const plain = "some-bot-token";
    const blob = encryptBotToken(plain, key, AAD);
    const wrongKey = randomBytes(32);
    expect(() => decryptBotToken(blob, wrongKey, AAD)).toThrow(WechatTokenDecryptionError);
  });

  it("[核心] 密文被篡改 → WechatTokenDecryptionError（防篡改，非仅加密）", () => {
    const plain = "some-bot-token";
    const blob = encryptBotToken(plain, key, AAD);
    const [prefix, keyId, rawBase64] = blob.split(":");
    const raw = Buffer.from(rawBase64, "base64");
    // 翻转密文区最后一字节（IV(12)+authTag(16) 之后的部分）。
    raw[raw.length - 1] = raw[raw.length - 1] ^ 0xff;
    const tampered = `${prefix}:${keyId}:${raw.toString("base64")}`;
    expect(() => decryptBotToken(tampered, key, AAD)).toThrow(WechatTokenDecryptionError);
  });

  it("[异常] 损坏/过短的 blob → WechatTokenDecryptionError（不抛出未分类异常）", () => {
    expect(() => decryptBotToken("not-a-valid-blob", key, AAD)).toThrow(WechatTokenDecryptionError);
    expect(() => decryptBotToken("", key, AAD)).toThrow(WechatTokenDecryptionError);
  });

  it("[核心] 落库格式带 keyId+版本前缀（wtk1:<keyId>:<base64>），未来密钥轮换零迁移成本（sol B.1 定案）", () => {
    const blob = encryptBotToken("some-token", key, AAD);
    expect(blob.startsWith(`${BOT_TOKEN_CIPHERTEXT_FORMAT_PREFIX}:${CURRENT_BOT_TOKEN_KEY_ID}:`)).toBe(true);
    expect(blob.split(":")).toHaveLength(3);
  });

  it("[异常] 未知 keyId（非当前版本）→ WechatTokenDecryptionError，不静默硬解", () => {
    const blob = encryptBotToken("some-token", key, AAD);
    const [, , rawBase64] = blob.split(":");
    const forgedKeyIdBlob = `${BOT_TOKEN_CIPHERTEXT_FORMAT_PREFIX}:k99-unknown:${rawBase64}`;
    expect(() => decryptBotToken(forgedKeyIdBlob, key, AAD)).toThrow(WechatTokenDecryptionError);
  });

  it("[核心/mutation 靶点·AAD] AAD 绑定记录标识：同密钥、不同 AAD（模拟把 A 记录的密文调换到 B 记录）→ 解密必须失败（GCM 认证标签校验拦截跨记录调换，sol B.1 指出的攻击面：DB 写权限被攻破时把 A 的密文复制粘贴到 B，此前无 AAD 时解密会'成功'但吐出 A 的真实 token）", () => {
    const plain = "member-a-real-bot-token";
    const blobForBindingA = encryptBotToken(plain, key, "binding-A");
    // 攻击场景：密文原样复制到另一条记录（B），应用层解密时永远传"这条记录
    // 自己的 id"作为 AAD（不会、也不可能传"密文原本所属记录的 id"）。
    expect(() => decryptBotToken(blobForBindingA, key, "binding-B")).toThrow(WechatTokenDecryptionError);
    // 用回原本正确的 AAD 仍能正常解密——证明上面的失败是 AAD 不匹配导致，
    // 不是密文本身损坏（隔离变量，排除误报）。
    expect(decryptBotToken(blobForBindingA, key, "binding-A")).toBe(plain);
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

    it("[异常] 含非法 base64 字符 → WechatTokenCipherConfigError（sol B.1 核实：Buffer.from 对垃圾字符宽松、不保证抛错，需显式字符集校验兜底，判定为'配置校验体验'级加固）", () => {
      const garbage = "not!!valid==base64@@@@@@@@@@@@@@@@@@@@@@@@";
      expect(() => decodeWechatTokenEncryptionKey(garbage)).toThrow(WechatTokenCipherConfigError);
    });
  });
});
