// `auth/` 模块装配。
//
// TASM 任务更新：本模块此前"刻意未接入 `app.module.ts`"（详见 T03 交付
// 报告），原因是当时 `app.module.ts` 没有 `TypeOrmModule.forRoot()` 真实
// 数据库连接，直接接入会让 `health.spec.ts`"整个 `AppModule` 可离线装配"
// 的基线 e2e 测试在无 docker-compose 场景下连接失败。TASM 任务把接入方式
// 从"人工决定是否 import"改为"运行时环境探测"：`apps/api/src/app.module.ts`
// 仅当 `DATABASE_URL`/`REDIS_URL` 均存在时才 import 本模块（连同
// `TypeOrmModule.forRootAsync`/`ScheduleModule.forRoot`/`PrivacyModule`/
// `OrgModule`），二者缺一则退回最小装配（不含本模块），`health.spec.ts`
// 运行环境天然不设置这两个变量，故基线不受影响，具体设计说明见
// `../../app.module.ts` 头部注释。
// `AuthModule` 自身在本文件内是完整、可独立编译的产物，`auth.spec.ts`
// 对 `AuthController`/`AuthService` 等类做直接单测覆盖（不经本文件的
// `TypeOrmModule.forFeature`/`JwtModule` 真实装配），不受本次装配方式变化
// 影响，同样不需要真实 DB/Redis。
import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ManagedRedisClient } from "../../infrastructure/managed-redis-client";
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
      useFactory: () => new ManagedRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379"),
    },
    { provide: FEISHU_HTTP_CLIENT, useClass: FeishuHttpService },
  ],
  exports: [AuthService],
})
export class AuthModule {}
