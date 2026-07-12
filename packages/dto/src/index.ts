// packages/dto：前后端共享 DTO/类型的唯一出口。
//
// 类型来源（《架构》§1.1/§2.1、《接口设计》§1.7）：全部请求/响应 DTO 类型
// 由 apps/api 的 OpenAPI 描述经 `scripts/generate-types.mjs`（openapi-typescript
// 管线）生成至 `src/generated/schema.ts`，本文件只做 re-export，不手写业务字段。
// K-2 起生成产物纳入版本控制，并由重复生成零 diff 门禁确保与
// apps/api/openapi.json 同步；业务 DTO 随各业务任务增量生成。
export type { $defs, components, operations, paths, webhooks } from "./generated/schema.js";
