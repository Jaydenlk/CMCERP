// 固定 fixture 同步 Provider — 《任务卡》T39 step2 默认实现（真实凭证缺失，
// 今晚只开发不联调，见用户夜间自治规则"所有外部凭证一律mock/可控测试"）。
//
// 本实现不发起任何网络请求，返回一份内置固定 fixture 数据集，仅用于打通
// "同步→落库→REST 读取"全链路与去重合并逻辑的真实可测试性。真实飞书
// Bitable 接入（`@larksuiteoapi/node-sdk`）留给 EXT2 联调阶段按
// `../feishu-form-sync.provider.interface.ts` 接口新增实现类替换，不改动
// 本模块其余代码。
import { Injectable } from "@nestjs/common";
import { FeishuFormRecordRaw, FeishuFormSyncProvider } from "./feishu-form-sync.provider.interface";

const FIXTURE_RECORDS: readonly FeishuFormRecordRaw[] = [
  {
    feishuFormRecordId: "feishu-form-rec-fixture-0001",
    name: "示例新生甲",
    phone: "13800000001",
    email: "fixture001@example.com",
    photoAttachment: ["https://fixture.local/photo/0001.jpg"],
    signatureAttachment: ["https://fixture.local/signature/0001.jpg"],
  },
  {
    feishuFormRecordId: "feishu-form-rec-fixture-0002",
    name: "示例新生乙",
    phone: "13800000002",
    email: "fixture002@example.com",
    photoAttachment: ["https://fixture.local/photo/0002.jpg"],
    signatureAttachment: ["https://fixture.local/signature/0002.jpg"],
  },
];

@Injectable()
export class FixtureFeishuFormSyncProvider implements FeishuFormSyncProvider {
  async fetchApplications(): Promise<FeishuFormRecordRaw[]> {
    return FIXTURE_RECORDS.map((record) => ({ ...record }));
  }
}
