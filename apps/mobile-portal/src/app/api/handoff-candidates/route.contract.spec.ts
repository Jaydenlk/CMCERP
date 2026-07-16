/// <reference types="jest" />
import { assertHandoffCandidates } from "./route";
describe("handoff candidates BFF contract", () => {
  it("keeps active and departed candidates", () => expect(assertHandoffCandidates({ data: [{ id: "member-1", name: "Member", status: "active" }, { id: "member-2", name: "Former", status: "departed" }] }).data).toHaveLength(2));
  it("rejects malformed candidates", () => expect(() => assertHandoffCandidates({ data: [{ id: "member-1", name: "Member", status: "retired" }] })).toThrow("CONTRACT_INVALID"));
});
