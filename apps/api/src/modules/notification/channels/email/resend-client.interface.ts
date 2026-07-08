// `ResendMailClient` — Resend SDK 调用面的薄封装接口（《任务卡》T35"关键是
// 可注入 mock"要求的落点）。`EmailChannel`（见 `./email.channel.ts`）只依赖
// 这个接口，不直接依赖 `resend` npm 包的具体类型；真实实现
// `ResendSdkMailClient` 才在内部 `require`/`import` 官方 SDK。
//
// 这样设计的原因（《任务卡》"Resend mock 强制要求"）：
// 1. `apps/api/package.json` 当前未安装 `resend` 包（侦察阶段已确认），本任务
//    不新增运行期依赖（worktree 纪律尽量不动 package.json）；真实 SDK 接入
//    留到 `RESEND_API_KEY` 到位、`resend` 包被引入的那一刻，只需替换
//    `ResendSdkMailClient` 内部实现，`EmailChannel` 本体与测试都不必改动
//    （"即插即用位"）。
// 2. 测试路径完全不建立真实网络连接：`email-channel.spec.ts` 直接注入实现
//    本接口的假对象模拟成功/失败两种响应。
export interface ResendSendParams {
  from: string;
  to: string;
  subject: string;
  html: string;
}

export interface ResendSendResult {
  /** Resend 成功响应返回的邮件 id（对应 `NotificationChannelSendResult.messageId`）。 */
  id: string;
}

export interface ResendMailClient {
  send(params: ResendSendParams): Promise<ResendSendResult>;
}
