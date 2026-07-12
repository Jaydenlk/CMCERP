// `daily-digest.spec.ts`（T45）— knowledge daily-digest 定时生成的单元测试。
//
// 覆盖《任务卡》T45 step4 登记的四组判据（N≥4）：
//   ① DAILY_DIGEST_ENABLED=true → 正常生成 1 条 KnowledgeItem(daily_digest)。
//   ② DAILY_DIGEST_ENABLED=false → 跳过不生成、不报错（不写库）。
//   ③ 生成中 LLM 异常 → 整体回滚不留脏数据（KnowledgeItem 表零新增）。
//   ④ 生成内容不含私聊原文（送 LLM 的 prompt 与落库摘要均不出现闲聊 rawText）。
//
// 测试策略（对齐仓内既有替身风格：`privacy.spec.ts`/`knowledge.spec.ts` 用
// `getRepositoryToken(Entity)` + `useValue` 注入 Fake 仓储，不接真实 Postgres）：
//   - 时钟经 `DailyDigestService.generateForDate(now)` 参数固定注入（不装配
//     `ScheduleModule`，不依赖真实定时器）。
//   - LLM 用可控 Fake `LlmService`：既能返回确定文本（正常路径），也能被设为
//     抛错（回滚路径）；并记录每次 `chat()` 收到的 messages 以断言私聊原文
//     从未进入 LLM 上下文（红线1 数据流层证据）。
//   - 仓储用支持 `Between`/`In`/`count`/`manager.transaction` 的专用 Fake。
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { DailyDigestService, SYSTEM_ACTOR_MEMBER_ID } from "./daily-digest.service";
import {
  buildDigestCronExpression,
  resolveDigestCronHour,
} from "./daily-digest.cron";
import { LlmService } from "../../llm/llm.service";
import type { ChatMessage, ChatResult } from "../../llm/llm.provider.interface";
import { TaskStateLog } from "../../task/entities/task-state-log.entity";
import { ConversationSession } from "../../bot/entities/conversation-session.entity";
import type { ConversationIntentCategory } from "../../bot/entities/conversation-session.entity";
import { ConversationMessage } from "../../bot/entities/conversation-message.entity";
import { KnowledgeItem } from "../entities/knowledge-item.entity";

// ---------------------------------------------------------------------------
// 可控 Fake LlmService：默认返回固定文本；可切换为抛错以驱动回滚测试；
// 记录每次收到的 messages 供"私聊原文未进入 LLM 上下文"断言。
// ---------------------------------------------------------------------------
class FakeLlmService {
  fixedContent = "【模拟摘要】今日完成任务动作若干，工作会话正常。";
  shouldThrow = false;
  readonly receivedMessages: ChatMessage[][] = [];

  async chat(messages: ChatMessage[]): Promise<ChatResult> {
    this.receivedMessages.push(messages);
    if (this.shouldThrow) {
      throw new Error("[fake-llm] 模拟 GLM 调用异常");
    }
    return {
      content: this.fixedContent,
      model: "mock",
      provider: "mock",
      degraded: false,
    };
  }
}

// ---------------------------------------------------------------------------
// 支持 Between(createdAt) / In(sessionId) / count / manager.transaction 的
// 专用 Fake 仓储（`makeFakeRepo` 仅支持等值与 isNull，不足以覆盖本服务）。
// ---------------------------------------------------------------------------
function rowMatches<T extends object>(row: T, where: Partial<Record<keyof T, unknown>>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      const op = expected as FindOperator<unknown>;
      if (op.type === "between") {
        const [lo, hi] = op.value as [Date, Date];
        const actual = row[key] as unknown as Date;
        return actual.getTime() >= lo.getTime() && actual.getTime() <= hi.getTime();
      }
      if (op.type === "in") {
        const values = op.value as unknown[];
        return values.includes(row[key]);
      }
      throw new Error(`FakeDigestRepo: 未支持的 FindOperator 类型 ${op.type}`);
    }
    return row[key] === expected;
  });
}

class FakeRepo<T extends { id: string }> {
  constructor(readonly store: T[]) {}

  async find(opts: { where?: Partial<Record<keyof T, unknown>> } = {}): Promise<T[]> {
    const where = opts.where ?? {};
    return this.store.filter((row) => rowMatches(row, where));
  }

  async count(opts: { where?: Partial<Record<keyof T, unknown>> } = {}): Promise<number> {
    return (await this.find(opts)).length;
  }

  create(data: Partial<T>): T {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as unknown as T;
  }

  async save(entity: T): Promise<T> {
    const idx = this.store.findIndex((r) => r.id === entity.id);
    if (idx >= 0) this.store[idx] = entity;
    else this.store.push(entity);
    return entity;
  }
}

/**
 * KnowledgeItem 的 Fake 仓储额外带 `manager.transaction`：回调里
 * `manager.getRepository(KnowledgeItem)` 返回自身，写入同一 store，
 * 回调抛错时 store 不被追加（模拟事务回滚——本服务在 LLM 抛错时甚至不进入
 * 事务，此处保证即便进入事务，失败也不留脏数据）。
 */
class FakeKnowledgeItemRepo extends FakeRepo<KnowledgeItem> {
  readonly manager = {
    getRepository: (entity: unknown): FakeKnowledgeItemRepo => {
      void entity; // fake：无论传入哪个实体都返回自身（本服务只 getRepository(KnowledgeItem)）
      return this;
    },
    transaction: async <R>(cb: (m: typeof this.manager) => Promise<R>): Promise<R> => {
      const snapshot = [...this.store];
      try {
        return await cb(this.manager);
      } catch (err) {
        // 回滚：还原快照，不留脏数据。
        this.store.length = 0;
        this.store.push(...snapshot);
        throw err;
      }
    },
  };
}

interface Harness {
  service: DailyDigestService;
  llm: FakeLlmService;
  taskLogs: TaskStateLog[];
  sessions: ConversationSession[];
  messages: ConversationMessage[];
  knowledgeItems: KnowledgeItem[];
}

async function buildHarness(): Promise<Harness> {
  const taskLogs: TaskStateLog[] = [];
  const sessions: ConversationSession[] = [];
  const messages: ConversationMessage[] = [];
  const knowledgeItems: KnowledgeItem[] = [];
  const llm = new FakeLlmService();

  const moduleRef = await Test.createTestingModule({
    providers: [
      DailyDigestService,
      { provide: LlmService, useValue: llm },
      { provide: getRepositoryToken(TaskStateLog), useValue: new FakeRepo(taskLogs) },
      { provide: getRepositoryToken(ConversationSession), useValue: new FakeRepo(sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: new FakeRepo(messages) },
      { provide: getRepositoryToken(KnowledgeItem), useValue: new FakeKnowledgeItemRepo(knowledgeItems) },
    ],
  }).compile();

  return {
    service: moduleRef.get(DailyDigestService),
    llm,
    taskLogs,
    sessions,
    messages,
    knowledgeItems,
  };
}

// 固定"当日"基准（本地时区当天正午，避开日界）。
const NOW = new Date(2026, 6, 10, 12, 0, 0, 0); // 2026-07-10 12:00 本地
const IN_DAY = new Date(2026, 6, 10, 9, 30, 0, 0); // 同日 09:30
const COVERED_DATE = "2026-07-10";

function makeTaskLog(overrides: Partial<TaskStateLog> = {}): TaskStateLog {
  return {
    id: randomUUID(),
    taskId: randomUUID(),
    fromStatus: "pending_dispatch",
    toStatus: "accepted_in_progress",
    triggeredByMemberId: null,
    triggerSource: "manual_bot",
    reason: null,
    createdAt: IN_DAY,
    updatedAt: IN_DAY,
    ...overrides,
  } as TaskStateLog;
}

function makeSession(
  intentCategory: ConversationIntentCategory,
  overrides: Partial<ConversationSession> = {},
): ConversationSession {
  return {
    id: randomUUID(),
    memberId: randomUUID(),
    imChannel: "web",
    intentCategory,
    roundCount: 1,
    resolvedAt: null,
    escalatedToWebForm: false,
    createdAt: IN_DAY,
    updatedAt: IN_DAY,
    ...overrides,
  } as ConversationSession;
}

function makeMessage(sessionId: string, rawText: string): ConversationMessage {
  return {
    id: randomUUID(),
    sessionId,
    sender: "user",
    contentType: "text",
    rawText,
    attachmentRef: null,
    anonymizedAt: null,
    createdAt: IN_DAY,
  } as ConversationMessage;
}

describe("DailyDigestService（T45 knowledge daily-digest 定时生成）", () => {
  const ORIGINAL_ENABLED = process.env.DAILY_DIGEST_ENABLED;

  afterEach(() => {
    if (ORIGINAL_ENABLED === undefined) delete process.env.DAILY_DIGEST_ENABLED;
    else process.env.DAILY_DIGEST_ENABLED = ORIGINAL_ENABLED;
  });

  // ① 正常生成 -------------------------------------------------------------
  it("[判据①] DAILY_DIGEST_ENABLED=true 时，正常生成 1 条 KnowledgeItem(daily_digest)", async () => {
    process.env.DAILY_DIGEST_ENABLED = "true";
    const h = await buildHarness();
    h.taskLogs.push(makeTaskLog(), makeTaskLog({ toStatus: "completed" }));
    const s = makeSession("task_lifecycle");
    h.sessions.push(s);
    h.messages.push(makeMessage(s.id, "帮我把这个任务状态改成进行中"));

    const result = await h.service.generateForDate(NOW);

    expect(result.skipped).toBe(false);
    expect(h.knowledgeItems).toHaveLength(1);
    const item = h.knowledgeItems[0]!;
    expect(item.itemType).toBe("daily_digest");
    expect(item.digestCoveredDate).toBe(COVERED_DATE);
    // 红线1：digestExcludesPrivateChat 恒为 true。
    expect(item.digestExcludesPrivateChat).toBe(true);
    expect(item.publishStatus).toBe("published");
    expect(item.createdByMemberId).toBe(SYSTEM_ACTOR_MEMBER_ID);
    expect(item.contentSummary).toBe(h.llm.fixedContent);
    // 查询数据源自证：按 T24 端点的 where（itemType+digestCoveredDate）能查到本条。
    const found = h.knowledgeItems.filter(
      (k) => k.itemType === "daily_digest" && k.digestCoveredDate === COVERED_DATE,
    );
    expect(found).toHaveLength(1);
  });

  // ② 开关关闭跳过 ---------------------------------------------------------
  it("[判据②] DAILY_DIGEST_ENABLED=false 时，跳过不生成且不报错（不写库）", async () => {
    process.env.DAILY_DIGEST_ENABLED = "false";
    const h = await buildHarness();
    h.taskLogs.push(makeTaskLog());
    h.sessions.push(makeSession("task_lifecycle"));

    const result = await h.service.generateForDate(NOW);

    expect(result.skipped).toBe(true);
    expect(h.knowledgeItems).toHaveLength(0);
    // 未报错 + 未调用 LLM（跳过发生在采集/生成之前）。
    expect(h.llm.receivedMessages).toHaveLength(0);
  });

  // ③ LLM 异常整体回滚 -----------------------------------------------------
  it("[判据③] 生成中 LLM 异常 → 整体回滚，不留脏数据（KnowledgeItem 零新增）", async () => {
    process.env.DAILY_DIGEST_ENABLED = "true";
    const h = await buildHarness();
    h.taskLogs.push(makeTaskLog());
    h.sessions.push(makeSession("handoff"));
    h.llm.shouldThrow = true;

    await expect(h.service.generateForDate(NOW)).rejects.toThrow(
      "[fake-llm] 模拟 GLM 调用异常",
    );
    // 悬空态防御：LLM 抛错后没有任何 KnowledgeItem 被写入。
    expect(h.knowledgeItems).toHaveLength(0);
  });

  // ④ 内容不含私聊原文 -----------------------------------------------------
  it("[判据④] 生成内容不含私聊原文；纯闲聊(intentCategory='other')会话被排除", async () => {
    process.env.DAILY_DIGEST_ENABLED = "true";
    const h = await buildHarness();

    // 工作相关会话（计入）+ 一条工作消息。
    const workSession = makeSession("task_lifecycle");
    h.sessions.push(workSession);
    h.messages.push(makeMessage(workSession.id, "任务进度更新到 80%"));

    // 纯闲聊会话（intentCategory='other'，必须被排除），带一段"私聊原文"。
    const PRIVATE_SECRET = "周末一起去看电影吧这是私人闲聊内容不该进日报";
    const chatSession = makeSession("other");
    h.sessions.push(chatSession);
    h.messages.push(makeMessage(chatSession.id, PRIVATE_SECRET));

    const result = await h.service.generateForDate(NOW);
    expect(result.skipped).toBe(false);

    // 数据流证据：送 LLM 的 prompt 从不包含任何私聊原文。
    expect(h.llm.receivedMessages).toHaveLength(1);
    const promptText = h.llm.receivedMessages[0]!.map((m) => m.content).join("\n");
    expect(promptText).not.toContain(PRIVATE_SECRET);
    // prompt 也不含任何工作消息的原文（只传结构化计数，连工作会话 rawText 都不进）。
    expect(promptText).not.toContain("任务进度更新到 80%");

    // 落库摘要同样不含私聊原文，且明示排除了 1 个纯闲聊会话。
    const item = h.knowledgeItems[0]!;
    expect(item.contentSummary).not.toContain(PRIVATE_SECRET);
    expect(item.digestExcludesPrivateChat).toBe(true);
  });

  // G20 返修（《14》公测前修缮总计划 MT-T45-filter-assert）：判据④此前只
  // 间接断言"prompt/摘要不含私聊原文"，未直接断言私聊过滤的计数结果——若
  // 过滤条件（`intentCategory !== 'other'`）被改坏成"全部计入工作会话"，
  // 判据④在本用例的数据规模下仍可能碰巧不含 PRIVATE_SECRET 关键字而误报绿。
  // 本测试直接断言 `excludedPrivateSessionCount` 数值，抓住"过滤逻辑本身"
  // 而非只抓"文本关键字未出现"这一间接信号。
  it("[G20 补强] excludedPrivateSessionCount 精确等于纯闲聊(intentCategory='other')会话数", async () => {
    process.env.DAILY_DIGEST_ENABLED = "true";
    const h = await buildHarness();

    // 2 个工作相关会话（不同意图）+ 3 个纯闲聊会话，精确验证计数而非"非零"。
    h.sessions.push(makeSession("task_lifecycle"));
    h.sessions.push(makeSession("handoff"));
    h.sessions.push(makeSession("other"));
    h.sessions.push(makeSession("other"));
    h.sessions.push(makeSession("other"));

    const result = await h.service.generateForDate(NOW);

    expect(result.skipped).toBe(false);
    if (result.skipped) throw new Error("unreachable"); // 类型收窄
    expect(result.excludedPrivateSessionCount).toBe(3);
  });

  // ⑤ 边界：跨日记录不计入 -------------------------------------------------
  it("[判据①边界] 仅采集当日记录：前一日/次日的 TaskStateLog 不计入本日日报", async () => {
    process.env.DAILY_DIGEST_ENABLED = "true";
    const h = await buildHarness();
    h.taskLogs.push(makeTaskLog({ createdAt: IN_DAY })); // 当日
    h.taskLogs.push(
      makeTaskLog({ createdAt: new Date(2026, 6, 9, 23, 0, 0, 0) }), // 前一日
    );
    h.taskLogs.push(
      makeTaskLog({ createdAt: new Date(2026, 6, 11, 1, 0, 0, 0) }), // 次日
    );

    const result = await h.service.generateForDate(NOW);
    expect(result.skipped).toBe(false);

    // prompt 中应仅出现 1 条任务动作行（当日），跨日两条被 Between 过滤掉。
    const promptText = h.llm.receivedMessages[0]!.map((m) => m.content).join("\n");
    const transitionLineCount = (promptText.match(/→/g) ?? []).length;
    expect(transitionLineCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// cron 触发小时解析（DAILY_DIGEST_CRON_HOUR）纯函数单测——不依赖 DI。
// ---------------------------------------------------------------------------
describe("DailyDigestCron 触发小时解析（DAILY_DIGEST_CRON_HOUR）", () => {
  it("未设置时默认 3 点", () => {
    expect(resolveDigestCronHour(undefined)).toEqual({ hour: 3, fellBack: false });
    expect(resolveDigestCronHour("")).toEqual({ hour: 3, fellBack: false });
  });

  it("合法 0-23 整数原样生效", () => {
    expect(resolveDigestCronHour("5")).toEqual({ hour: 5, fellBack: false });
    expect(resolveDigestCronHour("0")).toEqual({ hour: 0, fellBack: false });
    expect(resolveDigestCronHour("23")).toEqual({ hour: 23, fellBack: false });
  });

  it("非法值回退默认 3 并标记 fellBack", () => {
    expect(resolveDigestCronHour("24")).toEqual({ hour: 3, fellBack: true });
    expect(resolveDigestCronHour("-1")).toEqual({ hour: 3, fellBack: true });
    expect(resolveDigestCronHour("abc")).toEqual({ hour: 3, fellBack: true });
    expect(resolveDigestCronHour("3.5")).toEqual({ hour: 3, fellBack: true });
  });

  it("cron 表达式为每天该小时 0 分 0 秒", () => {
    expect(buildDigestCronExpression(3)).toBe("0 0 3 * * *");
    expect(buildDigestCronExpression(0)).toBe("0 0 0 * * *");
  });
});
