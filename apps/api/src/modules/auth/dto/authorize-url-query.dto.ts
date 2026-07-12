import { IsOptional, IsString } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

/** `GET /auth/feishu/authorize-url` — 《接口》§2.1 行1 */
export class AuthorizeUrlQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  redirect?: string;
}
