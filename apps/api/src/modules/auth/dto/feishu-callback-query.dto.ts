import { IsString } from "class-validator";

/** `GET /auth/feishu/callback` — 《接口》§2.1 行2 */
export class FeishuCallbackQueryDto {
  @IsString()
  code!: string;

  @IsString()
  state!: string;
}
