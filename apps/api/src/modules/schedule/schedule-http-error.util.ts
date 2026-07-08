// `schedule/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到
// 的错误码，HTTP 状态码逐条对齐该表。与 `../equipment/equipment-http-error.util.ts`
// 同样的设计思路：通用码复用 `../auth/http-error.util.ts` 已有实现。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

export function forbiddenVisibility(message = "这条不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

/** 《接口》§3.9 行1 候选人全员冲突无法排出场景原文案。 */
export function businessRuleRejected(
  message = "这段时间大家都排不开，试试放宽范围？",
): HttpException {
  return appHttpError(HttpStatus.UNPROCESSABLE_ENTITY, "BUSINESS_RULE_REJECTED", message);
}
