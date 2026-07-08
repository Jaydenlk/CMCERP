// `dashboard/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表本模块用到的
// 错误码，与 `../contribution/contribution-http-error.util.ts` 同一设计思路：
// 复用 `../auth/http-error.util.ts` 已有的通用码构造逻辑。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

/** 《接口》§3.8 `GET /dashboard/project/:id` 行"非本组组长查询 → 403" */
export function forbiddenVisibility(
  message = "这个项目不是你所在的组，看不了",
): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/**
 * 《接口》§3.8 `GET /dashboard/export` 行"导出范围过大触发排队 →
 * RATE_LIMITED，走异步生成+下载链接通知，而非同步阻塞"。
 */
export function exportQueued(
  message = "导出范围有点大，已经排队处理，弄好了会通知你下载",
): HttpException {
  return appHttpError(HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", message);
}
