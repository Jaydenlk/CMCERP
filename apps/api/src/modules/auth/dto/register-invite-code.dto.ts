import { IsEmail, IsIn, IsOptional, IsString, MinLength } from "class-validator";
import type { MemberDepartment } from "../../org/entities/member.entity";

/** `POST /auth/invite-code/register` — 《接口》§2.1 行4，字段集合与文档逐一对齐 */
export class RegisterInviteCodeDto {
  @IsString()
  codeValue!: string;

  @IsString()
  name!: string;

  @IsString()
  studentId!: string;

  @IsString()
  phone!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsIn(["photo", "video"])
  department!: MemberDepartment;
}
