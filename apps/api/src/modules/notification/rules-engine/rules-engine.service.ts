// 规则引擎 — "谁在什么情况下收什么、走哪个渠道"（PRD §4.12"规则可配置"，
// 《架构》§3.6 `rules-engine/` 目录）。唯一职责：给定触发事件，查出生效的
// `NotificationRule`，并把 `recipientRoleScope` 解析为具体收件人
// `Member.id` 列表；不负责实际发送（发送职责在 `notification.service.ts`）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import {
  NotificationRecipientRole,
  NotificationRule,
  NotificationTriggerEvent,
} from "../entities/notification-rule.entity";

/**
 * 事件上下文 — 由调用方（业务模块，经 `NotificationService.notify()`）提供，
 * 用于把 `recipientRoleScope` 中"assignee"/"creator"两个"事件相关而非组织
 * 固定角色"的 token 解析为具体成员：这两者的归属只有触发通知的业务模块
 * 自己知道（如 `task/` 模块知道某个 `Task` 的 `assigneeMemberId`），规则引擎
 * 本身不查 `Task`/`TaskAssignment` 表，避免 `notification/` 反向依赖尚未
 * 稳定的业务模块内部表结构（单一职责原则）。
 */
export interface NotificationEventContext {
  assigneeMemberId?: string;
  creatorMemberId?: string;
  /** 限定 `department_head`/`chair`/`instructor` 解析范围（如任务所属部门），不传则不限部门 */
  department?: "photo" | "video";
  /** 限定 `project_leader` 解析范围（仅该项目当前生效的组长），不传则返回全部生效项目组长 */
  projectId?: string;
}

@Injectable()
export class RulesEngineService {
  constructor(
    @InjectRepository(NotificationRule)
    private readonly ruleRepo: Repository<NotificationRule>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
  ) {}

  async getRule(
    triggerEvent: NotificationTriggerEvent,
  ): Promise<NotificationRule | null> {
    return this.ruleRepo.findOne({ where: { triggerEvent } });
  }

  async listRules(): Promise<NotificationRule[]> {
    return this.ruleRepo.find({ order: { triggerEvent: "ASC" } });
  }

  /**
   * 《接口》§3.10 行2 `PATCH /notification/rules/:triggerEvent`："规则调整
   * 立即生效"——本方法直接 upsert 落库，`getRule()`/`notify()` 每次都重新
   * 查库（不做进程内缓存），天然满足"立即生效"，不需要额外失效机制。
   */
  async updateRule(
    triggerEvent: NotificationTriggerEvent,
    patch: Pick<
      NotificationRule,
      "recipientRoleScope" | "channelsInOrder" | "quietHoursRespected" | "aggregationMode"
    >,
  ): Promise<NotificationRule> {
    let rule = await this.getRule(triggerEvent);
    if (!rule) {
      rule = this.ruleRepo.create({ triggerEvent });
    }
    rule.recipientRoleScope = patch.recipientRoleScope;
    rule.channelsInOrder = patch.channelsInOrder;
    rule.quietHoursRespected = patch.quietHoursRespected;
    rule.aggregationMode = patch.aggregationMode;
    return this.ruleRepo.save(rule);
  }

  /**
   * 把 `recipientRoleScope` 解析为去重后的收件人 `Member.id` 列表。
   * 未激活成员（`status!=='active'`）一律排除（离队/请假成员不应继续收通知）。
   */
  async resolveRecipients(
    recipientRoleScope: readonly NotificationRecipientRole[],
    context: NotificationEventContext = {},
  ): Promise<string[]> {
    const memberIds = new Set<string>();

    for (const role of recipientRoleScope) {
      switch (role) {
        case "assignee":
          if (context.assigneeMemberId) memberIds.add(context.assigneeMemberId);
          break;
        case "creator":
          if (context.creatorMemberId) memberIds.add(context.creatorMemberId);
          break;
        case "department_head":
        case "chair":
        case "instructor": {
          const baseRole = role === "department_head" ? "department_head" : role;
          const members = await this.memberRepo.find({
            where: context.department
              ? { baseRole, status: "active", department: context.department }
              : { baseRole, status: "active" },
          });
          members.forEach((m) => memberIds.add(m.id));
          break;
        }
        case "project_leader":
        case "equipment_manager": {
          const roleType =
            role === "project_leader" ? "project_leader" : "equipment_manager";
          const assignments = await this.roleAssignmentRepo.find({
            where:
              role === "project_leader" && context.projectId
                ? { roleType, endedAt: IsNull(), scopeProjectId: context.projectId }
                : { roleType, endedAt: IsNull() },
          });
          for (const assignment of assignments) {
            const member = await this.memberRepo.findOneBy({
              id: assignment.memberId,
            });
            if (member && member.status === "active") memberIds.add(member.id);
          }
          break;
        }
      }
    }

    return Array.from(memberIds);
  }
}
