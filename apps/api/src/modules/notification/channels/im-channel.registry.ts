// IM 渠道适配器登记表 — notification 模块消费 `im-gateway/` 渠道能力的**唯一**
// 落点（《架构》§3.2/§3.6 判据："`notification/` 模块只允许依赖
// `ImChannelAdapter` 接口类型，不允许 import 任何具体渠道的 SDK 类型"）。
//
// 说明：本文件在组装期（`notification.module.ts`）需要引用 `im-gateway/`
// 导出的具体适配器类（如 `FeishuAdapter`）以完成依赖注入接线——这与
// `bot/orchestrator/` 未来消费 `ImGatewayModule` 的方式同构，属于"组合根"
// 场景，不违反判据；判据真正禁止的是**业务逻辑代码**（本文件之外的
// `notification.service.ts`/`rules-engine/`/`escalation/` 等）import 具体
// 渠道 SDK 类型或跨渠道实现类——它们全部只经由本文件导出的
// `ImChannelRegistry`（值类型为 `ImChannelAdapter` 接口）取用适配器实例，
// 对渠道差异完全无感知。`feishu`/`dingtalk`/`wecom` 三键均已在
// `notification.module.ts` 接线绑定各自真实适配器（T08/T37）；某渠道运行期
// 缺凭证时由该适配器自身 fail-closed 返回失败结果（如
// `MISSING_CREDENTIALS`），不是本注册表层面"键不存在"，路由逻辑对此按
// "该次发送失败"处理，自动跳到 `channelsInOrder` 的下一个候选，不报错。
import type {
  ImChannelAdapter,
  ImChannelName,
} from "../../im-gateway/im-channel-adapter.interface";

export type ImChannelRegistry = Partial<Record<ImChannelName, ImChannelAdapter>>;

export const IM_CHANNEL_REGISTRY = Symbol("IM_CHANNEL_REGISTRY");
