// `POST /members/:id/badges` body — 《接口》§3.6：`{ badgeId }`。
import { IsUUID } from "class-validator";

export class AwardBadgeDto {
  @IsUUID()
  badgeId!: string;
}
