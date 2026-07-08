# T20 断点续跑坐标

分支：`task/t20`（自 dev@9b20953 切出）
worktree：`E:\Agent program\CMC_ERP\wt\t20`

## 已完成
- [x] 读 01-行为纪律/02-执行手册/06-任务拆分与任务卡 T20 卡全文
- [x] 侦察：数据模型§8、架构§5危险区、接口§3.6、PRD§4.6/§4.2.5
- [x] 侦察：handoff(T16)/task(T11/T12)/privacy(T04) 既有模块风格全面调研（含后台 general-purpose agent 核实）
- [x] `pnpm install --prefer-offline` 完整通过（637 packages，0 ERR）
- [x] 四实体：ContributionLedgerEntry/ContributionWeightConfig/Badge/MemberBadge
- [x] `scoring.ts` 危险区计分引擎（纯函数，同 task-state-machine.ts 设计原则）
- [x] `contribution-scoring.spec.ts` 13条全绿（TDD：先RED后GREEN，commit 2b0af0f）

## 全部完成，任务 PASS
- [x] 迁移 `1783110000000-create-contribution.ts`（4表+3枚举，gen_random_uuid，down严格反依赖序）+ `entities.ts` 登记
- [x] `contribution.service/controller/module.ts` + `contribution-http-error.util.ts` + DTO（《接口》§3.6 七端点全部落地）
- [x] 接入 `app.module.ts`（persistenceImports）
- [x] `contribution.spec.ts` 14条全绿（REST层，覆盖§3.6七端点正常/异常要点）
- [x] gates.mjs：锚定27条 + 全量回归294条，GATES_RESULT_JSON pass:true
- [x] verify-migration.mjs --reverts 1：MIGVERIFY_RESULT_JSON pass:true
- [x] 真实boot（disposable PG+Redis容器）+ curl 401 证据（无DI报错，ContributionController路由全部映射成功）
- [x] `DELIVER-T20.md` 已写（含全部证据原文、关键设计决定留痕、开发原则五条自查）

分支 head：见 `git log --oneline -1`（task/t20）。leader 另派审计，本实现 agent 不自行合并 dev。

## 验证坐标
- 锚定：`pnpm --filter api test -- --config apps/api/jest.config.ts --testPathPattern="(contribution|contribution-scoring)\.spec\.ts$"`
- gates: `node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod "(contribution|contribution-scoring)\.spec\.ts$" --expect <N> --regress-min 267`
- migverify: `node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --reverts 1`

## 关键设计决定（留痕，供审计）
- scoring.ts 采用纯函数（非 @Injectable service）——参照 `task/task-state-machine.ts` 同为《架构》§5 危险区文件的既有先例，DB访问归 contribution.service.ts
- 计分公式：加权分=原始分×四维权重连乘（PRD§4.6字面"难度×质量×时效×角色加权"），未发明任何具体数值权重，权重取值来自 ContributionWeightConfig 运行时配置
- 合理拒绝判据默认从严：isReasonableDecline 仅 true 时豁免负面统计，null（未判定）/false 均计入负面
- 接力段落原始分来源：按该段持有时长（小时）计，因为接力段落本身无独立难度/质量输入字段（质量维度留给 qualityRating 由审核人事后补录）
