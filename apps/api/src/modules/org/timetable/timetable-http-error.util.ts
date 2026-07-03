// `org/timetable/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块
// 用到的四个码，HTTP 状态码逐条对齐该表；`VALIDATION_FAILED`/
// `NOT_FOUND` 与 `org/org-http-error.util.ts` 同名同构，但本文件独立定义
// （不跨子模块 import 兄弟模块的错误工具），与 `org.service.ts`/
// `timetable.service.ts` 各自自包含的既有约定一致（呼应
// `org.module.ts` 头部注释"本文件内是完整、可独立编译的产物"）。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../../auth/http-error.util";

/** 《接口》§3.1.1 行1"`+PL` 代填非本组成员/角色已卸任" 行 */
export function forbiddenVisibility(message = "这条不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

/** 《接口》§3.1.1 行2"非本人确认 → `FORBIDDEN_ROLE`" */
export function forbiddenRole(message: string): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function notFound(message: string): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

/** 《接口》§3.1.1 行3"已是 `confirmed` 终态后再标记有误 → `STATE_TRANSITION_ILLEGAL`" */
export function stateTransitionIllegal(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}
