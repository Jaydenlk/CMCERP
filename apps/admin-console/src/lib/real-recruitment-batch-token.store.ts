// 招新批量审批深链一次性 token —— BFF 本地簿记（《架构》§4.3）。
//
// 背景（同 G48 `TaskBatchTokenStore` 先例，`apps/api/src/modules/task/
// task-batch-token.store.ts` 头部注释同构）：Bot 侧 ≥5 人批量场景生成深链
// token 下发给管理员的流程尚未接线到任何后端持久化层——`recruitment`
// 模块没有对应的 `RecruitmentBatchTokenStore`/Redis 实现（比 task 域缺口更
// 大：task 域至少已有 `TaskBatchTokenStore` 类只是未接 HTTP controller，
// recruitment 域连该类都不存在）。真实端点面（openapi.json 100 paths）里
// 不存在任何 `batch-token`/`batch-review` 路径——这不是"契约漂移"，是
// "未建能力"（docs/15 §2 三问分类 D 类：不修，只登记，见 DELIVERY 缺口节，
// 对应 leader 台账新登记项，同 G48 处置口径）。
//
// 本文件与纯 mock 服务的关键区别：token→applicationIds 的映射关系本身仍是
// BFF 进程内簿记（因为没有真实后端可查），但 token 一旦解析出
// `applicationIds`，后续「查看这些报名的真实数据」「提交审批决定」两步
// 全部改为调真实 `GET /recruitment/applications` + 真实
// `POST /recruitment/applications/:id/review`（见
// `batch-token/route.ts`/`batch-review/route.ts`），不再有任何业务数据是
// 编出来的——只有"token 存在哪里"这一件事是 BFF 本地状态，与 G48 对 task
// 域的处置完全同构。
//
// 固定测试 token（同旧 `mock-recruitment-data.ts MOCK_RECRUITMENT_BATCH_TOKENS`
// 口径延续，供 Phase-2 Playwright"链接已失效"边界场景验收）：
// - `valid-recruitment-batch-token` → 绑定两条真实报名 id（见下方
//   `SEED_APPLICATION_IDS`，联调时需替换为真实库里存在的 id，见
//   DELIVERY 报告"联调待办"节）。
// - `expired-recruitment-batch-token` → 恒定失效，验证边界场景。
export interface BatchTokenEntry {
  valid: boolean;
  applicationIds: string[];
}

/** 进程内一次性 token 簿记（同 `mock-recruitment-data.ts` 原有 module-level
 * 对象手法延续，无需引入 Redis——招新批量审批频率低，且 token 生产侧
 * （Bot）尚未接线，引入外部存储对当前唯一消费方（本文件）无收益）。 */
const BATCH_TOKENS: Record<string, BatchTokenEntry> = {
  "valid-recruitment-batch-token": { valid: true, applicationIds: [] },
  "expired-recruitment-batch-token": { valid: false, applicationIds: [] },
};

/** 联调环境可通过该函数为固定测试 token 绑定真实 `RecruitmentApplication.id`
 * （真实数据库主键为 UUID，与旧 mock 的 `app-001` 字符串不兼容，见 DELIVERY
 * 报告联调待办）。生产路径下（Bot 尚未接线 issueToken）该表恒为空绑定，
 * `valid-recruitment-batch-token` 校验通过但 `applicationIds` 为空数组，
 * 页面会渲染"共 0 条报名"——诚实反映"token 存在但未绑定任何真实数据"的
 * 现状，不伪造数据填充。 */
export function seedBatchTokenApplicationIds(token: string, applicationIds: string[]): void {
  const entry = BATCH_TOKENS[token];
  if (entry) entry.applicationIds = applicationIds;
}

export function validateBatchToken(token: string | null): BatchTokenEntry {
  if (!token) return { valid: false, applicationIds: [] };
  const entry = BATCH_TOKENS[token];
  if (!entry || !entry.valid) return { valid: false, applicationIds: [] };
  return { valid: true, applicationIds: entry.applicationIds };
}

/** 一次性消费：提交成功后立即失效，重放同一个 token 第二次必定拿不到数据
 * （与 `TaskBatchTokenStore.consumeToken()` 同一"读取即失效"语义）。 */
export function consumeBatchToken(token: string): void {
  const entry = BATCH_TOKENS[token];
  if (entry) entry.valid = false;
}
