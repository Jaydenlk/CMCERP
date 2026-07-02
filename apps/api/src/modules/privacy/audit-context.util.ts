// 请求内审计写入标记 — 供 `interceptors/audit.interceptor.ts` 与
// `privacy.service.ts` 之间传递"本次请求是否已写入 AuditLog"这一信号。
//
// 设计取舍（交付报告"关键决定"一节有详细记录）：不引入 `AsyncLocalStorage`
// 或 request-scoped provider（`Scope.REQUEST`）等更"框架化"的方案，直接把
// 标记挂在 HTTP 请求对象（Express `Request`）本身——Nest 控制器方法内用
// `@Req()` 拿到的就是同一个对象引用，跨 `await` 边界仍是同一引用，无需
// 额外的上下文传播机制；`interceptors/audit.interceptor.ts` 与业务代码只要
// 拿到同一个 request 对象即可正确读写这个标记，足够满足本任务范围（业务
// 服务层显式调用 `PrivacyService.recordAuditLogAndMark()` 时传入 `req`）。
const AUDIT_WRITTEN_FLAG = Symbol("privacy:audit_written");

interface AuditContextCarrier {
  [AUDIT_WRITTEN_FLAG]?: boolean;
}

/** `AuditInterceptor` 在进入 handler 前调用，重置本次请求的标记为未写入 */
export function initAuditContext(request: unknown): void {
  if (request && typeof request === "object") {
    (request as AuditContextCarrier)[AUDIT_WRITTEN_FLAG] = false;
  }
}

/** 业务代码在确认 AuditLog 写入成功后调用（见 `privacy.service.ts`） */
export function markAuditWritten(request: unknown): void {
  if (request && typeof request === "object") {
    (request as AuditContextCarrier)[AUDIT_WRITTEN_FLAG] = true;
  }
}

/** `AuditInterceptor` 在 handler 返回后读取，决定是否放行响应数据 */
export function wasAuditWritten(request: unknown): boolean {
  if (!request || typeof request !== "object") return false;
  return (request as AuditContextCarrier)[AUDIT_WRITTEN_FLAG] === true;
}
