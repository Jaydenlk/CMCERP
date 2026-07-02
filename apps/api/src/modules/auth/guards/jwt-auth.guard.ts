// `SELF` 权限守卫（《接口》§1.5）— 包装 `AuthGuard('jwt')`，把 passport 默认的
// 英文/框架化错误统一改写为《接口》§1.4 通用错误码 `UNAUTHENTICATED` +
// 说人话文案，供 `/auth/logout`、`/auth/me` 使用。
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import type { AuthenticatedUser } from "../strategies/jwt.strategy";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  // 基类 `handleRequest` 签名还接受 `info`/`context`/`status` 等参数，
  // 本实现均不需要，按 JS/TS 方法重写允许"实参数少于基类声明"的规则省略。
  handleRequest<TUser = AuthenticatedUser>(
    err: unknown,
    user: TUser | false,
  ): TUser {
    if (err || !user) {
      throw new UnauthorizedException({
        error: {
          code: "UNAUTHENTICATED",
          message: "登录状态过期了，重新登录一下",
        },
      });
    }
    return user;
  }
}
