// `auth/` 模块装配 — 生产环境接入方式（供 leader 后续把本模块接入
// `AppModule` 时参考）：`AppModule` 需先具备 `TypeOrmModule.forRoot()`
// 真实数据库连接（`imports: [TypeOrmModule.forRoot({...}), AuthModule]`）。
//
// 本任务刻意未把 `AuthModule` 注册进 `apps/api/src/app.module.ts`
// （详见任务交付报告"关键决定"一节）：`app.module.ts` 目前仅有
// `LlmModule`（无持久化依赖），`health.spec.ts` 通过
// `Test.createTestingModule({ imports: [AppModule] }).compile()` +
// `app.init()` 验证整个 `AppModule` 可离线装配（无需真实 Postgres/Redis）。
// 若本任务把依赖真实 `TypeOrmModule.forRoot()`/Redis 连接的 `AuthModule`
// 直接塞进 `AppModule`，会让该基线 e2e 测试在无 docker-compose 的普通
// `pnpm --filter api test` 场景下连接失败，破坏 36 条基线中的这一条。
// 且《任务卡》要求 `app.module.ts` 改动最小化（多个并行任务同时在跑，
// 避免路由/依赖注入组合的冲突全部留给 leader 收口合并）。
// `AuthModule` 自身在本文件内是完整、可独立编译的产物，`auth.spec.ts`
// 对 `AuthController`/`AuthService` 等类做直接单测覆盖（不经本文件的
// `TypeOrmModule.forFeature`/`JwtModule` 真实装配），同样不需要真实 DB/Redis。
import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { TypeOrmModule } from "@nestjs/typeorm";
import Redis from "ioredis";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { InviteCode } from "./entities/invite-code.entity";
import { InviteCodeUsageRecord } from "./entities/invite-code-usage-record.entity";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./strategies/jwt.strategy";
import { FeishuOAuthStrategy } from "./strategies/feishu-oauth.strategy";
import { FeishuHttpService } from "./strategies/feishu-http.service";
import { TokenBlacklistService } from "./token-blacklist.service";
import { LoginRateLimiterService } from "./login-rate-limiter.service";
import { OAuthStateStore } from "./oauth-state-store.service";
import { FEISHU_HTTP_CLIENT, JWT_EXPIRES_IN, JWT_SECRET_TOKEN, REDIS_CLIENT } from "./auth.constants";
import { requiredEnv } from "./env.util";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      ImAccountBinding,
      InviteCode,
      InviteCodeUsageRecord,
    ]),
    PassportModule,
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: requiredEnv("JWT_SECRET"),
        signOptions: { expiresIn: JWT_EXPIRES_IN },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy,
    FeishuOAuthStrategy,
    TokenBlacklistService,
    LoginRateLimiterService,
    OAuthStateStore,
    { provide: JWT_SECRET_TOKEN, useFactory: () => requiredEnv("JWT_SECRET") },
    {
      provide: REDIS_CLIENT,
      useFactory: () => new Redis(process.env.REDIS_URL ?? "redis://localhost:6379"),
    },
    { provide: FEISHU_HTTP_CLIENT, useClass: FeishuHttpService },
  ],
  exports: [AuthService],
})
export class AuthModule {}
