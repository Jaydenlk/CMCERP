// Bot 高风险动作回滚服务 — 红-3 修复（BOT-RISKGATE 卡，审计报告"高风险
// action 的 rollback() 生产环境完全不可达"）。
//
// 背景：`delete-knowledge-item.action.ts`/`publish-document.action.ts`/
// `dispatch-task-invitation.action.ts`/`generate-handoff-packet.action.ts`
// 四个 high 风险工具此前均已实现语义正确的 `rollback()`，但全仓没有任何
// 调用点——"高风险 action 必须有 rollback()"这条不变量只在类型层自证，
// 不是产品能力。本文件是唯一的生产可达路径：管理端 REST 端点
// `POST /bot/action-logs/:id/rollback`（`bot-action-log.controller.ts`）
// 调本服务 `rollback()`，运营方在误确认执行高风险操作后可自助撤销，不再
// 需要联系开发者手工跑脚本/改数据库。
//
// 权限：本服务自身不做角色门——调用入口 `BotActionLogController` 已挂
// `VisibilityGuard` + `@VisibilityScope("DH+|+SA")`（教学部长及以上，或
// 系统管理员叠加角色），角色计算不由客户端自报（《数据模型》§16 红线），
// `operatorMemberId` 只能是已鉴权 JWT 解析出的调用者 id，见
// `action-registry.ts` `ActionRollbackContext.operatorMemberId` 头部注释。
//
// 幂等/原子性：`updateIfStatus(id, 'executed', {...})` 复用
// `confirmation-flow.ts` 同一套"数据库层 WHERE id AND status 条件更新即
// 认领"手法（`orchestrator.service.ts` 头部注释"确认卡片二次交互原子化"
// 同一纪律），认领失败（`affected=0`）说明并发场景下已被另一个请求抢先
// 回滚/状态已变化，直接拒绝、不会对同一次 rollback 重复调用两次
// `action.rollback()`。
import { Injectable } from "@nestjs/common";
import { OrchestratorService } from "./orchestrator.service";
import {
  actionDefinitionMissing,
  alreadyRolledBack,
  notFound,
  notYetExecuted,
  rollbackNotAvailable,
} from "../bot-http-error.util";

export interface RollbackOutcome {
  botActionLogId: string;
  status: "rolled_back";
  rollbackExecutedAt: Date;
}

@Injectable()
export class BotActionRollbackService {
  constructor(private readonly orchestrator: OrchestratorService) {}

  async rollback(botActionLogId: string, operatorMemberId: string): Promise<RollbackOutcome> {
    const log = await this.orchestrator.findById(botActionLogId);
    if (!log) {
      throw notFound();
    }

    // 状态语义逐一区分（不用笼统的"不能回滚"一句话打发用户，见
    // `bot-http-error.util.ts` 各错误码头部注释）：
    if (log.status === "rolled_back") {
      throw alreadyRolledBack();
    }
    if (log.status !== "executed") {
      // pending_confirmation / rejected：这次动作压根没被真正执行过，
      // 回滚语义不适用。
      throw notYetExecuted();
    }
    if (!log.rollbackAvailable) {
      throw rollbackNotAvailable();
    }

    const action = this.orchestrator.registry.get(log.actionType);
    if (!action || action.riskLevel !== "high") {
      // 理论上不应发生：`rollbackAvailable=true` 恒由 high 风险 action 在
      // `submitForConfirmation()` 时写入（见 `confirmation-flow.ts`），
      // 但 action 注册表可能因部署/重启时机不一致而查无对应定义——纵深
      // 防御，转译为可操作的 4xx 而非让空指针异常冒泡成 500。
      throw actionDefinitionMissing();
    }

    // 原子认领：只有从 executed 成功迁移到 rolled_back 的那个请求才会继续
    // 调用 action.rollback()；并发/重复请求在此被数据库层拒绝，不会对
    // 同一条记录调用两次 action.rollback()。
    const rollbackExecutedAt = new Date();
    const claimed = await this.orchestrator.updateIfStatus(botActionLogId, "executed", {
      status: "rolled_back",
      rollbackExecutedAt,
    });
    if (!claimed) {
      throw alreadyRolledBack();
    }

    // 补偿设计：`action.rollback()` 是真正生效的那一步（如
    // `dispatch_task_invitation.rollback()` 调 `TaskService.cancelTask()`，
    // 可能因任务状态已变化/权限校验被业务层拒绝而抛错）。若在已把
    // `BotActionLog` 认领为 `rolled_back` 之后，真正的回滚执行失败，必须把
    // 状态补偿回 `executed`——否则会出现"记录说已回滚、实体其实没被真正
    // 撤销"的说谎状态，比"认领了没执行成功"更危险。补偿失败（理论上不
    // 应发生，同一行刚被本请求写过）不吞掉原始错误，原样向上抛出。
    try {
      await action.rollback({
        botActionLogId,
        targetEntityType: log.targetEntityType,
        targetEntityId: log.targetEntityId,
        operatorMemberId,
      });
    } catch (error) {
      await this.orchestrator.update(botActionLogId, {
        status: "executed",
        rollbackExecutedAt: null,
      });
      throw error;
    }

    return { botActionLogId, status: "rolled_back", rollbackExecutedAt };
  }
}
