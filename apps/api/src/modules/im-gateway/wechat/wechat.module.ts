// `wechat/` 子模块装配 — W1 微信个人号 ClawBot 网关基建。
//
// **本卡边界**（任务书"只建骨架，不做对话"）：本模块只到"消息被归一化+
// 发送者身份可查+落库/记日志"为止，不接 `bot/orchestrator/`（GLM 调用/
// tool_calls 路由/风险分级），接入是 W2/W3 的范围。
//
// **为什么不是 `ImGatewayModule` 的一部分、也不修改该文件**：`ImGatewayModule`
// 在 `app.module.ts` 里是**无条件**加载的顶层 import（`imports: [LlmModule,
// ImGatewayModule, ...persistenceImports]`，不受 `isPersistenceConfigured`
// 开关控制），这是为了让 `health.spec.ts` 那条"整个 AppModule 离线可装配、
// 不需要真实 Postgres/Redis"的基线测试在无 DB 环境下仍能通过（见
// `app.module.ts` 头部注释第 4 点）。本模块需要真实 `TypeOrmModule.forFeature(
// [MemberWechatBinding, Member, RoleAssignment])`（`WechatBindingService`/
// `WechatAdapter`/`VisibilityGuard` 都要注入 Repository），若挂进
// `ImGatewayModule` 会把 DB 依赖泄露进无条件加载路径，在无 DB 环境下会让
// `TypeOrmModule.forFeature()` 因找不到已装配的连接而在 DI 阶段报错，
// 直接打穿 `health.spec.ts` 这条现有基线回归（真实风险，非假设）。
// 因此本模块改为独立注册进 `app.module.ts` 的 `PERSISTENT_DOMAIN_MODULES`
// 数组（与 `OrgModule`/`BotModule`/`AnnouncementModule` 等同一装配方式，
// 只在 `DATABASE_URL`/`REDIS_URL` 均配置时才加载）——`im-gateway.module.ts`
// 本身**完全不改动**，是比"只加一行 provider"更彻底的撞车规避（4F 分支
// 正在改该文件，见任务书"撞车避让"一节），也更安全（不引入上述真实回归
// 风险）。`ImChannelName` 联合类型的扩展（新增 `"wechat_personal"`）仍按
// 任务书要求落在 `im-channel-adapter.interface.ts`——那是纯类型声明，不涉及
// 运行期模块装配，不受本节讨论影响。
//
// `MESSAGE_DEDUP_STORE`：复用既有 `RedisMessageDedupStore` 实现类（不重新
// 设计去重存储，去重键与飞书/钉钉/企微完全独立命名空间 `wechat:msg:*`），
// 但**本模块内单独 provide 一份**而非依赖 `ImGatewayModule` 导出——同一原因
// （避免修改该文件、避免引入跨模块的隐式加载顺序假设）。两份实例各自
// `lazyConnect` 到同一个 `REDIS_URL`，Redis 服务端视角下去重语义完全一致
// （去重的原子性由 Redis `SET NX` 保证，与客户端是否共享同一个 JS 实例无关）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { ManagedRedisClient } from "../../../infrastructure/managed-redis-client";
import { MESSAGE_DEDUP_STORE, RedisMessageDedupStore } from "../message-dedup.store";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import { WechatApiClient } from "./wechat-api.client";
import { WECHAT_REDIS_CLIENT, WechatBindSessionStore } from "./wechat-bind-session.store";
import { WechatBindingController } from "./wechat-binding.controller";
import { WechatBindingService } from "./wechat-binding.service";
import { WechatLongpollWorkerService } from "./wechat-longpoll-worker.service";
import { WechatPollLeaseService } from "./wechat-poll-lease.service";
import { WechatAdapter } from "./wechat.adapter";

@Module({
  imports: [TypeOrmModule.forFeature([MemberWechatBinding, Member, RoleAssignment])],
  controllers: [WechatBindingController],
  providers: [
    WechatApiClient,
    WechatPollLeaseService,
    WechatBindingService,
    WechatLongpollWorkerService,
    WechatAdapter,
    { provide: MESSAGE_DEDUP_STORE, useClass: RedisMessageDedupStore },
    {
      provide: WECHAT_REDIS_CLIENT,
      useFactory: () => new ManagedRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379"),
    },
    WechatBindSessionStore,
  ],
  exports: [WechatAdapter, WechatBindingService],
})
export class WechatModule {}
