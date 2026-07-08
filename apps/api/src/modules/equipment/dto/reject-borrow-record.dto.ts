// `POST /equipment/borrow-records/:id/reject` body — 《接口》§3.5 行8：`{ reason }`。
import { IsString } from "class-validator";

export class RejectBorrowRecordDto {
  @IsString()
  reason!: string;
}
