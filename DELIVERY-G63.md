# DELIVERY-G63：补 `GET /org/timetable/submissions`

分支 `feature/g63-timetable-get`，off `dev@948d045`。

## ① 现状核实（动手前读的真代码，非文档）

- `apps/api/src/modules/org/timetable/timetable.controller.ts`（改前 84 行）：`org/timetable/` 只有 4 个端点——
  `POST submissions`、`PATCH submissions/:id/confirm`、`PATCH submissions/:id/flag-incorrect`、
  `GET slots`。**没有任何 GET 能读 `TimetableSubmission` 本体**——`GET slots` 只能查到有关联
  `TimetableSlot` 的提交，只传照片没时段的提交（`slots` 为空数组）POST 后确实"再也找不到"，
  与 docs\14 G63 行描述完全吻合，缺口①属实。
- `apps/api/src/modules/org/timetable/timetable.service.ts`：既有 `TimetableSubmissionView` 接口
  （`toSubmissionView()`）已含 `id`/`memberId`/`submitChannel`/`submittedByMemberId`/
  `confirmStatus`/`confirmedByMemberId`/`confirmedAt`/`correctionNote` 8 个字段——`confirmStatus`
  本身就是真实三态（+`corrected`共4态），不是坍缩布尔。`listSlots()` 返回的 `unconfirmed` 才是
  坍缩布尔（`isTimetableSubmissionUnconfirmed()`：非 `confirmed` 一律 `true`），这正是 G63 缺口②
  "分不清 `pending_confirmation` 与 `flagged_incorrect`"的根源——它只在 slot 级视图上出现，
  submission 级视图从未坍缩过。
- `entities/timetable-submission.entity.ts`：`confirmStatus` 枚举 `pending_confirmation` |
  `confirmed` | `flagged_incorrect` | `corrected`（4 值，字段类型层面）；
  `timetable-confirm-status.state-machine.ts`：可达迁移图只 3 态互转（`corrected` 不在迁移图内，
  该文件头注释已登记这处文档/字段类型口径不完全对齐，非本卡引入，本卡未改动状态机文件）。
- `timetable.spec.ts`（改前 602 行）：`Test.createTestingModule` 直接装配
  controller/service + `test-support/fake-timetable-db.ts` 里的 Fake 仓储（`find`/`findOneBy`/
  `create`/`save`，内存数组），**不是真 PG**，与真实 `Repository<T>.find({ where })` 的
  `FindOptionsWhere` 用法兼容（等值过滤即可，未用到 `In()`/复杂 operator）。
- `docs\12-前端全功能与页面规格.md` §7.2、`docs\14-公测前修缮总计划.md` G63 行：确认口径与代码一致，
  G63 是 D1 前端诚实登记的真实后端缺口，非文档滞后误判。
- `docs\05-接口设计.md` §3.1.1：改前只有 4 行（POST/PATCH confirm/PATCH flag-incorrect/GET slots），
  没有 `GET /org/timetable/submissions` 行——确认这是全新端点，非已有契约的实现缺口。

## ② 新端点契约

**`GET /org/timetable/submissions`**

- **query**：`memberId?`（UUID，缺省=调用者本人）、`confirmStatus?`（`pending_confirmation` |
  `confirmed` | `flagged_incorrect` | `corrected`，`@IsIn` 校验，非法值 → 400
  `VALIDATION_FAILED`）、`page?`/`pageSize?`（`@IsInt() @Min(1)`，分页字段形状/默认值/截断逻辑
  照抄 `org.service.ts#listMembers()` 既有模式：`DEFAULT_PAGE_SIZE=20`/`MAX_PAGE_SIZE=100`）。
- **response**：`{ data: TimetableSubmissionView[], meta: { page, pageSize, total } }`。
  `TimetableSubmissionView` 复用既有接口/既有 `toSubmissionView()` 映射函数，**未新增字段、未改动
  该接口**（`POST submissions`/`PATCH confirm`/`PATCH flag-incorrect` 三个既有端点的响应形状零改动）。
  每条记录带 `id`（可寻址，解缺口①）+ 真实 `confirmStatus`（非坍缩布尔，配合 `confirmStatus`
  过滤参数解缺口②）。列表默认按 `createdAt` 降序（最新提交排最前）。
- **权限**：`SELF|DH+|+PL`（本组）。**依据**：与 `GET /org/timetable/slots` 逐字相同的既有 R9
  查询层规则——控制器 `@VisibilityScope("SELF|DH+|+PL")` 抄自 `listSlots()`（粗粒度门，
  `VisibilityGuard` 层任意登录成员放行）；服务层细粒度判断直接复用既有
  `assertCanActOnBehalfOf()`（`createSubmission()` 代填与 `listSlots()` 查询共用同一方法，该方法
  头部注释已明文"代填课表与查询他人课表共用同一条'是否有权对目标成员操作'规则"）。
  `GET /org/timetable/submissions` 与 `GET /org/timetable/slots` 语义同为"查某个成员的课表相关
  数据"，直接复用同一判据，**不自创权限规则**，非本卡"最小暴露 SELF+DH+"兜底分支——因为本模块
  既有 R9 查询层规则已经明确（`listSlots()` 先例），不存在"spec 未明确"的情况。
  已在 `docs\05-接口设计.md` §3.1.1 补一行契约记录，避免下一次"文档滞后"复发。

## ③ 改动文件

- `apps/api/src/modules/org/timetable/dto/timetable-enums.const.ts`：新增 `CONFIRM_STATUSES`
  常量（供 `@IsIn()` 复用，逐字对齐实体 `enum` 定义）+ 导出 `TimetableConfirmStatus` 类型。
- `apps/api/src/modules/org/timetable/dto/list-timetable-submissions-query.dto.ts`（新建）：
  `ListTimetableSubmissionsQueryDto`。
- `apps/api/src/modules/org/timetable/timetable.service.ts`：新增 `listSubmissions()` 方法 +
  `DEFAULT_PAGE_SIZE`/`MAX_PAGE_SIZE` 常量；文件头注释"4 个端点"更新为"5 个端点"。
- `apps/api/src/modules/org/timetable/timetable.controller.ts`：新增 `GET submissions` 路由；
  文件头注释同步更新为"5 个课表端点"。
- `apps/api/src/modules/org/timetable/timetable.spec.ts`：新增 `[3.1.1-5] GET
  /org/timetable/submissions` describe 块，8 条用例（见④）；顶部用例索引注释 + 顶层 describe
  标题同步"4 端点"→"5 端点"。
- `docs\05-接口设计.md` §3.1.1：补 `GET /org/timetable/submissions` 一行契约（docs 目录不在
  git 仓库范围内，非本次 git commit 内容，单独落盘）。
- **范围纪律**：未改动 `createSubmission()`/`confirmSubmission()`/`flagSubmissionIncorrect()`/
  `listSlots()` 四个既有方法的任何一行逻辑，未改动前端，`TimetableModule`/`app.module.ts` 零改动。

## ④ mutation 双向证据

**证据 1：越权可见性过滤（掏掉 `assertCanActOnBehalfOf()` 调用）**

把 `listSubmissions()` 里的
```ts
if (targetMemberId !== callerId) {
  await this.assertCanActOnBehalfOf(callerId, targetMemberId);
}
```
整段注释掉，单跑 `GET /org/timetable/submissions` describe 块：

```
● [异常，mutation 自证] 干事查询非本组/无代填资格成员的提交列表 → 403 FORBIDDEN_VISIBILITY...
  Expected: 403
  Received: 200
● [异常] 项目组长查询非本组成员的提交列表 → 403 FORBIDDEN_VISIBILITY...
  Expected: 403
  Received: 200
Tests: 2 failed, 16 skipped, 6 passed, 24 total
```
两条越权测试双双变红（EXIT=1）。还原代码后：全 24 条恢复绿（EXIT=0，见⑤）。

**证据 2：状态过滤（掏掉 `if (query.confirmStatus) where.confirmStatus = ...`）**

把该行注释掉，单跑同一 describe 块：

```
● [正常，G63 缺口②] confirmStatus=flagged_incorrect 过滤只返回该状态提交...
  expect(received).toHaveLength(expected)
  Expected length: 1
  Received length: 3
Tests: 1 failed, 16 skipped, 7 passed, 24 total
```
状态过滤测试变红（把 `pending_confirmation`/`confirmed`/`flagged_incorrect` 三条全返回）。
还原代码后：全 24 条恢复绿（EXIT=0，见⑤）。

两处掏空均独立验证，掏完立即还原，未在提交代码里留任何 `MUTATION-TEST-TEMP` 痕迹（已用 `git diff`
核对最终 diff 干净）。

## ⑤ 验证结果

- 单文件锚定命令：
  ```
  cd apps/api && timeout 150 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" \
    node_modules/jest/bin/jest.js --runInBand --config jest.config.ts \
    modules/org/timetable/timetable.spec.ts
  ```
  **EXIT=0**，`Tests: 24 passed, 24 total`（原 16 条 + 本卡新增 8 条：缺口①寻址证明 1 条、
  缺口②状态过滤 1 条、默认排序 1 条、越权拒绝×2（干事/非本组 PL）、DH+ 放行 1 条、本组 PL 放行
  1 条、非法枚举值 400 1 条）。
- `tsc --noEmit -p tsconfig.json`：**EXIT=0**，无类型错误。
- worktree 首次使用时执行了 `pnpm install`（前置，666 packages，14.3s）。

## 备注

- worktree 根目录已有多份历史 `DELIVERY-*.md`（来自 dev 分支既有历史，非本卡产出），未触碰。
- 本卡严格限定在"GET submissions 端点 + 其测试"范围内，未顺手改其它端点、未碰前端（前端接线是
  另一张卡，docs\14 G63 行也只登记后端处置）。
