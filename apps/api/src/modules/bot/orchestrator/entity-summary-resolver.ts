// 高风险确认卡片目标实体回显解析器的真实实现（BOT-RISKGATE 卡，红-7 修复）。
//
// 背景：`orchestrator.service.ts` `EntitySummaryResolver` 接口是 setter 注入
// 约定（同 `setCardSink()`/`setDelegationHooks()`），本文件提供 `bot.module.ts`
// 真正装配的实现——按 `targetEntityType` 直读对应实体表，拼一段"标题：xxx／
// 状态：xxx／负责人：xxx"人话摘要，不经过各业务模块的 §3 REST 服务层（那些
// 方法多数要求 callerId 并可能因权限判断抛错——生成确认卡片文案是系统内部
// 只读展示动作，不代表"某个用户在查看"，不适用那层权限门，直读 Repository
// 更干净）。
//
// 只覆盖当前已注册的 high 风险工具用到的两种 `targetEntityType`
// （`Task`/`KnowledgeItem`，见 `action-registry.ts` 14 工具分类表）；遇到
// 未识别的 targetEntityType 或查无记录，返回 `undefined`，调用方
// （`orchestrator.service.ts routeToolCalls()`）据此优雅降级为纯工具名文案，
// 不阻断确认卡片流程本身。
//
// 红线核对（PRD §7"反馈说人话，不暴露内部字段名"/《数据模型》§16"角色计算
// 不得由客户端自报"同一纪律延续）：只回显标题/负责人姓名/状态的人话译文，
// 不直接吐出原始 enum 字符串（如 `dispatched_pending_accept`）或内部字段名
// （如 `createdByMemberId`）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type { EntitySummaryResolver } from "./orchestrator.service";
import { Task, type TaskStatus } from "../../task/entities/task.entity";
import { KnowledgeItem, type KnowledgePublishStatus } from "../../knowledge/entities/knowledge-item.entity";
import { Member } from "../../org/entities/member.entity";

const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  pending_dispatch: "待派发",
  dispatched_pending_accept: "待接受",
  accepted_in_progress: "进行中",
  pending_review: "待审核",
  reworking: "返工中",
  completed: "已完成",
  rejected: "已拒绝",
  reassigned: "已改派",
  timed_out: "已超时",
  cancelled: "已取消",
  archived: "已归档",
};

const KNOWLEDGE_PUBLISH_STATUS_LABEL: Record<KnowledgePublishStatus, string> = {
  draft: "草稿",
  pending_review: "待审核",
  published: "已发布",
};

@Injectable()
export class BotEntitySummaryResolver implements EntitySummaryResolver {
  constructor(
    @InjectRepository(Task) private readonly taskRepo: Repository<Task>,
    @InjectRepository(KnowledgeItem)
    private readonly knowledgeItemRepo: Repository<KnowledgeItem>,
    @InjectRepository(Member) private readonly memberRepo: Repository<Member>,
  ) {}

  async resolve(targetEntityType: string, targetEntityId: string): Promise<string | undefined> {
    if (!targetEntityId) {
      return undefined;
    }
    if (targetEntityType === "Task") {
      return this.resolveTask(targetEntityId);
    }
    if (targetEntityType === "KnowledgeItem") {
      return this.resolveKnowledgeItem(targetEntityId);
    }
    return undefined;
  }

  private async resolveTask(taskId: string): Promise<string | undefined> {
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) {
      return undefined;
    }
    const statusLabel = TASK_STATUS_LABEL[task.status] ?? task.status;
    const creator = task.createdByMemberId
      ? await this.memberRepo.findOneBy({ id: task.createdByMemberId })
      : null;
    const lines = [`任务：${task.title}`, `当前状态：${statusLabel}`];
    if (creator) {
      lines.push(`负责人：${creator.name}`);
    }
    return lines.join("\n");
  }

  private async resolveKnowledgeItem(knowledgeItemId: string): Promise<string | undefined> {
    const item = await this.knowledgeItemRepo.findOneBy({ id: knowledgeItemId });
    if (!item) {
      return undefined;
    }
    const statusLabel = KNOWLEDGE_PUBLISH_STATUS_LABEL[item.publishStatus] ?? item.publishStatus;
    const creator = item.createdByMemberId
      ? await this.memberRepo.findOneBy({ id: item.createdByMemberId })
      : null;
    const lines = [`文档：${item.title}`, `当前状态：${statusLabel}`];
    if (creator) {
      lines.push(`负责人：${creator.name}`);
    }
    return lines.join("\n");
  }
}
