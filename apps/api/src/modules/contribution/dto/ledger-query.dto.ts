// `GET /contribution/ledger` query — 《接口》§3.6 行1：`memberId`/时间范围。
import { IsDateString, IsOptional, IsUUID } from "class-validator";

export class LedgerQueryDto {
  @IsOptional()
  @IsUUID()
  memberId?: string;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;
}
