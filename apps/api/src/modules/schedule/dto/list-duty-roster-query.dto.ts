// `GET /schedule/duty-roster` query — 《接口》§3.9 行2："query：范围"。
import { IsDateString, IsOptional, IsUUID } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class ListDutyRosterQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  rangeStart?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  rangeEnd?: string;

  /** `DH+` 查全部时可选按成员过滤；`ST` 角色本参数由服务层强制忽略并收窄为本人（同 `《数据模型》§16` 查询层强制过滤精神）。 */
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  memberId?: string;
}
