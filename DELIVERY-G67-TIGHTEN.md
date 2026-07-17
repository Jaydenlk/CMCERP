# DELIVERY-G67-TIGHTEN — `softDeleteItem` 已审重要文档删除权限收紧

分支：`feature/g67-knowledge-delete-authz`（HEAD=`39b67f1`，G67 CONFIRMED 核心修复已在此提交完成，本次是 sol 对抗复审后的收紧追加）
worktree：`E:\Agent program\CMC_ERP\mediahub\wt\g67-knowledge-delete-authz`

沿用 `DELIVERY-G67.md` 已确认的核心结论（`softDeleteItem(callerId,id)` 越权删除漏洞已闭合，`isCreator||isDHPlus` 是修复主判据）——本次**不重做**那部分，只在此基础上做 sol 指出的精确收紧。

## ① `reviewedByMemberId` 置值路径核实结论

**核实方法**：`grep -n "reviewedByMemberId" apps/api/src/modules/knowledge/*.ts` 逐条读码，确认写入点只有两处，均在"审核/发布通过"路径上：

1. `knowledge.service.ts:238`（`publishItem()`）——`if (item.isImportant) { item.reviewedByMemberId = caller.member.id; }`，且外层 `transitionKnowledgePublishStatus(..., "published", { viaReviewApproval: item.publishStatus === "pending_review" })` 先行校验，非法迁移会抛错，不会走到赋值这一行。
2. `knowledge.service.ts:276`（`reviewItem()`）——`if (dto.decision === "approved") { item.reviewedByMemberId = caller.member.id; }`，同样先经 `transitionKnowledgePublishStatus()` 校验合法迁移。
3. `knowledge.service.ts:159`（`createItem()`）与 `daily-digest.service.ts:145` 只把 `reviewedByMemberId` 初始化为 `null`，不是置非空路径。
4. `restoreItem()`（:416）读取 `reviewedByMemberId!==null` 作为"确实被真实审核过"的证据，本身不写入该字段——这与本次收紧用它作判据的语义完全一致（同一份字段被两处独立当作"真实审核通过留痕"使用，互相印证不是巧合语义）。
5. **既有测试独立佐证**：`knowledge.spec.ts:497/519/571` 三处已有断言 `expect(res.body.data.reviewedByMemberId).toBe(dh.id)` / `.toBe(ic.id)`，分别覆盖 `publishItem()` 与 `reviewItem(decision:'approved')` 两条路径，证明这条赋值链路是生产代码既有行为、有回归测试兜底，不是本次臆造的假设。

**结论**：`reviewedByMemberId` 确实只在"重要文档审核通过"（`publishItem()` 直接发布重要文档时 / `reviewItem()` 审批通过时）被置为非 null，且仅审核角色（DH+，见 `assertReviewer()`/`publishItem()` 的 `isDHPlus` 分支）能触发这两条路径。收紧条件 `isReviewedImportant` 不会永不触发——它精确对应"这份重要文档确实被 DH+/IC 审核层级正式接纳过"这一持久化事实。

## ② 收紧改动

**唯一改动文件**：`apps/api/src/modules/knowledge/knowledge.service.ts`（`softDeleteItem()` 内权限校验段，约369-380行）

```diff
     const isCreator = item.createdByMemberId === caller.member.id;
     const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
-    if (!isCreator && !isDHPlus) {
+    const isReviewedImportant =
+      item.publishStatus === "published" &&
+      item.isImportant === true &&
+      item.reviewedByMemberId !== null;
+    const allowed = isDHPlus || (isCreator && !isReviewedImportant);
+    if (!allowed) {
       throw forbiddenRoleKnowledge();
     }
```

严格按 leader 定案的 sol 建议逐字实现，未做任何变体。同时在函数头注释追加了"G67-TIGHTEN 收紧"说明段，记录判据来源与 `reviewedByMemberId` 语义依据（呼应①的核实结论），不改动函数签名、不改动幂等 draft 早返回、不改动状态机迁移逻辑。

**测试文件**：`apps/api/src/modules/bot/orchestrator/actions/document-tools.spec.ts`——新增 [12][13]（见④⑤），文件头部用例索引注释同步追加。

未改动 `delete-knowledge-item.action.ts`（本卡明确"不改 action 文件的调用，已经传 context.memberId 了"）。

## ③ [10] fixture 核实结论

`document-tools.spec.ts:618-649` 用例 `[10]`（"创建人删自己已发布文档→允许"）的 fixture：

```ts
const item = makeKnowledgeItem({
  title: "创建人自删SOP",
  publishStatus: "published",
  isImportant: false,          // ← 显式指定
  createdByMemberId: creator.id,
  feishuDocId: "doccn_g67_2",
});
```

`isImportant: false` 是显式字段，且 `reviewedByMemberId` 未覆盖，沿用 `makeKnowledgeItem()` 默认值 `null`（第101行）。代入收紧后的判据：`isReviewedImportant = (published && false && ...) = false`，`allowed = isDHPlus(false) || (isCreator(true) && !false) = true`——与收紧前行为完全一致。

**结论：[10] 覆盖的本就是"创建人删普通文档"场景，不是本次要禁的"创建人删已审重要文档"场景，无需任何调整，断言强度原样保留**。运行结果也印证了这一点：单文件全量跑（见⑤）[10] 仍绿。

## ④ mutation 自证：双向退出码证据

**改坏**：把 `softDeleteItem()` 内 `isReviewedImportant` 计算临时替换为：
```ts
const isReviewedImportant = false; // MUTATION-TEST-TEMP: must make [12] fail
```
（其余代码不动）跑单文件 spec：

```
FAIL src/modules/bot/orchestrator/actions/document-tools.spec.ts
  ● T32 document-tools 执行能力测试（真实 KnowledgeService + fake repo，逐字段比对） › [12] delete_knowledge_item 执行：G67-TIGHTEN收紧回归——创建人(非DH+)删除自己已审核已发布的重要文档必须被拒绝

    expect(received).toBeInstanceOf(expected)
    Expected constructor: HttpException
    Received value has no prototype
    Received value: undefined

Test Suites: 1 failed, 1 total
Tests:       1 failed, 12 passed, 13 total
```
真实 jest 进程退出码：**MUTATED_EXIT_CODE=1**。恰好且仅有 [12] 变红，[13]（DH+ 正向对照）与其余 11 条原有用例不受影响，仍绿——证明 [12] 精确拦截的就是"`isReviewedImportant` 判据被禁用"这一收紧核心逻辑，不是巧合断言。

**改回**：恢复真实计算逻辑（`git diff` 核对与②一致，无残留临时代码），重新跑单文件 spec：

```
Test Suites: 1 passed, 1 total
Tests:       13 passed, 13 total
```
真实 jest 进程退出码：**RESTORED_EXIT_CODE=0**。

改坏→红（仅[12]失败）、改回→绿（13/13）双向验证完成。

## ⑤ 单文件退出码（13条用例全绿）

命令（严格按任务指定，单文件+超时，未跑全量门禁）：
```
cd apps/api && timeout 120 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" node_modules/jest/bin/jest.js --runInBand --config jest.config.ts src/modules/bot/orchestrator/actions/document-tools.spec.ts
```
结果：**EXIT_CODE=0**，`Test Suites: 1 passed, 1 total` / `Tests: 13 passed, 13 total`。原有 [1]-[11] 全绿未回归（含 G67 核心修复的 [9][10][11]、AUDIT-T32 回归的 [8]），新增 [12][13] 均绿：

- **[12]**：创建人（`baseRole:"staff"`，非DH+）删除自己创建、`publishStatus:"published"`、`isImportant:true`、`reviewedByMemberId:<某DH的id>` 的已审重要文档 → `handleConfirmationDecision()` 抛 `HttpException`（`FORBIDDEN`/`FORBIDDEN_ROLE`），且删除被拒后文档 `publishStatus` 仍为 `published`（未降级为 draft）。
- **[13]**：DH+ 成员删除同一份已审重要文档 → `executed`，`publishStatus` → `draft`，证明收紧未误伤合法 DH+ 路径。

## ⑥ 确认未触碰的两个 pre-existing nit

按任务 scope 纪律，本次**未改动**以下 sol 发现的 pre-existing 问题（均留给 leader 另行登记）：

- **`restoreItem()`**（`knowledge.service.ts:404-424`）：sol 的防御纵深 nit，依旧只有 `id` 签名、无服务层权限门（依赖 `bot-action-log.controller.ts` 的 `VisibilityGuard` 单点把关），本次未加任何 `operatorMemberId`/权限判据。
- **`DeleteKnowledgeItemAction.preDeleteStatus`**（`delete-knowledge-item.action.ts:81`）单例 `Map<string, KnowledgePublishStatus>` 跨会话/跨调用者污染问题（sol 发现的 pre-existing rollback bug，登记为 G69）：本次未改动该 Map 的读写逻辑，也未改动 `execute()`/`rollback()` 的调用签名。

`git diff --stat` 核对：仅 `knowledge.service.ts`（收紧逻辑+注释）与 `document-tools.spec.ts`（新增 [12][13]+头注释）两个文件改动，无 action 文件改动。
