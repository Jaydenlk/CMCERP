// Mock 版 `notification/` 业务逻辑 —— 契约对齐 `apps/api/src/modules/notification/
// {notification.controller,rules-engine/rules-engine.service}.ts`（《接口》§3.10、
// 《数据模型》§11）。仅供 Next route handler（`src/app/api/notification/**/route.ts`）
// 调用，不得被页面组件直接引用（同 `mock-contribution-service.ts` 既有约定）。
//
// 权限口子复用（硬约束，同 T22 weight-config 先例）：`+SA` 门槛判定完全在本
// service 层做（`assertSystemAdmin`），页面收到 403 才渲染拦截态，不在前端
// 本地根据 `session.isSystemAdmin` 提前拦截。
import { randomUUID } from "node:crypto";
import {
  MOCK_NOTIFICATION_RULES,
  MOCK_SMS_PROVIDER_ENV,
  NOTIFICATION_AGGREGATION_MODES,
  NOTIFICATION_CHANNEL_NAMES,
  NOTIFICATION_RECIPIENT_ROLES,
  NOTIFICATION_TRIGGER_EVENTS,
  type MockNotificationRule,
  type NotificationAggregationMode,
  type NotificationChannelName,
  type NotificationRecipientRole,
  type NotificationTriggerEvent,
} from "./mock-notification-data";
import { isSystemAdmin, type RoleCode } from "./mock-role";

export class MockNotificationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): { error: { code: string; message: string } } {
    return { error: { code: this.code, message: this.message } };
  }
}

export interface NotificationCaller {
  memberId: string;
  roleCodes: RoleCode[];
}

function assertSystemAdmin(caller: NotificationCaller): void {
  if (!isSystemAdmin(caller.roleCodes)) {
    // 任务卡 T38 沿用 T22 的固定文案（对齐"边界:非 +SA 角色访问→403 拦截"）。
    throw new MockNotificationError(403, "FORBIDDEN_ROLE", "需要系统管理员权限");
  }
}

// ---------------------------------------------------------------------
// GET /notification/rules（《接口》§3.10 行1，权限 +SA）
// ---------------------------------------------------------------------

export interface ListRulesResult {
  data: MockNotificationRule[];
  /** mock 层展示层字段，见 `mock-notification-data.ts` 头部"SMS_PROVIDER 环境态"注释。 */
  smsProviderEnv: "none" | "twilio" | "telnyx";
}

export function listRules(caller: NotificationCaller): ListRulesResult {
  assertSystemAdmin(caller);
  const sorted = MOCK_NOTIFICATION_RULES.slice().sort((a, b) =>
    a.triggerEvent.localeCompare(b.triggerEvent),
  );
  return { data: sorted, smsProviderEnv: MOCK_SMS_PROVIDER_ENV };
}

// ---------------------------------------------------------------------
// PATCH /notification/rules/:triggerEvent（《接口》§3.10 行2，权限 +SA）
// ---------------------------------------------------------------------

export interface UpdateNotificationRuleInput {
  recipientRoleScope: NotificationRecipientRole[];
  channelsInOrder: NotificationChannelName[];
  quietHoursRespected: boolean;
  aggregationMode: NotificationAggregationMode;
}

function isValidTriggerEvent(value: string): value is NotificationTriggerEvent {
  return (NOTIFICATION_TRIGGER_EVENTS as readonly string[]).includes(value);
}

export function updateRule(
  caller: NotificationCaller,
  triggerEvent: string,
  dto: Partial<UpdateNotificationRuleInput>,
): { data: MockNotificationRule } {
  assertSystemAdmin(caller);

  if (!isValidTriggerEvent(triggerEvent)) {
    throw new MockNotificationError(400, "VALIDATION_FAILED", "这个触发事件不存在，检查一下拼写");
  }

  // 校验口径对齐真实后端 `UpdateNotificationRuleDto`（class-validator 装饰器）：
  // 四字段均必填，`recipientRoleScope`/`channelsInOrder` 非空数组且元素落在闭集内。
  if (
    !Array.isArray(dto.recipientRoleScope) ||
    dto.recipientRoleScope.length === 0 ||
    !dto.recipientRoleScope.every((r) => (NOTIFICATION_RECIPIENT_ROLES as readonly string[]).includes(r))
  ) {
    throw new MockNotificationError(400, "VALIDATION_FAILED", "接收角色范围不能为空，且必须是合法角色");
  }
  if (
    !Array.isArray(dto.channelsInOrder) ||
    dto.channelsInOrder.length === 0 ||
    !dto.channelsInOrder.every((c) => (NOTIFICATION_CHANNEL_NAMES as readonly string[]).includes(c))
  ) {
    throw new MockNotificationError(400, "VALIDATION_FAILED", "渠道顺序不能为空，且必须是合法渠道");
  }
  if (typeof dto.quietHoursRespected !== "boolean") {
    throw new MockNotificationError(400, "VALIDATION_FAILED", "免打扰开关必须是布尔值");
  }
  if (
    typeof dto.aggregationMode !== "string" ||
    !(NOTIFICATION_AGGREGATION_MODES as readonly string[]).includes(dto.aggregationMode)
  ) {
    throw new MockNotificationError(400, "VALIDATION_FAILED", "聚合模式不合法");
  }

  const idx = MOCK_NOTIFICATION_RULES.findIndex((r) => r.triggerEvent === triggerEvent);
  const existing = idx >= 0 ? MOCK_NOTIFICATION_RULES[idx] : undefined;
  const updated: MockNotificationRule = {
    id: existing ? existing.id : `rule-${triggerEvent}-${randomUUID()}`,
    triggerEvent,
    recipientRoleScope: dto.recipientRoleScope,
    channelsInOrder: dto.channelsInOrder,
    quietHoursRespected: dto.quietHoursRespected,
    aggregationMode: dto.aggregationMode,
    updatedAt: new Date().toISOString(),
  };
  // "规则调整立即生效"（《接口》§3.10 行2 正常测试要点）：直接原地更新数组，
  // 下一次 `GET /notification/rules` 立刻读到新值，不做进程内缓存。
  if (idx >= 0) {
    MOCK_NOTIFICATION_RULES[idx] = updated;
  } else {
    MOCK_NOTIFICATION_RULES.push(updated);
  }
  return { data: updated };
}
