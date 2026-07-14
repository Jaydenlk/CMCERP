import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  FeishuDocxBlock,
  FeishuDocxBody,
  FeishuDocument,
  FeishuJsonObject,
  invalidResponse,
  requiredArray,
  requiredBoolean,
  requiredNumber,
  requiredRecord,
  requiredString,
  requireFeishuJsonObject,
  requireUuidV4,
} from "./feishu-api.types";

export interface FeishuDocxClientOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs?: number;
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
  readonly signal?: AbortSignal;
}

export interface FeishuDocxDeleteChildrenInput {
  readonly documentId: string;
  readonly parentBlockId: string;
  readonly revisionId: number;
  readonly clientToken: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly signal?: AbortSignal;
}

function parseDocument(payload: unknown): FeishuDocument {
  const document = requiredRecord(requiredRecord(payload, "data"), "document");
  return {
    documentId: requiredString(document, "document_id"),
    revisionId: requiredNumber(document, "revision_id"),
    title: requiredString(document, "title"),
  };
}

const CONTENT_KEYS = new Map<number, string>([
  [1, "page"], [2, "text"], [3, "heading1"], [4, "heading2"],
  [5, "heading3"], [6, "heading4"], [7, "heading5"], [8, "heading6"],
  [9, "heading7"], [10, "heading8"], [11, "heading9"], [12, "bullet"],
  [13, "ordered"], [14, "code"], [15, "quote"], [17, "todo"],
  [18, "bitable"], [19, "callout"], [20, "chat_card"], [21, "diagram"],
  [22, "divider"], [23, "file"], [24, "grid"], [25, "grid_column"],
  [26, "iframe"], [27, "image"], [28, "isv"], [29, "mindnote"],
  [30, "sheet"], [31, "table"], [32, "table_cell"], [33, "view"],
  [34, "quote_container"], [35, "task"], [36, "okr"],
  [37, "okr_objective"], [38, "okr_key_result"], [39, "okr_progress"],
  [40, "add_ons"], [41, "jira_issue"], [999, "undefined"],
]);

const ENVELOPE_KEYS = new Set(["block_id", "block_type", "parent_id", "children", "comment_ids"]);
function optionalChildren(block: Record<string, unknown>): string[] {
  if (block.children === undefined) return [];
  return requiredArray(block, "children").map((value) => {
    if (typeof value !== "string" || value.length === 0) throw invalidResponse();
    return value;
  });
}

const DEFAULT_TEXT_STYLE: Readonly<Record<string, unknown>> = {
  align: 1,
  folded: false,
};
const DEFAULT_TEXT_ELEMENT_STYLE: Readonly<Record<string, unknown>> = {
  bold: false,
  inline_code: false,
  italic: false,
  strikethrough: false,
  underline: false,
};

function containsOnlyDefaults(
  value: Record<string, unknown>,
  defaults: Readonly<Record<string, unknown>>,
): boolean {
  return Object.entries(value).every(
    ([key, entry]) => Object.hasOwn(defaults, key) && defaults[key] === entry,
  );
}

function supportsOverwrite(blockType: number, content: Record<string, unknown>): boolean {
  if (blockType !== 2) return false;
  const style = content.style;
  if (style !== undefined && !containsOnlyDefaults(requiredRecord(style), DEFAULT_TEXT_STYLE)) {
    return false;
  }
  const elements = requiredArray(content, "elements");
  return elements.every((value) => {
    const element = requiredRecord(value);
    const keys = Object.keys(element);
    if (keys.length !== 1 || keys.at(0) !== "text_run") return false;
    const textRun = requiredRecord(element, "text_run");
    requiredString(textRun, "content");
    const textStyle = textRun.text_element_style;
    return textStyle === undefined
      || containsOnlyDefaults(requiredRecord(textStyle), DEFAULT_TEXT_ELEMENT_STYLE);
  });
}

function parseBlock(value: unknown): FeishuDocxBlock {
  const block = requiredRecord(value);
  const blockType = requiredNumber(block, "block_type");
  if (!Number.isInteger(blockType) || blockType < 1) throw invalidResponse();
  const expectedContentKey = CONTENT_KEYS.get(blockType);
  const candidateKeys = Object.keys(block).filter((key) => !ENVELOPE_KEYS.has(key));
  const contentKey = expectedContentKey && block[expectedContentKey] !== undefined
    ? expectedContentKey
    : candidateKeys.length === 1
      ? candidateKeys[0]
      : undefined;
  if (!contentKey) throw invalidResponse();
  const content = requireFeishuJsonObject(block[contentKey]);
  const parentId = block.parent_id === undefined || (blockType === 1 && block.parent_id === "")
    ? undefined
    : requiredString(block, "parent_id");
  return {
    blockId: requiredString(block, "block_id"),
    blockType,
    ...(parentId === undefined ? {} : { parentId }),
    children: optionalChildren(block),
    contentKey,
    content,
    raw: requireFeishuJsonObject(block),
    overwriteSupported: supportsOverwrite(blockType, content),
  };
}

function validateBlockTree(documentId: string, blocks: readonly FeishuDocxBlock[]): string {
  const byId = new Map<string, FeishuDocxBlock>();
  for (const block of blocks) {
    if (byId.has(block.blockId)) throw invalidResponse();
    byId.set(block.blockId, block);
  }
  const roots = blocks.filter((block) => block.blockType === 1 && block.parentId === undefined);
  const root = roots.at(0);
  if (roots.length !== 1 || root === undefined || root.blockId !== documentId) {
    throw invalidResponse();
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const visit = (blockId: string): void => {
    if (active.has(blockId)) throw invalidResponse();
    if (visited.has(blockId)) return;
    const block = byId.get(blockId);
    if (!block) throw invalidResponse();
    active.add(blockId);
    const seenChildren = new Set<string>();
    for (const childId of block.children) {
      if (seenChildren.has(childId)) throw invalidResponse();
      seenChildren.add(childId);
      const child = byId.get(childId);
      if (!child || child.parentId !== block.blockId) throw invalidResponse();
      visit(childId);
    }
    active.delete(blockId);
    visited.add(blockId);
  };
  visit(root.blockId);
  if (visited.size !== blocks.length) throw invalidResponse();
  return root.blockId;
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

function requireDeleteChildrenRange(startIndex: number, endIndex: number): void {
  if (
    !Number.isInteger(startIndex)
    || startIndex < 0
    || !Number.isInteger(endIndex)
    || endIndex <= startIndex
  ) {
    throw new Error(
      "Docx child deletion range requires non-negative integers with endIndex > startIndex",
    );
  }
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

  async readDocumentBody(documentId: string, signal?: AbortSignal): Promise<FeishuDocxBody> {
    const document = await this.getDocument(documentId, signal);
    return this.readDocumentBodyAtDocument(document, signal);
  }

  async readDocumentBodyAtRevision(
    documentId: string,
    revisionId: number,
    signal?: AbortSignal,
  ): Promise<FeishuDocxBody> {
    if (!Number.isSafeInteger(revisionId) || revisionId < 0) {
      throw new Error("Docx revision must be a non-negative safe integer");
    }
    const current = await this.getDocument(documentId, signal);
    return this.readDocumentBodyAtDocument({ ...current, revisionId }, signal);
  }

  private async readDocumentBodyAtDocument(
    document: FeishuDocument,
    signal?: AbortSignal,
  ): Promise<FeishuDocxBody> {
    const documentId = document.documentId;
    const blocks: FeishuDocxBlock[] = [];
    const imageUrls: Record<string, string> = {};
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const payload = await authenticatedRequest({
        baseUrl: new URL(this.baseUrlHref),
        auth: this.auth,
        timeoutMs: this.timeoutMs,
        method: "GET",
        path: `docx/v1/documents/${encodeURIComponent(documentId)}/blocks`,
        query: {
          document_revision_id: String(document.revisionId),
          page_token: pageToken,
        },
        signal,
      });
      const data = requiredRecord(payload, "data");
      blocks.push(...requiredArray(data, "items").map(parseBlock));
      if (data.block_id_to_image_urls !== undefined) {
        for (const value of requiredArray(data, "block_id_to_image_urls")) {
          const entry = requiredRecord(value);
          const blockId = requiredString(entry, "block_id");
          if (imageUrls[blockId] !== undefined) throw invalidResponse();
          imageUrls[blockId] = requiredString(entry, "image_url");
        }
      }
      const hasMore = requiredBoolean(data, "has_more");
      const nextPageToken = hasMore ? requiredString(data, "page_token") : undefined;
      if (nextPageToken && seenPageTokens.has(nextPageToken)) throw invalidResponse();
      if (nextPageToken) seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    } while (pageToken);
    const rootBlockId = validateBlockTree(documentId, blocks);
    return {
      ...document,
      rootBlockId,
      blocks,
      unsupportedBlockIds: blocks
        .filter((block) => block.blockType !== 1 && !block.overwriteSupported)
        .map((block) => block.blockId),
      blockIdToImageUrls: imageUrls,
    };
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
      signal: input.signal,
    });
    return {
      revisionId: requiredNumber(requiredRecord(payload, "data"), "document_revision_id"),
    };
  }

  async deleteChildren(
    input: FeishuDocxDeleteChildrenInput,
  ): Promise<{ readonly revisionId: number }> {
    requireDeleteChildrenRange(input.startIndex, input.endIndex);
    const clientToken = requireUuidV4(input.clientToken);
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "DELETE",
      path: `docx/v1/documents/${encodeURIComponent(input.documentId)}/blocks/${encodeURIComponent(input.parentBlockId)}/children/batch_delete`,
      query: {
        document_revision_id: String(input.revisionId),
        client_token: clientToken,
      },
      body: { start_index: input.startIndex, end_index: input.endIndex },
      signal: input.signal,
    });
    return {
      revisionId: requiredNumber(requiredRecord(payload, "data"), "document_revision_id"),
    };
  }
}
