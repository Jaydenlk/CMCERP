# DELIVERY — GAP-C1-SA-badge 核查结论：STOP，非 guard bug

- 分支：`feature/sa-badge-guard`，基线 `dev@504e658`（2026-07-17 20:56:56 +0800）
- 结论：**`privacy/guards/visibility.guard.ts` 未做任何改动**。这不是 guard 的代码缺陷，是 GAP 登记条目里"主席"一词的用词误导 + 一个尚未拍板的、影响全局多个模块的权限扩权范围问题（该由 leader/产品拍板，不是实现 agent 能单方面在 guard 里"改一行"了事的）。**按任务书第3条 STOP，报 leader，不硬改 guard。**

---

## 1. 权限模型（先读清楚，逐条给出处）

《接口设计》§1.5「权限列写法约定」（`docs\05-接口设计.md:91`）：
> `DH+` 表示 `DH` 及 `IC`（更高权限包含更低权限已声明的操作，除非特别注明"仅限"）；`SELF|DH+` 表示本人或部长以上均可。

同文件 §1.5 角色代码表（`docs\05-接口设计.md:85-87`）：
> `+PL` 项目组长（叠加角色，作用域限定所带项目）
> `+EM` 器材管理员（叠加角色，作用域限定设备模块）
> `+SA` 系统管理员（叠加角色，**作用域限定系统配置**）

`role-assignment.entity.ts` 头部注释（红线，任务卡禁止触碰清单第2条逐字）：
> 本表只承载"叠加性/临时性"角色——项目组长（临时）、器材管理员（功能性）、系统管理员（功能性）三种；**部长/主席/指导老师是 `Member.baseRole` 固定属性，禁止走本表**。

`member.entity.ts` `MemberBaseRole`：`"instructor" | "chair" | "department_head" | "staff"`，同级两枚举值"指导老师/主席"。

`computeRoleCodes()`（`role-code.util.ts:16-31`）：
- `baseRole ∈ {instructor, chair}` → 固定角色码 `"IC"`
- `baseRole = department_head` → `"DH"`
- `baseRole = staff` → `"ST"`
- 叠加：`RoleAssignment.roleType='project_leader'/'equipment_manager'/'system_admin'` 分别追加 `"+PL"/"+EM"/"+SA"`（与 base role **正交**，两者可以同时存在，一个是"你是谁"，一个是"你额外挂了什么职能牌子"）。

`VisibilityGuard.tokenSatisfiedBy()`（`visibility.guard.ts:110-125`，自 T04 首次提交 `7fe4775`(2026-07-03) 起**逐字未改过**，`git blame` 确认）：
- `X+`（`IC+`/`DH+`/`ST+`）：取调用者 roleCodes 中的固定角色码，按 `BASE_ROLE_RANK{ST:0,DH:1,IC:2}` 排名比较，`memberRank >= requiredRank` 放行。**只看固定角色码，不看叠加角色码**。
- 其余 token（`IC`/`DH`/`ST`/`+PL`/`+EM`/`+SA`/精确写法）：`roleCodes.includes(token)` 精确匹配。

T04 任务卡「禁止触碰清单」原文（`docs\06:` 第 324 节 T04）：
> `GET /audit-logs` 权限为 `DH+|+SA`（部长/主席/管理员均可访问），禁止收窄为仅 `IC|+SA`

**这条红线本身就说明了 T04 的原始设计意图**：需要"SA 也放行"的端点，做法是在 **scope 字符串里显式拼 `"DH+|+SA"`**（OR 关系，`tokens.split("|")` 逐个走 `tokenSatisfiedBy`），而不是让 Guard 把 `"DH+"` 这一个 token 的语义本身悄悄扩展为"DH 及以上或 +SA"。现有代码库里已经有三处端点正是这么做的（`privacy.controller.ts:42`、`equipment.controller.ts:60/86`、`bot-action-log.controller.ts:31` 均写 `"DH+|+SA"` 或同类组合），并且都工作正常——这条路径本来就没有 bug。

## 2. "主席应该满足 DH+ 吗" —— 核实数据，不是想当然

**核实结论：真实主席（`baseRole='chair'`）已经满足 `DH+`，且从未依赖 `+SA`，无需任何修复。**

证据链：
1. `computeRoleCodes()`：`chair → "IC"`，`BASE_ROLE_RANK.IC = 2 ≥ BASE_ROLE_RANK.DH = 1`，`tokenSatisfiedBy("DH+", ["IC"])` 恒真——纯读码即可证明，不依赖任何 `+SA` 分支。
2. 既有测试 `privacy-guard.spec.ts` **B4**（`baseRole:"chair"` 构造的 `chair` 成员，未挂任何 `RoleAssignment`）对 `@VisibilityScope("DH+")` 端点断言 `resolves.toBe(true)`，**改动前该测试已绿**（本次验证原样跑通，未改一行）。
3. `role-assignment.entity.ts`/`member.entity.ts` 双重强调"主席是 baseRole 固定属性，禁止走 RoleAssignment 表"——数据模型里根本不存在"主席但 baseRole 不是 chair"这种状态，所以也不存在"主席因为没有 +SA 徽章而被 DH+ 拒绝"这种数据场景。

**那 GAP 条目里"主席(staff base+system_admin)在写端点被403"是怎么回事？**

去 `docs\00-总纲.md:304` 查 GAP-C1-SA-badge 的原始登记上下文，原文明确写的是**测试构造**："主席(staff base+system_admin)"——即 C-1 复审 agent 用一个 `baseRole='staff'` + 挂 `RoleAssignment(system_admin)` 的账号去模拟"系统管理员"，在 Chinese 口语里把"系统管理员"俗称成"主席"（"最高权限的人"之意），**不是**这个账号的 `baseRole` 真的是 `'chair'`。往上追一层，`docs\00-总纲.md:278` 的用户拍板②原文是：

> 排行榜脱敏(MT-T20b最终规则)……**SA 按部长+同等或全见处理**。

这条拍板**明确限定在"排行榜脱敏"这一个业务点**（`contribution.service.ts` 的私有 `isDHPlus()` 已经据此纳入 `+SA`，见该文件 367-374 行注释"《总纲》断点区 2026-07-12 拍板原文"），从未被拍板扩展成"+SA 在全系统所有 DH+ 端点都等价于 DH+"。C-1 复审 agent 用真实 HTTP 探到 `POST /badges`（`contribution.controller.ts:103-104` 声明 `@VisibilityScope("DH+")`，与《接口设计》§3.6 表格该行文字完全一致、无 `+SA`）对这个"staff+SA"账号返回 403，然后把这个现象登记成了 GAP，并在措辞里用了"违 SA 最高权限语义"这种尚未经过产品拍板的推论。

## 3. 判定：数据/设计问题，不是 guard bug（任务书第3条 STOP 条件命中）

`docs\15-技术手册.md §2` 改动前三问的分类：这不是 A（契约漂移，无 mock）、不是 B（外部 stub 延后）、不是 C（真 bug——guard 逐字实现了 T04 原始文档语义，B4/B5/B6 三组既有测试全绿证明逻辑本身正确），是 **D：未建能力，需要设计先行**。

具体到"要不要修"这件事本身，有三条独立证据都指向"不该在 guard 层面无差别放宽"：

1. **文档语义冲突**：《接口设计》§1.5 明确写"`+SA` 作用域限定系统配置"，与 GAP 条目"SA 最高权限语义"的推论直接矛盾——`+SA` 从设计上就不是全局超级管理员，是和 `+PL`/`+EM` 同级的、限定作用域的叠加角色。
2. **代码库现有惯例反证**：`equipment.controller.ts` 里 `+SA` 出现在读端点（"SELF|DH+|+PL|+EM|+SA"），但**同一个模块的写端点**（如 `POST /equipment/categories` → `"DH+|+EM"`）**刻意不含 `+SA`**——如果"SA 该在所有 DH+ 端点全放行"是既定设计，这条本身也该算"bug"，但没人这么登记过，说明"per-endpoint 显式声明"才是项目一贯的设计惯例，不是遗漏。
3. **铁律范围冲突**：真正对齐 GAP 描述"POST /badges 等写端点 403"的修法，是逐个核对《接口设计》§3.x 每一张表格、按业务语义决定该端点是否要追加 `"|+SA"`（可能是几十个端点，跨 contribution/task/project/recruitment/knowledge/equipment/org 等十余个模块，每条都要对照产品语义判断，不是机械操作）——这些改动全部落在 **controller** 层的 `@VisibilityScope(...)` 字符串上。而本卡铁律**明确"不碰 controller"**。这不是巧合：能在我被允许的范围内（只碰 `visibility.guard.ts`）做出的唯一"修法"，就是让 Guard 把 `+SA` 塞进 `ROLE_OR_HIGHER_PATTERN` 分支、变成"持有 +SA 即满足任意 `X+` token"——这正是任务书明确划的红线："不许为了让主席能过就放宽成有 +SA 就万能"。范围边界本身就在提示：真正对的修法不属于这张卡。

**结论：不改 `visibility.guard.ts`。** 是否要把 `+SA` 从"系统配置限定叠加角色"升级为"全局 DH+ 等价角色"，是一个安全策略层面的产品/leader 决策，涉及十余个模块几十个写端点逐条评审，必须拍板后按模块逐条改 controller scope 字符串（"DH+" → "DH+|+SA"），不是本卡范围内能力所及，也不应该由实现 agent 单方面替产品做这个决定。

## 4. 本卡唯一改动：一条锁定既有行为的回归测试（非"修复"）

`apps/api/src/modules/privacy/privacy-guard.spec.ts` 新增 **B4b**（在既有 B4 之后、B5 之前），用真实断言把上面第 2 节的核查结论固化成可执行的回归保护，防止未来有人凭"直觉"把这个当 bug 悄悄改掉：

- 断言：`baseRole:'staff'` + 挂 `RoleAssignment(system_admin)`（`roleCodes=['ST','+SA']`）的成员访问纯 `"DH+"` 端点（不含 `"|+SA"`）**仍应 403**——这是既有设计，不是本卡要放宽的缺口。
- 测试正文引用了本报告第 1/3 节的全部依据（`docs/05 §1.5`、`role-assignment.entity.ts` 注释、已示范的 `DH+|+SA` 三处先例），任何人重开这个话题时能直接在测试里看到完整论证链。

**双向 mutation 证据**（真实执行，非推演）：

| 场景 | 操作 | privacy-guard.spec.ts 结果 |
|---|---|---|
| 基线（guard 未改） | 无 | 17/17 全绿（含新增 B4b） |
| **反例1：掏空我加的测试** | 删除 B4b | 16/16 绿（回到改动前状态，证明 B4b 是新增而非影子测试） |
| **反例2：模拟越权修法**（`tokenSatisfiedBy` 顶部加 `if (roleCodes.includes("+SA")) return true;`，即"有 +SA 就万能"） | 临时打入该行、跑测试、立即撤回 | **仅 B4b 变红**（`Tests: 1 failed, 16 passed, 17 total`），其余全部保持绿——精确命中"越权反例"，证明 B4b 确实是本卡红线的活体防线，不是摆设 |

第二行操作记录（已执行并撤回，`git diff -- .../visibility.guard.ts` 现为空，无残留）：
```
[gates] FAIL ... B4b GAP-C1-SA-badge 核查 ...
  expect(received).rejects.toThrow()
  Received promise resolved instead of rejected
  Resolved to value: true
Test Suites: 1 failed, 1 total
Tests:       1 failed, 16 passed, 17 total
```
撤回后重跑：`Tests: 17 passed, 17 total`，`git diff -- apps/api/src/modules/privacy/guards/visibility.guard.ts` 输出为空（guard 生产代码零改动）。

## 5. 角色矩阵（既有测试覆盖，本卡未改一行断言，逐条列出核对过的组合）

`privacy-guard.spec.ts` B 组（B1-B7，17 条，全绿）：

| 角色/token | SELF | DH+ | +SA | DH+\|+SA |
|---|---|---|---|---|
| 未登录 | 放行（PUBLIC 例外）/ SELF 401 | — | — | — |
| 干事 ST | 放行 | 403（B4） | 403（B5/B6） | 403（B6） |
| 部长 DH | 放行 | 放行（B4） | 403（B5） | 放行（B6） |
| 主席/指导老师 IC（`baseRole` chair/instructor） | 放行 | **放行（B4，无需 +SA）** | — | 放行（IC≥DH，B4 同理） |
| **staff + system_admin（roleCodes=['ST','+SA']）** | 放行 | **403（新增 B4b，设计使然）** | 放行（B5/B6，token 精确含 +SA 时） | 放行（B6，OR 命中 +SA） |
| 未声明 `@VisibilityScope` | 403（纵深防御，B7） | — | — | — |

"不该过的仍然 403"反例：干事 ST 对 `DH+`（B4）、`+SA`（B5/B6）、`DH+\|+SA`（B6）全部 403；`staff+SA` 对纯 `DH+`（新增 B4b）403；未声明 scope 的路由 403（B7）。

## 6. 实测全量数（gates.mjs，真实执行）

命令（cwd=`wt\sa`，corepack shim 已进 PATH，`.env` 已逐行注入进程环境，`CI=true`）：
```
node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod "privacy-guard\.spec\.ts$" --expect 17 --regress-min 1854
```

结果（`GATES_RESULT_JSON`，`pass:true`）：
- `lint(api)` — exit=0 ✅
- `tsc --noEmit` — exit=0 ✅
- 锚定 `privacy-guard\.spec\.ts$`（≥17）— **17 passed, 17 total** ✅
- 全量回归（≥1854）— **0 failed, 0 skipped, 1867 passed, 1867 total** ✅

补充核验（如实报告与任务书"dev 基线 1854"的算术对照）：单独 `git stash` 掉本卡新增的 B4b 后重跑锚定，得 **16/16**（即本分支起点 `504e658` 不含本卡改动时的 privacy-guard 用例数）；`1867 − 1(B4b) = 1866`，与任务书给出的 1854 相比高出 12，属分支自 1854 统计时点起、`504e658` 之前其余并行波次合并入 dev 带来的既有增量（本卡未新增除 B4b 外的任何测试/代码），不影响本卡"0 failed 0 skipped 且不低于基线"判据。既有 16 条权限测试（A/B/C/D 四组）改动前后逐条比对零破坏。

## 7. 交付物清单

- 改动文件：仅 `apps/api/src/modules/privacy/privacy-guard.spec.ts`（+1 测试用例 B4b，28 行，纯断言+注释，无生产逻辑改动）。
- `apps/api/src/modules/privacy/guards/visibility.guard.ts`：**零改动**（`git diff` 为空）。
- 本报告：`wt\sa\DELIVERY-SA-BADGE.md`（worktree 根，不 commit 由 leader 决定是否需要 commit，按惯例本文件本身不入库，仅 spec 改动入库）。

## 8. 给 leader 的 STOP 报告要点

- **根因判定**：GAP-C1-SA-badge **不是 guard bug**。`visibility.guard.ts` 的 `tokenSatisfiedBy()` 自 T04 首次提交起逐字未变，精确实现了《接口设计》§1.5 与 T04 任务卡原始设计语义；真实"主席"（`baseRole='chair'`）从建库起就已满足 `DH+`（B4 既有测试全程绿），从不依赖 `+SA`。
- **GAP 条目本身的措辞问题**：登记文字"主席(staff base+system_admin)"是 C-1 复审 agent 对"系统管理员测试账号"的口语化称呼，不是真实数据模型里"主席角色缺 +SA"的场景——数据模型上"主席"与"+SA"是正交的两个维度，不存在需要"配对"的数据缺陷。
- **真正待决策的问题**：`+SA` 目前按《接口设计》文档语义是"作用域限定系统配置"的叠加角色，并非全局超级管理员；`POST /badges` 等写端点 403 SA 持有者是当前**逐端点显式声明**设计的正常结果（equipment 模块同样存在写端点故意不含 `+SA` 的先例）。如果产品意图确实是让 `+SA` 在全系统所有 `DH+` 写端点都拥有等价权限，这需要：①产品/leader 就"+SA 全局等价 DH+"重新拍板（当前唯一拍板②明确限定在排行榜脱敏一处业务）；②拍板后逐模块逐端点核对《接口设计》§3.x 表格并批量把相关 `"DH+"` 改为 `"DH+|+SA"`（跨 contribution/task/project/recruitment/knowledge/equipment/org 等十余模块几十个端点，属 controller 改动，超出本卡"只碰 guard.ts"范围）。
- **本卡已完成**：新增回归测试 B4b 把"这不是缺口"的结论固化为可执行断言（双向 mutation 已验证：掏空测试→16/16 回退；模拟"+SA 万能"越权修法→仅 B4b 精确变红，已撤回，guard.ts 零残留改动）。gates.mjs 全量 PASS（锚定 17/17，全量回归 0 failed 0 skipped 1867/1867，≥ 任务书基线 1854）。
- **建议**：把"+SA 是否应全局等价 DH+"作为一条独立的产品拍板项登记进 `docs/00-总纲.md` 待拍板清单，拍板结果明确后再派发一张"逐 controller 补 +SA"的任务卡（范围会涉及多模块 controller，与本卡"只碰 guard"红线互斥，理应拆分为新卡）。
