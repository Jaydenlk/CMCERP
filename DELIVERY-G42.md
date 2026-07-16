# DELIVERY-G42 — GET /invite-codes/:id/usage-records

分支 `feature/g42-usage-records`，基线 `dev=e2494f4`。任务来源：docs/23 §5（波B去mock分区侦察）、docs/14 任务卡台账 G42。

## 1. 数据源核实结论

**确认已存在，不需要新迁移。**

- 《数据模型》§12.3 定义的 `InviteCodeUsageRecord`（邀请码使用记录）实体，早在 T03（auth 域）落地表结构，位于
  `apps/api/src/modules/auth/entities/invite-code-usage-record.entity.ts`（表名 `invite_code_usage_records`，迁移
  `apps/api/src/migrations/1783025211867-create-invite-code.ts` 已建表，`(inviteCodeId, usedByMemberId)` 唯一复合索引已存在）。
- 写入路径：`apps/api/src/modules/auth/auth.service.ts` 的 `registerWithInviteCode()`（`POST /auth/invite-code/register`）在同一数据库事务内，邀请码原子消费成功后写入一条 `InviteCodeUsageRecord`（`inviteCodeId`/`usedByMemberId`/`usedAt`）。
- `InviteCode`/`InviteCodeUsageRecord` 两实体按既有归属约定（`invite-code.entity.ts` 头部注释）由 T39（recruitment 域）复用：`RecruitmentModule` 已对 `InviteCode` 做过 `TypeOrmModule.forFeature` 重复声明（TypeORM 允许同一实体在多模块各自注册 Repository），本卡对 `InviteCodeUsageRecord` 做同样处理。
- 结论：本端点只是把已经落库的数据只读暴露出来，**未新增迁移文件、未新增数据库表/列**。

## 2. 端点实现

- 路由：`GET /invite-codes/:id/usage-records`，挂在 `RecruitmentController`（`apps/api/src/modules/recruitment/recruitment.controller.ts`），与文件内其余 5 个 invite-codes/recruitment 端点同一 Controller、同一 `@UseGuards(JwtAuthGuard, VisibilityGuard)`。
- 权限：`@VisibilityScope("DH+")` — 与本文件其余全部 invite-codes 端点（`POST /invite-codes`、`GET /invite-codes`、`PATCH /invite-codes/:id/revoke`）完全对齐，未发明新权限档。
- 业务逻辑：`RecruitmentService.listInviteCodeUsageRecords(callerId, id)`（`recruitment.service.ts`）：
  1. `assertDHPlus()` 权限前置校验（与既有 5 个方法同一套私有方法）。
  2. `:id` 非 UUID → `400 VALIDATION_FAILED`（`isUUID()` 前置拦截，做法对齐 `dashboard.service.ts` 的 G12 判据先例：非法 UUID 字面量直接进 `findOneBy` 会被 Postgres 抛 `22P02` 未转译成 500，需在查库前拦截）。
  3. 邀请码不存在 → `404 NOT_FOUND`（复用 `recruitment-http-error.util.ts` 既有 `notFound()`）。
  4. 存在则查 `InviteCodeUsageRecord` 表 `where inviteCodeId = id`，应用层按 `usedAt` 降序排序（最近使用在前），再用 `In(memberIds)` 批量查 `Member.name` 拼出 `usedByMemberName` 展示字段（`Member` Repository 本模块已注入，未新增依赖）。
  5. 无使用记录时返回 `{ data: [] }`（200，非错误）。
- 响应字段（对齐《数据模型》§12.3 持久化字段 + 展示派生字段）：`id`/`inviteCodeId`/`usedByMemberId`/`usedByMemberName`/`usedAt`。`usedByMemberName` 不落库，仅关联 `Member.name` 现查展示。
- 错误信封：复用 `recruitment-http-error.util.ts`（`validationFailed()`/`notFound()`/`forbiddenRole()`），与既有 5 个端点同一套 `{ error: { code, message } }` 结构，未新造错误码。
- 模块装配：`recruitment.module.ts` 在 `TypeOrmModule.forFeature([...])` 中新增 `InviteCodeUsageRecord`，`RecruitmentService` 构造函数新增对应 `@InjectRepository`。真实 DI boot 验证见 §4。

## 3. OpenAPI

- 新增响应 DTO `apps/api/src/modules/recruitment/dto/invite-code-usage-record-response.dto.ts`：`InviteCodeUsageRecordItemDto`/`InviteCodeUsageRecordListResponseDto`，全字段 `@ApiProperty` 装饰，写法对齐 `public/dto/public-response.dto.ts` 已确立的"响应 DTO + @ApiProperty"惯例。
- Controller 方法加 `@ApiOperation({ operationId: "RecruitmentController_listInviteCodeUsageRecords" })` + `@ApiOkResponse({ type: InviteCodeUsageRecordListResponseDto })`。
- 重新生成 `apps/api/openapi.json`：**100 → 101 个 path**，新增 `/api/v1/invite-codes/{id}/usage-records`（GET），operationId 唯一性检查通过（119 个唯一 operationId，无重复）。`node scripts/generate-openapi.js check` 复跑零 diff。
- 联动重新生成 `packages/dto/src/generated/schema.ts`（K-2 生成物不变式，docs/07 附录第6条），新增 51 行对应新端点/DTO 类型，`pnpm --filter "@mediahub/dto" build` 已跑过。

## 4. 测试（TDD，recruitment.spec.ts 新增 `[G42]` describe 块）

6 条新用例，覆盖正常/权限反例/404/400/边界：
1. DH+ 查询成功，含消费者姓名与使用时间，按 `usedAt` 降序排列（两条记录验证排序）。
2. 邀请码尚无使用记录 → 200 空数组（非错误路径，确认不误判 404）。
3. 干事（非 DH+）查询 → 403（权限反例）。
4. 邀请码不存在 → 404 `NOT_FOUND`。
5. 非 UUID 的 `:id` → 400 `VALIDATION_FAILED`。
6. 未带 token → 401。

`fake-recruitment-db.ts` 新增 `inviteCodeUsageRecords` 存储数组 + `InviteCodeUsageRecord` Repository token 注入；`matchesPartial()` 新增 `FindOperator` 类型 `"in"` 支持（对齐 `announcement/test-support/fake-announcement-db.ts` 既有写法，供 `In(memberIds)` 批量查成员用）。

## 5. 验证结果（原样粘贴关键行）

```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
[gates] ✅ 锚定 recruitment\.spec\.ts$ (≥24) — Tests:       24 passed, 24 total
[gates] ✅ 全量回归 — Tests:       1722 passed, 1722 total
GATES_RESULT_JSON:{"pass":true,...}
```

- 锚定测试：`recruitment.spec.ts` 24/24 passed（原 18 条 + 本卡新增 6 条），0 skip。
- 全量回归：1722/1722 passed，0 skip。
- lint：`eslint .` exit=0。
- `tsc --noEmit`：exit=0（无报错）。
- `openapi:generate` 后端点已出现在 `openapi.json`（100→101 path，`GET /api/v1/invite-codes/{id}/usage-records`），`openapi:check` 零 diff。
- 真实 DI boot 自证（skill verify-backend-card §2.6）：`pnpm --filter api build` 成功；`node apps/api/dist/main.js` 真实启动，日志确认 `RecruitmentModule dependencies initialized`（无 `Nest can't resolve dependencies`/`Entity metadata not found` 报错）、`Mapped {/api/v1/invite-codes/:id/usage-records, GET} route` 路由已挂载。

## 6. 铁律遵守

- 仅改动 `recruitment` 模块相关文件（controller/service/module/spec/test-support/新 DTO）+ 生成物（openapi.json、packages/dto 生成 schema）。未触碰 notification/announcement、未触碰任何前端文件。
- 未新增迁移文件（数据源已存在，§1 已核实）。
- 无 forceExit/skip，全部测试真实通过。

## 7. 变更文件清单

```
apps/api/src/modules/recruitment/recruitment.controller.ts       (改)
apps/api/src/modules/recruitment/recruitment.service.ts          (改)
apps/api/src/modules/recruitment/recruitment.module.ts           (改)
apps/api/src/modules/recruitment/recruitment.spec.ts             (改，+6 用例)
apps/api/src/modules/recruitment/test-support/fake-recruitment-db.ts (改)
apps/api/src/modules/recruitment/dto/invite-code-usage-record-response.dto.ts (新)
apps/api/openapi.json                                             (生成，100→101 path)
packages/dto/src/generated/schema.ts                              (生成)
```
