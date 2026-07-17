# DELIVERY-G67 — `delete_knowledge_item` 越权删除漏洞修复

分支：`feature/g67-knowledge-delete-authz`（off `dev`=69465f6）
worktree：`E:\Agent program\CMC_ERP\mediahub\wt\g67-knowledge-delete-authz`

## ① 漏洞复述 + 独立核实

**漏洞**：Bot 工具 `delete_knowledge_item` 的删除路径没有任何删除权限校验。任意已登录成员（哪怕最低权限干事、非文档创建人）都能通过对话让机器人软删除任意已发布知识库文档（含经 DH+/IC 审核发布的重要文档）。完整自服务攻击链，无需第二人配合。

**独立核实结果**（读码逐条验证，均属实）：

1. `apps/api/src/modules/bot/orchestrator/actions/delete-knowledge-item.action.ts:90-95`（修复前）`execute()` 先 `getItem(context.memberId, id)` 取值，再直接 `softDeleteItem(args.knowledgeItemId)` —— 确认 `softDeleteItem` 不接收 callerId，调用方没有任何机会做权限判断。
2. `apps/api/src/modules/knowledge/knowledge.service.ts:344`（修复前）`async softDeleteItem(id: string)` 签名只有 `id`，函数体只做 `findOneBy` → 幂等 draft 早返回 → `transitionKnowledgePublishStatus(..., "draft")` 状态迁移，全程没有 `getCallerContext`/`isCreator`/`isDHPlus` 之类的权限计算——确认零权限校验。
3. `knowledge.service.ts:426-430`（`canView()`）确认 `published` 文档对任何登录成员恒返回 `true`——`execute()` 里前置的 `getItem()` 可见性门对已发布文档形同虚设，拦不住删除请求本身。
4. 对照 `updateItem()`（:194-203）：`isCreator || isDHPlus` 才放行，否则 `forbiddenRoleKnowledge()`；`publishItem()`（:218-228）：校验 DH+/ST。确认 `delete` 是本文件四个高危写操作中唯一没把 `callerId` 传给带权限校验方法的——是本文件内部孤立偏差，不是全仓惯例（`createItem`/`updateItem`/`publishItem`/`reviewItem` 全部走 `getCallerContext()` + 角色判据）。
5. 全仓 grep `softDeleteItem` 确认生产唯一调用点是 `delete-knowledge-item.action.ts:95`（无 REST DELETE 端点、无其他 caller），修复面确实很小。

结论：漏洞属实，CONFIRMED，非误判。

## ② 权限判据依据

**判据**：`isCreator || isDHPlus`（`DH`=部长/`IC`=教员或主席），与 `updateItem()`（knowledge.service.ts:199-203）完全一致。

**依据来源与推理**：

- 《接口设计》§4.12 `delete_knowledge_item` 原文（`docs/05-接口设计.md:454-462`）只规定了"风险分级 high / 需确认 / 软删除回滚方式"，**未明确写出删除该用哪个角色门**——不能直接照抄某条 spec 原文当判据，需要类比推理。
- 《数据模型》§9.1 `KnowledgeItem.publishStatus` 状态机（`docs/04-数据模型.md:508-514`）与 §16 可见性表（`docs/04-数据模型.md:765`）确认：删除的执行效果（`published -> draft`）是一次**状态回退**，语义上等价于"撤回发布/收回到仅创建人与审核角色可见"，不是产生新的对外发布事实。
- PRD §4.8"操作边界"（经 `docs/03-技术架构.md:129-131`/`docs/04-数据模型.md:548` 引用）只规定了"high 风险动作必须二次确认+可回滚"这条通用架构不变量，同样未下沉到具体角色门粒度。
- 在 spec 未给出更严格的删除专属角色门时，任务指令要求"默认推荐 `isCreator || isDHPlus`（与 `updateItem` 完全一致），除非 spec 明确要求更严"。审查了 §4.12/§9.1/§16/PRD §4.8 全部相关条目，**均未发现要求比 `updateItem` 更严的措辞**（不像 `publishItem` 那样 spec 原文明确写出"DH+（通过后）| ST（仅普通文档）"的专属门）。`delete` 与 `update` 同属"对文档本身的写操作，创建人对自己的内容有天然处置权，DH+ 有管理全部内容的权限"这一类，语义上比"发布"（对外产生新事实，需要更高门槛）更接近"编辑"（收回/修改自己或部门内容）。
- 因此采用 `isCreator || isDHPlus`，与 `updateItem()` 判据字面一致（`isDHPlus = roleCodes.includes("DH") || roleCodes.includes("IC")`）。

## ③ 改动清单（2 文件 + 1 测试文件）

1. **`apps/api/src/modules/knowledge/knowledge.service.ts`**（核心修复）
   - `softDeleteItem(id: string)` → `softDeleteItem(callerId: string, id: string)`。
   - 函数体新增：`getCallerContext(callerId)` → 加载 item → `isCreator || isDHPlus` 校验（不通过 `throw forbiddenRoleKnowledge()`）→ 保留原有"已是 draft 幂等早返回"逻辑（放在权限校验**之后**，避免低权限成员对已是 draft 的文档绕过校验）→ 保留原有状态机迁移逻辑不变。
2. **`apps/api/src/modules/bot/orchestrator/actions/delete-knowledge-item.action.ts`**（唯一生产调用点收口）
   - `execute()` 内 `softDeleteItem(args.knowledgeItemId)` → `softDeleteItem(context.memberId, args.knowledgeItemId)`。
3. **`apps/api/src/modules/bot/orchestrator/actions/document-tools.spec.ts`**（mutation 自证测试，新增用例 [9][10][11]，详见 ④）
   - 顶部新增 `import { HttpException, HttpStatus } from "@nestjs/common"`（用于断言 `forbiddenRoleKnowledge()` 抛出的 `HttpException`，采用本仓既有断言模式——`.message` 恒为 `"Http Exception"` 字面量，须用 `getResponse().error.code` 核对真正错误码，与 `announcement-delivery-stats-real-integration.spec.ts:416-422` 同一模式）。

`rollback()`/`restoreItem()` 路径未改动，未回归 AUDIT-T32 的既有修复（见既有测试 [8] 仍全绿）。

## ④ mutation 自证证据（改坏→红、改回→绿双向）

**改坏**：临时注释掉 `knowledge.service.ts` `softDeleteItem()` 内新增的权限校验 4 行（`isCreator`/`isDHPlus`/`if`/`throw forbiddenRoleKnowledge()`），跑单文件 spec：

```
FAIL src/modules/bot/orchestrator/actions/document-tools.spec.ts
  ● ... [9] delete_knowledge_item 执行：G67越权修复回归——非创建人/非DH+低权限成员删除他人已发布文档必须被拒绝
    expect(received).toBeInstanceOf(expected)
    Expected constructor: HttpException
    Received value has no prototype
    Received value: undefined
Test Suites: 1 failed, 1 total
Tests:       1 failed, 10 passed, 11 total
```
真实 jest 进程退出码：**REAL_JEST_EXIT_CODE=1**（其余 10 条用例不受影响，仍绿，证明只有针对本漏洞的用例 [9] 在拦截）。

**改回**：恢复权限校验 4 行，重新跑单文件 spec：

```
Test Suites: 1 passed, 1 total
Tests:       11 passed, 11 total
```
真实 jest 进程退出码：**REAL_JEST_EXIT_CODE=0**。

改坏→红、改回→绿双向验证完成，证明测试 [9] 确实在拦这个漏洞，不是摆设断言。代码已恢复为修复后状态（`git diff` 核对无残留的临时注释/`void caller`）。

## ⑤ document-tools.spec 单文件退出码

命令（严格按任务指定，单文件+超时，未跑全量 gates.mjs）：
```
cd apps/api && timeout 120 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" node_modules/jest/bin/jest.js --runInBand --config jest.config.ts src/modules/bot/orchestrator/actions/document-tools.spec.ts
```
结果：**EXIT_CODE=0**，`Test Suites: 1 passed, 1 total` / `Tests: 11 passed, 11 total`（原有 8 条用例 [1]-[8] 全绿未回归，新增 3 条用例 [9][10][11] 全绿）。

新增用例说明：
- **[9]（硬性要求）**：非创建人/非DH+ 的低权限成员（`baseRole:"staff"` → 角色码 `ST`）对他人创建的已发布文档发起删除确认 → `handleConfirmationDecision()` 抛出 `HttpException`（`FORBIDDEN`/`FORBIDDEN_ROLE`），且文档 `publishStatus` 断言仍为 `published`（未被删成 draft）。
- **[10]（正向对照）**：创建人本人（同样是最低权限干事）删除自己创建的已发布文档 → `executed`，`publishStatus` 变为 `draft`——证明权限校验没有误伤合法路径。
- **[11]（可选正向对照）**：DH+ 部长删除他人创建的已发布文档 → `executed`——证明 `isDHPlus` 分支生效。

worktree 未装 `node_modules`（新建 worktree 常态），验证前先执行 `pnpm install --frozen-lockfile`（9.4s，走共享 pnpm store，无新增网络下载），非本次代码改动范围，仅为跑通验证命令的前置步骤。

## ⑥ 顺带发现（只登记，未修）

`KnowledgeService.restoreItem(id, restoreToStatus)`（knowledge.service.ts:404-424）签名同样只有 `id`，函数体内**没有** `callerId`/权限校验——表面上与修复前的 `softDeleteItem` 是同一类代码模式。

但独立核实后判断**这不是同等严重度的确认漏洞**，理由：

- `restoreItem()` 生产唯一调用路径是 `delete-knowledge-item.action.ts:124` 的 `rollback()`（`this.knowledgeService.restoreItem(context.targetEntityId, restoreTo)`）。
- 该 `rollback()` 生产唯一触发入口是 `bot-action-rollback.service.ts` → `bot-action-log.controller.ts` 的 `POST /bot/action-logs/:id/rollback`。
- 该 REST 端点已挂 `@UseGuards(JwtAuthGuard, VisibilityGuard)` + `@VisibilityScope("DH+|+SA")`（`bot-action-log.controller.ts:26-33`，"红-3 BOT-RISKGATE 卡"修复时的既定设计），把调用者收紧到部长及以上或系统管理员——这是一个**文档化的、有意识的设计决策**（`action-registry.ts:90-99` `ActionRollbackContext.operatorMemberId` 注释原文："不需要 callerId 的 action（如软删除类走 KnowledgeService 无 caller 权限门的方法）可忽略本字段"），不是像 `softDeleteItem` 之前那样"压根没人想过权限"的疏漏。

也就是说：`delete_knowledge_item` 修复前是**任意登录成员**均可触达（Bot 对话 = 零角色门），而 `restoreItem` 目前只能被**已经是 DH+/+SA** 的调用者触达（REST 端点角色门），后者的门槛不低于本次给 `softDeleteItem` 加的 `isDHPlus` 分支。

**遗留的防御纵深缺口**（非阻断级，留给 leader 判断是否要补）：`restoreItem()` 本身作为 `KnowledgeService` 的公开方法，权限完全依赖调用方（controller 的 Guard）单点把关，服务层没有自己的第二道校验——如果未来有人新增第二个调用路径（例如某个内部脚本/新 Bot 工具）忘记套 `VisibilityGuard`，`restoreItem()` 不会自己拦截。建议后续若要补，同样照 `softDeleteItem` 这次的模式加 `operatorMemberId` 权限判据（`isDHPlus`，不需要 `isCreator` 分支，因为 rollback 语义本就限定管理员操作）。本次严格按任务范围"只修 delete 一个确认漏洞，不扩范围"，未改动 `restoreItem()`/`rollback()` 任何代码，AUDIT-T32 既有修复（测试 [8]）未受影响。
