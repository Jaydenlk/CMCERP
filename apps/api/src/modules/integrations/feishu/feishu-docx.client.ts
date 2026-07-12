import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuDocument,
  FeishuJsonObject,
  invalidResponse,
  requiredArray,
  requiredBoolean,
  requiredNumber,
  requiredRecord,
  requiredString,
  requireUuidV4,
} from "./feishu-api.types";

export interface FeishuDocxClientOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs?: number;
}

export interface FeishuDocxBlockRef {
  readonly blockId: string;
  readonly blockType: number;
}

export interface FeishuDocxCreateDocumentInput {
  readonly folderToken: string;
  readonly title: string;
}

export interface FeishuDocxCreateTextChildrenInput {
  readonly documentId: string;
  readonly revisionId: number;
  readonly clientToken: string;
  readonly blocks: readonly string[];
}

export interface FeishuDocxDeleteBlocksRequest {
  readonly deleteBlocks: {
    readonly startIndex: number;
    readonly endIndex: number;
  };
}

export type FeishuDocxBatchRequest = FeishuDocxDeleteBlocksRequest;

export interface FeishuDocxBatchUpdateInput {
  readonly documentId: string;
  readonly revisionId: number;
  readonly clientToken: string;
  readonly requests: readonly FeishuDocxBatchRequest[];
}

function parseDocument(payload: unknown): FeishuDocument {
  const document = requiredRecord(requiredRecord(payload, "data"), "document");
  return {
    documentId: requiredString(document, "document_id"),
    revisionId: requiredNumber(document, "revision_id"),
    title: requiredString(document, "title"),
  };
}

function parseBlock(value: unknown): FeishuDocxBlockRef {
  const block = requiredRecord(value);
  return {
    blockId: requiredString(block, "block_id"),
    blockType: requiredNumber(block, "block_type"),
  };
}

function textChild(content: string): FeishuJsonObject {
  return {
    block_type: 2,
    text: {
      elements: [{ text_run: { content, text_element_style: {} } }],
      style: {},
    },
  };
}

function batchRequest(request: FeishuDocxBatchRequest): FeishuJsonObject {
  return {
    delete_blocks: {
      start_index: request.deleteBlocks.startIndex,
      end_index: request.deleteBlocks.endIndex,
    },
  };
}

export class FeishuDocxClient {
  private readonly baseUrlHref: string;
  private readonly auth: FeishuAuthClient;
  private readonly timeoutMs: number;

  constructor(options: FeishuDocxClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.auth = options.auth;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async createDocument(input: FeishuDocxCreateDocumentInput): Promise<FeishuDocument> {
    return parseDocument(
      await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "POST",
        path: "docx/v1/documents",
        body: { folder_token: input.folderToken, title: input.title },
      }),
    );
  }

  async getDocument(documentId: string, signal?: AbortSignal): Promise<FeishuDocument> {
    return parseDocument(
      await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: `docx/v1/documents/${encodeURIComponent(documentId)}`,
        signal,
      }),
    );
  }

  async listAllBlocks(documentId: string): Promise<FeishuDocxBlockRef[]> {
    const blocks: FeishuDocxBlockRef[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: `docx/v1/documents/${encodeURIComponent(documentId)}/blocks`,
        query: { page_token: pageToken },
      });
      const data = requiredRecord(payload, "data");
      blocks.push(...requiredArray(data, "items").map(parseBlock));
      const hasMore = requiredBoolean(data, "has_more");
      const nextPageToken = hasMore ? requiredString(data, "page_token") : undefined;
      if (nextPageToken && seenPageTokens.has(nextPageToken)) throw invalidResponse();
      if (nextPageToken) seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    } while (pageToken);
    return blocks;
  }

  async createTextChildren(
    input: FeishuDocxCreateTextChildrenInput,
  ): Promise<{ readonly revisionId: number }> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "POST",
      path: `docx/v1/documents/${encodeURIComponent(input.documentId)}/blocks/${encodeURIComponent(input.documentId)}/children`,
      query: {
        document_revision_id: String(input.revisionId),
        client_token: requireUuidV4(input.clientToken),
      },
      body: { children: input.blocks.map(textChild), index: 0 },
    });
    return {
      revisionId: requiredNumber(requiredRecord(payload, "data"), "document_revision_id"),
    };
  }

  async batchUpdate(input: FeishuDocxBatchUpdateInput): Promise<{ readonly revisionId: number }> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "PATCH",
      path: `docx/v1/documents/${encodeURIComponent(input.documentId)}/blocks/batch_update`,
      query: {
        document_revision_id: String(input.revisionId),
        client_token: requireUuidV4(input.clientToken),
      },
      body: { requests: input.requests.map(batchRequest) },
    });
    return {
      revisionId: requiredNumber(requiredRecord(payload, "data"), "document_revision_id"),
    };
  }
}
