// `knowledge/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到
// 的错误码，同 `../task/task-http-error.util.ts`/`../equipment/equipment-http-error.util.ts`
// 一样复用 `../auth/http-error.util.ts` 的 `appHttpError()` 基础构造。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

/** 《接口》§3.7 行1/2"无权查看指定 draft → 403" */
export function forbiddenVisibilityKnowledge(
  message = "这条不是你能看的内容",
): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

export function forbiddenRoleKnowledge(
  message = "这个操作需要更高权限，找部长或管理员处理一下",
): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function notFoundKnowledge(
  message = "没找到这条记录，可能已经被删掉了",
): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/** 《接口》§3.7 行4"重要文档未经 pending_review→approved 直接发布 → BUSINESS_RULE_REJECTED" */
export function businessRuleRejectedKnowledge(message: string): HttpException {
  return appHttpError(HttpStatus.UNPROCESSABLE_ENTITY, "BUSINESS_RULE_REJECTED", message);
}

export function stateTransitionIllegalKnowledge(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}
