import { IsOptional, IsString } from "class-validator";

/** `GET /auth/feishu/authorize-url` — 《接口》§2.1 行1 */
export class AuthorizeUrlQueryDto {
  @IsOptional()
  @IsString()
  redirect?: string;
}
