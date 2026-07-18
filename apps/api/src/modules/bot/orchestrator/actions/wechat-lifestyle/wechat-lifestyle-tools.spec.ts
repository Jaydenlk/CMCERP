// `wechat-lifestyle-tools.spec.ts` — W2 新增两个只读工具
// （query_my_contribution/query_knowledge_items）的决策+执行+R9 测试。
//
// 结构同既有 T31 `query-equipment-tools.spec.ts`：
// - "决策能力"describe：真实 `LlmService.chat()` + `MockProvider` +
//   `wechat-lifestyle-tools.mock-rules.ts` 固定规则，验证真 tool-calling
//   路径（任务书"只读查询走真 tool-calling(dev 恒 mock)"）。
// - "执行能力/R9"describe：直接调用各 `action.execute()`，用**真实**
//   `ContributionService`/`KnowledgeService` + fake repo（复用既有
//   `contribution/test-support/fake-contribution-db.ts`/
//   `knowledge/test-support/fake-knowledge-db.ts`），不是自造的权限判断桩件
//   ——这样 R9 断言真正验证"复用既有查询层规则"而非自证自洽。
//
// [1] query_my_contribution 决策："我的贡献度怎么样" → GLM 产出 tool_call
// [2] query_knowledge_items 决策："有没有剪辑的教程" → GLM 产出 tool_call 带 keyword
// [3] query_my_contribution 执行：干事查自己的贡献度流水，正常返回
// [4] R9 硬门：干事（context.memberId=A）传 args.memberId=B（他人）→ 必须被拒
//     （对应任务书"干事查他人不可见数据被过滤"）
// [5] R9 硬门反向：部长（DH）查他人贡献度 → 允许（C-1 既有三档规则第③档）
// [6] R9 锚点：即使 GLM 产出的 args.memberId 等于攻击者自己的 id（伪装"查自己"），
//     真实身份仍以 context.memberId（服务端解析）为准，不受 args 影响
// [7] query_knowledge_items 执行：干事查询知识库，未发布且非本人创建的条目被过滤
// [8] query_knowledge_items 执行：已发布条目对所有人可见
//
// mutation 自证操作记录（双向证据，详见 `DELIVERY-W2.md`）：
//   D. 掏空 query-my-contribution.action.ts 里"用 context.memberId 而非
//      args.memberId 作为 callerId"这行（改成 `args.memberId ?? context.memberId`
//      当 callerId）→ [4]/[6] 变红（干事伪装成他人身份的攻击不再被拒绝）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";

import { ContributionService } from "../../../../contribution/contribution.service";
import {
  FakeContributionDb,
  makeFakeRepo as makeFakeContributionRepo,
} from "../../../../contribution/test-support/fake-contribution-db";
import { Member } from "../../../../org/entities/member.entity";

import { KnowledgeService } from "../../../../knowledge/knowledge.service";
import {
  FakeKnowledgeDb,
  makeFakeRepo as makeFakeKnowledgeRepo,
} from "../../../../knowledge/test-support/fake-knowledge-db";
import { FakeFeishuWriteQueue } from "../../../../knowledge/test-support/fake-feishu-write-queue";
import { KnowledgeItem } from "../../../../knowledge/entities/knowledge-item.entity";

import { LlmService } from "../../../../llm/llm.service";
import { MockProvider } from "../../../../llm/providers/mock.provider";
import { ReplayProvider } from "../../../../llm/providers/replay.provider";
import { GlmProvider } from "../../../../llm/providers/glm.provider";
import { WECHAT_LIFESTYLE_TOOLS_MOCK_RULES } from "./wechat-lifestyle-tools.mock-rules";

import { QueryMyContributionAction } from "./query-my-contribution.action";
import { QueryKnowledgeItemsAction } from "./query-knowledge-items.action";

// ---------------------------------------------------------------------
// 测试夹具
// ---------------------------------------------------------------------

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试成员",
    studentId: `S-${id.slice(0, 8)}`,
    grade: "2024",
    major: null,
    phone: `138${id.replace(/-/g, "").slice(0, 8)}`,
    email: null,
    department: "video",
    baseRole: "staff",
    status: "active",
    authProvider: "invite_code",
    passwordHash: null,
    departedAt: null,
    retentionArchivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Member;
}

// ---------------------------------------------------------------------
// 决策能力：真实 LlmService(mock) + WECHAT_LIFESTYLE_TOOLS_MOCK_RULES
// ---------------------------------------------------------------------

describe("W2 生活化只读工具 — 决策能力（真 tool-calling，mock provider）", () => {
  async function buildLlmService(): Promise<LlmService> {
    const moduleRef = await Test.createTestingModule({
      providers: [LlmService, MockProvider, ReplayProvider, GlmProvider],
    }).compile();
    const mockProvider = moduleRef.get(MockProvider);
    for (const rule of WECHAT_LIFESTYLE_TOOLS_MOCK_RULES) {
      mockProvider.registerRule(rule);
    }
    return moduleRef.get(LlmService);
  }

  it("[1] “我的贡献度怎么样”→ GLM 产出 query_my_contribution tool_call", async () => {
    const llm = await buildLlmService();
    const result = await llm.chat([{ role: "user", content: "我的贡献度怎么样" }]);
    expect(result.toolCalls?.[0]?.name).toBe("query_my_contribution");
  });

  it("[2] “有没有剪辑的教程”→ GLM 产出 query_knowledge_items tool_call 带 keyword", async () => {
    const llm = await buildLlmService();
    const result = await llm.chat([{ role: "user", content: "有没有剪辑的教程" }]);
    expect(result.toolCalls?.[0]?.name).toBe("query_knowledge_items");
    expect(result.toolCalls?.[0]?.arguments).toEqual({ keyword: "剪辑" });
  });
});

// ---------------------------------------------------------------------
// 执行能力 + R9：真实 ContributionService/KnowledgeService + fake repo
// ---------------------------------------------------------------------

describe("W2 生活化只读工具 — 执行能力 + R9（真实服务层 + fake repo）", () => {
  function buildContributionAction(): {
    action: QueryMyContributionAction;
    db: FakeContributionDb;
  } {
    const db = new FakeContributionDb();
    const service = new ContributionService(
      makeFakeContributionRepo(db.members) as never,
      makeFakeContributionRepo(db.roleAssignments) as never,
      makeFakeContributionRepo(db.holdingTraceRecords) as never,
      makeFakeContributionRepo(db.ledgerEntries) as never,
      makeFakeContributionRepo(db.weightConfigs) as never,
      makeFakeContributionRepo(db.badges) as never,
      makeFakeContributionRepo(db.memberBadges) as never,
      makeFakeContributionRepo(db.uploadedFiles) as never,
    );
    return { action: new QueryMyContributionAction(service), db };
  }

  function buildKnowledgeAction(): {
    action: QueryKnowledgeItemsAction;
    db: FakeKnowledgeDb;
  } {
    const db = new FakeKnowledgeDb();
    const service = new KnowledgeService(
      makeFakeKnowledgeRepo(db.members) as never,
      makeFakeKnowledgeRepo(db.roleAssignments) as never,
      makeFakeKnowledgeRepo(db.knowledgeItems) as never,
      new FakeFeishuWriteQueue(),
    );
    return { action: new QueryKnowledgeItemsAction(service), db };
  }

  // ---------------------------------------------------------------------
  // query_my_contribution
  // ---------------------------------------------------------------------

  it("[3] 干事查自己的贡献度流水，正常返回", async () => {
    const { action, db } = buildContributionAction();
    const staff = makeMember({ baseRole: "staff" });
    db.members.push(staff);
    db.ledgerEntries.push({
      id: randomUUID(),
      memberId: staff.id,
      sourceType: "task",
      sourceTaskId: null,
      sourceHoldingTraceId: null,
      rawScore: 10,
      weightSnapshot: {},
      weightedScore: 10,
      qualityRating: null,
      ratingRole: null,
      isNegative: false,
      createdAt: new Date(),
    } as never);

    const result = (await action.execute({
      sessionId: "s1",
      memberId: staff.id,
      args: {},
    })) as { entries: unknown[] };

    expect(result.entries).toHaveLength(1);
  });

  it("[4] R9 硬门：干事（A）传 args.memberId=B（他人）→ 必须被拒", async () => {
    const { action, db } = buildContributionAction();
    const staffA = makeMember({ baseRole: "staff" });
    const staffB = makeMember({ baseRole: "staff" });
    db.members.push(staffA, staffB);

    await expect(
      action.execute({
        sessionId: "s1",
        memberId: staffA.id,
        args: { memberId: staffB.id },
      }),
    ).rejects.toThrow("你没有权限查看这个人的贡献度");
  });

  it("[5] R9 反向：部长（DH）查他人贡献度 → 允许（C-1 既有三档规则第③档）", async () => {
    const { action, db } = buildContributionAction();
    const deptHead = makeMember({ baseRole: "department_head" });
    const staffB = makeMember({ baseRole: "staff" });
    db.members.push(deptHead, staffB);
    db.ledgerEntries.push({
      id: randomUUID(),
      memberId: staffB.id,
      sourceType: "task",
      sourceTaskId: null,
      sourceHoldingTraceId: null,
      rawScore: 5,
      weightSnapshot: {},
      weightedScore: 5,
      qualityRating: null,
      ratingRole: null,
      isNegative: false,
      createdAt: new Date(),
    } as never);

    const result = (await action.execute({
      sessionId: "s1",
      memberId: deptHead.id,
      args: { memberId: staffB.id },
    })) as { entries: unknown[] };

    expect(result.entries).toHaveLength(1);
  });

  it("[6] R9 锚点：GLM 产出的 args.memberId 伪装成攻击者自己也无法绕过——真实身份取 context.memberId", async () => {
    // 场景：攻击者 A（干事）实际发消息，但 GLM（被诱导/幻觉）产出的
    // tool_call 参数里 args.memberId 填的是"受害者 B"的 id，试图让服务层
    // 把"查询范围"误当成"调用者身份"。只要 action 正确使用 context.memberId
    // （服务端解析、不可被 GLM 参数覆盖）作为 callerId，A 仍会被 C-1 现有
    // 三档规则拒绝查看 B 的数据——不因为参数里出现了 B 的 id 就被误判成
    // "B 在查自己"。
    const { action, db } = buildContributionAction();
    const attackerA = makeMember({ baseRole: "staff" });
    const victimB = makeMember({ baseRole: "staff" });
    db.members.push(attackerA, victimB);
    db.ledgerEntries.push({
      id: randomUUID(),
      memberId: victimB.id,
      sourceType: "task",
      sourceTaskId: null,
      sourceHoldingTraceId: null,
      rawScore: 99,
      weightSnapshot: {},
      weightedScore: 99,
      qualityRating: null,
      ratingRole: null,
      isNegative: false,
      createdAt: new Date(),
    } as never);

    await expect(
      action.execute({
        sessionId: "s1",
        memberId: attackerA.id, // 服务端解析的真实身份：攻击者 A
        args: { memberId: victimB.id }, // GLM 产出的查询目标：受害者 B
      }),
    ).rejects.toThrow("你没有权限查看这个人的贡献度");
  });

  // ---------------------------------------------------------------------
  // query_knowledge_items
  // ---------------------------------------------------------------------

  it("[7] 干事查询知识库：未发布且非本人创建的条目被过滤", async () => {
    const { action, db } = buildKnowledgeAction();
    const staff = makeMember({ baseRole: "staff" });
    const otherMember = makeMember({ baseRole: "staff" });
    db.members.push(staff, otherMember);
    db.knowledgeItems.push({
      id: randomUUID(),
      itemType: "sop",
      title: "他人未发布草稿",
      category: null,
      tags: null,
      feishuDocId: null,
      contentSummary: null,
      publishStatus: "draft",
      isImportant: false,
      reviewedByMemberId: null,
      createdByMemberId: otherMember.id,
      sourceTaskId: null,
      linkedProjectId: null,
      digestCoveredDate: null,
      digestExcludesPrivateChat: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as KnowledgeItem);

    const result = (await action.execute({
      sessionId: "s1",
      memberId: staff.id,
      args: {},
    })) as { items: unknown[] };

    expect(result.items).toHaveLength(0);
  });

  it("[8] 已发布条目对所有人可见", async () => {
    const { action, db } = buildKnowledgeAction();
    const staff = makeMember({ baseRole: "staff" });
    const author = makeMember({ baseRole: "staff" });
    db.members.push(staff, author);
    db.knowledgeItems.push({
      id: randomUUID(),
      itemType: "tutorial",
      title: "剪辑入门教程",
      category: null,
      tags: null,
      feishuDocId: "doc123",
      contentSummary: "从零开始学剪辑",
      publishStatus: "published",
      isImportant: false,
      reviewedByMemberId: null,
      createdByMemberId: author.id,
      sourceTaskId: null,
      linkedProjectId: null,
      digestCoveredDate: null,
      digestExcludesPrivateChat: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as KnowledgeItem);

    const result = (await action.execute({
      sessionId: "s1",
      memberId: staff.id,
      args: { keyword: "剪辑" },
    })) as { items: { title: string; feishuDocId?: string }[] };

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.title).toBe("剪辑入门教程");
    // 出参裁剪：不透传内部 feishuDocId 字段（PRD §7"不暴露内部字段名"）。
    expect(result.items[0]).not.toHaveProperty("feishuDocId");
  });
});
