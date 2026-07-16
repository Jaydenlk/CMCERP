/// <reference types="jest" />
import { assertMergeTargetMembers } from "./route";
describe("merge target members BFF contract", () => {
  it("accepts id/name-only candidates", () => expect(assertMergeTargetMembers({ data: [{ id: "member-1", name: "Member" }] })).toEqual({ data: [{ id: "member-1", name: "Member" }] }));
  it("rejects malformed candidates", () => expect(() => assertMergeTargetMembers({ data: [{ id: "member-1" }] })).toThrow("CONTRACT_INVALID"));
});
