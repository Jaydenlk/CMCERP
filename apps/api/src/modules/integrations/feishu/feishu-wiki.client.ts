import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuWikiNode,
  optionalString,
  requiredRecord,
  requiredString,
} from "./feishu-api.types";

export interface FeishuWikiClientOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs?: number;
}

export interface FeishuWikiGetNodeInput {
  readonly token: string;
  readonly objectType?: "wiki" | "docx";
}

export interface FeishuWikiCreateOriginNodeInput {
  readonly spaceId: string;
  readonly parentNodeToken: string;
  readonly nodeType: "origin";
  readonly objectType: "docx";
  readonly title: string;
}

export interface FeishuWikiCreateShortcutNodeInput {
  readonly spaceId: string;
  readonly parentNodeToken: string;
  readonly nodeType: "shortcut";
  readonly objectType: "docx";
  readonly originNodeToken: string;
  readonly title: string;
}

export type FeishuWikiCreateNodeInput =
  | FeishuWikiCreateOriginNodeInput
  | FeishuWikiCreateShortcutNodeInput;

function parseNode(payload: unknown): FeishuWikiNode {
  const data = requiredRecord(payload, "data");
  const node = requiredRecord(data, "node");
  return {
    nodeToken: requiredString(node, "node_token"),
    objectToken: requiredString(node, "obj_token"),
    objectType: requiredString(node, "obj_type"),
    spaceId: optionalString(node, "space_id"),
    parentNodeToken: optionalString(node, "parent_node_token"),
  };
}

export class FeishuWikiClient {
  private readonly baseUrlHref: string;
  private readonly auth: FeishuAuthClient;
  private readonly timeoutMs: number;

  constructor(options: FeishuWikiClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.auth = options.auth;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async getNode(input: FeishuWikiGetNodeInput): Promise<FeishuWikiNode> {
    return parseNode(
      await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: "wiki/v2/spaces/get_node",
        query: { token: input.token, obj_type: input.objectType },
      }),
    );
  }

  async createNode(input: FeishuWikiCreateNodeInput): Promise<FeishuWikiNode> {
    return parseNode(
      await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "POST",
        path: `wiki/v2/spaces/${encodeURIComponent(input.spaceId)}/nodes`,
        body: {
          parent_node_token: input.parentNodeToken,
          node_type: input.nodeType,
          obj_type: input.objectType,
          ...(input.nodeType === "shortcut"
            ? { origin_node_token: input.originNodeToken }
            : {}),
          title: input.title,
        },
      }),
    );
  }
}
