// `files/` 模块 HTTP 路由 —《任务卡》C-4：`POST /files`（上传）+
// `GET /files/:id`（下载）。
import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UploadedFile as UploadedFileDecorator,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { appHttpError } from "../auth/http-error.util";
import { FilesService, IncomingUploadFile } from "./files.service";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

// `express` 并非 `apps/api` 显式声明的依赖（仅通过 `@nestjs/platform-express`
// 间接引入），pnpm 严格模式下直接 `import type { Response } from "express"`
// 属幽灵依赖（同 `../notification/channels/email/resend-webhook.controller.ts`
// `RawBodyCarryingRequest` 先例）。本文件只声明实际用到的 `Response` 方法。
interface MinimalResponse {
  setHeader(name: string, value: string): unknown;
  send(body: Buffer): unknown;
}

// 仓库未依赖 `@types/multer`（见 `file-signature.util.ts` 头部注释"选型
// 说明"，同一理由：避免为一个小体量能力引入额外包）。`@nestjs/platform-express`
// 的 `MulterOptions.storage` 类型是 `any`，不导出 `Express.Multer.File` 环境
// 类型声明，故本文件自定义与 multer 实际运行期对象形状一致的最小接口，
// 供 `@UploadedFileDecorator()` 参数标注使用（`IncomingUploadFile` 是
// `files.service.ts` 消费侧的同形状类型，两者字段完全一致，无需转换）。
type MulterFile = IncomingUploadFile;

@Controller("files")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  // 《任务卡》C-4：POST /files，JWT 保护，任意已登录成员可上传（细粒度校验
  // 在服务层——大小/MIME/魔数，见 `files.service.ts`）。
  @Post()
  @VisibilityScope("SELF")
  @UseInterceptors(FileInterceptor("file"))
  async upload(
    @Req() req: AuthenticatedRequest,
    @UploadedFileDecorator() file: MulterFile | undefined,
  ) {
    return this.filesService.uploadFile(req.user.memberId, file);
  }

  // 《任务卡》C-4：GET /files/:id，JWT 保护 + R9（上传者本人/对关联业务实体
  // 有可见权限的成员），细粒度判断在服务层（查询层过滤，不在 controller
  // 裁剪，《数据模型》§16）。
  @Get(":id")
  @VisibilityScope("SELF")
  async download(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Res() res: MinimalResponse,
  ): Promise<void> {
    const { file, content } = await this.filesService.downloadFile(req.user.memberId, id);
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${encodeURIComponent(file.originalName)}"`,
    );
    res.send(content);
  }
}
