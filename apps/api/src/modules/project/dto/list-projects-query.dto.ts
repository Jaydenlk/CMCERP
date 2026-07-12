// `GET /projects` query — 《接口》§3.4 行2。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { ProjectDepartment, ProjectStatus } from "../entities/project.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const DEPARTMENTS: ProjectDepartment[] = ["photo", "video", "joint"];
const STATUSES: ProjectStatus[] = ["active", "closed", "archived"];

export class ListProjectsQueryDto {
  @ApiPropertyOptional({ enum: ["photo", "video", "joint"] })
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: ProjectDepartment;

  @ApiPropertyOptional({ enum: ["active", "closed", "archived"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: ProjectStatus;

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
