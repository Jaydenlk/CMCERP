import { HttpException, Inject, Injectable } from "@nestjs/common";
import { notFound, appHttpError } from "../auth/http-error.util";
import {
  PUBLIC_PROJECTION_READER,
  type PublicProjectionReader,
} from "./public.constants";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function internalError(): HttpException {
  return appHttpError(500, "INTERNAL_ERROR", "系统开小差了，请稍后再试");
}

@Injectable()
export class PublicService {
  constructor(
    @Inject(PUBLIC_PROJECTION_READER)
    private readonly reader: PublicProjectionReader,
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
}
