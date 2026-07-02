// 飞书 OAuth HTTP 交互的抽象端口 — 与 `modules/llm/llm.provider.interface.ts`
// （T07，GLM Provider 抽象）同一思路：真实网络调用与业务逻辑解耦，
// 令 `feishu-oauth.strategy.ts` 不关心"这次是真连飞书还是测试用假实现"。
//
// STOP点落地方式（《任务卡》T03 行316）：本仓库当前无真实飞书应用凭证，
// `auth.spec.ts` 通过实现本接口的 fake client（mock OAuth server 等价物）
// 驱动 `GET /auth/feishu/callback` 的全部正常/异常分支，不因缺凭证而跳过
// 该端点测试；真实凭证联调见 EXT2，届时只需替换 `FeishuHttpService`
// 实现，不改动其余分支逻辑。
export interface FeishuUserInfo {
  feishuUserId: string;
  name?: string;
}

export interface FeishuHttpClient {
  /**
   * 用授权码换取 user_access_token。真实飞书 OAuth 授权码具有一次性特性：
   * 同一个 `code` 第二次调用必须拒绝（由具体实现负责），对应《接口》
   * §2.1 `GET /auth/feishu/callback` 异常测试要点"code 重复使用第二次拒绝"。
   */
  exchangeCodeForUserAccessToken(code: string): Promise<{ accessToken: string }>;

  fetchUserInfo(accessToken: string): Promise<FeishuUserInfo>;
}
