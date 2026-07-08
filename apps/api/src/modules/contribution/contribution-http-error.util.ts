// `contribution/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表本模块用到
// 的错误码，与 `../task/task-http-error.util.ts`/`../handoff/handoff-http-error.util.ts`
// 同一设计思路：复用 `../auth/http-error.util.ts` 已有的通用码构造逻辑。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

/** 《接口》§3.6"干事查他人 → 403" */
export function forbiddenVisibility(message = "这条不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

/** 权限不足场景（`+SA`/`DH+` 等角色门槛未达标） */
export function forbiddenRole(message = "这个操作需要更高权限，找部长或管理员处理一下"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/** 《接口》§3.6 `POST /members/:id/badges` 行"重复授予同一徽章 → RESOURCE_CONFLICT" */
export function resourceConflict(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", message);
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}
