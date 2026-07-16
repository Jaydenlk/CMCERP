import type { MockInviteCodeUsageRecord } from "../mock-recruitment-data";
import { BffContractError, isObject, property, requiredArray, requiredString } from "./common";

export interface InviteCodeUsageRecordList { data: MockInviteCodeUsageRecord[] }
function usage(value: unknown): MockInviteCodeUsageRecord {
  if (!isObject(value)) throw new BffContractError();
  return { id: requiredString(property(value, "id"), "usage.id"), inviteCodeId: requiredString(property(value, "inviteCodeId"), "usage.inviteCodeId"), usedByMemberId: requiredString(property(value, "usedByMemberId"), "usage.usedByMemberId"), usedByMemberName: requiredString(property(value, "usedByMemberName"), "usage.usedByMemberName"), usedAt: requiredString(property(value, "usedAt"), "usage.usedAt") };
}
export function assertInviteCodeUsageRecordList(value: unknown): InviteCodeUsageRecordList { return { data: requiredArray(property(value, "data")).map(usage) }; }
