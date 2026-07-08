// `ResendSdkMailClient` — `ResendMailClient` 的真实实现，内部调用官方
// `resend` npm 包。《任务卡》T35 侦察阶段确认 `apps/api/package.json` 当前
// 未安装 `resend`（不在依赖清单中），本任务不新增运行期依赖；本文件用动态
// `require` 延迟到真正发信时才解析该包，若包不存在则在发信时抛出明确错误
// （而非在模块加载期让整个 `NotificationModule` 编译/装配失败），避免拖垮
// 未装该包环境下的其余测试与启动路径。
//
// 即插即用：待 `RESEND_API_KEY` 真实到位、`resend` 包被安装后，本类无需
// 改动即可工作；`email-channel.spec.ts` 全程不经过本文件（直接注入假
// `ResendMailClient`），不建立任何真实网络连接。
import { ResendMailClient, ResendSendParams, ResendSendResult } from "./resend-client.interface";

interface ResendSdkModule {
  Resend: new (apiKey: string) => {
    emails: {
      send(params: {
        from: string;
        to: string;
        subject: string;
        html: string;
      }): Promise<{ data: { id: string } | null; error: { message: string } | null }>;
    };
  };
}

export class ResendSdkClientInitError extends Error {
  constructor(reason: string) {
    super(`Resend SDK 客户端初始化失败：${reason}`);
    this.name = "ResendSdkClientInitError";
  }
}

export class ResendSdkClient implements ResendMailClient {
  private sdkClient: InstanceType<ResendSdkModule["Resend"]> | undefined;

  constructor(private readonly apiKey: string) {}

  async send(params: ResendSendParams): Promise<ResendSendResult> {
    const client = this.getSdkClient();
    const result = await client.emails.send({
      from: params.from,
      to: params.to,
      subject: params.subject,
      html: params.html,
    });
    if (result.error || !result.data) {
      throw new Error(result.error?.message ?? "Resend 返回空结果且无错误信息");
    }
    return { id: result.data.id };
  }

  private getSdkClient(): InstanceType<ResendSdkModule["Resend"]> {
    if (this.sdkClient) return this.sdkClient;
    let sdk: ResendSdkModule;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      sdk = require("resend") as ResendSdkModule;
    } catch {
      throw new ResendSdkClientInitError(
        "未找到 'resend' npm 包，请先安装（真实发信前置条件，测试路径不依赖本类）",
      );
    }
    this.sdkClient = new sdk.Resend(this.apiKey);
    return this.sdkClient;
  }
}
