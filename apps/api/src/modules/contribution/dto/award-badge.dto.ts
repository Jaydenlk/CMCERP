// `POST /members/:id/badges` body — 《接口》§3.6：`{ badgeId }`。
import { IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class AwardBadgeDto {
  @ApiProperty({ type: String })
  @IsUUID()
  badgeId!: string;
}
