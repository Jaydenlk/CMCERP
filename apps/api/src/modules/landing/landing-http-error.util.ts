// `landing/` 模块专用错误构造 — 同 `../announcement/announcement-http-error.util.ts`
// 设计思路：通用码复用 `../auth/http-error.util.ts` 已有实现。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function forbiddenRole(
  message = "这个操作需要更高权限，找主席或指导老师处理一下",
): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

export function heroAssetNotFound(
  message = "引用的图片资产不存在，检查一下上传是否成功",
): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "HERO_ASSET_NOT_FOUND", message);
}
