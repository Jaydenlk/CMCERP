import { IsString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

/** `POST /auth/login` — 《接口》§2.1 行5 */
export class LoginDto {
  @ApiProperty({ type: String })
  @IsString()
  identifier!: string;

  @ApiProperty({ type: String })
  @IsString()
  password!: string;
}
