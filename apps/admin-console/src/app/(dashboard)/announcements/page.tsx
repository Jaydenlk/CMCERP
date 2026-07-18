"use client";

// 公告管理 —— CONTENT-FE-1 交付物。后端 ANN-1（发布，6 端点）/ANN-2（D16 投递
// 统计端点）早已合 dev，但此前 admin-console 前端 0 命中，本页补上，全部真实
// 端点接线（`fetchRealApi` 薄代理，见 `app/api/announcements/**/route.ts`），
// 不 mock、不造假数据。
//
// 权限（照抄 `apps/api/src/modules/announcement/announcement.controller.ts`
// 头部注释逐字）："指导老师/主席允许；部长/干事/纯 isSystemAdmin=403；未登录
// 401"——全部方法 `@VisibilityScope("IC")`，与本项目其余多数管理端点常见的
// `DH+` 档位不同（部长在这里没有权限）。本页不做任何前端角色预判，403/401
// 完全由真实后端 `VisibilityGuard` 判定，前端只原样展示后端返回的错误消息
// （R9 忠实性红线）。
//
// 两处已知契约取舍（诚实登记，非前端偷懒，DELIVERY-CONTENT-FE1.md 同步记录）：
// 1. `GET /announcements` 列表响应（`AnnouncementRecordDto`）不含
//    title/bodyMarkdown —— 那两个字段在分离的 `AnnouncementRevision` 表上。
//    本页对当前页（`PAGE_SIZE=10`，控制并发量）每一行并行发起真实
//    `GET /announcements/:id` 详情请求补 title，标题异步"冒出来"、不阻塞列表
//    骨架渲染；失败静默降级为 ID 短串占位符，不影响其余行。全部是真实请求，
//    不是编造数据，只是效率取舍——建议后端未来在列表 DTO 里直接带 title。
// 2. 后端没有"列出某公告全部发布记录"的端点，"查看投递统计"依赖
//    `publicationId`，只能从 `POST .../publications` 的响应体里拿到。因此本页
//    的"查看投递统计"入口只在**本次会话内刚完成的那次发布**之后可用；刷新
//    页面后，历史发布记录的统计无法再查——这是后端契约缺口，不是前端漏做，
//    未编造聚合数据掩盖这个缺口。
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Pagination, Table, type TableColumn } from "@mediahub/ui-desktop";
import {
  ANNOUNCEMENT_STATUS_LABEL,
  ANNOUNCEMENT_STATUS_TONE,
  AUDIENCE_DEPARTMENT_OPTIONS,
  AUDIENCE_KIND_LABEL,
  AUDIENCE_ROLE_OPTIONS,
  DELIVERY_MODE_LABEL,
  formatDateTime,
  type AnnouncementAudienceKind,
  type AnnouncementDeliveryMode,
  type AnnouncementDeliveryStats,
  type AnnouncementDeliveryStatsResponse,
  type AnnouncementDetailResponse,
  type AnnouncementListMeta,
  type AnnouncementOnlyResponse,
  type AnnouncementPublicationRecord,
  type AnnouncementPublicationResponse,
  type AnnouncementRecord,
  type AnnouncementRevisionResponse,
  type AnnouncementStatus,
} from "../../../lib/announcement-types";
import styles from "./announcements.module.css";

type AnnouncementRow = AnnouncementRecord & { title: string | null };

type ListState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; meta: AnnouncementListMeta };

interface AnnouncementFormState {
  title: string;
  bodyMarkdown: string;
  audienceKind: AnnouncementAudienceKind;
  audienceValues: string[];
  eventStartAt: string;
  eventEndAt: string;
  publicVisible: boolean;
}

const INITIAL_FORM: AnnouncementFormState = {
  title: "",
  bodyMarkdown: "",
  audienceKind: "ALL_MEMBERS",
  audienceValues: [],
  eventStartAt: "",
  eventEndAt: "",
  publicVisible: false,
};

const STATUS_FILTER_OPTIONS: { value: AnnouncementStatus | ""; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "DRAFT", label: "草稿" },
  { value: "PUBLISHED", label: "已发布" },
  { value: "ARCHIVED", label: "已归档" },
];

const PAGE_SIZE = 10;

/** 与 `announcement-content.util.ts` 逐字对齐的前端预校验——只是省一次无效
 * 往返，真实约束仍由后端 `assertTitleValid`/`assertBodyMarkdownValid`/
 * `assertAudienceValid` 把关（同 `org-types.ts#MEMBER_STATUS_LEGAL_NEXT`
 * 头注释"体验优化不是安全边界"先例）。 */
function validateFormLocally(value: AnnouncementFormState): string | null {
  if (!value.title.trim()) return "标题不能为空";
  if (value.title.length > 120) return "标题最多 120 个字符";
  if (!value.bodyMarkdown.trim()) return "正文不能为空";
  if (value.bodyMarkdown.length > 5000) return "正文最多 5000 个字符";
  if (
    (value.audienceKind === "DEPARTMENTS" || value.audienceKind === "ROLES") &&
    value.audienceValues.length === 0
  ) {
    return "请至少选择一个受众取值";
  }
  return null;
}

function buildAnnouncementPayload(value: AnnouncementFormState): Record<string, unknown> {
  return {
    title: value.title,
    bodyMarkdown: value.bodyMarkdown,
    audienceKind: value.audienceKind,
    audienceValues:
      value.audienceKind === "DEPARTMENTS" || value.audienceKind === "ROLES" ? value.audienceValues : undefined,
    eventStartAt: value.eventStartAt ? new Date(value.eventStartAt).toISOString() : undefined,
    eventEndAt: value.eventEndAt ? new Date(value.eventEndAt).toISOString() : undefined,
    publicVisible: value.publicVisible,
  };
}

function toLocalInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function AnnouncementFormFields({
  value,
  onChange,
  idPrefix,
}: {
  value: AnnouncementFormState;
  onChange: (next: AnnouncementFormState) => void;
  idPrefix: string;
}): React.ReactElement {
  return (
    <div className={styles.fieldGrid}>
      <label className={`${styles.field} ${styles.fieldWide}`}>
        <span className={styles.fieldLabel}>标题（≤120字）</span>
        <input type="text" maxLength={120} value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} />
      </label>
      <label className={`${styles.field} ${styles.fieldWide}`}>
        <span className={styles.fieldLabel}>正文 Markdown（≤5000字，禁原始 HTML 标签/javascript: 链接）</span>
        <textarea
          maxLength={5000}
          value={value.bodyMarkdown}
          onChange={(e) => onChange({ ...value, bodyMarkdown: e.target.value })}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>受众</span>
        <select
          value={value.audienceKind}
          onChange={(e) => onChange({ ...value, audienceKind: e.target.value as AnnouncementAudienceKind, audienceValues: [] })}
        >
          {(Object.keys(AUDIENCE_KIND_LABEL) as AnnouncementAudienceKind[]).map((k) => (
            <option key={k} value={k}>
              {AUDIENCE_KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>活动开始时间（选填）</span>
        <input
          type="datetime-local"
          value={value.eventStartAt}
          onChange={(e) => onChange({ ...value, eventStartAt: e.target.value })}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>活动结束时间（选填）</span>
        <input
          type="datetime-local"
          value={value.eventEndAt}
          onChange={(e) => onChange({ ...value, eventEndAt: e.target.value })}
        />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>可见性</span>
        <span className={styles.checkboxRow}>
          <label>
            <input
              type="checkbox"
              checked={value.publicVisible}
              onChange={(e) => onChange({ ...value, publicVisible: e.target.checked })}
            />
            公开可见（未来官网投影）
          </label>
        </span>
      </label>
      {value.audienceKind === "DEPARTMENTS" || value.audienceKind === "ROLES" ? (
        <div className={`${styles.field} ${styles.fieldWide}`}>
          <span className={styles.fieldLabel}>受众取值（至少选一个）</span>
          <div className={styles.checkboxRow}>
            {(value.audienceKind === "DEPARTMENTS" ? AUDIENCE_DEPARTMENT_OPTIONS : AUDIENCE_ROLE_OPTIONS).map((opt) => (
              <label key={`${idPrefix}-${opt.value}`}>
                <input
                  type="checkbox"
                  checked={value.audienceValues.includes(opt.value)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      audienceValues: e.target.checked
                        ? [...value.audienceValues, opt.value]
                        : value.audienceValues.filter((v) => v !== opt.value),
                    })
                  }
                />
                {opt.label}
              </label>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function AnnouncementsPage(): React.ReactElement {
  const [statusFilter, setStatusFilter] = useState<AnnouncementStatus | "">("");
  const [page, setPage] = useState(1);
  const [listState, setListState] = useState<ListState>({ kind: "loading" });
  const [rows, setRows] = useState<AnnouncementRow[]>([]);
  const [detailCache, setDetailCache] = useState<Record<string, AnnouncementDetailResponse>>({});
  const [listMessage, setListMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const [createForm, setCreateForm] = useState<AnnouncementFormState>(INITIAL_FORM);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedLoading, setExpandedLoading] = useState(false);
  const [expandedError, setExpandedError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<AnnouncementFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [deliveryMode, setDeliveryMode] = useState<AnnouncementDeliveryMode>("BROADCAST");
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publications, setPublications] = useState<Record<string, AnnouncementPublicationRecord>>({});

  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [stats, setStats] = useState<AnnouncementDeliveryStats | null>(null);

  const [archivingId, setArchivingId] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setListState({ kind: "loading" });
    const params = new URLSearchParams();
    if (statusFilter) params.set("status", statusFilter);
    params.set("page", String(page));
    params.set("pageSize", String(PAGE_SIZE));

    const res = await fetch(`/api/announcements?${params.toString()}`);
    const body = await res.json().catch(() => ({}));
    if (res.status === 403) {
      setListState({ kind: "forbidden", message: body.error?.message ?? "这个操作需要更高权限，找主席或指导老师处理一下" });
      setRows([]);
      return;
    }
    if (!res.ok) {
      setListState({ kind: "error", message: body.error?.message ?? "加载失败" });
      setRows([]);
      return;
    }
    const records: AnnouncementRecord[] = body.data ?? [];
    setListState({ kind: "ready", meta: body.meta ?? { page, pageSize: PAGE_SIZE, total: records.length } });
    setRows(records.map((r) => ({ ...r, title: null })));

    // 列表响应不含 title（文件头注释登记的已知契约取舍），按需并行拉取详情
    // 补齐，全部真实请求，单行失败静默降级不阻断其余行。
    records.forEach((r) => {
      fetch(`/api/announcements/${r.id}`)
        .then((dres) => (dres.ok ? (dres.json() as Promise<AnnouncementDetailResponse>) : null))
        .then((dbody) => {
          if (!dbody) return;
          setDetailCache((prev) => ({ ...prev, [r.id]: dbody }));
          setRows((prev) =>
            prev.map((row) => (row.id === r.id ? { ...row, title: dbody.currentRevision?.title ?? null } : row)),
          );
        })
        .catch(() => {});
    });
  }, [statusFilter, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const validationError = validateFormLocally(createForm);
    if (validationError) {
      setCreateError(validationError);
      return;
    }
    setCreateError(null);
    setCreating(true);
    const res = await fetch("/api/announcements", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildAnnouncementPayload(createForm)),
    });
    const body = await res.json().catch(() => ({}));
    setCreating(false);
    if (!res.ok) {
      setCreateError(body.error?.message ?? "创建失败");
      return;
    }
    const result = body as AnnouncementRevisionResponse;
    setListMessage({ tone: "success", text: `已创建草稿《${result.revision.title}》，选好受众后可以发布了` });
    setCreateForm(INITIAL_FORM);
    setPage(1);
    void loadList();
  }

  async function toggleExpand(row: AnnouncementRow): Promise<void> {
    if (expandedId === row.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(row.id);
    setEditing(false);
    setEditForm(null);
    setSaveError(null);
    setPublishError(null);
    setStats(null);
    setStatsError(null);
    if (detailCache[row.id]) return;
    setExpandedLoading(true);
    setExpandedError(null);
    const res = await fetch(`/api/announcements/${row.id}`);
    const body = await res.json().catch(() => ({}));
    setExpandedLoading(false);
    if (!res.ok) {
      setExpandedError(body.error?.message ?? "加载详情失败");
      return;
    }
    setDetailCache((prev) => ({ ...prev, [row.id]: body as AnnouncementDetailResponse }));
  }

  function startEdit(detail: AnnouncementDetailResponse): void {
    if (!detail.currentRevision) return;
    setEditForm({
      title: detail.currentRevision.title,
      bodyMarkdown: detail.currentRevision.bodyMarkdown,
      audienceKind: detail.currentRevision.audienceKind,
      audienceValues: detail.currentRevision.audienceValues,
      eventStartAt: toLocalInputValue(detail.currentRevision.eventStartAt),
      eventEndAt: toLocalInputValue(detail.currentRevision.eventEndAt),
      publicVisible: detail.announcement.publicVisible,
    });
    setSaveError(null);
    setEditing(true);
  }

  async function handleSaveEdit(id: string, expectedVersion: number): Promise<void> {
    if (!editForm) return;
    const validationError = validateFormLocally(editForm);
    if (validationError) {
      setSaveError(validationError);
      return;
    }
    setSaveError(null);
    setSaving(true);
    const res = await fetch(`/api/announcements/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion, ...buildAnnouncementPayload(editForm) }),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      setSaveError(body.error?.message ?? "保存失败");
      return;
    }
    const result = body as AnnouncementRevisionResponse;
    setDetailCache((prev) => ({ ...prev, [id]: { announcement: result.announcement, currentRevision: result.revision } }));
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...result.announcement, title: result.revision.title } : row)));
    setEditing(false);
    setEditForm(null);
    setListMessage({ tone: "success", text: `已保存为 rev.${result.revision.revisionNumber}` });
  }

  async function handlePublish(id: string): Promise<void> {
    setPublishError(null);
    setPublishing(true);
    const res = await fetch(`/api/announcements/${id}/publications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliveryMode }),
    });
    const body = await res.json().catch(() => ({}));
    setPublishing(false);
    if (!res.ok) {
      setPublishError(body.error?.message ?? "发布失败");
      return;
    }
    const result = body as AnnouncementPublicationResponse;
    setPublications((prev) => ({ ...prev, [id]: result.publication }));
    setDetailCache((prev) => {
      const existing = prev[id];
      return existing ? { ...prev, [id]: { ...existing, announcement: result.announcement } } : prev;
    });
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...result.announcement } : row)));
    setListMessage({ tone: "success", text: `已发布（第 ${result.publication.sequence} 次，受众 ${result.publication.recipientCount} 人）` });
  }

  async function handleViewStats(announcementId: string, publicationId: string): Promise<void> {
    setStatsError(null);
    setStats(null);
    setStatsLoading(true);
    const res = await fetch(`/api/announcements/${announcementId}/publications/${publicationId}/delivery-stats`);
    const body = await res.json().catch(() => ({}));
    setStatsLoading(false);
    if (!res.ok) {
      setStatsError(body.error?.message ?? "加载投递统计失败");
      return;
    }
    setStats((body as AnnouncementDeliveryStatsResponse).data);
  }

  async function handleArchive(id: string): Promise<void> {
    setArchivingId(id);
    const res = await fetch(`/api/announcements/${id}/archive`, { method: "POST" });
    const body = await res.json().catch(() => ({}));
    setArchivingId(null);
    if (!res.ok) {
      setListMessage({ tone: "error", text: body.error?.message ?? "归档失败" });
      return;
    }
    const result = body as AnnouncementOnlyResponse;
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...result.announcement } : row)));
    setDetailCache((prev) => {
      const existing = prev[id];
      return existing ? { ...prev, [id]: { ...existing, announcement: result.announcement } } : prev;
    });
    setListMessage({ tone: "success", text: "已归档" });
  }

  const columns: TableColumn<AnnouncementRow>[] = [
    {
      key: "title",
      header: "标题",
      render: (r) => (
        <div className={styles.rowTitle}>
          {r.title ? (
            <span className={styles.rowTitleText}>{r.title}</span>
          ) : (
            <span className={styles.rowTitlePlaceholder}>{r.id.slice(0, 8)}… 标题加载中</span>
          )}
        </div>
      ),
    },
    {
      key: "status",
      header: "状态",
      width: "90px",
      render: (r) => <Badge tone={ANNOUNCEMENT_STATUS_TONE[r.status]}>{ANNOUNCEMENT_STATUS_LABEL[r.status]}</Badge>,
    },
    {
      key: "revision",
      header: "版本",
      width: "160px",
      render: (r) => `rev.${r.currentRevisionNumber}${r.publishedRevisionNumber !== null ? `（已发 rev.${r.publishedRevisionNumber}）` : ""}`,
    },
    {
      key: "visible",
      header: "公开可见",
      width: "80px",
      render: (r) => (r.publicVisible ? <Badge tone="info">公开</Badge> : "—"),
    },
    {
      key: "updatedAt",
      header: "更新时间",
      width: "150px",
      render: (r) => formatDateTime(r.updatedAt),
    },
  ];

  function renderExpandedPanel(): React.ReactElement | null {
    if (!expandedId) return null;
    const row = rows.find((r) => r.id === expandedId);
    const detail = detailCache[expandedId];
    if (!row) return null;

    const isFirstPublication = row.publishedRevisionNumber === null;
    const hasUnpublishedChanges = row.publishedRevisionNumber === null || row.currentRevisionNumber > row.publishedRevisionNumber;
    const canPublish = row.status !== "ARCHIVED" && hasUnpublishedChanges;
    const currentPublication = publications[expandedId];

    return (
      <section className={styles.expandedPanel}>
        {expandedLoading ? (
          <div className={styles.loading}>加载详情中…</div>
        ) : expandedError ? (
          <p className={styles.errorText}>{expandedError}</p>
        ) : !detail ? null : (
          <>
            <div className={styles.metaGrid}>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>ID</span>
                <span className={styles.metaValue}>{detail.announcement.id}</span>
              </div>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>当前版本</span>
                <span className={styles.metaValue}>
                  rev.{detail.announcement.currentRevisionNumber}（version {detail.announcement.version}）
                </span>
              </div>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>已发布版本</span>
                <span className={styles.metaValue}>
                  {detail.announcement.publishedRevisionNumber !== null ? `rev.${detail.announcement.publishedRevisionNumber}` : "尚未发布"}
                </span>
              </div>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>受众</span>
                <span className={styles.metaValue}>
                  {detail.currentRevision ? AUDIENCE_KIND_LABEL[detail.currentRevision.audienceKind] : "—"}
                  {detail.currentRevision && detail.currentRevision.audienceValues.length > 0
                    ? `（${detail.currentRevision.audienceValues.join("、")}）`
                    : ""}
                </span>
              </div>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>活动时间</span>
                <span className={styles.metaValue}>
                  {formatDateTime(detail.currentRevision?.eventStartAt ?? null)} ～ {formatDateTime(detail.currentRevision?.eventEndAt ?? null)}
                </span>
              </div>
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>创建时间</span>
                <span className={styles.metaValue}>{formatDateTime(detail.announcement.createdAt)}</span>
              </div>
            </div>

            {!editing ? (
              <>
                <div className={styles.bodyPreview}>{detail.currentRevision?.bodyMarkdown ?? "（无正文）"}</div>
                <div className={styles.rowActions}>
                  {row.status !== "ARCHIVED" ? (
                    <button type="button" className={styles.actionLinkPrimary} onClick={() => startEdit(detail)}>
                      编辑（生成新版本）
                    </button>
                  ) : null}
                  {row.status !== "ARCHIVED" ? (
                    <button
                      type="button"
                      className={styles.actionLinkDanger}
                      disabled={archivingId === row.id}
                      onClick={() => void handleArchive(row.id)}
                    >
                      {archivingId === row.id ? "归档中…" : "归档"}
                    </button>
                  ) : null}
                </div>
              </>
            ) : editForm ? (
              <form
                className={styles.section}
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveEdit(row.id, detail.announcement.version);
                }}
              >
                <h3 className={styles.sectionTitle}>编辑（PATCH 生成新版本，expectedVersion={detail.announcement.version}）</h3>
                <AnnouncementFormFields value={editForm} onChange={setEditForm} idPrefix={`edit-${row.id}`} />
                {saveError ? <p className={styles.errorText}>{saveError}</p> : null}
                <div className={styles.rowActions}>
                  <Button type="submit" variant="primary" disabled={saving}>
                    {saving ? "保存中…" : "保存新版本"}
                  </Button>
                  <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
                    取消
                  </Button>
                </div>
              </form>
            ) : null}

            {canPublish ? (
              <div className={styles.section}>
                <h3 className={styles.sectionTitle}>发布</h3>
                <div className={styles.filters}>
                  <label className={styles.filterField}>
                    <span>投递模式</span>
                    <select
                      value={isFirstPublication ? "BROADCAST" : deliveryMode}
                      disabled={isFirstPublication}
                      onChange={(e) => setDeliveryMode(e.target.value as AnnouncementDeliveryMode)}
                    >
                      {isFirstPublication ? (
                        <option value="BROADCAST">{DELIVERY_MODE_LABEL.BROADCAST}</option>
                      ) : (
                        (Object.keys(DELIVERY_MODE_LABEL) as AnnouncementDeliveryMode[]).map((m) => (
                          <option key={m} value={m}>
                            {DELIVERY_MODE_LABEL[m]}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <Button variant="primary" disabled={publishing} onClick={() => void handlePublish(row.id)}>
                    {publishing ? "发布中…" : isFirstPublication ? "首次发布" : "重新发布"}
                  </Button>
                </div>
                {isFirstPublication ? <p className={styles.subtitle}>首次发布必须是广播模式（后端强约束，非本页限制）</p> : null}
                {publishError ? <p className={styles.errorText}>{publishError}</p> : null}
              </div>
            ) : null}

            {currentPublication ? (
              <div className={styles.section}>
                <h3 className={styles.sectionTitle}>投递统计（本次会话刚发布的这条记录）</h3>
                <p className={styles.subtitle}>
                  第 {currentPublication.sequence} 次发布 · {DELIVERY_MODE_LABEL[currentPublication.deliveryMode]} · 受众{" "}
                  {currentPublication.recipientCount} 人 · {formatDateTime(currentPublication.publishedAt)}
                </p>
                <Button
                  variant="secondary"
                  disabled={statsLoading}
                  onClick={() => void handleViewStats(row.id, currentPublication.id)}
                >
                  {statsLoading ? "加载中…" : "查看投递统计"}
                </Button>
                {statsError ? <p className={styles.errorText}>{statsError}</p> : null}
                {stats ? (
                  <div className={styles.statsGrid}>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>总受众</div>
                      <div className={styles.statValue}>{stats.totalRecipients}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>飞书已发送</div>
                      <div className={styles.statValue}>{stats.feishu.sent}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>飞书待绑定</div>
                      <div className={styles.statValue}>{stats.feishu.waitingBinding}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>飞书失败</div>
                      <div className={styles.statValue}>{stats.feishu.failed}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>飞书待处理</div>
                      <div className={styles.statValue}>{stats.feishu.pending}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>站内已送达</div>
                      <div className={styles.statValue}>{stats.inApp.delivered}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>站内已读</div>
                      <div className={styles.statValue}>{stats.inApp.read}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>站内未读</div>
                      <div className={styles.statValue}>{stats.inApp.unread}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>站内失败</div>
                      <div className={styles.statValue}>{stats.inApp.failed}</div>
                    </div>
                    <div className={styles.statCell}>
                      <div className={styles.statLabel}>站内待处理</div>
                      <div className={styles.statValue}>{stats.inApp.pending}</div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : row.publishedRevisionNumber !== null ? (
              <p className={styles.subtitle}>
                这条公告此前已发布过，但后端暂无"列出某公告全部发布记录"的端点，本页无法回溯历史 publicationId——投递统计仅在本次会话内刚完成的发布之后可查（已在 DELIVERY-CONTENT-FE1.md 登记为后端契约缺口）。
              </p>
            ) : null}
          </>
        )}
      </section>
    );
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>公告管理</h1>
          <p className={styles.subtitle}>发布/编辑全组织公告，查看投递统计 —— 仅指导老师/主席可管理，其余角色由后端 403 拦截</p>
        </div>
      </div>

      <form className={styles.section} onSubmit={(e) => void handleCreate(e)}>
        <h2 className={styles.sectionTitle}>新建公告（草稿）</h2>
        <AnnouncementFormFields value={createForm} onChange={setCreateForm} idPrefix="create" />
        {createError ? <p className={styles.errorText}>{createError}</p> : null}
        <div>
          <Button type="submit" variant="primary" disabled={creating}>
            {creating ? "创建中…" : "创建草稿"}
          </Button>
        </div>
      </form>

      {listMessage ? (
        <div className={styles.messageBanner} data-tone={listMessage.tone} role="status">
          {listMessage.text}
        </div>
      ) : null}

      <div className={styles.filters}>
        <label className={styles.filterField}>
          <span>状态</span>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as AnnouncementStatus | "");
              setPage(1);
            }}
          >
            {STATUS_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {listState.kind === "forbidden" ? (
        <div className={styles.forbidden} role="alert">
          <p className={styles.forbiddenTitle}>{listState.message}</p>
          <p className={styles.subtitle}>公告管理仅指导老师/主席可访问</p>
        </div>
      ) : listState.kind === "error" ? (
        <p className={styles.errorText}>{listState.message}</p>
      ) : listState.kind === "loading" ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <>
          <Table
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            emptyMessage="没有符合条件的公告"
            onRowClick={(r) => void toggleExpand(r)}
          />
          <Pagination page={page} pageSize={PAGE_SIZE} total={listState.meta.total} onPageChange={setPage} />
        </>
      )}

      {renderExpandedPanel()}
    </div>
  );
}
