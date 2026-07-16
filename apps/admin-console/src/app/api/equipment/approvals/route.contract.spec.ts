/// <reference types="jest" />
import { assertEquipmentApprovalResponse } from "../../../../lib/bff-contracts/equipment-approvals";
describe("equipment approvals BFF contract", () => {
  const item = { record: { id: "borrow-1", equipmentId: "equipment-1", status: "pending_approval", requestedStartAt: "2026-07-16", requestedEndAt: "2026-07-17", conditionPhotoAttachment: null, signatureAttachment: [] }, equipment: { id: "equipment-1", categoryId: "category-1" }, category: { id: "category-1" } };
  it("accepts a joined record", () => expect(assertEquipmentApprovalResponse({ data: [item] }).data[0]).toEqual(item));
  it("rejects a missing join key", () => expect(() => assertEquipmentApprovalResponse({ data: [{ ...item, record: { ...item.record, equipmentId: undefined } }] })).toThrow("CONTRACT_INVALID"));
});
