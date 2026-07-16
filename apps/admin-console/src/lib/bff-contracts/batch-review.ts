import { BffContractError, isObject, property, requiredArray, requiredBoolean, requiredString } from "./common";

/** `RecruitmentApplication`（真实后端实体形状，见
 * `apps/api/src/modules/recruitment/entities/recruitment-application.entity.ts`）
 * 批量页只消费 `id`/`name`/`phone`/`email`/`status` 四个展示字段，其余字段
 * 透传不做裁剪（真实响应多返字段不报错，见 docs/15 §8 决策树第2条）。 */
export interface RecruitmentApplicationView {
  id: string;
  status: string;
  [key: string]: unknown;
}
export interface BatchReviewResult { approved: string[]; failed: { id: string; message: string }[] }
export interface BatchReviewTokenResult { valid: boolean; applications: RecruitmentApplicationView[] }
function strings(value: unknown): string[] { const values = requiredArray(value); if (!values.every((item) => typeof item === "string")) throw new BffContractError(); return values as string[]; }
function application(value: unknown): RecruitmentApplicationView { if (!isObject(value)) throw new BffContractError(); requiredString(property(value, "id"), "application.id"); requiredString(property(value, "status"), "application.status"); return value as RecruitmentApplicationView; }
export function assertBatchReviewResult(value: unknown): BatchReviewResult {
  if (!isObject(value)) throw new BffContractError();
  return { approved: strings(property(value, "approved")), failed: requiredArray(property(value, "failed")).map((item) => { if (!isObject(item)) throw new BffContractError(); return { id: requiredString(property(item, "id"), "failed.id"), message: requiredString(property(item, "message"), "failed.message") }; }) };
}
export function assertBatchReviewToken(value: unknown): BatchReviewTokenResult {
  if (!isObject(value)) throw new BffContractError();
  const valid = requiredBoolean(property(value, "valid"));
  if (!valid) return { valid: false, applications: [] };
  return { valid, applications: requiredArray(property(value, "applications")).map(application) };
}
