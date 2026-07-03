// `task/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到的
// 错误码，HTTP 状态码逐条对齐该表。与 `../org/org-http-error.util.ts` 同样的
// 设计思路：`VALIDATION_FAILED`/`RESOURCE_CONFLICT`/`UNAUTHENTICATED` 三个通用
// 码复用 `../auth/http-error.util.ts` 已有实现（不重复定义同一 `code` 字符串
// 的两份不一致构造逻辑）。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

/** 《接口》§3.2 各行"越权访问他人数据"场景（§16 可见性规则） */
export function forbiddenVisibility(message = "这条不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

/** 《接口》§3.2 各行"角色权限不足"场景（§1.5 角色矩阵） */
export function forbiddenRole(message = "这个操作需要更高权限，找部长或管理员处理一下"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/** 《接口》§3.2 状态机非法迁移场景，均转译自 `../task-state-machine.ts` 抛出的异常 */
export function stateTransitionIllegal(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}

export function resourceConflictTask(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", message);
}

/**
 * 《接口》§3.2 通过校验但业务规则不允许的场景（如干事自建任务未走审批却
 * 尝试直接派发、创意视频未双审齐全却尝试标记完成）。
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
