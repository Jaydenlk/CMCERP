import { IsString } from "class-validator";

/** `POST /auth/login` — 《接口》§2.1 行5 */
export class LoginDto {
  @IsString()
  identifier!: string;

  @IsString()
  password!: string;
}
