// `ChannelCapabilityPolicy` — W2（docs/26 §5 生活化只读接入大脑，docs/16
// §4.1 数据流第2步"ChannelCapabilityPolicy 裁剪本轮工具（GLM 看不到不允许
// 的工具）"）新增。现状代码核实结论（`DELIVERY-W2.md`"前置核实"一节）：
// `bot/orchestrator/` 此前**不存在**任何按 `imChannel` 裁剪工具可见性的
// 机制——`OrchestratorService.handleMessageReceive()` 此前恒定把
// `registry.toToolDefinitions()` 的**全部**已注册工具（含写操作/高风险
// 管理动作）传给 GLM，不区分发起会话来自哪个 IM 渠道。docs/16 §4.1 明确
// "同脑不同权"是硬闸而非提示词约束（"不靠提示词"，docs/16 §3 标题原文），
// 本文件是该硬闸的落地——GLM 物理上拿不到不该看见的工具名/参数 schema，
// 不是"GLM 看到了但被提示词劝阻不要调用"。
//
// **为什么是允许清单（allowlist）而非按 `riskLevel` 的黑名单**：现状
// `BotActionRiskLevel` 只有 `"low"|"high"` 二值（docs/26 §0 第2条已记录这个
// 落差），但已注册的 `low` 风险工具里混杂着大量**写操作**——
// `create_task`/`update_task_progress`/`request_equipment_borrow`/
// `return_equipment`/`submit_timetable_ocr`/`confirm_timetable`/
// `generate_document` 全部声明 `riskLevel:'low'`（因为"只影响本人、可撤销"，
// 见 `action-registry.ts` 头部 rubric(c)），若按 `riskLevel !== 'high'` 过滤，
// 会把这些写工具错误地开放给微信通道——直接违反本卡任务书"写操作工具一律
// 不开放给微信通道"的红线。因此本文件采用**显式允许清单**：只有清单里
// 逐个登记的只读工具名，才对 `wechat_personal` 通道可见；新增只读工具必须
// 显式加入清单才会对微信可见（fail-closed 默认不可见，而非"非 high 即可见"
// 的 fail-open 假设）。
//
// **纵深防御**：即使允许清单未来被误改动混入一个 `riskLevel:'high'` 的
// 工具名，`filterToolsForChannel()` 仍会用 `registry.get(name)?.riskLevel`
// 二次拦截——两层判据独立生效，任一层被掏空，mutation 测试均可观察到
// （见 `channel-capability-policy.spec.ts` mutation 自证）。
import type { ImChannelName } from "../../im-gateway/im-channel-adapter.interface";
import type { ToolDefinition } from "../../llm/llm.provider.interface";
import type { ActionRegistry, AnyBotAction } from "./action-registry";

/** W-D1（docs/26）拍板结果：微信个人号 ClawBot 通道标识符，与
 * `im-channel-adapter.interface.ts` `ImChannelName` 定义保持字面量同源。 */
export const WECHAT_PERSONAL_CHANNEL: ImChannelName = "wechat_personal";

/**
 * 微信个人号通道允许可见的只读工具白名单（W2 范围：docs/26 §5"生活化 v1
 * 清单"只读部分，任务书明确范围"查任务/课表/设备可用性/贡献/知识库"）：
 * - `query_data`：既有 T31 工具，覆盖 member_availability（课表/空闲）/
 *   equipment_location・material_location（设备可用性，出参已裁剪不含
 *   借用人字段，见 `query-data.action.ts` 头部注释）/my_tasks（我的任务）/
 *   project_progress，四类均为纯读聚合，`riskLevel:'low'`，直接复用不新增
 *   查询逻辑。
 * - `query_my_contribution`：W2 新增，复用 `ContributionService.getLedger()`
 *   既有三档可见性（干事只见自己/DH+ 可查他人），见
 *   `actions/wechat-lifestyle/query-my-contribution.action.ts`。
 * - `query_knowledge_items`：W2 新增，复用 `KnowledgeService.listItems()`
 *   既有 `canView()` 可见性过滤，见
 *   `actions/wechat-lifestyle/query-knowledge-items.action.ts`。
 *
 * 明确排除（docs/26 §5.5"明确禁止"第1条 + 本卡任务书"不含写/确认"）：
 * 值班排班查询与提醒 ack（产品语义未拍板，docs/26 §5 STOP 条件第1条）、
 * 徽章查询（任务书未点名，避免范围蔓延）——均不在本清单，留待后续卡拍板。
 */
export const WECHAT_PERSONAL_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  "query_data",
  "query_my_contribution",
  "query_knowledge_items",
]);

export class ChannelCapabilityPolicy {
  /**
   * 单一判据入口（第1层"GLM 看不看得到"与第2层"orchestrator 执不执行"
   * 共用同一函数，不允许两处各写一份可能漂移的判断逻辑）：某个已注册
   * action 是否允许在该 `imChannel` 下可见/可执行。
   */
  private static isActionAllowed(
    channel: ImChannelName,
    action: AnyBotAction | undefined,
  ): boolean {
    if (channel !== WECHAT_PERSONAL_CHANNEL) {
      return true;
    }
    if (!action) {
      return false;
    }
    if (!WECHAT_PERSONAL_ALLOWED_TOOLS.has(action.name)) {
      return false;
    }
    // 纵深防御：允许清单之外还要求 riskLevel 确实是 low，见文件头注释
    // "纵深防御"一节。
    return action.riskLevel === "low";
  }

  /**
   * 【第1层：可见性】按 `imChannel` 裁剪 `registry.toToolDefinitions()`
   * 输出（docs/16 §4.1 数据流第2步的直接落地），决定"这轮传给 GLM 的
   * function-calling schema 里有没有这个工具"。`wechat_personal` 之外的
   * 既有通道（feishu/dingtalk/wecom/web）原样返回全部工具、不裁剪——
   * docs/26 §5.5 第4条"禁止 ChannelCapabilityPolicy 引入后改变飞书通道
   * 现有行为"，本方法对非微信通道是纯粹的恒等函数，`orchestrator.spec.ts`
   * 既有全部飞书用例因此不受影响（回归证据见 `DELIVERY-W2.md`）。
   */
  static filterToolsForChannel(
    channel: ImChannelName,
    registry: Pick<ActionRegistry, "toToolDefinitions" | "get">,
  ): ToolDefinition[] {
    return registry
      .toToolDefinitions()
      .filter((tool) => this.isActionAllowed(channel, registry.get(tool.name)));
  }

  /**
   * 【第2层：可执行性，纵深防御】GLM（或任何伪造/幻觉出的 tool_call）
   * 产出了一个不在第1层允许清单里的工具名时，`routeToolCalls()` 执行前
   * 的第二道闸——不依赖"GLM 不会调用它没看过的工具"这一假设（真实 GLM
   * function-calling 通常如此，但 mock/replay provider、被提示词注入
   * 诱导的场景、未来 provider 实现差异均不应被信任为唯一防线，同
   * `orchestrator.service.ts` 一贯"不直接信任 GLM 判断"的设计哲学）。
   * 命中即物理拒绝执行，不静默降级、不部分放行。
   */
  static isToolCallAllowed(
    channel: ImChannelName,
    actionName: string,
    registry: Pick<ActionRegistry, "get">,
  ): boolean {
    return this.isActionAllowed(channel, registry.get(actionName));
  }

  /**
   * 【第0层：委托可达性闸】W2 返修（sol+sonnet 对抗审计
   * `wt\w2\AUDIT-W2-SOL.md` §1 CONFIRMED 绕过）：T48b 委托子系统
   * （`DelegationHooks`）是独立于 action registry 的写操作入口——
   * `handleInitiatorMessage()` 命中委托触发词（纯关键字匹配，不经 GLM/
   * tool-calling）即会对 `Delegation` 表发起真实写入，`tryRouteAsDelegation
   * Target()`/`handleInitiatorMessage()` 两个钩子在
   * `OrchestratorService.handleMessageReceive()` 里都在
   * `filterToolsForChannel()`/`isToolCallAllowed()`（上面 §1/§2 两层闸）
   * 生效**之前**被调用，完全绕开这两层闸的覆盖范围——不是"裁剪工具可见性"
   * 能防住的路径，需要在 `delegationHooks` 调用点本身单独设闸。
   *
   * 只读通道（当前唯一值 `wechat_personal`）无条件禁止触发委托：委托无论
   * 走哪个分支（0/≥2 姓名命中直接建 `Delegation` 记录、恰好 1 个命中还会
   * 因 `event.channel="wechat_personal"` 传入只认 feishu/dingtalk/wecom
   * 三值的 `im_account_channel_enum` 列查询而抛未捕获异常）都是写操作/
   * 不稳定操作，与"只读"定义直接冲突。
   */
  static isDelegationAllowedForChannel(channel: ImChannelName): boolean {
    return channel !== WECHAT_PERSONAL_CHANNEL;
  }
}
