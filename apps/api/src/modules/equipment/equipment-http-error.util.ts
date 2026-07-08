// `equipment/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到
// 的错误码，HTTP 状态码逐条对齐该表。与 `../task/task-http-error.util.ts`
// 同样的设计思路：通用码复用 `../auth/http-error.util.ts` 已有实现。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

export function forbiddenVisibility(message = "这条不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

/** 《接口》§3.5 行4 编号重复场景 / 高价值设备缺照片/签字场景。 */
export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

/** 《接口》§3.5 行5 `Equipment.status` 非法迁移场景，转译自 `../equipment-status.util.ts`。 */
export function stateTransitionIllegal(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}

/**
 * 《接口》§3.5 行6 时段冲突场景（PRD §7 示例文案），转译自
 * `../conflict-detector.ts` 检出结果；同时用于 pickup 端点"未经审批直接
 * 领用"场景（《接口》§3.5 行9 原文标注 409）。
 */
export function resourceConflictEquipment(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", message);
}

/** 《接口》§3.5 行7 低价值设备（无需审批）调用 approve 端点场景。 */
export function businessRuleRejected(message: string): HttpException {
  return appHttpError(HttpStatus.UNPROCESSABLE_ENTITY, "BUSINESS_RULE_REJECTED", message);
}

export function forbiddenRole(message = "这个操作需要更高权限，找部长或管理员处理一下"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}
