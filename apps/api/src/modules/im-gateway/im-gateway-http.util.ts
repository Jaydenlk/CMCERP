/**
 * `im-gateway/` 渠道无关的 HTTP 层小工具，供 `dingtalk/`、`wecom/` 两个子模块的
 * webhook controller 共用（`feishu/` 走长连接、无 HTTP controller，故其
 * `feishu.adapter.ts` 内自有的同名 `isRecord` 保持不变，不在本次改动范围内
 * 合并，避免触碰已审计通过的 T08 模块）。
 */

/** 判断值是否为非 null 的对象（用于校验入站请求体/查询参数的最基本形状）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 只声明 Controller 实际用到的字段（`status`），不依赖 `express` 的 `Response`
 * 类型——`express` 并非 `apps/api` 显式声明的依赖（仅通过
 * `@nestjs/platform-express` 间接引入），在 pnpm 严格模式下直接
 * `import type { Response } from "express"` 属幽灵依赖，编译期可能因未提升
 * 而解析失败（同 `auth/auth.controller.ts` 头部注释已述惯例）。
 */
export interface StatusSettableResponse {
  status(code: number): unknown;
}

/**
 * 钉钉/企微 `gettoken`/`gettoken` 类端点共用的响应形状（`fetch(url)` →
 * `{ access_token?: string; errcode?: number }`）。两渠道换取消息发送用
 * access_token 的接口字段名恰好一致，故抽为共用 helper；请求 URL（含各自
 * appkey/corpid + secret 拼接方式）由调用方传入，本函数不关心具体渠道。
 */
export async function fetchOpenApiAccessToken(
  url: string,
  channelLogPrefix: string,
  logger: { error(message: string): void },
): Promise<string | undefined> {
  try {
    const response = await fetch(url);
    const data = (await response.json()) as { access_token?: string; errcode?: number };
    if (data.errcode !== undefined && data.errcode !== 0) {
      return undefined;
    }
    return data.access_token;
  } catch (error) {
    logger.error(
      `${channelLogPrefix} 获取 access_token 失败: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
