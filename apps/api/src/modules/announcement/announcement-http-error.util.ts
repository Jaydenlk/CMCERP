// `announcement/` 模块专用错误构造 — 卡文《接口契约》逐字错误码，HTTP 状态码
// 对齐《接口》§1.4 通用错误码分类表惯例（同 `../equipment/equipment-http-error.util.ts`
// 设计思路：通用码复用 `../auth/http-error.util.ts` 已有实现）。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

export function notFound(message = "没找到这条公告，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

export function forbiddenRole(
  message = "这个操作需要更高权限，找主席或指导老师处理一下",
): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function validationFailed(message: string): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", message);
}

/** 卡文《接口契约》逐字：`PATCH /:id` 版本冲突。 */
export function announcementVersionConflict(
  message = "这条公告已经被别人改过了，刷新后再试",
): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "ANNOUNCEMENT_VERSION_CONFLICT", message);
}

/** 卡文《接口契约》逐字：对已归档公告继续操作（PATCH/publish）。 */
export function announcementArchived(
  message = "这条公告已经归档了，不能再改动",
): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "ANNOUNCEMENT_ARCHIVED", message);
}

/** 卡文《接口契约》逐字：首发（sequence=1）传 SILENT。 */
export function initialPublicationMustBroadcast(
  message = "第一次发布必须是广播模式",
): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "INITIAL_PUBLICATION_MUST_BROADCAST", message);
}

/** 卡文《接口契约》逐字：自上次发布以来 currentRevisionNumber 未变化即重复发布。 */
export function noUnpublishedChanges(
  message = "自上次发布以来没有新的修改，不需要再次发布",
): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "NO_UNPUBLISHED_CHANGES", message);
}

/**
 * D16 统计端点逐字：`publication` 不存在，或存在但不属于路径参数 `:id` 指向
 * 的 announcement（docs/17d §7/§8.2 铁律——嵌套资源归属校验防 IDOR 对象错配，
 * 两种情况统一 404，不区分"不存在"与"不属于"两种响应，避免探测哪个
 * publicationId 存在于别的 announcement 下）。
 */
export function publicationNotFound(
  message = "没找到这条发布记录，可能已经被删掉了或不属于这条公告",
): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "PUBLICATION_NOT_FOUND", message);
}
