// 飞书 OAuth 流程封装 — 不基于 `@nestjs/passport` 的 PassportStrategy 基类
// （官方无 `passport-feishu` 策略包，飞书 OAuth2 授权码模式本身也不需要
// passport 中间件的会话/序列化机制），而是一个纯粹的 service-like
// "strategy"：授权链接构造 + 换取用户信息两步，供 `auth.service.ts` 调用。
// 命名沿用《任务卡》交付物清单登记的文件名
// `strategies/feishu-oauth.strategy.ts`。
import { Inject, Injectable } from "@nestjs/common";
import { FEISHU_HTTP_CLIENT } from "../auth.constants";
import type { FeishuHttpClient, FeishuUserInfo } from "./feishu-http-client.interface";

@Injectable()
export class FeishuOAuthStrategy {
  constructor(
    @Inject(FEISHU_HTTP_CLIENT) private readonly httpClient: FeishuHttpClient,
  ) {}

  /**
   * 判据（《接口》§2.1 `GET /auth/feishu/authorize-url` 正常测试要点）：
   * 返回的 url 含正确 `app_id`/`redirect_uri`/`state` 参数。
   */
  buildAuthorizeUrl(redirectUri: string, state: string): string {
    const appId = process.env.FEISHU_APP_ID ?? "";
    const url = new URL("https://open.feishu.cn/open-apis/authen/v1/authorize");
    url.searchParams.set("app_id", appId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("state", state);
    return url.toString();
  }

  async exchangeAndFetchUser(code: string): Promise<FeishuUserInfo> {
    const { accessToken } =
      await this.httpClient.exchangeCodeForUserAccessToken(code);
    return this.httpClient.fetchUserInfo(accessToken);
  }
}
