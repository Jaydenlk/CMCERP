// `project/` 模块专用错误构造 — 《接口》§1.4 通用错误码分类表中本模块用到的
// 错误码，HTTP 状态码逐条对齐该表。与 `../task/task-http-error.util.ts` 同样
// 的设计思路：`VALIDATION_FAILED`/`UNAUTHENTICATED` 两个通用码复用
// `../auth/http-error.util.ts` 已有实现（不重复定义同一 `code` 字符串的两份
// 不一致构造逻辑），本模块自身特有的错误语义在本文件本地定义。
import { HttpException, HttpStatus } from "@nestjs/common";
import { appHttpError } from "../auth/http-error.util";

/** 《接口》§3.4 各行"越权访问他人/非本组数据"场景（§16 可见性规则） */
export function forbiddenVisibility(message = "这个项目不是你能看的内容"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_VISIBILITY", message);
}

/** 《接口》§3.4 各行"角色权限不足"场景（§1.5 角色矩阵） */
export function forbiddenRole(message = "这个操作需要更高权限，找部长或管理员处理一下"): HttpException {
  return appHttpError(HttpStatus.FORBIDDEN, "FORBIDDEN_ROLE", message);
}

export function notFound(message = "没找到这条记录，可能已经被删掉了"): HttpException {
  return appHttpError(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
}

/** 《接口》§3.4 行5"重复加入 → RESOURCE_CONFLICT" */
export function resourceConflictProject(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", message);
}

/** `Project.status` 非法迁移场景，转译自 `./project-state-machine.ts` 抛出的异常 */
export function stateTransitionIllegal(message: string): HttpException {
  return appHttpError(HttpStatus.CONFLICT, "STATE_TRANSITION_ILLEGAL", message);
}

/**
 * 《接口》§3.4 行7"项目下存在非终态任务 → BUSINESS_RULE_REJECTED"——通过校验
 * 但业务规则不允许的场景，与《数据模型》§6.1.1 判据一一对应。
 */
export function businessRuleRejected(message: string): HttpException {
  return appHttpError(HttpStatus.UNPROCESSABLE_ENTITY, "BUSINESS_RULE_REJECTED", message);
}

/**
 * G57：`coverAssetId` 引用不存在的 `uploaded_files.id`——转译自
 * `FilesService.assertFileExists()` 抛出的 files 模块内部 `NOT_FOUND`，同
 * `../landing/landing-http-error.util.ts` `heroAssetNotFound()` 一致处理
 * 手法（不把 files 模块内部错误码泄露给调用方，转成本模块专属码）。
 */
export function coverAssetNotFound(
  message = "引用的封面图片不存在，检查一下上传是否成功",
): HttpException {
  return appHttpError(HttpStatus.BAD_REQUEST, "COVER_ASSET_NOT_FOUND", message);
}
