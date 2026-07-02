// `AuditInterceptor` — 《任务卡》T04 禁止触碰清单第3条落地："`ConversationMessage`/
// `ConversationSession` 越权查询（纠纷排查场景）必须同时写入 `AuditLog`，
// 缺失则拒绝返回数据（Interceptor 强制，非业务代码自觉）"。
//
// 工作方式：只对 `@VisibilityScope(scope, { auditRequired: true })` 标注的
// 端点生效（其余端点原样透传，不产生任何开销）。进入 handler 前把
// `audit-context.util.ts` 的标记重置为"未写入"；handler 执行完毕、即将把
// 数据发回客户端前检查该标记——若业务代码在处理过程中没有调用
// `PrivacyService.recordAuditLogAndMark()`（或等价的 `markAuditWritten`），
// 用 `switchMap` 把原本要发出的数据替换成一个 403 错误，数据永远不会真正
// 到达响应体，而不是"先发送数据再补一条警告日志"这种事后弥补的弱保证。
//
// 已知范围限制（交付报告"关键决定"一节有完整记录）：`ConversationMessage`/
// `ConversationSession` 实体本身尚未落地（依赖 T02/T03 之外的后续任务），
// 本任务只能先提供这套"贴标签 + 强制校验"的通用框架，配合
// `privacy-guard.spec.ts` 用一个内部测试替身 Controller 验证行为正确；真正
// 挂到对话记录查询端点上，由落地 `ConversationMessage` 的后续任务在其
// controller 方法上加 `@VisibilityScope('DH+|+SA', { auditRequired: true })`
// 并在 service 内调用 `recordAuditLogAndMark()` 完成接入，不需要改动本文件。
import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable, of, throwError } from "rxjs";
import { switchMap } from "rxjs/operators";
import { AUDIT_REQUIRED_KEY } from "../decorators/visibility-scope.decorator";
import { wasAuditWritten, initAuditContext } from "../audit-context.util";

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const auditRequired = this.reflector.getAllAndOverride<boolean>(
      AUDIT_REQUIRED_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!auditRequired) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest();
    initAuditContext(request);

    return next.handle().pipe(
      switchMap((data) => {
        if (!wasAuditWritten(request)) {
          return throwError(
            () =>
              new ForbiddenException({
                error: {
                  code: "FORBIDDEN_VISIBILITY",
                  message: "这条不是你能看的内容",
                },
              }),
          );
        }
        return of(data);
      }),
    );
  }
}
