// `DelegationService` 骨架测试 — 复用 `../test-support/fake-bot-db.ts` 的
// `makeFakeRepo<T>()` 通用测试替身（同 `orchestrator.spec.ts` 手法），不接入
// 真实 Postgres。覆盖：①create() 初值 ②transitionStatus() 接入状态机守卫
// （合法迁移落库 + 非法迁移抛错不落库）③scanTimedOutTargets() 时钟注入
// 双边界确定性分类。
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Delegation } from "./entities/delegation.entity";
import { DelegationService } from "./delegation.service";
import { IllegalDelegationStatusTransitionError } from "./delegation-state-machine";
import { makeFakeRepo } from "../test-support/fake-bot-db";

describe("DelegationService（骨架：create/transitionStatus/scanTimedOutTargets）", () => {
  let service: DelegationService;
  let store: Delegation[];

  beforeEach(async () => {
    store = [];
    const moduleRef = await Test.createTestingModule({
      providers: [
        DelegationService,
        { provide: getRepositoryToken(Delegation), useValue: makeFakeRepo<Delegation>(store) },
      ],
    }).compile();
    service = moduleRef.get(DelegationService);
  });

  it("create() 写入初值 status='initiated'，targetMemberId/targetSessionId 默认空", async () => {
    const created = await service.create({
      initiatorMemberId: "member-initiator-1",
      purposeText: "约周会时间",
      intentCategory: "meeting_scheduling",
      initiatorSessionId: "session-initiator-1",
      timeoutAt: new Date("2026-07-10T13:00:00Z"),
    });

    expect(created.status).toBe("initiated");
    expect(created.targetMemberId).toBeNull();
    expect(created.targetSessionId).toBeNull();
    expect(created.purposeText).toBe("约周会时间");
  });

  it("transitionStatus() 合法迁移：initiated -> contacting_target 落库并可被 findById 读回", async () => {
    const created = await service.create({
      initiatorMemberId: "member-initiator-1",
      targetMemberId: "member-target-1",
      purposeText: "约周会时间",
      intentCategory: "meeting_scheduling",
      initiatorSessionId: "session-initiator-1",
      targetSessionId: "session-target-1",
      timeoutAt: new Date("2026-07-10T13:00:00Z"),
    });

    const updated = await service.transitionStatus(created.id, "contacting_target");
    expect(updated.status).toBe("contacting_target");

    const reloaded = await service.findById(created.id);
    expect(reloaded.status).toBe("contacting_target");
  });

  it("transitionStatus() 非法迁移（订正红线 target_responded->executing）抛错且不落库", async () => {
    const created = await service.create({
      initiatorMemberId: "member-initiator-1",
      purposeText: "约周会时间",
      intentCategory: "meeting_scheduling",
      initiatorSessionId: "session-initiator-1",
      timeoutAt: new Date("2026-07-10T13:00:00Z"),
    });
    // 手工把快照推进到 target_responded（模拟已走过前置合法弧）。
    store[0].status = "target_responded";

    await expect(
      service.transitionStatus(created.id, "executing"),
    ).rejects.toThrow(IllegalDelegationStatusTransitionError);

    const reloaded = await service.findById(created.id);
    expect(reloaded.status).toBe("target_responded");
  });

  describe("scanTimedOutTargets() 时钟注入双边界分类", () => {
    it("timeoutAt 未到期 -> 两个列表均为空（不误报待提醒/待超时）", async () => {
      const created = await service.create({
        initiatorMemberId: "member-initiator-1",
        purposeText: "约周会时间",
        intentCategory: "meeting_scheduling",
        initiatorSessionId: "session-initiator-1",
        timeoutAt: new Date("2026-07-10T13:00:00Z"),
      });
      store[store.findIndex((d) => d.id === created.id)].status = "contacting_target";

      const now = new Date("2026-07-10T12:00:00Z");
      const result = await service.scanTimedOutTargets(now);
      expect(result.pendingReminder).toHaveLength(0);
      expect(result.pendingTimeout).toHaveLength(0);
    });

    it("timeoutAt 已到期且 remindedAt 为空 -> 归入 pendingReminder", async () => {
      const created = await service.create({
        initiatorMemberId: "member-initiator-1",
        purposeText: "约周会时间",
        intentCategory: "meeting_scheduling",
        initiatorSessionId: "session-initiator-1",
        timeoutAt: new Date("2026-07-10T13:00:00Z"),
      });
      const idx = store.findIndex((d) => d.id === created.id);
      store[idx].status = "contacting_target";
      store[idx].remindedAt = null;

      const now = new Date("2026-07-10T14:00:00Z");
      const result = await service.scanTimedOutTargets(now);
      expect(result.pendingReminder.map((d) => d.id)).toEqual([created.id]);
      expect(result.pendingTimeout).toHaveLength(0);
    });

    it("timeoutAt 已到期且 remindedAt 已置 -> 归入 pendingTimeout", async () => {
      const created = await service.create({
        initiatorMemberId: "member-initiator-1",
        purposeText: "约周会时间",
        intentCategory: "meeting_scheduling",
        initiatorSessionId: "session-initiator-1",
        timeoutAt: new Date("2026-07-10T13:00:00Z"),
      });
      const idx = store.findIndex((d) => d.id === created.id);
      store[idx].status = "contacting_target";
      store[idx].remindedAt = new Date("2026-07-10T13:30:00Z");

      const now = new Date("2026-07-10T14:00:00Z");
      const result = await service.scanTimedOutTargets(now);
      expect(result.pendingTimeout.map((d) => d.id)).toEqual([created.id]);
      expect(result.pendingReminder).toHaveLength(0);
    });
  });
});
