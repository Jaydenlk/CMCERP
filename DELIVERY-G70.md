# DELIVERY-G70 — knowledge updateItem() 权限收紧

分支：`feature/g70-update-authz`（基于 `dev` @ f49f5a1）
worktree：`wt/g70`
commit：`01466a8` fix(knowledge): G70 收紧 updateItem() 权限判据对齐 softDeleteItem

## 1. 问题回顾

`knowledge.service.ts` 的 `updateItem()` 权限判据此前是裸 `isCreator || isDHPlus`，
未同步 `softDeleteItem()`（G67-TIGHTEN，5f95c93）已经收紧的
`isReviewedImportant` 口径——净效果：创建人对一篇"已发布 + isImportant +
reviewedByMemberId!==null"的重要文档仍可无限制 `PATCH /knowledge/items/:id`；
而 `UpdateKnowledgeItemDto`（`dto/update-knowledge-item.dto.ts:8-32`）的
title/category/tags/contentSummary 均只有 `@IsOptional+@IsString`，空字符串
合法通过校验——创建人能把已审核发布的重要文档"掏空"（title/contentSummary
置空）。与 G67 同源的越权治理遗漏。

## 2. 改动清单（文件:行）

### `apps/api/src/modules/knowledge/knowledge.service.ts`

- **209-233行**：`updateItem()` 方法体。
  - 194-208行：新增方法级注释，说明本次收紧的动机与判据来源（照搬
    `softDeleteItem()`）。
  - **214-223行**：权限判据收紧核心改动。

  改动前：
  ```ts
  const isCreator = item.createdByMemberId === caller.member.id;
  const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
  if (!isCreator && !isDHPlus) {
    throw forbiddenRoleKnowledge();
  }
  ```

  改动后（214-223行）：
  ```ts
  const isCreator = item.createdByMemberId === caller.member.id;
  const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
  const isReviewedImportant =
    item.publishStatus === "published" &&
    item.isImportant === true &&
    item.reviewedByMemberId !== null;
  const allowed = isDHPlus || (isCreator && !isReviewedImportant);
  if (!allowed) {
    throw forbiddenRoleKnowledge();
  }
  ```

  未改动：`Object.assign(item, {...})` 及之后的落库逻辑（225-233行）原样保留。

### `apps/api/src/modules/knowledge/knowledge.spec.ts`

- **360-391行**：新增 `[G70 返修]` 攻击路径回归测试。
- **393-415行**：新增 `[G70 正向对照]` 未误伤测试。
- 均插入在既有 `[3.7-4] PATCH /knowledge/items/:id` describe 块内，紧接原有
  两条测试（创建人改自己文档成功 / 非创建人非DH+改他人文档403）之后。

## 3. 判据对齐说明

`isReviewedImportant` 计算与 `allowed` 表达式**逐字复用**
`softDeleteItem()`（366-380行）的实现，未做任何变体：

```ts
// softDeleteItem() 366-380行（未改动，仅比照）
const isReviewedImportant =
  item.publishStatus === "published" &&
  item.isImportant === true &&
  item.reviewedByMemberId !== null;
const allowed = isDHPlus || (isCreator && !isReviewedImportant);
if (!allowed) {
  throw forbiddenRoleKnowledge();
}
```

两处判据字面一致：变量名相同、布尔表达式相同、抛错函数相同
（`forbiddenRoleKnowledge()`）。语义：
- `isReviewedImportant` 成立（已发布 + 重要 + 有真实审核留痕）→ 仅 `isDHPlus`
  可 PATCH，创建人这条放行分支失效。
- `isReviewedImportant` 不成立（draft/pending_review 态，或非重要，或
  `reviewedByMemberId===null`）→ 维持原 `isCreator || isDHPlus`，不受影响。
- `isDHPlus` 本身永远放行，不受 `isReviewedImportant` 限制（与
  `softDeleteItem()` 一致）。

未触碰：`softDeleteItem()` 本身、DTO、迁移、其他方法/模块——仅
`updateItem()` 权限判据 + 其单测。

## 4. 单测清单

新增两条，均在 `knowledge.spec.ts` `[3.7-4] PATCH /knowledge/items/:id` 块内：

1. `[G70 返修] 创建人 PATCH 一篇 已发布+isImportant+已审核（reviewedByMemberId!==null）的文档 → 403`
   （368-391行）——构造 reviewer 审核过、creator 创建的已发布重要文档，
   creator 本人 PATCH 断言 403，并断言 title 未被"掏空"（原值不变）。
2. `[G70 正向对照] 创建人 PATCH 自己的普通（未审/未发布/非重要）文档 → 放行`
   （397-415行）——draft + 非重要 + reviewedByMemberId=null，creator 本人
   PATCH 断言 200 且 title 确实被改动，证明收紧未误伤正常路径。

加上既有 27 条（[3.7-4] 原 2 条 + 全模块其余 25 条），本次全量跑
`knowledge.spec.ts` 共 **29 条，全部通过**。

## 5. mutation 自证（红/绿双向证据）

**红（改坏判据）**：把 214-223行改回裸判据（去掉 `isReviewedImportant`
分支，退回 `if (!isCreator && !isDHPlus) throw forbiddenRoleKnowledge();`），
重跑 `knowledge.spec.ts`：

```
FAIL src/modules/knowledge/knowledge.spec.ts
  ● KnowledgeController (e2e-lite) › [3.7-4] PATCH /knowledge/items/:id ›
    [G70 返修] 创建人 PATCH 一篇 已发布+isImportant+已审核（reviewedByMemberId!==null）的文档 → 403

    expect(received).toBe(expected) // Object.is equality
    Expected: 403
    Received: 200

Test Suites: 1 failed, 1 total
Tests:       1 failed, 28 passed, 29 total
```

新增的越权测试如预期**变红**，其余 28 条不受影响（未误伤）。

**绿（恢复正确实现）**：还原 214-223行为
`isReviewedImportant`/`allowed` 判据，重跑：

```
Test Suites: 1 passed, 1 total
Tests:       29 passed, 29 total
Snapshots:   0 total
Time:        3.482 s
```

29/29 全绿，mutation 自证闭环。

## 6. 自测纪律遵守

- 全程用 `NODE_ENV=test LLM_PROVIDER=mock npx jest
  src/modules/knowledge/knowledge.spec.ts` 前台单跑本卡相关 spec，未起
  `run-tests.mjs` 全量门禁，未后台孤儿化。
- worktree `wt/g70` 首次使用需 `pnpm install --frozen-lockfile`
  （本地 store 命中，39.7s 完成，未联网下载新包），仅为跑测试所需的
  本地环境搭建，非交付内容。

## 7. 红线遵守确认

- 只动 `updateItem()`（194-233行）+ 其单测（`knowledge.spec.ts`
  360-415行新增部分）。
- 未碰 `softDeleteItem()`（366-398行，已过 sol 审，本次仅读取比照，
  零修改）。
- 未碰其他方法/模块、未改 DTO、未加迁移（`git diff --stat` 确认仅
  `knowledge.service.ts` + `knowledge.spec.ts` 两个文件）。
- 未合并——分支 `feature/g70-update-authz` 停留待 sol 对抗审。
