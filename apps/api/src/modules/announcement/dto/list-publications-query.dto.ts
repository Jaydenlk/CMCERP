// `GET /announcements/:id/publications` query — 分页参数，与
// `list-announcements-query.dto.ts` 同一约定（page/pageSize，1..100，
// service 层夹 MAX_PAGE_SIZE）。CONTENT-FE-1 遗留缺口②补：本卡新增端点。
import { Type } from "class-transformer";
import { IsInt, IsOptional, Min } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class ListPublicationsQueryDto {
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
