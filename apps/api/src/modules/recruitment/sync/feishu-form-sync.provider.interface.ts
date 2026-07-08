// 飞书招新表单同步 Provider 接口 — 《数据模型》§17.1 判据"飞书→系统单向"、
// 《任务卡》T39 step2："真实凭证缺失时用固定fixture模拟同步数据，真实同步
// 机制（webhook或轮询）待EXT2联调确认"。
//
// 设计决定（同 `../../llm/llm.provider.interface.ts` mock/真实二选一的既有
// 先例，`../../knowledge/queue/feishu-write-queue.interface.ts` 同类接口
// 隔离手法）：本接口只定义"拉取一批飞书表单原始记录"这一件事，`recruitment
// .service.ts` 的 `syncFromFeishu()` 不关心底层是 webhook 推送落地的缓冲区
// 还是轮询 Bitable API，只消费本接口。今晚（《任务卡》T39 STOP点）默认按
// 轮询实现，先用固定 fixture provider 打通同步→落库→REST 读取全链路；
// EXT2 联调阶段若确认走 webhook，只需新增一个实现本接口的
// `webhook.provider.ts` 并在 `recruitment.module.ts` 换绑，不改动
// `recruitment.service.ts`/`recruitment.controller.ts` 任何一行。
export interface FeishuFormRecordRaw {
  feishuFormRecordId: string;
  name: string;
  phone: string;
  email: string;
  photoAttachment: string[];
  signatureAttachment: string[];
}

export const FEISHU_FORM_SYNC_PROVIDER = Symbol("FEISHU_FORM_SYNC_PROVIDER");

export interface FeishuFormSyncProvider {
  /** 拉取当前飞书原生招新表单的全部（或增量）原始记录，供 `syncFromFeishu()` upsert 落库。 */
  fetchApplications(): Promise<FeishuFormRecordRaw[]>;
}
