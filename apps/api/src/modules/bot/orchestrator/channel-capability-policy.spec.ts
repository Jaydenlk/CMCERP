// `channel-capability-policy.spec.ts` — W2 只读闸硬门单测。
//
// [1] 微信通道只看到允许清单里的只读工具，看不到写操作/高风险工具
// [2] 飞书通道（回归）：不裁剪，与裁剪前工具集合完全一致
// [3] 纵深防御：允许清单误登记了一个 high 风险工具名时仍被 riskLevel 拦截
// [4] 空 registry 不报错，微信/飞书均返回空数组
//
// mutation 自证操作记录（双向证据，见 `DELIVERY-W2.md`"mutation 自证"一节，
// 本文件内不打桩造假动作，实际操作为手工临时改动 `channel-capability-policy.ts`
// 源码重跑本文件观察变红，再还原重跑观察变绿）：
//   A. 掏空 `channel !== WECHAT_PERSONAL_CHANNEL` 判断（强制恒等分支）→ [1] 变红
//   B. 掏空允许清单过滤（`WECHAT_PERSONAL_ALLOWED_TOOLS.has` 恒 true）→ [1] 变红
//   C. 掏空 riskLevel 纵深防御（去掉 `action?.riskLevel === "low"` 判断）→ [3] 变红
import "reflect-metadata";
import { ActionRegistry, type AnyBotAction } from "./action-registry";
import { ChannelCapabilityPolicy, WECHAT_PERSONAL_ALLOWED_TOOLS } from "./channel-capability-policy";

function makeLowAction(name: string): AnyBotAction {
  return {
    name,
    riskLevel: "low",
    targetEntityType: "Test",
    description: `测试用只读工具 ${name}`,
    execute: async () => ({}),
  };
}

function makeHighAction(name: string): AnyBotAction {
  return {
    name,
    riskLevel: "high",
    targetEntityType: "Test",
    description: `测试用高风险工具 ${name}`,
    execute: async () => ({}),
    rollback: async () => {},
  };
}

/** 模拟"低风险但其实是写操作"的工具（如真实 create_task/update_task_progress），
 * 命名刻意不在允许清单里，验证按名单而非按 riskLevel 过滤。 */
function makeLowWriteAction(name: string): AnyBotAction {
  return makeLowAction(name);
}

describe("ChannelCapabilityPolicy（W2 只读闸）", () => {
  function buildRegistry(): ActionRegistry {
    const registry = new ActionRegistry();
    // 允许清单内的只读工具（真实场景对应 query_data/query_my_contribution/
    // query_knowledge_items）。
    registry.register(makeLowAction("query_data"));
    registry.register(makeLowAction("query_my_contribution"));
    registry.register(makeLowAction("query_knowledge_items"));
    // 允许清单外的写操作（riskLevel:'low' 但实际改库，真实场景对应
    // create_task/update_task_progress/request_equipment_borrow 等）。
    registry.register(makeLowWriteAction("create_task"));
    registry.register(makeLowWriteAction("update_task_progress"));
    // 允许清单外的高风险管理动作。
    registry.register(makeHighAction("publish_document"));
    registry.register(makeHighAction("delete_knowledge_item"));
    return registry;
  }

  it("[1] 微信通道只看到允许清单里的只读工具，写操作/高风险工具物理不可见", () => {
    const registry = buildRegistry();
    const tools = ChannelCapabilityPolicy.filterToolsForChannel("wechat_personal", registry);
    const names = tools.map((t) => t.name).sort();

    expect(names).toEqual(
      ["query_data", "query_knowledge_items", "query_my_contribution"].sort(),
    );
    // 显式断言写操作/高风险工具不在其中——直接对应任务书"构造微信通道尝试
    // 调用一个写操作工具 → 必须被拒/不可见"判据的"不可见"这一半。
    expect(names).not.toContain("create_task");
    expect(names).not.toContain("update_task_progress");
    expect(names).not.toContain("publish_document");
    expect(names).not.toContain("delete_knowledge_item");
  });

  it("[2] 飞书通道（回归）：不裁剪，工具集合与裁剪前完全一致", () => {
    const registry = buildRegistry();
    const before = registry.toToolDefinitions();
    const after = ChannelCapabilityPolicy.filterToolsForChannel("feishu", registry);
    expect(after.map((t) => t.name).sort()).toEqual(before.map((t) => t.name).sort());
    expect(after.length).toBe(before.length);
  });

  it("[2b] 钉钉/企微/web 通道同样不裁剪（非微信通道恒等）", () => {
    const registry = buildRegistry();
    const before = registry.toToolDefinitions().map((t) => t.name).sort();
    for (const channel of ["dingtalk", "wecom", "web"] as const) {
      const after = ChannelCapabilityPolicy.filterToolsForChannel(channel, registry);
      expect(after.map((t) => t.name).sort()).toEqual(before);
    }
  });

  it("[3] 纵深防御：允许清单误登记了一个 high 风险工具名时仍被 riskLevel 拦截", () => {
    const registry = new ActionRegistry();
    // 模拟允许清单未来被误改动混入 high 工具名的场景：先把 query_data
    // 注册为 high（模拟"有人把只读工具误标 high"或"清单常量被误改动"），
    // 断言即使工具名在允许清单里，riskLevel 校验仍会拦截。
    registry.register(makeHighAction("query_data"));
    const tools = ChannelCapabilityPolicy.filterToolsForChannel("wechat_personal", registry);
    expect(tools.map((t) => t.name)).not.toContain("query_data");
  });

  it("[4] 空 registry 不报错，微信/飞书均返回空数组", () => {
    const registry = new ActionRegistry();
    expect(ChannelCapabilityPolicy.filterToolsForChannel("wechat_personal", registry)).toEqual([]);
    expect(ChannelCapabilityPolicy.filterToolsForChannel("feishu", registry)).toEqual([]);
  });

  it("[6] 第2层可执行性闸：微信通道对未在允许清单里的工具名（模拟 GLM 幻觉/伪造 tool_call）返回不允许", () => {
    const registry = buildRegistry();
    expect(ChannelCapabilityPolicy.isToolCallAllowed("wechat_personal", "create_task", registry)).toBe(false);
    expect(ChannelCapabilityPolicy.isToolCallAllowed("wechat_personal", "publish_document", registry)).toBe(false);
    expect(ChannelCapabilityPolicy.isToolCallAllowed("wechat_personal", "query_data", registry)).toBe(true);
  });

  it("[7] 第2层可执行性闸：非微信通道恒允许（不裁剪既有飞书行为）", () => {
    const registry = buildRegistry();
    expect(ChannelCapabilityPolicy.isToolCallAllowed("feishu", "create_task", registry)).toBe(true);
    expect(ChannelCapabilityPolicy.isToolCallAllowed("feishu", "publish_document", registry)).toBe(true);
  });

  it("[8] 第2层可执行性闸：工具名根本未注册（纯伪造）→ 微信通道拒绝", () => {
    const registry = buildRegistry();
    expect(ChannelCapabilityPolicy.isToolCallAllowed("wechat_personal", "not_a_real_tool", registry)).toBe(
      false,
    );
  });

  it("[5] 允许清单常量本身不含任何写操作/高风险已知工具名（防止清单被误编辑扩大范围）", () => {
    const knownWriteOrHighToolNames = [
      "create_task",
      "update_task_progress",
      "request_equipment_borrow",
      "return_equipment",
      "submit_timetable_ocr",
      "confirm_timetable",
      "generate_document",
      "dispatch_task_invitation",
      "generate_handoff_packet",
      "publish_document",
      "delete_knowledge_item",
    ];
    for (const name of knownWriteOrHighToolNames) {
      expect(WECHAT_PERSONAL_ALLOWED_TOOLS.has(name)).toBe(false);
    }
  });

  // -------------------------------------------------------------------
  // 【第0层：委托可达性闸】isDelegationAllowedForChannel（W2 返修
  // AUDIT-W2-SOL.md §1 CONFIRMED，W-DELIVERY §9.4 补齐纯函数单测——此前
  // 该判据只在 orchestrator.wechat-channel.spec.ts [9]/[10] 经完整
  // handleMessageReceive() 链路间接覆盖，本文件补一条直接对该纯函数逐个
  // 已知 channel 值断言，缩小失败定位面。
  // -------------------------------------------------------------------
  describe("isDelegationAllowedForChannel", () => {
    it("[9] wechat_personal（只读通道）→ 拒绝，委托子系统不可达", () => {
      expect(ChannelCapabilityPolicy.isDelegationAllowedForChannel("wechat_personal")).toBe(false);
    });

    it("[10] feishu/dingtalk/wecom（既有可写通道）→ 均放行，行为不受本闸影响", () => {
      for (const channel of ["feishu", "dingtalk", "wecom"] as const) {
        expect(ChannelCapabilityPolicy.isDelegationAllowedForChannel(channel)).toBe(true);
      }
    });
  });
});
