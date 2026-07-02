// `auth/` 模块 HTTP 路由 — 《接口》§2.1 全部 7 个端点，路径与文档一一对应
// （全局前缀 `/api/v1` 由 main.ts 统一加，见《接口》§1.1，本控制器不感知）。
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { AuthenticatedUser } from "./strategies/jwt.strategy";
import { AuthorizeUrlQueryDto } from "./dto/authorize-url-query.dto";
import { FeishuCallbackQueryDto } from "./dto/feishu-callback-query.dto";
import { ValidateInviteCodeDto } from "./dto/validate-invite-code.dto";
import { RegisterInviteCodeDto } from "./dto/register-invite-code.dto";
import { LoginDto } from "./dto/login.dto";

/**
 * 只声明本控制器实际用到的字段（`user`，由 `JwtAuthGuard`/`JwtStrategy`
 * 挂载），不依赖 `express` 的 `Request` 类型——`express` 并非 `apps/api`
 * 显式声明的依赖（仅通过 `@nestjs/platform-express` 间接引入），在 pnpm
 * 严格模式下直接 `import type { Request } from "express"` 属幽灵依赖，
 * 编译期可能因未提升而解析失败。
 */
interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("auth")
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get("feishu/authorize-url")
  getAuthorizeUrl(@Query() query: AuthorizeUrlQueryDto) {
    return this.authService.buildFeishuAuthorizeUrl(query.redirect);
  }

  @Get("feishu/callback")
  feishuCallback(@Query() query: FeishuCallbackQueryDto) {
    return this.authService.handleFeishuCallback(query.code, query.state);
  }

  @Post("invite-code/validate")
  @HttpCode(HttpStatus.OK)
  validateInviteCode(@Body() dto: ValidateInviteCodeDto) {
    return this.authService.validateInviteCode(dto.codeValue);
  }

  @Post("invite-code/register")
  register(@Body() dto: RegisterInviteCodeDto) {
    return this.authService.registerWithInviteCode(dto);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto.identifier, dto.password);
  }

  @UseGuards(JwtAuthGuard)
  @Post("logout")
  @HttpCode(HttpStatus.OK)
  logout(@Req() req: AuthenticatedRequest) {
    return this.authService.logout(req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Get("me")
  me(@Req() req: AuthenticatedRequest) {
    return this.authService.me(req.user.memberId);
  }
}
