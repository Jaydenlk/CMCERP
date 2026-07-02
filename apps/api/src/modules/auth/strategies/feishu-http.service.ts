// 唯一允许直连飞书开放平台 OAuth API 的文件（比照 T07
// `modules/llm/providers/glm.provider.ts`"唯一允许直连 GLM5.1 API 的文件"
// 同款红线写法）。
//
// EXT2 待办（《任务卡》T03 行316 STOP点）：当前仓库无真实飞书应用凭证，
// 以下端点路径为按飞书开放平台公开文档核对的最佳努力实现，尚未用真实
// 凭证联调验证过实际请求/响应字段；真实凭证到位后需重新核对
// `open_id`/`user_id` 等字段命名是否与实测响应一致，如有出入以实测为准
// 修正本文件，不影响 `auth.service.ts` 与其余分支逻辑。
import { Injectable } from "@nestjs/common";
import { requiredEnv } from "../env.util";
import { FeishuHttpClient, FeishuUserInfo } from "./feishu-http-client.interface";

const OAUTH_TOKEN_URL = "https://open.feishu.cn/open-apis/authen/v2/oauth/token";
const USER_INFO_URL = "https://open.feishu.cn/open-apis/authen/v1/user_info";

interface FeishuTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface FeishuUserInfoResponse {
  data?: {
    open_id?: string;
    name?: string;
  };
  code?: number;
  msg?: string;
}

@Injectable()
export class FeishuHttpService implements FeishuHttpClient {
  async exchangeCodeForUserAccessToken(
    code: string,
  ): Promise<{ accessToken: string }> {
    const appId = requiredEnv("FEISHU_APP_ID");
    const appSecret = requiredEnv("FEISHU_APP_SECRET");

    const response = await fetch(OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        client_id: appId,
        client_secret: appSecret,
      }),
    });

    const data = (await response.json()) as FeishuTokenResponse;
    if (!response.ok || !data.access_token) {
      throw new Error(
        `飞书 OAuth 换取 access_token 失败：${data.error ?? response.status}${
          data.error_description ? ` - ${data.error_description}` : ""
        }`,
      );
    }
    return { accessToken: data.access_token };
  }

  async fetchUserInfo(accessToken: string): Promise<FeishuUserInfo> {
    const response = await fetch(USER_INFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = (await response.json()) as FeishuUserInfoResponse;
    const feishuUserId = data.data?.open_id;
    if (!response.ok || !feishuUserId) {
      throw new Error(`飞书获取用户信息失败：${data.msg ?? response.status}`);
    }
    return { feishuUserId, name: data.data?.name };
  }
}
