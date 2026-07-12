// `GET /equipment` query — 《接口》§3.5 行3：`categoryId`/`status`/分页。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsUUID, Min } from "class-validator";
import type { EquipmentStatus } from "../entities/equipment.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const STATUSES: EquipmentStatus[] = [
  "available",
  "borrowed",
  "maintenance",
  "retired",
  "reserved",
];

export class ListEquipmentQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: ["available", "borrowed", "maintenance", "retired", "reserved"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: EquipmentStatus;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
