// `VisibilityGuard` — 《数据模型》§16 总原则的请求期强制执行落点："`privacy/`
// 模块以 NestJS Guard + Interceptor 形式织入其余模块"。
//
// 职责边界（红线，《数据模型》§16 总原则逐字）：本 Guard 只做"这个角色能不能
// 调这个端点"的粗粒度判断（对齐《接口》各章节表格"权限"列），**不做**"这一行
// 数据是否属于该成员"的细粒度过滤——后者是查询层（Repository/QueryBuilder
// 出口前）职责，属各业务模块自己的任务范围（如 `Task` 按
// `inviteeMemberId=self` 过滤），本 Guard 不越权代劳，避免"前端/网关层隐藏
// 数据"这种被红线明确禁止的伪实现掩盖真正应该在查询层做的过滤。
//
// 双重防线设计：启动期 `visibility-scope.scanner.ts` 已经保证"没有端点会漏
// 标注"，本 Guard 在请求期再核对一次 metadata 是否存在，纯属纵深防御——
// 理论上不应触发，但比"假设扫描器一定跑过"更安全（如某些测试场景绕开完整
// 应用启动直接构造 Guard 单测时）。
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../../auth/role-code.util";
import {
  VISIBILITY_SCOPE_KEY,
  VisibilityScopeExpression,
} from "../decorators/visibility-scope.decorator";

interface RequestWithUser {
  user?: { memberId: string };
}

const BASE_ROLE_RANK: Record<"ST" | "DH" | "IC", number> = {
  ST: 0,
  DH: 1,
  IC: 2,
};

const ROLE_OR_HIGHER_PATTERN = /^(IC|DH|ST)\+$/;

@Injectable()
export class VisibilityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.getAllAndOverride<
      VisibilityScopeExpression | undefined
    >(VISIBILITY_SCOPE_KEY, [context.getHandler(), context.getClass()]);

    if (scope === undefined) {
      // 理论上应已被启动期扫描器拦截，见文件头注释"双重防线设计"。
      throw new ForbiddenException({
        error: {
          code: "FORBIDDEN_ROLE",
          message: "这个功能还没配置好，暂时不能用",
        },
      });
    }

    if (scope === "PUBLIC") return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    if (!request.user?.memberId) {
      throw new UnauthorizedException({
        error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" },
      });
    }

    const tokens = scope.split("|").map((token) => token.trim());

    // `SELF`：端点语义天然限定为"当前登录人自己"（如 `GET /auth/me`、
    // `GET /privacy/audit-self-check`），任何已登录成员都满足这一粗粒度
    // 判断；"只能查自己的数据"由各端点 service 用 `request.user.memberId`
    // （而非客户端可传入的 id 参数）兜底，属查询层强制，不在本 Guard 重复。
    if (tokens.includes("SELF")) return true;

    const member = await this.memberRepo.findOneBy({ id: request.user.memberId });
    if (!member) {
      throw new UnauthorizedException({
        error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" },
      });
    }
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId: member.id, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);

    const allowed = tokens.some((token) => this.tokenSatisfiedBy(token, roleCodes));
    if (!allowed) {
      throw new ForbiddenException({
        error: {
          code: "FORBIDDEN_ROLE",
          message: "这个操作需要更高权限，找部长或管理员处理一下",
        },
      });
    }
    return true;
  }

  private tokenSatisfiedBy(token: string, roleCodes: RoleCode[]): boolean {
    const higherOrEqualMatch = ROLE_OR_HIGHER_PATTERN.exec(token);
    if (higherOrEqualMatch) {
      const requiredBase = higherOrEqualMatch[1] as "IC" | "DH" | "ST";
      const memberBase = roleCodes.find(
        (code): code is "IC" | "DH" | "ST" =>
          code === "IC" || code === "DH" || code === "ST",
      );
      return (
        memberBase !== undefined &&
        BASE_ROLE_RANK[memberBase] >= BASE_ROLE_RANK[requiredBase]
      );
    }
    // 精确匹配：固定角色（IC/DH/ST）或叠加角色（+PL/+EM/+SA）
    return roleCodes.includes(token as RoleCode);
  }
}
