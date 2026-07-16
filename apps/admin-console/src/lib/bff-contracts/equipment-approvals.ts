import type { components, operations } from "@mediahub/dto";
import { BffContractError, isObject, property, requiredArray, requiredString } from "./common";

export type BorrowRecordsQuery = NonNullable<operations["EquipmentController_listBorrowRecords"]["parameters"]["query"]>;
export type EquipmentQuery = NonNullable<operations["EquipmentController_listEquipment"]["parameters"]["query"]>;
export type EquipmentApprovalError = components["schemas"]["AppErrorResponseDto"];

export interface EquipmentApprovalRecord {
  id: string; equipmentId: string; status: string; requestedStartAt: string; requestedEndAt: string;
  conditionPhotoAttachment: string[] | null; signatureAttachment: string[] | null;
}
export interface EquipmentApprovalEquipment { id: string; categoryId: string }
export interface EquipmentApprovalCategory { id: string }
export interface EquipmentApprovalItem {
  record: EquipmentApprovalRecord;
  equipment: EquipmentApprovalEquipment | null;
  category: EquipmentApprovalCategory | null;
}
export interface EquipmentApprovalResponse { data: EquipmentApprovalItem[] }

function stringArrayOrNull(value: unknown): string[] | null {
  if (value === null) return null;
  const items = requiredArray(value);
  if (!items.every((item) => typeof item === "string")) throw new BffContractError();
  return items as string[];
}

export function assertEquipmentApprovalRecord(value: unknown): EquipmentApprovalRecord {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "record.id");
  requiredString(property(value, "equipmentId"), "record.equipmentId");
  requiredString(property(value, "status"), "record.status");
  requiredString(property(value, "requestedStartAt"), "record.requestedStartAt");
  requiredString(property(value, "requestedEndAt"), "record.requestedEndAt");
  stringArrayOrNull(property(value, "conditionPhotoAttachment"));
  stringArrayOrNull(property(value, "signatureAttachment"));
  return value as EquipmentApprovalRecord;
}

function assertEquipment(value: unknown): EquipmentApprovalEquipment {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "equipment.id");
  requiredString(property(value, "categoryId"), "equipment.categoryId");
  return value as EquipmentApprovalEquipment;
}

function assertCategory(value: unknown): EquipmentApprovalCategory {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "category.id");
  return value as EquipmentApprovalCategory;
}

export function assertEquipmentApprovalResponse(value: unknown): EquipmentApprovalResponse {
  return {
    data: requiredArray(property(value, "data")).map((item) => {
      if (!isObject(item)) throw new BffContractError();
      const equipment = property(item, "equipment");
      const category = property(item, "category");
      return {
        record: assertEquipmentApprovalRecord(property(item, "record")),
        equipment: equipment === null ? null : assertEquipment(equipment),
        category: category === null ? null : assertCategory(category),
      };
    }),
  };
}

export function assertRolesBody(value: unknown): string[] {
  if (!isObject(value)) throw new BffContractError();
  const roles = requiredArray(property(value, "roles"));
  if (!roles.every((role) => typeof role === "string")) throw new BffContractError();
  return roles as string[];
}
