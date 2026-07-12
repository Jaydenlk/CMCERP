import { IsEmail, IsIn, IsOptional, IsString, MinLength } from "class-validator";
import type { MemberDepartment } from "../../org/entities/member.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** `POST /auth/invite-code/register` — 《接口》§2.1 行4，字段集合与文档逐一对齐 */
export class RegisterInviteCodeDto {
  @ApiProperty({ type: String })
  @IsString()
  codeValue!: string;

  @ApiProperty({ type: String })
  @IsString()
  name!: string;

  @ApiProperty({ type: String })
  @IsString()
  studentId!: string;

  @ApiProperty({ type: String })
  @IsString()
  phone!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiProperty({ enum: ["photo", "video"] })
  @IsIn(["photo", "video"])
  department!: MemberDepartment;
}
