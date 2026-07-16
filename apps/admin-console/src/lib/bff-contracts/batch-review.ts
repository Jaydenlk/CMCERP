import type { MockRecruitmentApplication } from "../mock-recruitment-data";
import { MOCK_RECRUITMENT_BATCH_TOKENS } from "../mock-recruitment-data";
import { BffContractError, isObject, property, requiredArray, requiredBoolean, requiredString } from "./common";

export interface BatchReviewResult { approved: string[]; failed: { id: string; message: string }[] }
export interface BatchReviewTokenResult { valid: boolean; applications: MockRecruitmentApplication[] }
function strings(value: unknown): string[] { const values = requiredArray(value); if (!values.every((item) => typeof item === "string")) throw new BffContractError(); return values as string[]; }
function application(value: unknown): MockRecruitmentApplication { if (!isObject(value)) throw new BffContractError(); requiredString(property(value, "id"), "application.id"); requiredString(property(value, "status"), "application.status"); return value as MockRecruitmentApplication; }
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
export function consumeRecruitmentBatchToken(token: string): void { const entry = MOCK_RECRUITMENT_BATCH_TOKENS[token]; if (entry) entry.valid = false; }
