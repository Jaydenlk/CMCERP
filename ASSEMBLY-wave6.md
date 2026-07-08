# ASSEMBLY-wave6 装配修复报告

集成分支：`integration/wave6`，修复前 HEAD `60259f105b69d9628bc353e12b581f0329e18a5b`
（= `INTEGRATION-wave6.md` 记录的集成终态）。dev 指针未动（仍 `4b0b271`）。

任务来源：`INTEGRATION-wave6.md` §4/§5 定位的两类真实装配缺陷——
A. `ApprovalModule` DI 供给缺口（真实 boot 报 `UnknownDependenciesException`）；
B. `HandoffModule`/`ProjectModule` 未接入 `app.module.ts`。

---

## 1. 改了哪些文件 + 为什么

### 1.1 `apps/api/src/modules/approval/approval.module.ts`（修 A）

**根因确认**（读源码核实，与集成报告一致）：`ApprovalController`
（`approval.controller.ts` line 26）用 `@UseGuards(JwtAuthGuard, VisibilityGuard)`；
`VisibilityGuard`（`modules/privacy/guards/visibility.guard.ts` line 46-53）构造函数
`@InjectRepository(Member)` + `@InjectRepository(RoleAssignment)`。`ApprovalModule`
原 `imports` 只有 `TypeOrmModule.forFeature([ApprovalRecord])` + `PrivacyModule`；
读 `privacy.module.ts` 确认其 `exports` 只有
`[PrivacyService, VisibilityGuard, AuditInterceptor]`（line 58），**不导出**
`Member`/`RoleAssignment` 的 repository token（`TypeOrmModule.forFeature` 结果不会被
自动 re-export）。对照 `task.module.ts`（line 43-54）：`TaskModule` 同样用
`VisibilityGuard`，做法是自己在 `TypeOrmModule.forFeature([...])` 里显式重复注册
`Member`/`RoleAssignment`。

**修法**：`ApprovalModule.imports` 补
`TypeOrmModule.forFeature([Member, RoleAssignment, ApprovalRecord])`（新增 `Member`/
`RoleAssignment` 两个 entity import + 对应 TypeORM 注册，`PrivacyModule` import 保留
不动，供 `VisibilityGuard`/`PrivacyService` 本身）。只补 DI 供给，未改
`ApprovalController`/`ApprovalService`/状态机任何业务逻辑。

### 1.2 `apps/api/src/app.module.ts`（修 B）

比照既有 `TimetableModule`/`TaskModule` 接线手法：
- import 语句区新增 `HandoffModule`（`./modules/handoff/handoff.module`）、
  `ProjectModule`（`./modules/project/project.module`）。
- `persistenceImports` 数组（仅在 `DATABASE_URL`+`REDIS_URL` 均配置时生效的持久化
  装配分支）尾部追加 `HandoffModule`、`ProjectModule`，与 `AuthModule`/
  `PrivacyModule`/`OrgModule`/`TimetableModule`/`TaskModule` 同一数组、同一装配时机。

**接线后 DI 自足性核实**（未额外修复，因为本来就自足）：读
`handoff.module.ts`/`project.module.ts` 源码确认二者**已自行**
`TypeOrmModule.forFeature([Member, RoleAssignment, Task, ...])`（分别在各自模块内
显式注册），不依赖 `PrivacyModule`/`TaskModule` 透传，接线后未暴露与 A 同类的 DI
缺陷——已用真实 boot 验证（见下）。

---

## 2. 验证过程

### 2.1 gates.mjs（lint + tsc + 全量回归）

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"全量回归(≥245)","pass":true,"key":"Tests:       245 passed, 245 total"}]}
```

245/245，0 skip，0 fail，与集成终态计数完全一致（DI 补给+接线未改变测试数）。

### 2.2 真实启动（boot）

复用已在跑的 `wire1-postgres-1`（postgres:15, 5432）/`wire1-redis-1`（redis:7,
6379）容器（凭据 `mediahub:mediahub`），未新建容器。`pnpm --filter api build`
tsc 编译无报错。用临时环境变量覆盖启动（未改动仓库 `.env` 文件本身）：

```
JWT_SECRET=<临时值> DATABASE_URL=postgresql://mediahub:mediahub@localhost:5432/mediahub REDIS_URL=redis://localhost:6379 node apps/api/dist/main.js
```

boot 日志关键行（无任何 `UnknownDependenciesException`/`Entity metadata ... not found`）：

```
[InstanceLoader] HandoffModule dependencies initialized +2ms
[InstanceLoader] TimetableModule dependencies initialized +0ms
[InstanceLoader] ApprovalModule dependencies initialized +0ms
[InstanceLoader] ProjectModule dependencies initialized +0ms
[InstanceLoader] AuthModule dependencies initialized +0ms
[InstanceLoader] PrivacyModule dependencies initialized +0ms
[InstanceLoader] OrgModule dependencies initialized +0ms
[InstanceLoader] TaskModule dependencies initialized +0ms
...
[RoutesResolver] ApprovalController {/api/v1/approvals}: +0ms
[RouterExplorer] Mapped {/api/v1/approvals, GET} route +0ms
[RoutesResolver] HandoffController {/api/v1}: +0ms
[RouterExplorer] Mapped {/api/v1/tasks/:id/handoff, POST} route +0ms
[RouterExplorer] Mapped {/api/v1/tasks/:id/handoff-packets, GET} route +0ms
[RouterExplorer] Mapped {/api/v1/handoff-packets/:id/acknowledge, POST} route +0ms
[RouterExplorer] Mapped {/api/v1/tasks/:id/holding-trace, GET} route +0ms
[RoutesResolver] ProjectController {/api/v1/projects}: +0ms
[RouterExplorer] Mapped {/api/v1/projects, POST} route +0ms
[RouterExplorer] Mapped {/api/v1/projects, GET} route +0ms
[RouterExplorer] Mapped {/api/v1/projects/:id, GET} route +1ms
[RouterExplorer] Mapped {/api/v1/projects/:id, PATCH} route +0ms
[RouterExplorer] Mapped {/api/v1/projects/:id/members, POST} route +0ms
[RouterExplorer] Mapped {/api/v1/projects/:id/members/:memberId, DELETE} route +0ms
[RouterExplorer] Mapped {/api/v1/projects/:id/close, POST} route +0ms
[NestApplication] Nest application successfully started +7ms
```

六波既有控制器（HealthController/AuthController/PrivacyController/OrgController/
TimetableController/TaskController）与新增 ApprovalController/HandoffController/
ProjectController 均已挂载，无一遗漏。

`/health` 探活确认进程真实在监听：`curl http://localhost:3000/health` → `200`。

### 2.3 三组路由 curl 原始输出（未带 token，均期望 401）

```
=== approvals (GET /api/v1/approvals) ===
{"error":{"code":"UNAUTHENTICATED","message":"登录状态过期了，重新登录一下"}}
HTTP_STATUS:401

=== handoff (POST /api/v1/tasks/00000000-0000-0000-0000-000000000000/handoff) ===
{"error":{"code":"UNAUTHENTICATED","message":"登录状态过期了，重新登录一下"}}
HTTP_STATUS:401

=== project (GET /api/v1/projects) ===
{"error":{"code":"UNAUTHENTICATED","message":"登录状态过期了，重新登录一下"}}
HTTP_STATUS:401
```

三组均 401（非 404），证明三个新控制器路由确已真实挂载并进入 Guard 鉴权链路。

启动验证完毕后已 `taskkill` 关闭 api 进程（复验 `curl --max-time 3 http://localhost:3000/health`
→ `exit 7` connection refused，进程确认已退出）；`wire1-postgres-1`/`wire1-redis-1`
两个 docker 容器按要求保留运行，未新建/未销毁任何容器。

---

## 3. 改动范围声明

只做了：
1. `ApprovalModule` 补 `TypeOrmModule.forFeature([Member, RoleAssignment])` DI 供给；
2. `app.module.ts` 接入 `HandoffModule`/`ProjectModule`（import + `persistenceImports`
   数组追加）。

未改任何 Controller/Service/状态机业务逻辑，未改任何测试断言，未新增/删除测试用例
（回归计数 245/245 与集成终态完全一致）。未发现需要业务逻辑重构的 DI 缺陷——
`HandoffModule`/`ProjectModule` 本身在 t16/t19 卡设计时就已自带完整
`TypeOrmModule.forFeature`，接线未暴露 A 同类问题，无需 STOP。

---

## 4. 最终态

```
git diff --stat（相对 60259f10）:
 apps/api/src/app.module.ts                       |  4 ++++
 apps/api/src/modules/approval/approval.module.ts | 16 +++++++++++++++-
 2 files changed, 19 insertions(+), 1 deletion(-)
```

commit message：`fix(wave6): 补ApprovalModule等DI供给+接线Handoff/Project模块`

最终 `integration/wave6` HEAD：`fa8759f0f167002619c3919a1240c3924b54bcac`
（父提交 `60259f105b69d9628bc353e12b581f0329e18a5b`，dev 指针未动，仍 `4b0b271`）。
