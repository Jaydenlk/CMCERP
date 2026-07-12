import { IsIn, IsOptional, IsString } from "class-validator";
import type { MemberBaseRole, MemberDepartment } from "../../org/entities/member.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * `POST /auth/dev-login` 请求体（仅 AUTH_MODE=jwt-passthrough 模式可用）。
 *
 * docs/11 §4.3：飞书 OAuth 真实凭证未申请到时，用后端 dev-login 直接对 seed
 * 成员签发真实 JWT（走既有 passport-jwt 链），打通"前端拿到真 JWT → 真实
 * JwtAuthGuard 校验通过"主链路，不必等飞书企业认证走完流程。
 *
 * 输入学号（studentId）+ 角色 → 定位/确保对应 seed 成员 → 签真 JWT。
 * 绝不进生产：端点本身仅在 jwt-passthrough 模式挂载，且 boot 期 assertAuthMode()
 * 已禁止生产使用 mock，jwt-passthrough 是公测前过渡态、非生产终态。
 */
export class DevLoginDto {
  /** 学号（Member.studentId 唯一键），dev-login 据此定位/确保 seed 成员。 */
  @ApiProperty({ type: String })
  @IsString()
  identifier!: string;

  /**
   * 目标固定角色。缺省 staff（干事）。合法值与 Member.baseRole 枚举严格一致。
   * 若指定 identifier 已存在但角色不符，返回错误（不静默改写既有成员角色）。
   */
  @ApiPropertyOptional({ enum: ["instructor", "chair", "department_head", "staff"] })
  @IsOptional()
  @IsIn(["instructor", "chair", "department_head", "staff"])
  role?: MemberBaseRole;

  /** 部门，缺省 photo。仅 photo/video 两值（trap-8）。 */
  @ApiPropertyOptional({ enum: ["photo", "video"] })
  @IsOptional()
  @IsIn(["photo", "video"])
  department?: MemberDepartment;
}
