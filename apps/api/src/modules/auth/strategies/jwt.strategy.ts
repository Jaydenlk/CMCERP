// JWT 校验策略 — 基于 `@nestjs/passport` + `passport-jwt`，供
// `guards/jwt-auth.guard.ts` 在 `SELF` 权限端点（`/auth/logout`、
// `/auth/me`）上使用。
//
// 判据（《接口》§2.1 `POST /auth/logout`）：已登出（黑名单中）的 token
// 再次调用任意接口必须返回 `UNAUTHENTICATED`——本策略在 `validate()` 内
// 查黑名单，命中即拒绝，而不是只做签名/过期校验。
import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { JWT_SECRET_TOKEN } from "../auth.constants";
import { TokenBlacklistService } from "../token-blacklist.service";

export interface JwtPayload {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedUser {
  memberId: string;
  jti: string;
  exp: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @Inject(JWT_SECRET_TOKEN) secret: string,
    private readonly tokenBlacklist: TokenBlacklistService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    if (await this.tokenBlacklist.isBlacklisted(payload.jti)) {
      throw new UnauthorizedException({
        error: {
          code: "UNAUTHENTICATED",
          message: "登录状态过期了，重新登录一下",
        },
      });
    }
    return { memberId: payload.sub, jti: payload.jti, exp: payload.exp };
  }
}
