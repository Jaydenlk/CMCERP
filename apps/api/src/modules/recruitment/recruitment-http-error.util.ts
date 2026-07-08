// `recruitment/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块
// 用到的错误码，HTTP 状态码逐条对齐《接口》§3.11 表格"错误语义"列。与
// `../equipment/equipment-http-error.util.ts` 同样的设计思路：通用码复用
// `../auth/http-error.util.ts` 已有实现。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/** 《接口》§3.11 行3：合并目标成员不存在。 */
export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

/** 《接口》§3.11 行3：已合并记录重复合并 → 409。 */
export function resourceConflict(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", message);
}

/** 《接口》§3.11 行6：`InviteCode.status` 终态再作废 → `STATE_TRANSITION_ILLEGAL`。 */
export function stateTransitionIllegal(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}

export function forbiddenRole(message = "这个操作需要更高权限，找部长或管理员处理一下"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}
