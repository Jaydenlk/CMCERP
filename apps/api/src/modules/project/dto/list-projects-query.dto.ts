// `GET /projects` query — 《接口》§3.4 行2。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { ProjectDepartment, ProjectStatus } from "../entities/project.entity";

const DEPARTMENTS: ProjectDepartment[] = ["photo", "video", "joint"];
const STATUSES: ProjectStatus[] = ["active", "closed", "archived"];

export class ListProjectsQueryDto {
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: ProjectDepartment;

  @IsOptional()
  @IsIn(STATUSES)
  status?: ProjectStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
