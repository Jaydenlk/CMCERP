import { Injectable, Module } from "@nestjs/common";
import { resolveFeishuIntegrationConfig } from "../../../config/external-integrations";
import { FeishuAuthClient } from "./feishu-auth.client";
import { FeishuBitableClient } from "./feishu-bitable.client";
import { FeishuDocxClient } from "./feishu-docx.client";
import { FeishuDriveClient } from "./feishu-drive.client";
import { FeishuMessageClient } from "./feishu-message.client";
import { FeishuWikiClient } from "./feishu-wiki.client";

export interface FeishuClients {
  readonly config: ReturnType<typeof resolveFeishuIntegrationConfig>;
  readonly wiki: FeishuWikiClient;
  readonly docx: FeishuDocxClient;
  readonly bitable: FeishuBitableClient;
  readonly drive: FeishuDriveClient;
  readonly message: FeishuMessageClient;
}

export interface FeishuClientSource {
  getClients(): FeishuClients;
}

@Injectable()
export class FeishuClientProvider implements FeishuClientSource {
  private clients?: FeishuClients;

  getClients(): FeishuClients {
    if (this.clients) return this.clients;
    const config = resolveFeishuIntegrationConfig();
    const auth = new FeishuAuthClient({
      baseUrl: config.baseUrl,
      appId: config.appId,
      appSecret: config.appSecret,
    });
    this.clients = Object.freeze({
      config,
      wiki: new FeishuWikiClient({ baseUrl: config.baseUrl, auth }),
      docx: new FeishuDocxClient({ baseUrl: config.baseUrl, auth }),
      bitable: new FeishuBitableClient({ baseUrl: config.baseUrl, auth }),
      drive: new FeishuDriveClient({ baseUrl: config.baseUrl, auth }),
      message: new FeishuMessageClient({ baseUrl: config.baseUrl, auth }),
    });
    return this.clients;
  }
}

@Module({
  providers: [FeishuClientProvider],
  exports: [FeishuClientProvider],
})
export class FeishuModule {}
