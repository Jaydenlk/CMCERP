import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuWikiNode,
  invalidResponse,
  optionalBoolean,
  optionalString,
  requiredArray,
  requiredBoolean,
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
  readonly signal?: AbortSignal;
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

export interface FeishuWikiListChildrenInput {
  readonly spaceId: string;
  readonly parentNodeToken: string;
}

export interface FeishuWikiMoveNodeInput {
  readonly spaceId: string;
  readonly nodeToken: string;
  readonly targetSpaceId: string;
  readonly targetParentNodeToken: string;
  readonly signal?: AbortSignal;
}

function parseNodeRecord(node: Record<string, unknown>): FeishuWikiNode {
  const rawNodeType = optionalString(node, "node_type");
  const parentNodeToken = node.parent_node_token === ""
    ? undefined
    : optionalString(node, "parent_node_token");
  const title = node.title === "" ? undefined : optionalString(node, "title");
  if (rawNodeType !== undefined && rawNodeType !== "origin" && rawNodeType !== "shortcut") {
    throw invalidResponse();
  }
  return {
    nodeToken: requiredString(node, "node_token"),
    objectToken: requiredString(node, "obj_token"),
    objectType: requiredString(node, "obj_type"),
    spaceId: optionalString(node, "space_id"),
    parentNodeToken,
    ...(rawNodeType === undefined ? {} : { nodeType: rawNodeType }),
    ...(title === undefined ? {} : { title }),
    ...(optionalBoolean(node, "has_child") === undefined
      ? {}
      : { hasChild: optionalBoolean(node, "has_child") }),
    ...(optionalString(node, "url") === undefined ? {} : { url: optionalString(node, "url") }),
  };
}

function parseNode(payload: unknown): FeishuWikiNode {
  return parseNodeRecord(requiredRecord(requiredRecord(payload, "data"), "node"));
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
        signal: input.signal,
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

  async listAllChildren(input: FeishuWikiListChildrenInput): Promise<FeishuWikiNode[]> {
    const nodes: FeishuWikiNode[] = [];
    const seenPageTokens = new Set<string>();
    const seenNodeTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: `wiki/v2/spaces/${encodeURIComponent(input.spaceId)}/nodes`,
        query: {
          parent_node_token: input.parentNodeToken,
          page_token: pageToken,
        },
      });
      const data = requiredRecord(payload, "data");
      for (const value of requiredArray(data, "items")) {
        const node = parseNodeRecord(requiredRecord(value));
        if (seenNodeTokens.has(node.nodeToken)) throw invalidResponse();
        seenNodeTokens.add(node.nodeToken);
        nodes.push(node);
      }
      const hasMore = requiredBoolean(data, "has_more");
      const nextPageToken = hasMore ? requiredString(data, "page_token") : undefined;
      if (nextPageToken && seenPageTokens.has(nextPageToken)) throw invalidResponse();
      if (nextPageToken) seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    } while (pageToken);
    return nodes;
  }

  async moveNode(input: FeishuWikiMoveNodeInput): Promise<FeishuWikiNode> {
    const node = parseNode(
      await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "POST",
        path: `wiki/v2/spaces/${encodeURIComponent(input.spaceId)}/nodes/${encodeURIComponent(input.nodeToken)}/move`,
        body: {
          target_parent_token: input.targetParentNodeToken,
          target_space_id: input.targetSpaceId,
        },
        signal: input.signal,
      }),
    );
    if (
      node.nodeToken !== input.nodeToken
      || node.spaceId !== input.targetSpaceId
      || node.parentNodeToken !== input.targetParentNodeToken
    ) throw invalidResponse();
    return node;
  }
}
