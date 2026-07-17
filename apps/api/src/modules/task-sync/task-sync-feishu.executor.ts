import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { FeishuApiError, type FeishuDocxBody } from "../integrations/feishu/feishu-api.types";
import type { FeishuClientSource } from "../integrations/feishu/feishu.module";
import type {
  TaskSyncOutboxExecutionClaim,
  TaskSyncOutboxExecutionPort,
  TaskSyncOutboxExecutionResult,
} from "./task-sync-outbox-contracts";
import {
  requireTaskSyncFeishuDesiredPatch,
  taskSyncBitableFieldsFingerprint,
  taskSyncBitableFieldsWriteProjection,
  taskSyncProviderClientToken,
  type TaskSyncFeishuDesiredPatch,
} from "./task-sync-feishu.contracts";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";

export interface TaskSyncBindingIdentity {
  readonly bindingId: string;
  readonly documentId: string | null;
  readonly wikiNodeToken: string | null;
  readonly bitableAppToken: string | null;
  readonly bitableTableId: string | null;
  readonly bitableRecordId: string | null;
}

export interface TaskSyncBindingIdentitySource {
  loadBindingIdentity(bindingId: string): Promise<TaskSyncBindingIdentity | null>;
}

@Injectable()
export class TaskSyncBindingIdentityStore implements TaskSyncBindingIdentitySource {
  constructor(
    @InjectRepository(TaskSyncBinding)
    private readonly repository: Repository<TaskSyncBinding>,
  ) {}

  async loadBindingIdentity(bindingId: string): Promise<TaskSyncBindingIdentity | null> {
    const binding = await this.repository.findOne({
      where: { id: bindingId },
      select: {
        id: true,
        documentId: true,
        wikiNodeToken: true,
        bitableAppToken: true,
        bitableTableId: true,
        bitableRecordId: true,
      },
    });
    if (!binding) return null;
    return Object.freeze({
      bindingId: binding.id,
      documentId: binding.documentId,
      wikiNodeToken: binding.wikiNodeToken,
      bitableAppToken: binding.bitableAppToken,
      bitableTableId: binding.bitableTableId,
      bitableRecordId: binding.bitableRecordId,
    });
  }
}

function conflict(): FeishuApiError {
  return new FeishuApiError("conflict", false, 409);
}

function invalidResponse(): FeishuApiError {
  return new FeishuApiError("invalid_response", false);
}

function requiredResourceId(value: string | null, name: string): string {
  if (value === null || value.length === 0) {
    throw new Error(`TaskSync Binding ${name} is required`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireTextBlockContent(value: unknown): string {
  if (!isRecord(value) || !Array.isArray(value.elements)) throw invalidResponse();
  return value.elements.map((element) => {
    if (!isRecord(element) || Object.keys(element).length !== 1 || !isRecord(element.text_run)) {
      throw invalidResponse();
    }
    const content = element.text_run.content;
    if (typeof content !== "string") throw invalidResponse();
    return content;
  }).join("");
}

function documentText(body: FeishuDocxBody): string {
  if (body.unsupportedBlockIds.length > 0) throw invalidResponse();
  const blocks = new Map(body.blocks.map((block) => [block.blockId, block]));
  const root = blocks.get(body.rootBlockId);
  if (!root || root.blockType !== 1) throw invalidResponse();
  return root.children.map((childId) => {
    const block = blocks.get(childId);
    if (!block || block.parentId !== root.blockId || block.blockType !== 2 || !block.overwriteSupported) {
      throw invalidResponse();
    }
    return requireTextBlockContent(block.content);
  }).join("\n");
}

function desiredFieldProjection(
  current: Readonly<Record<string, unknown>>,
  desired: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | null {
  const entries: [string, unknown][] = [];
  for (const key of Object.keys(desired)) {
    if (!Object.hasOwn(current, key)) return null;
    entries.push([key, current[key]]);
  }
  return Object.fromEntries(entries);
}

function requireClaimShape(
  claim: TaskSyncOutboxExecutionClaim,
  patch: TaskSyncFeishuDesiredPatch,
): void {
  const target = claim.payload.target;
  if (
    claim.payload.operation !== claim.operation
    || (patch.kind === "document_text" && (claim.operation !== "upsert" || target !== "document"))
    || (patch.kind === "bitable_fields" && (claim.operation !== "upsert" || target !== "bitable"))
    || (patch.kind === "archive_wiki_node" && (claim.operation !== "archive" || target !== "document"))
  ) throw new Error("TaskSync Feishu claim operation does not match desired patch");
}

export class TaskSyncFeishuExecutor implements TaskSyncOutboxExecutionPort {
  constructor(
    private readonly bindings: TaskSyncBindingIdentitySource,
    private readonly clientProvider: FeishuClientSource,
  ) {}

  async execute(
    claim: TaskSyncOutboxExecutionClaim,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    const patch = requireTaskSyncFeishuDesiredPatch(claim.desiredPatch);
    requireClaimShape(claim, patch);
    const binding = await this.bindings.loadBindingIdentity(claim.bindingId);
    if (!binding || binding.bindingId !== claim.bindingId) {
      throw new Error("TaskSync Binding identity was not found");
    }

    switch (patch.kind) {
      case "document_text":
        return this.executeDocument(claim, binding, patch, signal);
      case "bitable_fields":
        return this.executeBitable(binding, patch, signal);
      case "archive_wiki_node":
        return this.executeArchive(binding, patch, signal);
    }
  }

  private async executeDocument(
    claim: TaskSyncOutboxExecutionClaim,
    binding: TaskSyncBindingIdentity,
    patch: Extract<TaskSyncFeishuDesiredPatch, { readonly kind: "document_text" }>,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    const documentId = requiredResourceId(binding.documentId, "documentId");
    const { docx } = this.clientProvider.getClients();
    const current = await docx.readDocumentBody(documentId, signal);
    if (documentText(current) === patch.documentBody) {
      return Object.freeze({
        receipt: Object.freeze({ resourceId: documentId, revision: current.revisionId }),
      });
    }
    const baseline = current.revisionId === patch.expectedRevision
      ? current
      : await docx.readDocumentBodyAtRevision(
        documentId,
        patch.expectedRevision,
        signal,
      );
    documentText(baseline);
    let revision = patch.expectedRevision;
    const baselineRoot = baseline.blocks.find(
      (block) => block.blockId === baseline.rootBlockId,
    );
    if (!baselineRoot) throw invalidResponse();
    if (baselineRoot.children.length > 0) {
      const deleted = await docx.deleteChildren({
        documentId,
        parentBlockId: baseline.rootBlockId,
        revisionId: revision,
        clientToken: taskSyncProviderClientToken(claim.outboxId, "document:delete"),
        startIndex: 0,
        endIndex: baselineRoot.children.length,
        signal,
      });
      revision = deleted.revisionId;
    } else if (current.revisionId !== patch.expectedRevision) {
      throw conflict();
    }
    const lines = patch.documentBody.length === 0 ? [] : patch.documentBody.split("\n");
    if (lines.length > 0) {
      await docx.createTextChildren({
        documentId,
        revisionId: revision,
        clientToken: taskSyncProviderClientToken(claim.outboxId, "document:create"),
        blocks: lines,
        signal,
      });
    }
    const verified = await docx.readDocumentBody(documentId, signal);
    if (documentText(verified) !== patch.documentBody) throw conflict();
    return Object.freeze({ receipt: Object.freeze({
      resourceId: documentId,
      revision: verified.revisionId,
    }) });
  }

  private async executeBitable(
    binding: TaskSyncBindingIdentity,
    patch: Extract<TaskSyncFeishuDesiredPatch, { readonly kind: "bitable_fields" }>,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    const appToken = requiredResourceId(binding.bitableAppToken, "bitableAppToken");
    const tableId = requiredResourceId(binding.bitableTableId, "bitableTableId");
    const recordId = requiredResourceId(binding.bitableRecordId, "bitableRecordId");
    const { bitable } = this.clientProvider.getClients();
    const current = await bitable.getRecord({ appToken, tableId, recordId, signal });
    const currentFields = taskSyncBitableFieldsWriteProjection(current.fields);
    const currentFingerprint = taskSyncBitableFieldsFingerprint(currentFields);
    const currentPatch = desiredFieldProjection(currentFields, patch.fields);
    if (
      currentPatch !== null
      && taskSyncBitableFieldsFingerprint(currentPatch)
        === taskSyncBitableFieldsFingerprint(patch.fields)
    ) {
      return Object.freeze({ receipt: Object.freeze({ resourceId: recordId }) });
    }
    if (currentFingerprint !== patch.expectedFingerprint) throw conflict();
    await bitable.updateRecord({
      appToken,
      tableId,
      recordId,
      fields: patch.fields,
      signal,
    });
    const verified = await bitable.getRecord({ appToken, tableId, recordId, signal });
    const verifiedPatch = desiredFieldProjection(
      taskSyncBitableFieldsWriteProjection(verified.fields),
      patch.fields,
    );
    if (
      verifiedPatch === null
      || taskSyncBitableFieldsFingerprint(verifiedPatch)
      !== taskSyncBitableFieldsFingerprint(patch.fields)
    ) throw conflict();
    return Object.freeze({ receipt: Object.freeze({ resourceId: recordId }) });
  }

  private async executeArchive(
    binding: TaskSyncBindingIdentity,
    patch: Extract<TaskSyncFeishuDesiredPatch, { readonly kind: "archive_wiki_node" }>,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    const nodeToken = requiredResourceId(binding.wikiNodeToken, "wikiNodeToken");
    const { config, wiki } = this.clientProvider.getClients();
    const current = await wiki.getNode({ token: nodeToken, signal });
    if (current.nodeToken !== nodeToken || current.spaceId !== config.wikiSpaceId) {
      throw invalidResponse();
    }
    if (current.parentNodeToken === patch.archiveParentNodeToken) {
      return Object.freeze({ receipt: Object.freeze({ resourceId: current.nodeToken }) });
    }
    await wiki.moveNode({
      spaceId: config.wikiSpaceId,
      nodeToken,
      targetSpaceId: config.wikiSpaceId,
      targetParentNodeToken: patch.archiveParentNodeToken,
      signal,
    });
    const verified = await wiki.getNode({ token: nodeToken, signal });
    if (verified.nodeToken !== nodeToken || verified.spaceId !== config.wikiSpaceId) {
      throw invalidResponse();
    }
    if (verified.parentNodeToken !== patch.archiveParentNodeToken) throw conflict();
    return Object.freeze({ receipt: Object.freeze({ resourceId: nodeToken }) });
  }
}
