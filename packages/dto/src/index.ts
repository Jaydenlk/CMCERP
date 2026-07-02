// packages/dto：前后端共享 DTO/类型的唯一出口。
//
// 类型来源（《架构》§1.1/§2.1、《接口设计》§1.7）：全部请求/响应 DTO 类型
// 由 apps/api 的 OpenAPI 描述经 `scripts/generate-types.mjs`（openapi-typescript
// 管线）生成至 `src/generated/schema.ts`，本文件只做 re-export，不手写业务字段。
// apps/api 尚无业务路由时，生成管线读取占位 schema（openapi/placeholder.json）
// 产出空结构（见 T01 STOP 点：不强求生成完整业务类型），业务 DTO 随各业务任务
// 在 apps/api 落地真实路由后增量生成。
export type { $defs, components, operations, paths, webhooks } from "./generated/schema.js";
