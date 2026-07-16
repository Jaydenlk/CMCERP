import { BffContractError, isObject, property, requiredArray, requiredString } from "./common";

/** `InviteCodeUsageRecordItemDto`（真实后端 G42 响应形状）—— 见
 * `apps/api/src/modules/recruitment/dto/invite-code-usage-record-response.dto.ts`。 */
export interface InviteCodeUsageRecordItem {
  id: string;
  inviteCodeId: string;
  usedByMemberId: string;
  usedByMemberName: string;
  usedAt: string;
}
export interface InviteCodeUsageRecordList { data: InviteCodeUsageRecordItem[] }
function usage(value: unknown): InviteCodeUsageRecordItem {
  if (!isObject(value)) throw new BffContractError();
  return { id: requiredString(property(value, "id"), "usage.id"), inviteCodeId: requiredString(property(value, "inviteCodeId"), "usage.inviteCodeId"), usedByMemberId: requiredString(property(value, "usedByMemberId"), "usage.usedByMemberId"), usedByMemberName: requiredString(property(value, "usedByMemberName"), "usage.usedByMemberName"), usedAt: requiredString(property(value, "usedAt"), "usage.usedAt") };
}
export function assertInviteCodeUsageRecordList(value: unknown): InviteCodeUsageRecordList { return { data: requiredArray(property(value, "data")).map(usage) }; }
