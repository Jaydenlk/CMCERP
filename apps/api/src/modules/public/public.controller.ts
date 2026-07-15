import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { ApiBadRequestResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { appHttpError } from "../auth/http-error.util";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { AppErrorResponseDto } from "../../common/openapi/app-error-response.dto";
import { PublicRateLimiter } from "./public-rate-limiter.service";
import { PublicService } from "./public.service";
import { PUBLIC_CACHE_CONTROL } from "./public.constants";
import { EmptyPublicQueryDto, PublicListQueryDto } from "./dto/public-query.dto";
import {
  AnnouncementPublicDetailResponseDto,
  AnnouncementPublicListResponseDto,
  PublicLandingResponseDto,
  WorkPublicListResponseDto,
} from "./dto/public-response.dto";

interface PublicRequest {
  ip?: string;
  socket: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

interface PublicResponse {
  setHeader(name: string, value: string): void;
  status(code: number): PublicResponse;
  end(): void;
  json(body: object): void;
}

function etag(body: unknown): string {
  return `"${createHash("sha256").update(JSON.stringify(body)).digest("hex")}"`;
}

@ApiTags("public")
@Controller("public")
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: () =>
      appHttpError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "查询条件有问题，检查一下再试"),
  }),
)
export class PublicController {
  constructor(
    private readonly publicService: PublicService,
    private readonly rateLimiter: PublicRateLimiter,
  ) {}

  @Get("landing")
  @VisibilityScope("PUBLIC")
  @ApiOperation({ operationId: "public_landing" })
  @ApiOkResponse({ type: PublicLandingResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  async landing(
    @Req() req: PublicRequest,
    @Res() res: PublicResponse,
    @Query() query: EmptyPublicQueryDto,
  ): Promise<void> {
    void query;
    await this.enforceRateLimit(req, res);
    const data = await this.publicService.getLanding();
    this.respond(req, res, { data });
  }

  @Get("announcements")
  @VisibilityScope("PUBLIC")
  @ApiOperation({ operationId: "public_announcements" })
  @ApiOkResponse({ type: AnnouncementPublicListResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  async announcements(
    @Req() req: PublicRequest,
    @Res() res: PublicResponse,
    @Query() query: PublicListQueryDto,
  ): Promise<void> {
    await this.enforceRateLimit(req, res);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const result = await this.publicService.listAnnouncements(page, pageSize);
    this.respond(req, res, { data: result.data, meta: { page, pageSize, total: result.total } });
  }

  @Get("announcements/:id")
  @VisibilityScope("PUBLIC")
  @ApiOperation({ operationId: "public_announcement_detail" })
  @ApiOkResponse({ type: AnnouncementPublicDetailResponseDto })
  @ApiNotFoundResponse({ type: AppErrorResponseDto })
  async announcement(
    @Req() req: PublicRequest,
    @Res() res: PublicResponse,
    @Param("id") id: string,
  ): Promise<void> {
    await this.enforceRateLimit(req, res);
    const data = await this.publicService.getAnnouncement(id);
    this.respond(req, res, { data });
  }

  @Get("works")
  @VisibilityScope("PUBLIC")
  @ApiOperation({ operationId: "public_works" })
  @ApiOkResponse({ type: WorkPublicListResponseDto })
  @ApiBadRequestResponse({ type: AppErrorResponseDto })
  async works(@Req() req: PublicRequest, @Res() res: PublicResponse, @Query() query: PublicListQueryDto): Promise<void> {
    await this.enforceRateLimit(req, res);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const result = await this.publicService.listWorks(page, pageSize);
    this.respond(req, res, { data: result.data, meta: { page, pageSize, total: result.total } });
  }

  private async enforceRateLimit(req: PublicRequest, res: PublicResponse): Promise<void> {
    const retryAfter = await this.rateLimiter.consume(req.ip || req.socket.remoteAddress || "unknown");
    if (retryAfter !== null) {
      res.setHeader("Retry-After", String(retryAfter));
      throw appHttpError(HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", "请求有点频繁，请稍后再试");
    }
  }

  private respond(req: PublicRequest, res: PublicResponse, body: object): void {
    const tag = etag(body);
    res.setHeader("ETag", tag);
    res.setHeader("Cache-Control", PUBLIC_CACHE_CONTROL);
    if (req.headers["if-none-match"] === tag) {
      res.status(HttpStatus.NOT_MODIFIED).end();
      return;
    }
    res.status(HttpStatus.OK).json(body);
  }
}
