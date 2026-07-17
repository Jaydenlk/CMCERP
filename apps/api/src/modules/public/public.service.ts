import { HttpException, Inject, Injectable } from "@nestjs/common";
import { notFound, appHttpError } from "../auth/http-error.util";
import { FilesService } from "../files/files.service";
import {
  PUBLIC_PROJECTION_READER,
  type PublicProjectionReader,
} from "./public.constants";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function internalError(): HttpException {
  return appHttpError(500, "INTERNAL_ERROR", "系统开小差了，请稍后再试");
}

export interface WorkCoverFile {
  mimeType: string;
  content: Buffer;
}

@Injectable()
export class PublicService {
  constructor(
    @Inject(PUBLIC_PROJECTION_READER)
    private readonly reader: PublicProjectionReader,
    // G57：字节读取复用 `FilesService.readForTrustedPublicServing()`——本服务
    // 已在 `getWorkCover()` 里用 `reader.getWorkCoverFileId()` 完成可见性判定
    // （查询层过滤，R9），`FilesService` 侧不重复判断权限。
    private readonly filesService: FilesService,
  ) {}

  async getLanding() {
    try {
      const data = await this.reader.getLanding();
      if (!data) throw notFound("没找到已发布的公开内容");
      return data;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw internalError();
    }
  }

  async listAnnouncements(page: number, pageSize: number) {
    try {
      return await this.reader.listAnnouncements(page, pageSize);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw internalError();
    }
  }

  async getAnnouncement(id: string) {
    if (!UUID_PATTERN.test(id)) throw notFound();
    try {
      const data = await this.reader.getAnnouncement(id);
      if (!data) throw notFound();
      return data;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw internalError();
    }
  }

  async listWorks(page: number, pageSize: number) {
    try {
      return await this.reader.listWorks(page, pageSize);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw internalError();
    }
  }

  // G57：`GET /public/works/:id/cover`。非 UUID 直接 404（同
  // `getAnnouncement()` 一致处理，不进查询层）；找不到可见封面（作品不存在/
  // 未公开/无封面）统一 404，不区分——`reader.getWorkCoverFileId()` 已把这
  // 三种情况合并成同一个 `null` 返回值（见该接口注释），本方法不重新拆分。
  async getWorkCover(id: string): Promise<WorkCoverFile> {
    if (!UUID_PATTERN.test(id)) throw notFound();
    try {
      const fileId = await this.reader.getWorkCoverFileId(id);
      if (!fileId) throw notFound();
      const file = await this.filesService.readForTrustedPublicServing(fileId);
      if (!file) throw notFound();
      return { mimeType: file.file.mimeType, content: file.content };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw internalError();
    }
  }
}
