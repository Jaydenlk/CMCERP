// `GET /equipment/borrow-records` query — 《接口》§3.5 行10：`borrowerId`/`status`/`equipmentId`。
import { IsIn, IsOptional, IsUUID } from "class-validator";
import type { BorrowRecordStatus } from "../entities/borrow-record.entity";

const STATUSES: BorrowRecordStatus[] = [
  "pending_approval",
  "approved",
  "picked_up",
  "returned",
  "overdue",
  "rejected",
];

export class ListBorrowRecordsQueryDto {
  @IsOptional()
  @IsUUID()
  borrowerId?: string;

  @IsOptional()
  @IsIn(STATUSES)
  status?: BorrowRecordStatus;

  @IsOptional()
  @IsUUID()
  equipmentId?: string;
}
