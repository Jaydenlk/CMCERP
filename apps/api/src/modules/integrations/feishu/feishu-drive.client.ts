import { FeishuAuthClient } from "./feishu-auth.client";
import {
  authenticatedRequest,
  invalidResponse,
  optionalString,
  requiredBoolean,
  requiredRecord,
  requiredString,
} from "./feishu-api.types";

const MEMBER_TYPES = [
  "email",
  "openid",
  "unionid",
  "openchat",
  "opendepartmentid",
  "userid",
  "groupid",
  "wikispaceid",
  "appid",
] as const;
const PERMISSIONS = ["view", "edit", "full_access"] as const;
const PERMISSION_SCOPES = ["container", "single_page"] as const;
const MEMBER_KINDS = [
  "user",
  "chat",
  "department",
  "group",
  "wiki_space_member",
  "wiki_space_viewer",
  "wiki_space_editor",
] as const;
export const FEISHU_DRIVE_SUBSCRIBE_FILE_TYPES = [
  "doc",
  "docx",
  "sheet",
  "bitable",
  "file",
  "slides",
] as const;
export type FeishuDrivePermissionType =
  | "doc"
  | "sheet"
  | "file"
  | "wiki"
  | "bitable"
  | "docx"
  | "mindnote"
  | "minutes"
  | "slides";
export type FeishuDrivePermissionAction =
  | "view"
  | "edit"
  | "share"
  | "comment"
  | "export"
  | "copy"
  | "print"
  | "manage_public";
export type FeishuDriveMemberType = (typeof MEMBER_TYPES)[number];
export type FeishuDrivePermission = (typeof PERMISSIONS)[number];
export type FeishuDrivePermissionScope = (typeof PERMISSION_SCOPES)[number];
export type FeishuDriveMemberKind = (typeof MEMBER_KINDS)[number];
export type FeishuDriveSubscribeFileType =
  (typeof FEISHU_DRIVE_SUBSCRIBE_FILE_TYPES)[number];

export interface FeishuDriveClientOptions {
  readonly baseUrl: URL;
  readonly auth: FeishuAuthClient;
  readonly timeoutMs?: number;
}

export interface FeishuDriveUpdateMemberPermissionInput {
  readonly token: string;
  readonly fileType: FeishuDrivePermissionType;
  readonly memberId: string;
  readonly memberType: FeishuDriveMemberType;
  readonly permission: FeishuDrivePermission;
  readonly permissionType: FeishuDrivePermissionScope;
  readonly memberKind: FeishuDriveMemberKind;
}

export interface FeishuDrivePermissionMember {
  readonly memberType: FeishuDriveMemberType;
  readonly memberId: string;
  readonly permission: FeishuDrivePermission;
  readonly permissionType?: FeishuDrivePermissionScope;
  readonly memberKind?: FeishuDriveMemberKind;
}

function isEnumValue<Value extends string>(
  value: string,
  allowed: readonly Value[],
): value is Value {
  return allowed.some((candidate) => candidate === value);
}

function requiredEnum<Value extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly Value[],
): Value {
  const value = requiredString(record, key);
  if (!isEnumValue(value, allowed)) throw invalidResponse();
  return value;
}

function optionalEnum<Value extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly Value[],
): Value | undefined {
  const value = optionalString(record, key);
  if (value !== undefined && !isEnumValue(value, allowed)) throw invalidResponse();
  return value;
}

function parseMember(payload: unknown): FeishuDrivePermissionMember {
  const member = requiredRecord(requiredRecord(payload, "data"), "member");
  const permissionType = optionalEnum(member, "perm_type", PERMISSION_SCOPES);
  const memberKind = optionalEnum(member, "type", MEMBER_KINDS);
  return {
    memberType: requiredEnum(member, "member_type", MEMBER_TYPES),
    memberId: requiredString(member, "member_id"),
    permission: requiredEnum(member, "perm", PERMISSIONS),
    ...(permissionType === undefined ? {} : { permissionType }),
    ...(memberKind === undefined ? {} : { memberKind }),
  };
}

export class FeishuDriveClient {
  private readonly baseUrlHref: string;
  private readonly auth: FeishuAuthClient;
  private readonly timeoutMs: number;

  constructor(options: FeishuDriveClientOptions) {
    this.baseUrlHref = options.baseUrl.toString();
    this.auth = options.auth;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async hasPermission(
    token: string,
    fileType: FeishuDrivePermissionType,
    action: FeishuDrivePermissionAction,
  ): Promise<boolean> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "GET",
      path: `drive/v1/permissions/${encodeURIComponent(token)}/members/auth`,
      query: { type: fileType, action },
    });
    return requiredBoolean(requiredRecord(payload, "data"), "auth_result");
  }

  async updateMemberPermission(
    input: FeishuDriveUpdateMemberPermissionInput,
  ): Promise<FeishuDrivePermissionMember> {
    return parseMember(await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "PUT",
      path: `drive/v1/permissions/${encodeURIComponent(input.token)}/members/${encodeURIComponent(input.memberId)}`,
      query: { type: input.fileType, need_notification: "false" },
      body: {
        member_type: input.memberType,
        perm: input.permission,
        perm_type: input.permissionType,
        type: input.memberKind,
      },
    }));
  }

  async subscribeFileEvents(
    fileToken: string,
    fileType: FeishuDriveSubscribeFileType,
  ): Promise<void> {
    const payload = await authenticatedRequest({
      baseUrl: new URL(this.baseUrlHref),
      auth: this.auth,
      timeoutMs: this.timeoutMs,
      method: "POST",
      path: `drive/v1/files/${encodeURIComponent(fileToken)}/subscribe`,
      query: { file_type: fileType },
    });
    requiredRecord(payload, "data");
  }
}
