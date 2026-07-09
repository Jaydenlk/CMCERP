// `delegation/` 模块装配 — 与 `../bot.module.ts`/`../../task/task.module.ts`
// 同样的接入约定（见 `task.module.ts` 头部注释）：本任务（T48a）**刻意未**
// 把 `DelegationModule` 注册进 `apps/api/src/app.module.ts` 或
// `../bot.module.ts`——T48a 范围仅为地基（实体+状态机守卫+迁移+
// repository/service 骨架），委托编排业务逻辑（docs/09 §3.3/§3.4：发起/
// 外呼/收集/解析/回报/超时/落地）与主动外呼能力属于 T48b 范围，接线
// （`BotModule.imports` 追加 `DelegationModule`）留给 T48b 或 leader 集成阶段
// 处理，避免多个并行任务同时改同一份 `bot.module.ts`/`app.module.ts` 产生
// 冲突（worktree 纪律显式要求改动最小化）。
//
// 本文件在本 worktree 内已临时接线进 `app.module.ts` 跑过一次真实 boot 自证
// DI 不报错（`verify-backend-card` 技能 §2.6 要求），验证完成后已从
// `app.module.ts` 移除该临时接线，恢复"本卡不改 app.module.ts"的 worktree
// 纪律；过程与命令输出见任务交付报告。
//
// `DelegationService` 需要 `TypeOrmModule.forFeature([Delegation])` 真实注入
// Repository；`Delegation` 实体的三个 FK 关系（`Member`/`ConversationSession`/
// `BotActionLog`）在真实 DI 图中要求这三个实体的元数据也已被加载——本模块
// 不重复注册它们（`forFeature` 不需要为"仅被 FK 引用、不在本模块内直接注入
// Repository"的关联实体重复声明，TypeORM 元数据由全局 `ALL_ENTITIES`/
// `TypeOrmModule.forRoot()` 统一加载，参照 `bot.module.ts` 只为"本模块内会
// 注入 Repository<X>"的实体声明 `forFeature`，同一装配习惯）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Delegation } from "./entities/delegation.entity";
import { DelegationService } from "./delegation.service";

@Module({
  imports: [TypeOrmModule.forFeature([Delegation])],
  providers: [DelegationService],
  exports: [DelegationService],
})
export class DelegationModule {}
