// `auth/` 模块 HTTP 路由 — 《接口》§2.1 全部 7 个端点，路径与文档一一对应
// （全局前缀 `/api/v1` 由 main.ts 统一加，见《接口》§1.1，本控制器不感知）。
//
// `@VisibilityScope` 标注（T04 补充，非 T03 原有范围）：《数据模型》§16
// 总原则要求"任何新增 API 端点必须显式声明本表的可见性范围枚举，未声明的
// 端点在 PJR 阶段判定为不合格"，`privacy/` 模块的启动期扫描器
// （`VisibilityScopeScannerService`）会对全部 Controller 的 HTTP 路由方法
// 强制校验这条，缺失即阻止应用启动。本控制器 7 个端点在 T03 落地时早于
// `privacy/` 模块（T04）产出，此处按《接口》§2.1 表格"权限"列逐条补齐标注
// （`PUBLIC`/`SELF`，与文档一一对应），纯元数据标注，不改变任何既有业务
// 逻辑/路由/参数/守卫组合，不影响 `auth.spec.ts` 既有断言。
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
import { DevLoginDto } from "./dto/dev-login.dto";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";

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
  @VisibilityScope("PUBLIC")
  getAuthorizeUrl(@Query() query: AuthorizeUrlQueryDto) {
    return this.authService.buildFeishuAuthorizeUrl(query.redirect);
  }

  @Get("feishu/callback")
  @VisibilityScope("PUBLIC")
  feishuCallback(@Query() query: FeishuCallbackQueryDto) {
    return this.authService.handleFeishuCallback(query.code, query.state);
  }

  @Post("invite-code/validate")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("PUBLIC")
  validateInviteCode(@Body() dto: ValidateInviteCodeDto) {
    return this.authService.validateInviteCode(dto.codeValue);
  }

  @Post("invite-code/register")
  @VisibilityScope("PUBLIC")
  register(@Body() dto: RegisterInviteCodeDto) {
    return this.authService.registerWithInviteCode(dto);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("PUBLIC")
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto.identifier, dto.password);
  }

  // POST /auth/dev-login — 开发/联调专用真 JWT 直通登录（docs/11 §4.3）。
  //
  // 仅 AUTH_MODE=jwt-passthrough 模式响应，其余模式（mock/feishu-oauth）返回
  // 404（由 authService.devLogin 内 isDevLoginEnabled() 断言实现，见其注释的
  // 三重"绝不进生产"保险）。PUBLIC 可见性：登录前无身份，与其余登录端点一致。
  // 非《接口设计》契约端点（该文档成文早于本接线卡），VisibilityScope 标注仍
  // 必须显式声明以过启动期扫描器（privacy VisibilityScopeScannerService）。
  @Post("dev-login")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("PUBLIC")
  devLogin(@Body() dto: DevLoginDto) {
    return this.authService.devLogin(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post("logout")
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("SELF")
  logout(@Req() req: AuthenticatedRequest) {
    return this.authService.logout(req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Get("me")
  @VisibilityScope("SELF")
  me(@Req() req: AuthenticatedRequest) {
    return this.authService.me(req.user.memberId);
  }
}
