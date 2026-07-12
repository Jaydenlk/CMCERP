import { IsString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

/** `GET /auth/feishu/callback` — 《接口》§2.1 行2 */
export class FeishuCallbackQueryDto {
  @ApiProperty({ type: String })
  @IsString()
  code!: string;

  @ApiProperty({ type: String })
  @IsString()
  state!: string;
}
