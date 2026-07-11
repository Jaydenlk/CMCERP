// `DailyDigestService`（T45）— knowledge daily-digest 每日自动汇总生成。
//
// 职责（《任务卡》T45 step2/step3）：采集"当日"工作相关的
// `TaskStateLog`（任务状态迁移/进度动作）与 `ConversationMessage`（仅工作
// 相关会话），调 `llm/`（唯一入口 `LlmService.chat()`）生成一段摘要文本，
// 写入 `KnowledgeItem(itemType='daily_digest', digestCoveredDate=当日,
// digestExcludesPrivateChat=true)` 供 `GET /knowledge/daily-digests`
// （T24 已建查询端点）读取。
//
// 红线核对（《任务卡》T45"禁止触碰清单"逐条对应实现位置）：
//   1. `digestExcludesPrivateChat` 恒为 `true`——写入时硬编码 `true`，
//      且生成内容禁止引用私人闲聊原文：本服务**从不**把任何
//      `ConversationMessage.rawText` 传给 LLM，只传"工作相关会话的结构化
//      计数"（按 intentCategory 分组的条数），从数据流上根除私聊原文进入
//      摘要的可能（见 `buildDigestPrompt()`）。
//   2. `DAILY_DIGEST_ENABLED=false` → 定时任务直接跳过、不生成、不报错：
//      `generateForDate()` 首行读环境变量，未启用时返回 `{ skipped: true }`，
//      不触碰任何仓储写操作（见方法体第一段）。
//   3. LLM 调用异常整体回滚不留脏数据：LLM 调用**先于**任何
//      `KnowledgeItem` 落库发生（`chat()` 抛错时尚未写入任何行），因此
//      不存在"空文档已建但内容未落库"的悬空态；即便未来把顺序调整，落库
//      也统一收敛在 `manager.transaction()` 单事务内，任一步失败整体回滚
//      （同 T24 `createItem()` 原子封装判据）。
//
// "工作相关"边界（《任务卡》T45 STOP 点：无更精确量化判据时用保守默认，
// README 标注为执行期默认设计，不 STOP）：`ConversationSession` 与
// `ConversationMessage` 均无指向 `Task`/`Project` 的外键（已侦察核实
// `conversation-session.entity.ts`/`conversation-message.entity.ts`），故
// 无法按 FK 直接 join 判定"关联到具体 Task/Project"。本服务采用结构化代理：
// `ConversationSession.intentCategory !== 'other'` 视为工作相关（
// task_lifecycle/handoff/equipment_operation/document_generation/
// timetable_ocr/query/onboarding 均为业务意图），`intentCategory='other'`
// （纯闲聊/未归入任何业务意图）一律排除。此边界在
// `apps/api/src/modules/knowledge/daily-digest/README.md` 标注为执行期默认设计。
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Between, In, Repository } from "typeorm";
import { LlmService } from "../../llm/llm.service";
import type { ChatMessage } from "../../llm/llm.provider.interface";
import { TaskStateLog } from "../../task/entities/task-state-log.entity";
import { ConversationSession } from "../../bot/entities/conversation-session.entity";
import type { ConversationIntentCategory } from "../../bot/entities/conversation-session.entity";
import { ConversationMessage } from "../../bot/entities/conversation-message.entity";
import { KnowledgeItem } from "../entities/knowledge-item.entity";

/** `SYSTEM_ACTOR_MEMBER_ID` 语义占位（同 `privacy/retention-cleanup.cron.ts`
 * 既有约定）：自动化生成的 `KnowledgeItem` 无自然人创建者，用系统占位 uuid
 * 承载 `createdByMemberId`（NOT NULL 语义列）。 */
export const SYSTEM_ACTOR_MEMBER_ID = "00000000-0000-0000-0000-000000000000";

/** 采集到的当日工作信号（结构化，不含任何私聊原文）。 */
export interface DailyDigestFacts {
  coveredDate: string;
  /** 当日任务状态迁移日志（按 toStatus 计数 + 明细 taskId/from/to，不含私聊）。 */
  taskStateTransitions: {
    taskId: string;
    fromStatus: string | null;
    toStatus: string;
    triggerSource: string;
  }[];
  /** 工作相关会话（intentCategory!=='other'）按意图分组的条数，不含任何 rawText。 */
  workConversationCountsByIntent: Partial<Record<ConversationIntentCategory, number>>;
  /** 工作相关会话消息总条数（仅计数，不含内容）。 */
  workConversationMessageCount: number;
  /** 被排除的纯闲聊会话（intentCategory==='other'）条数，仅用于自证边界生效。 */
  excludedPrivateSessionCount: number;
}

export type DailyDigestResult =
  | { skipped: true; reason: "disabled" }
  | { skipped: false; item: KnowledgeItem; excludedPrivateSessionCount: number };

function isDailyDigestEnabled(): boolean {
  // 《架构》§7：`DAILY_DIGEST_ENABLED` 默认 true。仅当显式设为 "false"
  // （不区分大小写）时关闭；未设置视为启用（对齐总表"默认 true"）。
  const raw = process.env.DAILY_DIGEST_ENABLED;
  if (raw === undefined || raw === "") return true;
  return raw.toLowerCase() !== "false";
}

/** 把 Date 归一化为覆盖自然日的 [00:00:00.000, 23:59:59.999] 闭区间（服务器本地时区）。 */
function dayBounds(now: Date): { start: Date; end: Date; dateStr: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  const yyyy = start.getFullYear();
  const mm = String(start.getMonth() + 1).padStart(2, "0");
  const dd = String(start.getDate()).padStart(2, "0");
  return { start, end, dateStr: `${yyyy}-${mm}-${dd}` };
}

@Injectable()
export class DailyDigestService {
  private readonly logger = new Logger(DailyDigestService.name);

  constructor(
    @InjectRepository(TaskStateLog)
    private readonly taskStateLogRepo: Repository<TaskStateLog>,
    @InjectRepository(ConversationSession)
    private readonly conversationSessionRepo: Repository<ConversationSession>,
    @InjectRepository(ConversationMessage)
    private readonly conversationMessageRepo: Repository<ConversationMessage>,
    @InjectRepository(KnowledgeItem)
    private readonly knowledgeItemRepo: Repository<KnowledgeItem>,
    private readonly llmService: LlmService,
  ) {}

  /**
   * 对给定的"当日"（`now`，可注入以便测试固定时钟）执行一次日报生成。
   *
   * @param now 视为"今天"的时间基准；生产由 cron 传 `new Date()`，测试传固定值。
   * @returns `DAILY_DIGEST_ENABLED=false` 时 `{ skipped:true }`（不写库、不报错）；
   *          否则生成并落库后返回 `{ skipped:false, item }`。
   */
  async generateForDate(now: Date = new Date()): Promise<DailyDigestResult> {
    // 红线2：开关关闭 → 直接跳过，不触碰任何写操作，不报错。
    if (!isDailyDigestEnabled()) {
      this.logger.log(
        "[daily-digest] DAILY_DIGEST_ENABLED=false，本次定时任务跳过生成（不报错）",
      );
      return { skipped: true, reason: "disabled" };
    }

    const facts = await this.collectFacts(now);

    // 红线3：LLM 调用先于任何落库发生——`chat()` 抛错时尚无任何
    // `KnowledgeItem` 行被写入，天然不留脏数据（无需回滚一个从未发生的写）。
    // 摘要 prompt 仅含结构化工作信号，不含任何 `ConversationMessage.rawText`
    // （红线1：生成内容不引用私聊原文）。
    const messages = this.buildDigestPrompt(facts);
    const chatResult = await this.llmService.chat(messages);
    const summaryText = chatResult.content;

    // 落库统一在单事务内，任一步失败整体回滚（同 T24 原子封装判据）。
    const item = await this.knowledgeItemRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeItem);
      const row = repo.create({
        itemType: "daily_digest",
        title: `工作日报 · ${facts.coveredDate}`,
        category: "daily_digest",
        tags: null,
        feishuDocId: null,
        contentSummary: summaryText,
        publishStatus: "published",
        isImportant: false,
        reviewedByMemberId: null,
        createdByMemberId: SYSTEM_ACTOR_MEMBER_ID,
        sourceTaskId: null,
        linkedProjectId: null,
        digestCoveredDate: facts.coveredDate,
        // 红线1：恒为 true。
        digestExcludesPrivateChat: true,
      });
      return repo.save(row);
    });

    this.logger.log(
      `[daily-digest] 已生成 ${facts.coveredDate} 日报（KnowledgeItem=${item.id}，` +
        `任务动作 ${facts.taskStateTransitions.length} 条，工作会话消息 ` +
        `${facts.workConversationMessageCount} 条，排除纯闲聊会话 ` +
        `${facts.excludedPrivateSessionCount} 个）`,
    );
    // G20 返修（《14》公测前修缮总计划 MT-T45-filter-assert）：把已采集的
    // excludedPrivateSessionCount 附加到返回值上（纯增量字段，不改变既有
    // `item` 语义、不改变私聊过滤的采集/排除逻辑本身），使调用方/测试可直接
    // 断言"确实排除了 N 个纯闲聊会话"，而不必只能间接推断。
    return { skipped: false, item, excludedPrivateSessionCount: facts.excludedPrivateSessionCount };
  }

  /** 采集当日工作信号（结构化，绝不含私聊原文）。 */
  private async collectFacts(now: Date): Promise<DailyDigestFacts> {
    const { start, end, dateStr } = dayBounds(now);

    // 1. 当日任务状态迁移日志（工作记录：任务动作/进度更新/接力等）。
    const logs = await this.taskStateLogRepo.find({
      where: { createdAt: Between(start, end) },
    });
    const taskStateTransitions = logs.map((log) => ({
      taskId: log.taskId,
      fromStatus: log.fromStatus,
      toStatus: log.toStatus,
      triggerSource: log.triggerSource,
    }));

    // 2. 当日会话，按 intentCategory 划分工作相关 / 纯闲聊（保守默认边界）。
    const sessions = await this.conversationSessionRepo.find({
      where: { createdAt: Between(start, end) },
    });
    const workSessions = sessions.filter((s) => s.intentCategory !== "other");
    const excludedPrivateSessionCount = sessions.length - workSessions.length;

    const workConversationCountsByIntent: Partial<
      Record<ConversationIntentCategory, number>
    > = {};
    for (const s of workSessions) {
      workConversationCountsByIntent[s.intentCategory] =
        (workConversationCountsByIntent[s.intentCategory] ?? 0) + 1;
    }

    // 3. 工作相关会话下的消息仅计数，不读取 rawText 进摘要（红线1）。
    let workConversationMessageCount = 0;
    if (workSessions.length > 0) {
      workConversationMessageCount = await this.conversationMessageRepo.count({
        where: {
          sessionId: In(workSessions.map((s) => s.id)),
          createdAt: Between(start, end),
        },
      });
    }

    return {
      coveredDate: dateStr,
      taskStateTransitions,
      workConversationCountsByIntent,
      workConversationMessageCount,
      excludedPrivateSessionCount,
    };
  }

  /**
   * 构造摘要 prompt。**只**注入结构化工作信号（任务状态迁移明细 + 工作会话
   * 按意图的计数），**绝不**注入任何 `ConversationMessage.rawText`——这是红线1
   * "生成内容禁止引用私人闲聊原文"在数据流层面的强制保证：私聊原文根本不进入
   * 送给 LLM 的上下文，无从被"提炼"出来。
   */
  private buildDigestPrompt(facts: DailyDigestFacts): ChatMessage[] {
    const transitionLines =
      facts.taskStateTransitions.length > 0
        ? facts.taskStateTransitions
            .map(
              (t, i) =>
                `${i + 1}. 任务 ${t.taskId}：${t.fromStatus ?? "(新建)"} → ${t.toStatus}` +
                `（来源 ${t.triggerSource}）`,
            )
            .join("\n")
        : "（今日无任务状态变更记录）";

    const intentLines =
      Object.keys(facts.workConversationCountsByIntent).length > 0
        ? Object.entries(facts.workConversationCountsByIntent)
            .map(([intent, count]) => `- ${intent}：${count} 个会话`)
            .join("\n")
        : "（今日无工作相关会话）";

    const system =
      "你是媒体中心 ERP 的日报助手。请依据下面给出的当日工作结构化记录，" +
      "生成一段简洁、仅限工作相关的中文工作日报摘要。只能基于给出的结构化信息，" +
      "不得编造未提供的细节，不得引用任何私人对话原文。";

    const user =
      `覆盖日期：${facts.coveredDate}\n\n` +
      `【任务动作】\n${transitionLines}\n\n` +
      `【工作相关会话（按意图分类计数，不含对话内容）】\n${intentLines}\n\n` +
      `工作相关会话消息总数：${facts.workConversationMessageCount} 条\n` +
      `（已排除 ${facts.excludedPrivateSessionCount} 个纯闲聊会话，日报不含私人对话内容）`;

    return [
      { role: "system", content: system },
      { role: "user", content: user },
    ];
  }
}
