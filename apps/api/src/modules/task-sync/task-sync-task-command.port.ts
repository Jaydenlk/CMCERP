import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
import { BotActionLog } from "../bot/entities/bot-action-log.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Member } from "../org/entities/member.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskStatus } from "../task/entities/task.entity";
import { TaskService } from "../task/task.service";
import {
  TaskSyncTaskCommand,
  taskSyncCommandRequiresConfirmation,
  taskSyncTaskCommandActionType,
  taskSyncTaskCommandFingerprint,
} from "./task-sync-task-command";

export type TaskSyncTaskCommandPortErrorCode =
  | "editor_not_bound"
  | "editor_inactive"
  | "confirmation_invalid"
  | "assignment_task_mismatch"
  | "assignment_actor_mismatch"
  | "review_round_mismatch";

export class TaskSyncTaskCommandPortError extends Error {
  constructor(
    readonly code: TaskSyncTaskCommandPortErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TaskSyncTaskCommandPortError";
  }
}

export interface TaskSyncTaskCommandExecution {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly updatedAt: Date;
}

function toTaskCommandExecution(task: {
  readonly id: string;
  readonly status: TaskStatus;
  readonly updatedAt: Date;
}): TaskSyncTaskCommandExecution {
  return { taskId: task.id, status: task.status, updatedAt: task.updatedAt };
}

/**
 * Bitable 任务意图进入 ERP 任务域的唯一写端口。
 *
 * 本端口只做三件事：解析飞书编辑人、核验高风险确认事实、把闭合命令委托给
 * TaskService。它不创建事务、不复制状态机，也不直接写 Task.status；事务边界
 * 完全由同步批次持有，因而 Task/Assignment/StateLog/Approval 能共同回滚。
 */
@Injectable()
export class TaskSyncTaskCommandPort {
  constructor(private readonly taskService: TaskService) {}

  async execute(
    manager: EntityManager,
    editorOpenId: string,
    command: TaskSyncTaskCommand,
  ): Promise<TaskSyncTaskCommandExecution> {
    const editor = await this.resolveEditor(manager, editorOpenId);
    if (taskSyncCommandRequiresConfirmation(command)) {
      await this.consumeConfirmation(manager, editor.id, command);
    }

    const service = this.taskService.withEntityManager(manager);
    switch (command.type) {
      case "update_fields": {
        const result = await service.updateTask(editor.id, command.taskId, {
          ...command.patch,
        });
        return toTaskCommandExecution(result.task);
      }
      case "dispatch": {
        const result = await service.dispatchTask(editor.id, command.taskId, {
          method: command.method,
          ...(command.inviteeMemberId === undefined
            ? {}
            : { inviteeMemberId: command.inviteeMemberId }),
          ...(command.requiredHeadcount === undefined
            ? {}
            : { requiredHeadcount: command.requiredHeadcount }),
          ...(command.role === undefined ? {} : { role: command.role }),
        });
        return toTaskCommandExecution(result.task);
      }
      case "respond_assignment": {
        await this.assertInvitedAssignment(
          manager,
          command.assignmentId,
          command.taskId,
          editor.id,
        );
        const result = await service.respondAssignment(editor.id, command.assignmentId, {
          decision: command.decision,
          ...(command.decision === "decline" ? { declineReason: command.declineReason } : {}),
        });
        return toTaskCommandExecution(result.task);
      }
      case "submit_for_review": {
        const result = await service.submitForReview(editor.id, command.taskId, {
          deliverableUrl: command.deliverableUrl,
        });
        return toTaskCommandExecution(result.task);
      }
      case "review": {
        const result = await service.reviewTask(editor.id, command.taskId, {
          decision: command.decision,
          ...(command.comment === undefined ? {} : { comment: command.comment }),
          ...(command.extendDeadline === undefined
            ? {}
            : { extendDeadline: command.extendDeadline }),
        });
        if (result.approval.reviewRound !== command.reviewRound) {
          throw new TaskSyncTaskCommandPortError(
            "review_round_mismatch",
            "ERP 根据真实身份计算出的审核轮次与本次 Bitable 审核上下文不一致",
          );
        }
        return toTaskCommandExecution(result.task);
      }
      case "reassign": {
        const result = await service.reassignTask(editor.id, command.taskId, {
          newAssigneeMemberId: command.newAssigneeMemberId,
          reason: command.reason,
        });
        return toTaskCommandExecution(result.task);
      }
      case "cancel": {
        const result = await service.cancelTask(editor.id, command.taskId, {
          reason: command.reason,
        });
        return toTaskCommandExecution(result.task);
      }
    }
  }

  private async resolveEditor(manager: EntityManager, editorOpenId: string): Promise<Member> {
    const binding = await manager.getRepository(ImAccountBinding).findOneBy({
      imChannel: "feishu",
      imUserId: editorOpenId,
    });
    if (!binding) {
      throw new TaskSyncTaskCommandPortError(
        "editor_not_bound",
        "飞书编辑人尚未绑定 ERP 成员账号，拒绝执行任务命令",
      );
    }

    const member = await manager.getRepository(Member).findOneBy({ id: binding.memberId });
    if (!member || member.status !== "active") {
      throw new TaskSyncTaskCommandPortError(
        "editor_inactive",
        "飞书编辑人对应的 ERP 成员不存在或当前不可执行任务命令",
      );
    }
    return member;
  }

  private async consumeConfirmation(
    manager: EntityManager,
    editorMemberId: string,
    command: TaskSyncTaskCommand & { readonly confirmationActionLogId: string },
  ): Promise<void> {
    const result = await manager
      .getRepository(BotActionLog)
      .createQueryBuilder()
      .update(BotActionLog)
      .set({ consumedAt: () => "CURRENT_TIMESTAMP" })
      .where("id = :id", { id: command.confirmationActionLogId })
      .andWhere('"riskLevel" = :riskLevel', { riskLevel: "high" })
      .andWhere('"requiresConfirmation" = TRUE')
      .andWhere('"confirmedAt" IS NOT NULL')
      .andWhere('status = :status', { status: "executed" })
      .andWhere('"targetEntityType" = :targetEntityType', { targetEntityType: "Task" })
      .andWhere('"targetEntityId" = :taskId', { taskId: command.taskId })
      .andWhere('"actionType" = :actionType', {
        actionType: taskSyncTaskCommandActionType(command),
      })
      .andWhere('"confirmationPayloadFingerprint" = :fingerprint', {
        fingerprint: taskSyncTaskCommandFingerprint(command),
      })
      .andWhere('"consumedAt" IS NULL')
      .andWhere(
        '"sessionId" IN (SELECT "id" FROM "conversation_sessions" WHERE "memberId" = :editorMemberId AND "imChannel" = :imChannel)',
        { editorMemberId, imChannel: "feishu" },
      )
      .execute();
    if (result.affected !== 1) {
      throw new TaskSyncTaskCommandPortError(
        "confirmation_invalid",
        "高风险任务命令缺少同一编辑人、同一任务、同一参数的未消费确认事实",
      );
    }
  }

  private async assertInvitedAssignment(
    manager: EntityManager,
    assignmentId: string,
    taskId: string,
    editorMemberId: string,
  ): Promise<void> {
    const assignment = await manager.getRepository(TaskAssignment).findOneBy({ id: assignmentId });
    if (!assignment || assignment.taskId !== taskId) {
      throw new TaskSyncTaskCommandPortError(
        "assignment_task_mismatch",
        "任务邀请与当前同步任务不匹配，拒绝执行响应命令",
      );
    }
    if (assignment.method === "square_claim" || assignment.inviteeMemberId !== editorMemberId) {
      throw new TaskSyncTaskCommandPortError(
        "assignment_actor_mismatch",
        "Bitable 邀请响应只允许由该任务的明确受邀人执行",
      );
    }
  }
}
