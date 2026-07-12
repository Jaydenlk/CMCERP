// `GET /equipment/borrow-records` query — 《接口》§3.5 行10：`borrowerId`/`status`/`equipmentId`。
import { IsIn, IsOptional, IsUUID } from "class-validator";
import type { BorrowRecordStatus } from "../entities/borrow-record.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const STATUSES: BorrowRecordStatus[] = [
  "pending_approval",
  "approved",
  "picked_up",
  "returned",
  "overdue",
  "rejected",
];

export class ListBorrowRecordsQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  borrowerId?: string;

  @ApiPropertyOptional({ enum: ["pending_approval", "approved", "picked_up", "returned", "overdue", "rejected"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: BorrowRecordStatus;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  equipmentId?: string;
}
