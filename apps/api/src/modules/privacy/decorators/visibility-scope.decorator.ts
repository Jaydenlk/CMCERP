// `@VisibilityScope` 装饰器 — 《数据模型》§16 总原则："任何新增 API 端点
// 必须显式声明本表的可见性范围枚举，未声明的端点在 PJR 阶段判定为不合格"。
//
// 《任务卡》T04 禁止触碰清单第2条要求本任务产出"声明校验器"，不是留待人工
// 记忆检查——本装饰器只负责"贴标签"（写入 Nest metadata），真正强制执行
// 分两层：
//   1. 启动期：`../visibility-scope.scanner.ts`（`VisibilityScopeScannerService`）
//      在应用启动时扫描全部 Controller 的全部 HTTP 路由方法，未贴本装饰器
//      的方法直接抛错阻止应用启动（不区分环境，测试期与生产期同一套逻辑）。
//   2. 请求期：`../guards/visibility.guard.ts`（`VisibilityGuard`）读取本
//      装饰器写入的角色范围表达式，逐请求校验调用者角色代码是否满足。
//
// STOP 点已知豁免（《任务卡》T04 STOP 点，逐字）：若某端点确实无法定义
// "可见性范围"概念（如 `auth/` 模块的飞书 OAuth 回调等公开端点），允许显式
// 标注 `@VisibilityScope('PUBLIC')` 跳过扫描器报错，注意"跳过"指跳过报错，
// 装饰器本身仍必须显式声明，不是省略装饰器。
import { applyDecorators, SetMetadata } from "@nestjs/common";

export const VISIBILITY_SCOPE_KEY = "privacy:visibility_scope";
export const AUDIT_REQUIRED_KEY = "privacy:audit_required";

/** 固定角色代码，《接口》§1.5 */
export type BaseRoleCode = "IC" | "DH" | "ST";
/** 叠加角色代码，《接口》§1.5 */
export type AdditionalRoleCode = "+PL" | "+EM" | "+SA";
/** "X及更高固定角色"写法，《接口》§1.5"权限列写法约定"：`DH+` 表示 DH 及 IC */
export type RoleOrHigherToken = `${BaseRoleCode}+`;

/**
 * 单个可见性范围表达式支持的字面量集合。多个 token 用 `|` 分隔表示 OR
 * 关系（如 `"DH+|+SA"` 表示部长以上或系统管理员均可访问，《接口》§3.12
 * `GET /audit-logs` 行）；本类型仅用于文档提示，装饰器入参放宽为
 * `string`（见下方 `VisibilityScopeExpression`），避免联合类型排列组合
 * 在 TS 侧过度膨胀。
 */
export type VisibilityScopeToken =
  | BaseRoleCode
  | AdditionalRoleCode
  | RoleOrHigherToken
  | "SELF"
  | "PUBLIC";

/** `VisibilityScopeToken` 用 `|` 拼接的表达式，如 `"DH+|+SA"`、`"SELF"`、`"PUBLIC"` */
export type VisibilityScopeExpression = string;

export interface VisibilityScopeOptions {
  /**
   * 该端点是否属于"纠纷排查/越权访问"场景（对齐《数据模型》§16
   * `ConversationMessage`/`ConversationSession` 行、《任务卡》T04 禁止触碰
   * 清单第3条）。为 `true` 时，`AuditInterceptor` 强制要求同一次请求处理
   * 过程中已经调用过 `privacy.service.ts recordAuditLogAndMark()`（或等价的
   * `markAuditWritten(request)`），否则拦截响应、拒绝返回数据，而非放行
   * 业务代码"自觉"补审计。
   */
  auditRequired?: boolean;
}

/**
 * 供其余模块 controller 方法标注可见性范围。
 *
 * @param scope 角色范围表达式，见 `VisibilityScopeExpression`；写法与
 *   《接口》各章节表格"权限"列完全一致（如 `"DH+"`、`"+SA"`、`"DH+|+SA"`、
 *   `"SELF"`、`"PUBLIC"`），可直接照抄接口设计文档对应行，不需要另行翻译。
 * @param options 见 `VisibilityScopeOptions`。
 */
export function VisibilityScope(
  scope: VisibilityScopeExpression,
  options: VisibilityScopeOptions = {},
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(VISIBILITY_SCOPE_KEY, scope),
    SetMetadata(AUDIT_REQUIRED_KEY, options.auditRequired ?? false),
  );
}
