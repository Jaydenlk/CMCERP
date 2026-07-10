// 统一错误响应构造 — 《接口》§1.3"错误响应"包络 `{ error: { code, message } }`。
//
// 说明：仓库目前尚未落地全局异常过滤器（响应包络本身在《接口》§1.3 标注
// "【默认设计，待用户复核】"，且截至本任务仍未有任何模块落地该横切转换，
// 见任务交付报告"关键决定"一节）。本文件在 auth 模块自身范围内，直接以
// `HttpException` 的自定义 `response` 参数产出符合 §1.3 形状的 body，
// 不依赖任何尚未存在的全局机制，模块自包含、可独立验证。
import { HttpException, HttpStatus } from "@nestjs/common";

export interface AppErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export function appHttpError(
  status: HttpStatus,
  code: string,
  message: string,
): HttpException {
  const body: AppErrorBody = { error: { code, message } };
  return new HttpException(body, status);
}

/** 《接口》§2.1 `POST /auth/login`：账号不存在与密码错误必须返回完全相同的文案（防枚举） */
export function unifiedLoginError(): HttpException {
  return appHttpError(
    HttpStatus.BAD_REQUEST,
    "VALIDATION_FAILED",
    "账号或密码不对",
  );
}

export function loginRateLimited(): HttpException {
  return appHttpError(
    HttpStatus.TOO_MANY_REQUESTS,
    "RATE_LIMITED",
    "试太多次了，10 分钟后再试",
  );
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

export function resourceConflict(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", message);
}

export function unauthenticated(
  message = "登录状态过期了，重新登录一下",
): HttpException {
  return appHttpError(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", message);
}

/**
 * 资源/端点不存在（HTTP 404）。dev-login 端点在非 jwt-passthrough 模式下用此
 * 对外表现为"端点不存在"，与 docs/11 §4.3"mock/oauth 模式下 404"一致——不泄露
 * "有这么个端点只是被关了"的信息。
 */
export function notFound(message = "找不到你要的东西"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}
