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
 * G12（docs/14 §4 缺口台账）：`GET /dashboard/project/:id` 对非 UUID 的
 * `:id` 直接进 SQL 会触发 Postgres `22P02`→非预期 500。选择 400 而非 404——
 * 与本控制器 `ValidationPipe` 对 query DTO 校验失败时的既有约定一致（同一
 * 端点、同一"输入格式不对"语义，见 `dashboard.controller.ts` 头部
 * `exceptionFactory`），404 留给"格式合法但记录不存在"场景（不与其区分开
 * 会让前端无法区分"我传错格式"与"这条记录真不存在"两类问题）。设计决定见
 * 交付报告。
 */
export function validationFailed(message = "提交的内容有问题，检查一下再试"): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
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
