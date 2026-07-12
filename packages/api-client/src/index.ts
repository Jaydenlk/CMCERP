// packages/api-client：基于 @mediahub/dto 生成类型的类型化 HTTP 客户端骨架。
//
// 选型说明（T01 STOP 点 3：《架构》未指名具体客户端库，按 KISS 原则自定边界）：
// 采用 openapi-fetch —— 与 packages/dto 的生成管线（openapi-typescript）同一
// 官方生态、同源维护，避免另起一套 `paths` 类型到 fetch 调用的映射逻辑。
import createClient, { type Client, type ClientOptions } from "openapi-fetch";
import type { paths } from "@mediahub/dto";

/** 类型化 API 客户端实例类型，基于 `@mediahub/dto` 导出的 `paths`（业务路径随各业务任务增量生成）。 */
export type ApiClient = Client<paths>;

function requireApiOrigin(baseUrl: string): string {
  const url = new URL(baseUrl);
  const isHttpOrigin = url.protocol === "http:" || url.protocol === "https:";
  if (!isHttpOrigin || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("baseUrl must be an origin without a path, query, or hash");
  }
  return url.origin;
}

/**
 * 创建类型化 API 客户端。
 *
 * @param baseUrl 服务端 origin（如 `https://api.{domain}`；不含 `/api/v1`，
 *   因为生成的 OpenAPI path 已含该前缀；对应域名策略见《架构》§7 `.env` 总表）。
 * @param options 透传给底层客户端的其余选项（自定义 headers/fetch 实现/序列化器等），
 *   不含 `baseUrl`（由第一个参数唯一指定，避免二义）。
 */
export function createApiClient(baseUrl: string, options?: Omit<ClientOptions, "baseUrl">): ApiClient {
  return createClient<paths>({ ...options, baseUrl: requireApiOrigin(baseUrl) });
}

export type { ClientOptions } from "openapi-fetch";
