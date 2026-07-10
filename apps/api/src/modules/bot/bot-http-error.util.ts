// `bot/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到的
// 错误码，HTTP 状态码逐条对齐该表。与 `../task/task-http-error.util.ts` 同样
// 的设计思路：`VALIDATION_FAILED`/`RESOURCE_CONFLICT`/`UNAUTHENTICATED` 等
// 通用码复用 `../auth/http-error.util.ts` 已有实现，不重复定义同一 `code`
// 字符串的两份不一致构造逻辑。
//
// 本文件新增服务于红-3 修复（BOT-RISKGATE 卡）的 rollback 管理端点：
// - `notFound()`：`botActionLogId` 不存在。
// - `rollbackNotAvailable()`：该 action 未声明 `rollbackAvailable=true`
//   （对应 low 风险 action 或未标记可回滚场景，语义清晰区分于"已回滚过"）。
// - `alreadyRolledBack()`：重复回滚请求（`status` 已是 `rolled_back`）。
// - `notYetExecuted()`：`status` 还不是 `executed`（如仍
//   `pending_confirmation`/已 `rejected`），rollback 语义上仅适用于"已执行
//   过的高风险动作"，其余状态一律拒绝并给出明确原因而非笼统 4xx。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function notFound(message = "没找到这条 Bot 操作记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

export function rollbackNotAvailable(
  message = "这个操作不支持回滚",
): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "ROLLBACK_NOT_AVAILABLE", message);
}

export function alreadyRolledBack(
  message = "这个操作已经回滚过了，不能重复回滚",
): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "ROLLBACK_ALREADY_DONE", message);
}

export function notYetExecuted(
  message = "这个操作还没有被执行，不需要回滚",
): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "ROLLBACK_NOT_YET_EXECUTED", message);
}

export function actionDefinitionMissing(
  message = "找不到这个操作对应的处理逻辑，联系开发者处理一下",
): HttpException {
  return appHttpError(HttpStatus.UNPROCESSABLE_ENTITY, "ACTION_DEFINITION_MISSING", message);
}
