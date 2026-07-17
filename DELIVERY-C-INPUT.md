# DELIVERY-C-INPUT — 全局 `:id` 路径参数 UUID 校验（修 GAP-C3-2）

分支 `feature/c-input-uuid`，基线 `dev=504e658`。

## 1. 核实方法

全仓 `grep -rn "@Param(" apps/api/src/modules --include=*.controller.ts` 逐条枚举，
对每个疑似 UUID 参数核实其对应实体主键类型（`@PrimaryGeneratedColumn("uuid")` /
`@PrimaryColumn({ type: "uuid" })`），确认全仓所有实体主键均为 `uuid`，无例外。
对非 `id`/`memberId`/`skillId`/`publicationId` 命名的参数（`:dimension`/
`:triggerEvent`/`:dataCategory`）逐个核实其查询目标列是否为主键——三者均为
enum 列而非主键，不适用本卡。

## 2. 共享 Pipe

新增 `apps/api/src/common/pipes/uuid-param.pipe.ts`：`UuidParamPipe implements
PipeTransform`，用 `class-validator` 的 `isUUID()`（与已修 3 处一致的判定逻辑），
非法值抛 `appHttpError(400, "VALIDATION_FAILED", ...)`（`auth/http-error.util.ts`
既有的统一信封构造函数，`{error:{code,message}}`，与全仓其余模块 `*-http-error.util.ts`
同一来源，未新造一套）。用法 `@Param("id", UuidParamPipe) id: string`，与 NestJS
内置 `ParseUUIDPipe` 用法一致。

配套单测 `common/pipes/uuid-param.pipe.spec.ts`（5 条）：合法 UUID 放行、非法
400+信封形状、空字符串同样 400、`metadata.data` 反映在错误信息里、UUID v1 也
合法（锁定 `isUUID()` 默认全版本这一行为不被误收紧）。

## 3. 改了哪些 controller / 多少处

| Controller | 加 Pipe 处数 | 端点 |
|---|---|---|
| `task.controller.ts` | 12 | 全部 `:id`（GET/PATCH/dispatch/respond/reassign/progress/submit-for-review/review/cancel/state-logs/checklist-items×2） |
| `org.controller.ts` | 7 | `:id`×4（getMemberById/updateMember/updateMemberStatus/addMemberSkill）、`:memberId`+`:skillId`（removeMemberSkill）、`:id`（endRoleAssignment） |
| `handoff.controller.ts` | 4 | 全部 4 端点 `:id`（createHandoff/listHandoffPackets/acknowledgeHandoffPacket/getHoldingTrace） |
| `knowledge.controller.ts` | 4 | 全部 4 个 `:id`（getItem/updateItem/publishItem/reviewItem） |
| `project.controller.ts` | 6 | `:id`×4、`:memberId`（removeMember）、共 6 处 |
| `equipment.controller.ts` | 6 | updateCategory/updateEquipment/approve/reject/pickup/return 的 `:id` |
| `announcement.controller.ts` | 6 | getAnnouncement/updateAnnouncement/createPublication/archiveAnnouncement 的 `:id`（4 处）+ getPublicationDeliveryStats 的 `:id`+`:publicationId`（2 处，见 §4） |
| `recruitment.controller.ts` | 3 | reviewApplication/mergeApplication/revokeInviteCode 的 `:id` |
| `contribution.controller.ts` | 1 | awardBadge 的 `:id`（memberId） |
| `files.controller.ts` | 1 | download 的 `:id` |
| `bot-action-log.controller.ts` | 1 | rollback 的 `:id` |
| `org/timetable/timetable.controller.ts` | 2 | confirmSubmission/flagSubmissionIncorrect 的 `:id` |
| **合计** | **53** | |

## 4. 哪些`:id`确认不是需要动的地方，理由

**A. 3 处已被其它卡顺手用 `isUUID()` 在 service 层修好，本卡未触碰 controller**
（对齐"不碰已工作代码"原则，重复加 pipe 属无意义churn；`announcement.controller.ts`
一处例外，见下）：
- `dashboard.service.ts:150`（`getProjectDashboard`）——G12 顺手修。curl 复验：
  `GET /dashboard/project/not-a-uuid` → 400 VALIDATION_FAILED（原文案"项目 id
  格式不对，检查一下再试"）。
- `recruitment.service.ts:354`（`listInviteCodeUsageRecords`）——G42 顺手修。curl
  复验：`GET /invite-codes/not-a-uuid/usage-records` → 400（原文案"邀请码 id
  格式不对，检查一下再试"）。
- `announcement.service.ts:319`（`getPublicationDeliveryStats` 的 `id`+
  `publicationId`）——本卡**额外**在 controller 层也加了 `UuidParamPipe`（belt-
  and-suspenders，因为 `git diff` 批量替换时误中了这个方法的 `id` 参数，核实后
  发现加上并无坏处——service 层原有 `isUUID()` 检查变成永远不会触达的死代码
  但未被删除、未被修改，行为不变，`announcement-delivery-stats.spec.ts` 既有 3
  条断言全绿，遂顺手把 `publicationId` 也补齐到同一处理方式，保持这一路由内
  部一致而非留半吊子状态）。

**B. 3 处业务枚举值，不是 UUID 主键，核实后未加校验**：
- `contribution.controller.ts` `PATCH weight-config/:dimension`——查
  `ContributionWeightConfig.dimension`（enum 列，非主键）。
- `notification.controller.ts` `PATCH rules/:triggerEvent`——controller 内联
  `NOTIFICATION_TRIGGER_EVENTS` 白名单校验，非 UUID。
- `privacy.controller.ts` `PATCH retention-config/:dataCategory`——查
  `DataRetentionConfig.dataCategory`（enum 列，非主键）。

**C. 2 处 `public.controller.ts` 匿名端点，故意不碰——需 leader 确认这个判断**：
`GET /public/announcements/:id`、`GET /public/works/:id/cover`。核实
`public.service.ts:9,54,79` 发现这两处**已经**有校验（`UUID_PATTERN` 正则
+ `notFound()`），但产出语义是 **404**（不是本卡要求的 400），理由写在既有代码
注释里："非 UUID 直接 404……防止侧信道探测"——匿名公开端点故意不区分"格式错"
与"不存在"两种情况，避免给未登录的探测请求泄露"你的输入至少格式对了"这类
信息。`public.spec.ts` 用例 12/28 已经断言这个行为（`not-an-id` → 404
NOT_FOUND），若本卡强行改成 400 会：①与该模块既有安全设计矛盾；②让这两条
既有测试变红，且改法是"改测试去迁就实现"（红线明确禁止）。**故本卡判断：这
两处不属于 GAP-C3-2 的"零校验→500"缺口（早已被 G57/G62 处理过，只是用了
404 语义而非本卡默认的 400），保持原状不碰。** 按任务卡红线要求，这条判断
**提交 leader 确认**，不自行拍板为最终结论。

## 5. Mutation 证据

**证据 1（全局）**：把 `UuidParamPipe.transform()` 的判断条件改成
`if (false && !isUUID(value))`（让全部 53 处失效），重跑本卡新增的 13 个 spec
文件（含 pipe 自身单测）：
```
Test Suites: 13 failed, 13 total
Tests:       54 failed, 270 passed, 324 total
```
54 = 51 个端点级新测试 + 3 个直接测 `isUUID`/message 相关行为的 pipe 单测（"合法
放行"与"UUID v1 合法"两条不受影响，逻辑上永远放行）。270 个未受影响的测试
（含全部既有测试+本卡新增测试里跟 UUID 校验无关的部分）保持绿——证明 mutation
精确命中意图覆盖范围，无过杀无漏杀。复原后重跑同一批文件：324/324 全绿。

**证据 2（单点，验证"每处 pipe 独立生效"而非"共享一个全局开关"这一假象）**：
分别在 `task.controller.ts` `getTaskById` 和 `org.controller.ts`
`removeMemberSkill` 的 `skillId` 上各自拿掉 `UuidParamPipe`：
- task.controller：`task.spec.ts` 1 个失败（GET /tasks/:id 那条），其余 50 条不受影响。
- org.controller：`org.spec.ts` 1 个失败（:skillId 那条），其余 31 条不受影响。

两次单点 mutation 均已复原，`git diff` 确认无残留。

## 6. curl 抽样证据（真实 boot，非单测）

`AUTH_MODE=jwt-passthrough` 真启 `dist/main.js`（真连本机 `mediahub-postgres-1`/
`mediahub-redis-1`，端口 3999），`/auth/dev-login` 签发真 JWT。

非 UUID → 400（10 个跨模块抽样，全部命中）：
```
[GET tasks/not-a-uuid] -> HTTP 400 {"error":{"code":"VALIDATION_FAILED",...}}
[GET org/members/not-a-uuid] -> HTTP 400
[GET projects/not-a-uuid] -> HTTP 400
[GET knowledge/items/not-a-uuid] -> HTTP 400
[GET files/not-a-uuid] -> HTTP 400
[POST bot/action-logs/not-a-uuid/rollback] -> HTTP 400
[GET tasks/not-a-uuid/handoff-packets] -> HTTP 400
[PATCH equipment/not-a-uuid] -> HTTP 400
[PATCH invite-codes/not-a-uuid/revoke] -> HTTP 400（已修3处之一，验证未被破坏）
[PATCH org/timetable/submissions/not-a-uuid/confirm] -> HTTP 400
```

合法格式但不存在的 UUID → 仍是 404（存在性判断未被误伤）：
```
[GET tasks/00000000-...-000099] -> HTTP 404 NOT_FOUND
[GET org/members/00000000-...-000099] -> HTTP 404 NOT_FOUND
[GET knowledge/items/00000000-...-000099] -> HTTP 404 NOT_FOUND
```

`public.controller.ts` 两处故意不碰的端点，非 UUID 仍 404（行为未变）：
```
[GET public/announcements/not-a-uuid] -> HTTP 404 NOT_FOUND
[GET public/works/not-a-uuid/cover] -> HTTP 404 NOT_FOUND
```

业务枚举参数（`:dimension`）未被误伤——403 FORBIDDEN_ROLE（权限门先行，不是
400/500），确认没被误套 UUID 校验：
```
[PATCH contribution/weight-config/difficulty] -> HTTP 403 FORBIDDEN_ROLE
[PATCH notification/rules/task_dispatched] -> HTTP 403 FORBIDDEN_ROLE
```

真启动全程无 `Nest can't resolve dependencies`/`Entity metadata ... not found`
类 DI 装配报错，53 处新增路由全部在 `RouterExplorer` 日志正确 `Mapped`。
验证用临时种子成员（`cinput001`/`cinput002`）已在验证结束后从
`mediahub-postgres-1` 删除。

## 7. 实测全量数（如实报数，含与任务卡给定基线的偏差说明）

任务卡给定 dev 基线为 1854，本卡在 `504e658` 这个具体 commit 上**独立复验**：
`git stash` 掉全部改动后跑一次全量回归，实测基线 = **1866**（比卡面数字多
12，判断是 dev 上比卡面记录时间点更晚的几次合并带来的自然增量，不是本卡引入
的偏差——此处如实报告，不强行凑成 1854）。

本卡净新增测试数：**56**（`git diff` 精确统计 `it(` 新增行=51，另加全新文件
`uuid-param.pipe.spec.ts` 的 5 条 = 56）。

```
GATES_RESULT_JSON:{"pass":true,...,
  "锚定 uuid-param\\.pipe\\.spec\\.ts$ (≥5)":"Tests: 5 passed, 5 total",
  "全量回归(≥1866)":"Tests: 0 failed, 0 skipped, 1922 passed, 1922 total"}
```
1866 + 56 = 1922，与实测总数精确吻合。lint/tsc 均 exit=0。

（中途一次全量回归撞见 `test/feishu-write-worker-restart.integration.spec.ts`
1 个失败——真实 Redis/BullMQ 连接超时，`run-tests.mjs` 头部注释已登记的已知
flaky 类别之一，与本卡未改动的文件无关；单独重跑该文件 6/6 全绿，判定为环境
抖动非回归，最终整体重跑复现 0 failed。）

## 8. 踩到的既有测试假设：如何处理

只有一处：`public.spec.ts` 用例 12/28（`not-an-id`/`not-a-uuid` → 404），见 §4-C。
**处理方式：未改动该测试、未改动 `public.controller.ts`**，判断这不属于本卡
"47 处零校验"缺口（该模块早有专门的安全设计），但按红线要求把这个判断显式
写在这里、写进最后消息，交 leader 确认而非自行拍板为定论。

其余 52 处改动过程中，全仓搜索未发现任何既有测试假设"非 UUID 传入应返回
404"（逐个 grep `not-a-uuid`/`not-an-id`/`nonexistent`/hardcoded 非 uuid 字面量
路径参数，交叉核对），故没有需要"迁就"的既有测试，也没有改过任何既有测试的
断言值（只在文件末尾追加新 `describe`/`it`，逐文件 diff 可核）。

## 9. 铁律遵守自查

- 只碰了 `apps/api/src/modules/*/*.controller.ts` + 新增共享 pipe
  `common/pipes/uuid-param.pipe.ts` + 对应测试文件，未碰任何 `*.service.ts`
  业务逻辑（`announcement.service.ts` 等 3 个已修文件的 `isUUID()` 检查原样
  保留，未删未改）。
- 未碰前端、未碰其它波次任务、未碰任何迁移文件。
- 每个新增 controller 改动都在改完后立即用对应 spec 文件验证过一遍，未积压
  到最后一次性验证。
