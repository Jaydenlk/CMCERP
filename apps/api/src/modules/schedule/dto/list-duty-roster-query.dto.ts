// `GET /schedule/duty-roster` query — 《接口》§3.9 行2："query：范围"。
import { IsDateString, IsOptional, IsUUID } from "class-validator";

export class ListDutyRosterQueryDto {
  @IsOptional()
  @IsDateString()
  rangeStart?: string;

  @IsOptional()
  @IsDateString()
  rangeEnd?: string;

  /** `DH+` 查全部时可选按成员过滤；`ST` 角色本参数由服务层强制忽略并收窄为本人（同 `《数据模型》§16` 查询层强制过滤精神）。 */
  @IsOptional()
  @IsUUID()
  memberId?: string;
}
