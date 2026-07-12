// `files/` 模块专用错误构造 — 《接口》§1.4 通用错误码表本模块用到的码，
// 与 `../equipment/equipment-http-error.util.ts` 同一设计思路：通用码复用
// `../auth/http-error.util.ts` 已有实现，不重复定义。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function notFound(message = "没找到这个文件，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

export function forbiddenVisibility(message = "这个文件你没有权限查看"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

/** 未选择文件 / MIME 不在白名单 / 超出大小上限 / 魔数校验不通过，均归此码（《接口》§1.4 无专门 413 码，卡内判据允许 413 或 400 二选一，取用已有码不新造）。 */
export function fileRejected(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}
