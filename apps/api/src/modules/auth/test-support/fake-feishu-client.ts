// 飞书 OAuth mock server 等价物 —《任务卡》T03 STOP点：无真实凭证时用假的
// 飞书 OAuth 实现驱动 `GET /auth/feishu/callback` 全部正常/异常分支测试，
// 不得跳过。忠实还原真实飞书 OAuth 授权码"一次性"特性：同一个 code 第二次
// 换取 access_token 必须失败。
import {
  FeishuHttpClient,
  FeishuUserInfo,
} from "../strategies/feishu-http-client.interface";

export class FakeFeishuHttpClient implements FeishuHttpClient {
  private readonly usedCodes = new Set<string>();

  constructor(private readonly userInfoByCode: Record<string, FeishuUserInfo>) {}

  async exchangeCodeForUserAccessToken(
    code: string,
  ): Promise<{ accessToken: string }> {
    if (this.usedCodes.has(code)) {
      throw new Error("invalid_grant: code 已被使用过（模拟飞书一次性授权码特性）");
    }
    if (!(code in this.userInfoByCode)) {
      throw new Error("invalid_code: 无效或过期的 code");
    }
    this.usedCodes.add(code);
    return { accessToken: `fake-access-token-for-${code}` };
  }

  async fetchUserInfo(accessToken: string): Promise<FeishuUserInfo> {
    const code = accessToken.replace("fake-access-token-for-", "");
    const info = this.userInfoByCode[code];
    if (!info) {
      throw new Error("无效的 access token");
    }
    return info;
  }
}
