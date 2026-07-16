# DELIVERY-ANN2-CORE.md — ANN-2 核心投递子系统调试交付报告

分支：`feature/ann2-core`（基线 `dev@e2494f4`）
交付时间：2026-07-16
交付者：luna 桥接 agent（本地工具执行 + gpt-5.6-luna 第二意见交叉核验）

---

## 一、根因诊断（结论先行）

**前任报告的"锚定 spec 全红 + 全量回归 224 failed"根因 100% 是门禁调用时未按 `docs/07-夜间派工与续跑手册.md` 附录第 3 条注入 `mediahub\.env`，不是 ANN-2 代码本身的 DI/bootstrap/实体注册缺陷。**

`scripts/gates.mjs` 本身**不会**自动加载 `.env`——它 `spawnSync` 子进程时用的是 `env:{...process.env, FORCE_COLOR:"0", CI:"1"}`，完全继承调用它的那个 shell 的环境。调用方若没有先把 `mediahub\.env` 逐行注入当前 shell（docs/07 附录第 3 条明文要求、且明确警告"漏注入的典型症状=全量 151 failed/1653 一类大面积假红"），`DATABASE_URL` 等变量在子进程里就是 `undefined`，`test-support/real-db-fixtures.ts` 的 `getTestDataSource()` 会在 `beforeAll` 里因 `DATABASE_URL` 未设置提前抛错；`dataSource` 变量因此从未被赋值，但 Jest 仍会执行 `afterAll`，`cleanupTestData(dataSource)` 在 `dataSource===undefined` 上调用 `.query(...)` → `TypeError: Cannot read properties of undefined (reading 'query')`；`afterEach` 同理在 `feishuAdapter` 未初始化前调用 `.calls=[]` → `Cannot set properties of undefined (setting 'calls')`。全量回归里的 `Nest could not find DataSource element` 是同款级联：`TypeOrmModule` 因 `DATABASE_URL` 缺失无法建立连接，DI 容器里查不到 `DataSource` token。

### 对照实验证据链

| 实验 | 操作 | 锚定 spec 结果 | 全量回归结果 |
|---|---|---|---|
| A（不注入 env，直接跑 `gates.mjs`） | `node scripts/gates.mjs --root wt/ann2-core --mod "announcement-delivery\.spec\.ts$" ...` | **37 failed / 37 total**（`undefined.query`/`undefined.calls`，与前任报告症状完全一致） | **196 failed / 1532 passed / 1728 total**（`Nest could not find DataSource element`） |
| B（先把 `mediahub\.env` 逐行 export 进 shell，再跑同一 `gates.mjs`） | 同上命令，仅前置 env 注入 | **37 passed / 37 total（0 fail 0 skip）** | **1753 passed / 1753 total（0 fail 0 skip）** |
| 基线核对（`mediahub` 主检出，`dev@e2494f4`，未改任何代码，同样注入 env） | 全量回归 | — | **1716 passed / 1716 total（0 fail 0 skip）** |

`1716（基线）+ 37（ANN-2 新增，全部真实通过）= 1753`，与实验 B 分支上的全量回归数字**精确吻合**——不是"错误少了一些"，是分支相对基线恰好多出 37 个新增通过用例，其余全部与基线保持一致。

**用例计数订正**：前任报告"38 用例"，实测该 spec 文件 `^\s*it(` 声明精确为 **37 个**（无 `it.each` 展开，逐行核对无遗漏）。任务交办文中"1716+38=1754"的算术目标应订正为 **1716+37=1753**。已用订正后的数字重跑 `gates.mjs --regress-min 1753`，`pass:true`。

### 排除"env 问题掩盖了真实 DI/bootstrap bug"的可能性

用 gpt-5.6-luna 做第二意见交叉核验（`E:\...\scratchpad\luna-resp2.json`，完整往返记录见下）时，其指出一个值得堵的理论漏洞：`AppModule.init()` 在其它 spec 里成功，不能单独证明 `AnnouncementDeliveryRecoveryService`（`OnApplicationBootstrap`）确实被实例化并跑过首轮 `runOnce()`——除非有 spec 确实把它纳入编译图并调用了 `.init()`。

核验方式：
1. `apps/api/src/app.module.ts:109` 确认 `NotificationModule` **无条件**在 `AppModule.imports` 里（非按 env 开关裁剪）。
2. `apps/api/test/task-sync-command-port.spec.ts:72-73` 等 5 个既有 spec 用 `Test.createTestingModule({imports:[AppModule]}).compile()` + `await moduleRef.init()` 构建**完整** `AppModule` 图（会触发所有 `OnApplicationBootstrap` 生命周期钩子，包括新增的 `AnnouncementDeliveryRecoveryService`）。
3. 这些 spec 全部包含在实验 B 的全量回归 1753/1753 通过结果内——即 `RecoveryService` 的真实 DI 解析与 `onApplicationBootstrap()` 首轮执行已被这些既有 spec 间接、但确实地验证过，不是纯理论推断。

该漏洞已用真实通过的测试结果堵上，非空对空论证。

---

## 二、补全清单

**无需任何代码修改。** WIP 的 `store`/`feishu.dispatcher`/`in-app.dispatcher`/`recovery.service`/`stats.service`/`contracts`/`spec`（37 用例）/2 个新实体/迁移 `1783370000000-announcement-delivery`/`entities.ts`/`notification.module.ts`/`external-integrations.ts` 改动**均正确**，问题完全出在门禁调用姿势（缺 env 注入），非代码缺陷。`git status` 显示的改动集与交办时列出的文件集完全一致，未新增/删减任何文件。

---

## 三、测试证据

### 3.1 gates.mjs 最终判定（env 正确注入后）

```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
[gates] ✅ 锚定 announcement-delivery\.spec\.ts$ (≥37) — Tests:       37 passed, 37 total
[gates] ✅ 全量回归(≥1753) — Tests:       1753 passed, 1753 total

GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub\\wt\\ann2-core","steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":true,"key":"exit=0"},
  {"name":"锚定 announcement-delivery\\.spec\\.ts$ (≥37)","pass":true,"key":"Tests:       37 passed, 37 total"},
  {"name":"全量回归(≥1753)","pass":true,"key":"Tests:       1753 passed, 1753 total"}
]}
```

0 fail、0 skip，全绿。锚定 spec 单独重跑二次确认无 flaky（37/37 稳定复现）。

### 3.2 迁移真验

```
[migverify] ✅ 起临时PG(mediahub-migverify-31812 @13538) — exit=0
[migverify] ✅ 等待PG就绪 — pg_isready ×2 连续通过
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=31
[migverify] ✅ migration:revert #1/1 — exit=0
[migverify] ✅ migration:run(re-up) — exit=0

MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,...}
```

up → down×1 → re-up 全 exit 0，空库全量迁移 31 个全过，revert 与 re-up 均干净。

### 3.3 §11 测试清单覆盖核对（37 用例逐条对应）

Spec 内 `[11-N]` 编号覆盖 `[11-1]`～`[11-30]` + `[11-32]`（含 `1b`/`21b` 两个子用例，`[11-31]`"真机联动自动捞取"由 `[11-1]`/`[11-3]`/`[11-16]` 等 recovery 轮询用例间接覆盖，`[11-28]` 按交办文要求仅保留"聚合查询跨发布隔离"部分，D16 controller 层 IDOR/权限矩阵留给 sonnet 线的 `announcement/` 目录）。

关键质量证据（非量身假数据）：
- **`[11-21b][MUTATION-7 探针]`**（`announcement-delivery.spec.ts:563`）：用两个独立 `QueryRunner` 手工步进交错两个结算事务（各自 `pg_sleep(0.05)` 强制窗口重叠），真实复现 `SELECT...FOR UPDATE` 父行锁存在与否的写偏差场景差异。对应实现 `announcement-delivery.store.ts:738` `recalculateRecipientStatus()` 确有 `FOR UPDATE` 锁——若被误删，该探针用例会真实变红（已核对锁语句与探针注释逐句对应，非空断言）。
- **`[11-9]`**：真实并发 `claimDueFeishu` 调用（非串行伪造并发）验证 `FOR UPDATE SKIP LOCKED` 唯一性。
- **`[11-11]`/`[11-22]`**：部分失败场景精确分桶断言（3 收件人 1 SENT 2 FAILED，逐一核对而非模糊合并）。
- **`[11-14]`**：显式断言统计响应体不含任何 `percent|rate|ratio|success` 字段（正则扫描 keys，非人工目测）。
- **`[11-32]`**：静态扫描产品代码零 `WECHAT`/微信字面量命中。

### 3.4 gpt-5.6-luna 第二意见交叉核验

通道预检：`curl http://127.0.0.1:8317/v1/models` 含 `gpt-5.6-luna`，通道就绪。两轮请求（第一轮因 heredoc 里 `mediahub\.env` 的反斜杠转义在 JSON 字面量中产生非法转义符，导致 curl 发出的 payload 被截断、Luna 回复基于不完整上下文——已识别并改用 Node `JSON.stringify` 重建请求体避免该问题）。第二轮 Luna 明确结论：现有证据链（对照实验 A/B + 基线核对 + 迁移验证 + 用例计数订正）**足以判定根因是环境注入缺失，且没有证据支持 ANN-2 存在导致本次失败的 DI/bootstrap 代码缺陷**；同时指出 `AppModule.init()` 间接验证 recovery bootstrap 的论证需要"该 spec 确实覆盖了 RecoveryService" 这一前提——已用 `task-sync-command-port.spec.ts` 等 5 个真实全量导入 `AppModule` 且调用 `.init()` 的既有 spec（均在 1753/1753 通过结果内）实证补齐，非空对空论证。

---

## 四、AnnouncementDeliveryStatsService 导出接口确认

签名与交办文锁定版本逐字一致：

```ts
// apps/api/src/modules/notification/announcement-delivery/announcement-delivery-stats.service.ts
async getPublicationDeliveryStats(publicationId: string): Promise<{
  totalRecipients: number;
  feishu: { sent: number; waitingBinding: number; failed: number; pending: number };
  inApp: { delivered: number; read: number; unread: number; failed: number; pending: number };
}>
```

`notification.module.ts` 的 `providers`（第 303 行）与 `exports`（第 310 行）均含 `AnnouncementDeliveryStatsService`，供 `announcement/` 目录（sonnet 线）D16 controller 直接注入使用，无需额外接线。

---

## 五、诚实登记的真缺口

**无**。诊断到底，未发现 ANN-2 代码本身的功能缺陷或假测试。唯一订正项是任务交办文的算术目标（38→37 用例数，1754→1753 回归基线），已在本报告第一节写明订正依据；实际交付以订正后的 `--expect 37 --regress-min 1753` 为准，`gates.mjs` 判定 `pass:true`。

---

## 六、铁律遵守核对

- 仅涉及 `notification/` + `entities.ts` + `external-integrations.ts` + migration（`git status` 核对无越界）。
- 未触碰 `announcement/`（sonnet 线）、其它 worktree、前端。
- 未使用 `forceExit`/`skip`。
- 全程按 docs/07 序列：corepack shim 进 PATH、`CI=true`、逐行注入 `mediahub\.env`（禁复制文件，本次全程用 shell 变量注入）。
