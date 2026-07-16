/// <reference types="jest" />
import { assertInviteCodeUsageRecordList } from "../../../../../lib/bff-contracts/invite-usage-records";
describe("invite usage records BFF contract", () => {
  it("accepts matching records and an empty result", () => { expect(assertInviteCodeUsageRecordList({ data: [] })).toEqual({ data: [] }); expect(assertInviteCodeUsageRecordList({ data: [{ id: "usage-1", inviteCodeId: "invite-1", usedByMemberId: "member-1", usedByMemberName: "Member", usedAt: "2026-07-16T00:00:00.000Z" }] }).data).toHaveLength(1); });
  it("rejects malformed records", () => expect(() => assertInviteCodeUsageRecordList({ data: [{ id: "usage-1" }] })).toThrow("CONTRACT_INVALID"));
});
