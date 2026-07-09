// `delegation-mock-parser.ts` 单测 — 委托意图检测/目标抽取 + A 回应解析。
import { parseDelegationIntent, parseDelegationTargetResponse } from "./delegation-mock-parser";

describe("parseDelegationIntent（委托意图检测 + 目标/事由抽取）", () => {
  it("命中「帮我去找X约Y」结构，正确抽取目标人与事由", () => {
    const result = parseDelegationIntent("帮我去找张三约一下周会时间");
    expect(result.isDelegationIntent).toBe(true);
    expect(result.targetName).toBe("张三");
    expect(result.purposeText).toBe("周会时间");
  });

  it("命中「去找X问Y」结构", () => {
    const result = parseDelegationIntent("去找李四问一下拍摄设备还回来了没");
    expect(result.isDelegationIntent).toBe(true);
    expect(result.targetName).toBe("李四");
    expect(result.purposeText).toBe("拍摄设备还回来了没");
  });

  it("普通对话（无委托触发词）不命中", () => {
    const result = parseDelegationIntent("帮我查一下今天的排班");
    expect(result.isDelegationIntent).toBe(false);
    expect(result.targetName).toBe("");
    expect(result.purposeText).toBe("");
  });

  it("有触发词但缺目标人（触发词紧跟动词）不命中", () => {
    const result = parseDelegationIntent("去找约个时间");
    expect(result.isDelegationIntent).toBe(false);
  });
});

describe("parseDelegationTargetResponse（A 在委托上下文中的自然语言回应解析，docs/09 D4）", () => {
  it("回应含具体星期时段（周四下午）→ resolved=true", () => {
    const result = parseDelegationTargetResponse("周四下午可以", "约周会时间");
    expect(result.resolved).toBe(true);
    expect(result.summary).toContain("周四下午");
  });

  it("回应含具体时刻（15:00）→ resolved=true", () => {
    const result = parseDelegationTargetResponse("15:00没问题", "约周会时间");
    expect(result.resolved).toBe(true);
  });

  it("回应为婉拒（不方便）→ resolved=true（结论明确：拒绝，无需空转追问）", () => {
    const result = parseDelegationTargetResponse("这周不太方便", "约周会时间");
    expect(result.resolved).toBe(true);
    expect(result.summary).toContain("婉拒");
  });

  it("回应模糊无时间信息 → resolved=false，附带追问文案", () => {
    const result = parseDelegationTargetResponse("再说吧", "约周会时间");
    expect(result.resolved).toBe(false);
    expect(result.followUpQuestion).toContain("约周会时间");
  });
});
