// `org/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到的
// 四个码（`FORBIDDEN_VISIBILITY`/`NOT_FOUND`/`STATE_TRANSITION_ILLEGAL`/
// `BUSINESS_RULE_REJECTED`），HTTP 状态码逐条对齐该表。
//
// `VALIDATION_FAILED`/`RESOURCE_CONFLICT` 两个通用码复用
// `../auth/http-error.util.ts` 已有实现（不重复定义，避免同一 `code` 字符串
// 出现两份不一致的构造逻辑），与 `privacy.service.ts` 复用同一文件的
// `validationFailed()` 是同一约定（见该文件调用处）。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

/** 《接口》§3.1 `GET /org/members/:id` 行："干事查其他干事 id → 403 且不泄露该干事是否存在" */
export function forbiddenVisibility(message = "这条不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

export function notFound(message: string): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/** 《接口》§3.1 `PATCH /org/members/:id/status` 行："非法迁移...→STATE_TRANSITION_ILLEGAL" */
export function stateTransitionIllegal(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}

/**
 * 《接口》§3.1 `PATCH /org/members/:id/status` 行："存在未结清设备/任务时迁
 * departed→BUSINESS_RULE_REJECTED"，判据要求"返回体列出具体未结清项"，
 * 故本函数额外携带 `details`（`HttpException` 的 `response` 参数支持任意
 * 附加字段，不影响 `{error:{code,message}}` 信封本身）。
 */
export function businessRuleRejected(
  message: string,
  details?: Record<string, unknown>,
): HttpException {
  const err = appHttpError(HttpStatus.UNPROCESSABLE_ENTITY, "BUSINESS_RULE_REJECTED", message);
  if (details) {
    const response = err.getResponse() as Record<string, unknown>;
    Object.assign(response, details);
  }
  return err;
}
