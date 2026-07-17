// `delegation-mock-parser.ts` 单测 — 委托意图检测/目标抽取 + A 回应解析。
import {
  MAX_PURPOSE_TEXT_LENGTH,
  MAX_TARGET_RESPONSE_LENGTH,
  parseDelegationIntent,
  parseDelegationTargetResponse,
} from "./delegation-mock-parser";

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

  // -------------------------------------------------------------------
  // 安全修复（跨用户委托会话注入漏洞，2026-07-17，见
  // DELIVERY-SEC-INJECT.md）：purposeText 长度上限，显式截断（不静默）。
  // -------------------------------------------------------------------
  it("安全修复：purposeText 超过 MAX_PURPOSE_TEXT_LENGTH → 显式截断并追加可见的'已截断'标记", () => {
    const overlong = "问".repeat(MAX_PURPOSE_TEXT_LENGTH + 50);
    const result = parseDelegationIntent(`帮我去找张三问${overlong}`);
    expect(result.isDelegationIntent).toBe(true);
    // 截断后长度 = 上限 + 标记长度，明显短于原文（不是"看起来一样长"的静默截断）。
    expect(result.purposeText.length).toBeLessThan(overlong.length);
    expect(result.purposeText).toContain("已截断");
    expect(result.purposeText.startsWith("问".repeat(MAX_PURPOSE_TEXT_LENGTH))).toBe(true);
  });

  it("安全修复：purposeText 未超过上限时原样保留，不追加截断标记", () => {
    const result = parseDelegationIntent("帮我去找张三约一下周会时间");
    expect(result.purposeText).toBe("周会时间");
    expect(result.purposeText).not.toContain("已截断");
  });

  it("安全修复：purposeText 恰好等于上限长度时不截断（边界值）", () => {
    const exact = "问".repeat(MAX_PURPOSE_TEXT_LENGTH);
    const result = parseDelegationIntent(`帮我去找张三问${exact}`);
    expect(result.purposeText).toBe(exact);
    expect(result.purposeText).not.toContain("已截断");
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

  // -------------------------------------------------------------------
  // 安全修复（B→A 跨用户委托会话注入，2026-07-18，见
  // DELIVERY-G50-B2A.md，必做①"给 parsed.summary 写入路径加长度上限"）：
  // 此前 B（委托目标）的完整原文无长度限制地拼进 summary。
  // -------------------------------------------------------------------
  it("安全修复：B 的回应原文超过 MAX_TARGET_RESPONSE_LENGTH → summary 显式截断并追加可见的'已截断'标记（命中时间表达式分支）", () => {
    const overlong = `周四下午${"注".repeat(MAX_TARGET_RESPONSE_LENGTH + 50)}`;
    const result = parseDelegationTargetResponse(overlong, "约周会时间");
    expect(result.resolved).toBe(true);
    expect(result.summary.length).toBeLessThan(overlong.length);
    expect(result.summary).toContain("已截断");
    // 匹配仍在完整原文上进行——截断只影响展示，不影响是否命中 resolved。
    expect(result.summary).toContain("已给出时间");
  });

  it("安全修复：B 的回应原文超过 MAX_TARGET_RESPONSE_LENGTH → summary 显式截断（命中婉拒分支）", () => {
    const overlong = `这周不方便${"啊".repeat(MAX_TARGET_RESPONSE_LENGTH + 50)}`;
    const result = parseDelegationTargetResponse(overlong, "约周会时间");
    expect(result.resolved).toBe(true);
    expect(result.summary.length).toBeLessThan(overlong.length);
    expect(result.summary).toContain("已截断");
    expect(result.summary).toContain("婉拒");
  });

  it("安全修复：B 的回应原文未超过上限时原样保留在 summary 里，不追加截断标记", () => {
    const result = parseDelegationTargetResponse("周四下午可以", "约周会时间");
    expect(result.summary).not.toContain("已截断");
    expect(result.summary).toContain("周四下午可以");
  });
});
