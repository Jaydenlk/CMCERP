# DELIVER-T18 · equipment 域实体+接口+冲突检测

分支：`task/t18`（worktree `E:\Agent program\CMC_ERP\wt\t18`），基线 `dev@9b20953`。
HEAD：`7dfca8d`。

## 1. 交付物清单

| 文件 | 说明 |
|---|---|
| `apps/api/src/modules/equipment/entities/equipment-category.entity.ts` | `EquipmentCategory`（《数据模型》§7.1） |
| `apps/api/src/modules/equipment/entities/equipment.entity.ts` | `Equipment`（§7.2），含 `EquipmentStatus` 状态机类型 |
| `apps/api/src/modules/equipment/entities/borrow-record.entity.ts` | `BorrowRecord`（§7.3），含 `BorrowRecordStatus` 状态机类型 |
| `apps/api/src/modules/equipment/conflict-detector.ts` | 危险区独立文件：提交前重叠冲突检测（纯函数） |
| `apps/api/src/modules/equipment/equipment-status.util.ts` | `Equipment.status` 状态机守卫（trap-6 分支之一） |
| `apps/api/src/modules/equipment/borrow-record-state-machine.ts` | `BorrowRecord.status` 状态机守卫（trap-6 分支之二） |
| `apps/api/src/modules/equipment/equipment-http-error.util.ts` | 模块专用错误构造 |
| `apps/api/src/modules/equipment/equipment.service.ts` | 《接口》§3.5 全部 11 端点业务逻辑 |
| `apps/api/src/modules/equipment/equipment.controller.ts` | 《接口》§3.5 全部 11 端点 HTTP 路由 |
| `apps/api/src/modules/equipment/equipment.module.ts` | 模块装配，导入 `ApprovalModule` 复用 T13 审批服务 |
| `apps/api/src/modules/equipment/dto/*.ts` | 8 个 DTO（create/update equipment、update category、create/reject/pickup borrow-record、list query ×2） |
| `apps/api/src/modules/equipment/test-support/fake-equipment-db.ts` | 测试替身（内存 Fake Repository 工厂） |
| `apps/api/src/modules/equipment/equipment-conflict.spec.ts` | 危险区测试，7 条用例 |
| `apps/api/src/modules/equipment/equipment.spec.ts` | REST 层测试，24 条用例 |
| `apps/api/src/modules/equipment/equipment-status.util.spec.ts` | 补充：设备状态机守卫单测，10 条 |
| `apps/api/src/modules/equipment/borrow-record-state-machine.spec.ts` | 补充：借还状态机守卫单测，10 条 |
| `apps/api/src/migrations/1783110000000-create-equipment.ts` | 手写迁移：3 枚举 + 3 表 + 4 索引 + 6 FK |
| `apps/api/src/entities.ts` | 登记三新实体（`ALL_ENTITIES`） |
| `apps/api/src/app.module.ts` | 接线 `EquipmentModule`（leader 派工要求本卡自证真实 DI，与其余并行任务默认约定不同） |

## 2. 关键决定与偏离留痕

1. **《接口》§3.5 端点计数**：实际表格为 11 个端点（非任务卡"约14条"的字面估计），已逐一核对表格原文（`GET /equipment/categories`、`PATCH /equipment/categories/:id`、`GET /equipment`、`POST /equipment`、`PATCH /equipment/:id`、`POST/GET /equipment/borrow-records`、`.../approve`、`.../reject`、`.../pickup`、`.../return`），未新增文档未登记的端点（如未新增 `POST /equipment/categories`，KISS 原则）。
2. **锚定测试文件命名**：任务卡"交付物与写入位置"写明 `equipment-conflict.spec.ts`，本卡最初以 `conflict-detector.spec.ts` 命名后按§0.4锚定约定重命名对齐，已在 commit 中体现（`git log` 可见 rename）。
3. **pickup 端点校验顺序**：《接口》§3.5 行9 明确"未经审批直接领用→409"，若先校验高价值设备的照片/签字必填（400）会掩盖该 409 场景；已调整为状态机合法性检查先于业务字段校验（`equipment.service.ts` `pickupBorrowRecord()` 注释已记录该决定）。
4. **`app.module.ts` 接线**：与本仓库其余并行任务（task/project/approval 等）"leader 合并阶段统一收口"的默认约定不同，本卡按 leader 派工 goal 第3条要求主动接入 `EquipmentModule` 并完成真实 boot + curl 401 验证（见下）。
5. **`Task.requiredEquipmentIds`（task.entity.ts:195）与 `org.service.ts:264` 的 `outstandingEquipmentIds` 占位**：两处历史 TODO 标注"待 T18 落地后回填"，但本卡任务卡（`docs/06-任务拆分与任务卡.md` T18 节）的输入文件清单/交付物清单均未列出这两处回填动作（对比 T19 卡片明确要求回填 T06 遗留 TODO 的写法），按 STOP 纪律不做超出任务卡范围的推测性改动，留待后续任务卡（若排期）显式处理，未在本卡回填。
6. **`BorrowRecord.conditionPhotoAttachment`/`signatureAttachment`**：数据模型标注为单条 ATTACH，落地为 `text[]`（沿用仓库既有 `TimetableSubmission.rawImageAttachment` 同类字段处理手法，飞书附件字段的既定落地方式）。

## 3. trap-6 合规证据

`Equipment.status`（`equipment-status.util.ts`）与 `BorrowRecord.status`（`borrow-record-state-machine.ts`）为两个独立文件、两套独立的 `LEGAL_TRANSITIONS` 表、两个独立异常类，互不 import。`equipment.service.ts` 中两状态机分别经各自守卫方法调用（`assertEquipmentStatusTransitionLegal` / `assertBorrowRecordStatusTransitionLegal`），无跨状态机字段赋值。

## 4. 危险区不变量证据（提交阶段拦截，非审批阶段）

`equipment.service.ts` `createBorrowRecord()` 在写入新 `BorrowRecord` 之前调用 `conflict-detector.ts` `detectBorrowConflict()`；`equipment.spec.ts` [3.5-6] 用例"同一设备同一时段已存在 pending_approval 记录时再次提交 → 409 RESOURCE_CONFLICT"直接断言该行为在**提交阶段**触发（非审批阶段）。`equipment-conflict.spec.ts` 另有 7 条纯函数用例覆盖：部分重叠拒绝、不同时段不冲突、边界时间点相邻不重叠、终态记录不计入、`approved`/`picked_up` 计入、跨设备不冲突、完全包含重叠。

## 5. 时间源可注入证据

`conflict-detector.ts` `detectBorrowConflict()` 不读取真实墙钟——冲突判断只依赖传入的 `requestedStartAt`/`requestedEndAt`（既有记录与新请求均为参数传入的 `Date` 对象），测试中全部使用固定字面量时间（如 `new Date("2026-07-10T09:00:00.000Z")`），不依赖 `Date.now()`/`new Date()` 无参调用。

## 6. GATES_RESULT_JSON（原始输出）

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\wt\\t18","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"锚定 (equipment|equipment-conflict)\\.spec\\.ts$ (≥31)","pass":true,"key":"Tests:       31 passed, 31 total"},{"name":"全量回归(≥267)","pass":true,"key":"Tests:       318 passed, 318 total"}]}
```

锚定：31/31 passed（`equipment.spec.ts` 24 条 + `equipment-conflict.spec.ts` 7 条）。
全量回归：318/318 passed，0 failed，0 skipped（≥267 达标；无历史遗留 skip，未使用 `--allow-skips`）。

## 7. MIGVERIFY_RESULT_JSON（原始输出）

```
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,"steps":[{"name":"起临时PG(mediahub-migverify-33464 @12505)","pass":true,"key":"exit=0"},{"name":"等待PG就绪","pass":true,"key":"pg_isready ×2 连续通过"},{"name":"migration:run(空库全量up)","pass":true,"key":"exit=0"},{"name":"typeorm_migrations 落库证据","pass":true,"key":"临时库已执行迁移数=10"},{"name":"migration:revert #1/1","pass":true,"key":"exit=0"},{"name":"migration:run(re-up)","pass":true,"key":"exit=0"}]}
```

空库全量 up（10 个迁移，含本卡新增 1 个）→ down×1 → re-up 全绿。

## 8. Boot + curl 证据（§2.6 新增 Module 必须真实 boot 自证 DI）

一次性 `postgres:15`（端口 15432）+ `redis:7`（端口 16380）容器，`DATABASE_URL`/`REDIS_URL` 指向该容器，真实 `NestFactory.create(AppModule)` 启动：

```
[Nest] ... [InstanceLoader] EquipmentModule dependencies initialized +0ms
[Nest] ... [RoutesResolver] EquipmentController {/api/v1/equipment}:
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/categories, GET} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/categories/:id, PATCH} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment, GET} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment, POST} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/:id, PATCH} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/borrow-records, POST} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/borrow-records/:id/approve, POST} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/borrow-records/:id/reject, POST} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/borrow-records/:id/pickup, POST} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/borrow-records/:id/return, POST} route
[Nest] ... [RouterExplorer] Mapped {/api/v1/equipment/borrow-records, GET} route
[Nest] ... [NestApplication] Nest application successfully started
BOOT_OK listening on 13801
```

```
$ curl -s -o /dev/null -w "HTTP_STATUS:%{http_code}\n" http://localhost:13801/api/v1/equipment/categories
HTTP_STATUS:401
$ curl -s http://localhost:13801/api/v1/equipment/categories
{"error":{"code":"UNAUTHENTICATED","message":"登录状态过期了，重新登录一下"}}
```

无 DI 报错，全部 11 路由映射成功，未带 token 请求返回 401 且错误信封符合《接口》§1.3。测试容器已清理（`docker rm -f t18-boot-pg t18-boot-redis`）。

## 9. 开发原则五条自查

1. 单一职责：`conflict-detector.ts`/`equipment-status.util.ts`/`borrow-record-state-machine.ts` 三个纯函数文件各自单一状态机/单一判定逻辑，service 层只做编排。PASS。
2. 最简代码：未新增文档未登记端点；未建 view-util 层（equipment 实体无需字段脱敏，直接返回实体）；未做推测性双阶段审批接口（复用 T13 `ApprovalService.create()`）。PASS。
3. 类型严格：`tsc --noEmit` 0 error；无 `any`（`FindOptionsWhere<BorrowRecord>` 替代裸 `Partial` 解决类型冲突）。PASS。
4. KISS：状态机表、冲突检测均为简单查表/比较，无过度抽象。PASS。
5. 文档置信度：三实体字段/索引/状态机、11 端点权限/错误语义均逐条核对《数据模型》§7、《接口》§3.5 原文书写，无推测字段。PASS。

## 10. 结论

PASS。达到机械停止条件，立即停止，交 leader 另派审计，未自行合并 dev。
