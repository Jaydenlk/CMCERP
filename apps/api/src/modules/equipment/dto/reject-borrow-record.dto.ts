// `POST /equipment/borrow-records/:id/reject` body — 《接口》§3.5 行8：`{ reason }`。
import { IsString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class RejectBorrowRecordDto {
  @ApiProperty({ type: String })
  @IsString()
  reason!: string;
}
