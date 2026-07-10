// `auth/` 模块核心业务逻辑 — 《接口》§2.1 全部 7 个端点的实现落点。
//
// 红线核对（《任务卡》T03 禁止触碰清单，逐条对应实现位置）：
// 1. `handleFeishuCallback` 查无绑定成员时直接返回 `needsRegistration: true`，
//    全文件搜索不到任何 `memberRepo.create`/`memberRepo.save` 在该分支内被
//    调用——新成员只能经 `registerWithInviteCode` 产生。
// 2. `login` 的账号不存在/密码错误统一走 `unifiedLoginError()`，无任何分支
//    区分两种失败原因。
// 3. 全部对外返回一律经 `toPublicMember()` 白名单序列化，不直接返回
//    `Member` 实体（`passwordHash` 默认 `select:false`，登录校验时显式
//    `addSelect` 取回后也必然经过白名单函数才输出）。
import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { JwtService } from "@nestjs/jwt";
import { IsNull, Repository } from "typeorm";
import * as bcrypt from "bcryptjs";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { InviteCode } from "./entities/invite-code.entity";
import { InviteCodeUsageRecord } from "./entities/invite-code-usage-record.entity";
import { resolveEffectiveInviteCodeStatus } from "./invite-code-status.state-machine";
import { FeishuOAuthStrategy } from "./strategies/feishu-oauth.strategy";
import { OAuthStateStore } from "./oauth-state-store.service";
import { TokenBlacklistService } from "./token-blacklist.service";
import { LoginRateLimiterService } from "./login-rate-limiter.service";
import { AuthenticatedUser } from "./strategies/jwt.strategy";
import { computeRoleCodes, RoleCode } from "./role-code.util";
import { PublicMemberView, toPublicMember } from "./member-view.util";
import {
  loginRateLimited,
  notFound,
  resourceConflict,
  unauthenticated,
  unifiedLoginError,
  validationFailed,
} from "./http-error.util";
import { RegisterInviteCodeDto } from "./dto/register-invite-code.dto";
import { DevLoginDto } from "./dto/dev-login.dto";
import { isDevLoginEnabled } from "../../config/auth-mode";
import { MemberBaseRole, MemberDepartment } from "../org/entities/member.entity";

const BCRYPT_SALT_ROUNDS = 10;

export interface AuthorizeUrlResult {
  url: string;
}

export type FeishuCallbackResult =
  | { token: string; member: PublicMemberView }
  | { needsRegistration: true; feishuUserId: string };

export interface ValidateInviteCodeResult {
  valid: boolean;
  codeType?: InviteCode["codeType"];
  remainingUses?: number;
  message?: string;
}

const INVITE_CODE_STATUS_MESSAGE: Record<
  Exclude<InviteCode["status"], "active">,
  string
> = {
  exhausted: "这个邀请码已经用完了",
  expired: "这个邀请码已经过期了",
  revoked: "这个邀请码已经被撤销了",
};

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(ImAccountBinding)
    private readonly imBindingRepo: Repository<ImAccountBinding>,
    @InjectRepository(InviteCode)
    private readonly inviteCodeRepo: Repository<InviteCode>,
    private readonly jwtService: JwtService,
    private readonly feishuOAuth: FeishuOAuthStrategy,
    private readonly oauthStateStore: OAuthStateStore,
    private readonly tokenBlacklist: TokenBlacklistService,
    private readonly rateLimiter: LoginRateLimiterService,
  ) {}

  // ---------------------------------------------------------------------
  // GET /auth/feishu/authorize-url
  // ---------------------------------------------------------------------

  async buildFeishuAuthorizeUrl(redirect?: string): Promise<AuthorizeUrlResult> {
    if (redirect && !isAllowedRedirectDomain(redirect)) {
      throw validationFailed("这个跳转地址不太安全，先别用这个链接");
    }
    const state = await this.oauthStateStore.createState(redirect);
    const callbackUrl = buildFeishuCallbackUrl();
    const url = this.feishuOAuth.buildAuthorizeUrl(callbackUrl, state);
    return { url };
  }

  // ---------------------------------------------------------------------
  // GET /auth/feishu/callback
  // ---------------------------------------------------------------------

  async handleFeishuCallback(
    code: string,
    state: string,
  ): Promise<FeishuCallbackResult> {
    const stateData = await this.oauthStateStore.consumeState(state);
    if (!stateData) {
      // 伪造/重放的 state（含正常 state 被重复消费第二次）
      throw validationFailed("登录链接失效了，重新点一下登录");
    }

    let feishuUser;
    try {
      feishuUser = await this.feishuOAuth.exchangeAndFetchUser(code);
    } catch {
      // code 无效/过期/已被使用过一次（飞书 OAuth 授权码一次性特性）
      throw validationFailed("登录链接失效了，重新点一下登录");
    }

    const binding = await this.imBindingRepo.findOne({
      where: { imChannel: "feishu", imUserId: feishuUser.feishuUserId },
    });

    // 红线：查无对应成员时不得自动创建 Member，只返回业务分支标记
    if (!binding) {
      return { needsRegistration: true, feishuUserId: feishuUser.feishuUserId };
    }

    const member = await this.memberRepo.findOneBy({ id: binding.memberId });
    if (!member) {
      return { needsRegistration: true, feishuUserId: feishuUser.feishuUserId };
    }

    const token = await this.issueToken(member);
    return { token, member: toPublicMember(member) };
  }

  // ---------------------------------------------------------------------
  // POST /auth/invite-code/validate
  // ---------------------------------------------------------------------

  async validateInviteCode(codeValue: string): Promise<ValidateInviteCodeResult> {
    const code = await this.inviteCodeRepo.findOne({ where: { codeValue } });
    if (!code) {
      return { valid: false, message: "这个邀请码不存在，检查一下是不是输错了" };
    }

    const effectiveStatus = resolveEffectiveInviteCodeStatus(code);
    if (effectiveStatus === "active") {
      return {
        valid: true,
        codeType: code.codeType,
        remainingUses: code.maxUses - code.usedCount,
      };
    }

    return {
      valid: false,
      codeType: code.codeType,
      message: INVITE_CODE_STATUS_MESSAGE[effectiveStatus],
    };
  }

  // ---------------------------------------------------------------------
  // POST /auth/invite-code/register
  // ---------------------------------------------------------------------

  async registerWithInviteCode(
    dto: RegisterInviteCodeDto,
  ): Promise<{ token: string; member: PublicMemberView }> {
    return this.inviteCodeRepo.manager.transaction(async (manager) => {
      const codeRepo = manager.getRepository(InviteCode);
      const memberRepo = manager.getRepository(Member);
      const usageRepo = manager.getRepository(InviteCodeUsageRecord);

      const code = await codeRepo.findOne({ where: { codeValue: dto.codeValue } });
      if (!code || resolveEffectiveInviteCodeStatus(code) !== "active") {
        throw resourceConflict("这个邀请码不能用了，找部长要个新的");
      }

      // 并发安全的核心：单条原子 UPDATE...WHERE，命中行数由数据库行锁保证
      // 互斥，不依赖应用层"先查后判断再写"的非原子组合（那样两个并发请求
      // 都会先各自读到 usedCount < maxUses 而双双通过校验）。STOP 判据
      // （《任务卡》T03 末尾）：同一 single_use 码并发注册两次必须仅一个
      // 成功，见 `auth.spec.ts` 对应用例。
      const updateResult = await manager
        .createQueryBuilder()
        .update(InviteCode)
        .set({ usedCount: () => '"usedCount" + 1' })
        .where(
          'id = :id AND status = :status AND "usedCount" < "maxUses" AND "expiresAt" > :now',
          { id: code.id, status: "active", now: new Date() },
        )
        .execute();

      if (updateResult.affected === 0) {
        throw resourceConflict("这个邀请码不能用了，找部长要个新的");
      }

      const existing = await memberRepo.findOne({
        where: [{ phone: dto.phone }, { studentId: dto.studentId }],
      });
      if (existing) {
        throw validationFailed("这个手机号已经注册过了，直接登录试试");
      }

      const passwordHash = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);

      // 说明（数据模型缺口，非本任务红线，已在交付报告"关键决定"登记）：
      // 《数据模型》§2.1 `Member.grade` 为必填非空字段，但《接口》§2.1
      // `POST /auth/invite-code/register` 请求体未包含 `grade`；PRD §4.13
      // 描述该场景为"建档信息仍走 4.1 成员档案流程"，即完整档案信息在
      // 注册后另经档案流程补全。此处以占位值落地，避免编造虚假数据，
      // 后续档案流程任务应提供补全入口。`baseRole` 同理默认 `staff`
      // （新成员默认干事身份，符合 PRD §3.1 层级设计，晋升走既有流程）。
      let savedMember: Member;
      try {
        savedMember = await memberRepo.save(
          memberRepo.create({
            name: dto.name,
            studentId: dto.studentId,
            grade: "待完善",
            major: null,
            phone: dto.phone,
            email: dto.email ?? null,
            department: dto.department,
            baseRole: "staff",
            status: "active",
            authProvider: "invite_code",
            passwordHash,
            departedAt: null,
            retentionArchivedAt: null,
          }),
        );
      } catch {
        // 唯一约束兜底（手机号/学号并发抢注的极端场景）
        throw validationFailed("这个手机号已经注册过了，直接登录试试");
      }

      await usageRepo.save(
        usageRepo.create({
          inviteCodeId: code.id,
          usedByMemberId: savedMember.id,
          usedAt: new Date(),
        }),
      );

      const token = await this.issueToken(savedMember);
      return { token, member: toPublicMember(savedMember) };
    });
  }

  // ---------------------------------------------------------------------
  // POST /auth/login
  // ---------------------------------------------------------------------

  async login(
    identifier: string,
    password: string,
  ): Promise<{ token: string; member: PublicMemberView }> {
    if (await this.rateLimiter.isRateLimited(identifier)) {
      throw loginRateLimited();
    }

    const member = await this.memberRepo
      .createQueryBuilder("member")
      .addSelect("member.passwordHash")
      .where("member.phone = :identifier OR member.email = :identifier", {
        identifier,
      })
      .getOne();

    const passwordMatches =
      member?.passwordHash != null
        ? await bcrypt.compare(password, member.passwordHash)
        : false;

    if (!member || !passwordMatches) {
      await this.rateLimiter.recordFailure(identifier);
      // 红线：账号不存在与密码错误必须返回完全相同的文案（防账号枚举）
      throw unifiedLoginError();
    }

    await this.rateLimiter.reset(identifier);
    const token = await this.issueToken(member);
    return { token, member: toPublicMember(member) };
  }

  // ---------------------------------------------------------------------
  // POST /auth/dev-login （仅 AUTH_MODE=jwt-passthrough 模式可用，docs/11 §4.3）
  // ---------------------------------------------------------------------
  //
  // 与 POST /auth/login 的本质区别：login 需 identifier+password 校验
  // passwordHash；dev-login 不校验密码，输入学号(+角色/部门)直接定位/确保对应
  // seed 成员并签发真实 JWT，用于飞书 OAuth 真实凭证到位前打通真 JWT 主链路。
  //
  // 绝不进生产（双保险）：
  //   1) 端点在 controller 层仅 jwt-passthrough 模式挂载响应（其余模式 404）；
  //   2) 本方法运行期再次经 isDevLoginEnabled() 断言，非 jwt-passthrough 直接
  //      404，即使被误路由到也不会签发 token；
  //   3) main.ts assertAuthMode() 已禁止生产使用 mock，而 jwt-passthrough 是
  //      公测前过渡态、非生产终态（生产终态为 feishu-oauth）。

  async devLogin(
    dto: DevLoginDto,
  ): Promise<{ token: string; member: PublicMemberView }> {
    // 运行期兜底断言（纵深防御，即使 controller 守卫被绕过也拒绝）
    if (!isDevLoginEnabled()) {
      throw notFound("找不到你要的东西");
    }

    const role: MemberBaseRole = dto.role ?? "staff";
    const department: MemberDepartment = dto.department ?? "photo";

    const existing = await this.memberRepo.findOne({
      where: { studentId: dto.identifier },
    });

    if (existing) {
      // 已存在但角色不符：不静默改写既有成员角色（避免污染真实/其他 seed 数据）
      if (existing.baseRole !== role) {
        throw resourceConflict(
          `学号 ${dto.identifier} 已存在且角色为 ${existing.baseRole}，与请求的 ${role} 不符；` +
            "换一个学号或用匹配的角色。",
        );
      }
      const token = await this.issueToken(existing);
      return { token, member: toPublicMember(existing) };
    }

    // 不存在则确保一条确定性 seed 成员（仅 jwt-passthrough 开发态创建）。
    // 用学号派生占位手机号，保证 phone 唯一约束不冲突且可重复推导。
    const seedMember = this.memberRepo.create({
      name: `联调成员-${dto.identifier}`,
      studentId: dto.identifier,
      grade: "待完善",
      major: null,
      phone: `dev-${dto.identifier}`,
      email: null,
      department,
      baseRole: role,
      status: "active",
      authProvider: "invite_code",
      passwordHash: null,
      departedAt: null,
      retentionArchivedAt: null,
    });

    let saved: Member;
    try {
      saved = await this.memberRepo.save(seedMember);
    } catch {
      // 并发抢建同一学号的极端场景：回查一次已存在的那条
      const raced = await this.memberRepo.findOne({
        where: { studentId: dto.identifier },
      });
      if (!raced) {
        throw resourceConflict("这个学号建档时出了点问题，换一个再试");
      }
      saved = raced;
    }

    const token = await this.issueToken(saved);
    return { token, member: toPublicMember(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /auth/logout
  // ---------------------------------------------------------------------

  async logout(user: AuthenticatedUser): Promise<{ success: true }> {
    const ttlSeconds = user.exp - Math.floor(Date.now() / 1000);
    await this.tokenBlacklist.blacklist(user.jti, ttlSeconds);
    return { success: true };
  }

  // ---------------------------------------------------------------------
  // GET /auth/me
  // ---------------------------------------------------------------------

  async me(
    memberId: string,
  ): Promise<{ member: PublicMemberView; roles: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) {
      throw unauthenticated();
    }
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roles = computeRoleCodes(member, activeRoleAssignments);
    return { member: toPublicMember(member), roles };
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  private async issueToken(member: Member): Promise<string> {
    return this.jwtService.signAsync({ sub: member.id }, { jwtid: randomUUID() });
  }
}

/** query 参数 `redirect` 的白名单校验，只允许跳回本站已登记域名（《架构》§7） */
function isAllowedRedirectDomain(redirect: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(redirect).hostname;
  } catch {
    return false;
  }
  const allowed = [
    process.env.ADMIN_CONSOLE_DOMAIN,
    process.env.MOBILE_PORTAL_DOMAIN,
    process.env.LANDING_DOMAIN,
  ].filter((domain): domain is string => Boolean(domain));
  return allowed.includes(hostname);
}

function buildFeishuCallbackUrl(): string {
  const domain = process.env.ADMIN_CONSOLE_DOMAIN ?? "localhost";
  return `https://${domain}/api/v1/auth/feishu/callback`;
}
