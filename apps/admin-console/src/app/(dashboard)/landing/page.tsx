"use client";

// Landing 首页内容管理 —— G56（`docs\17` G56 行）：官网首页内容后端（LAND-1）
// 早已建好 `PATCH /landing`（编辑草稿）+ `POST /landing/publish`（发布），但
// admin-console 里 landing 相关页面 0 个——主席/指导老师没地方点。本页接的
// 是两个真实端点（`api/landing/route.ts`/`api/landing/publish/route.ts` 薄代理），
// 表单字段逐一对齐真实 `UpdateLandingContentDto`（`apps/api/openapi.json`），
// 契约里没有的字段不做（如"作品墙图片"——见 docs\17 G57，独立缺口，本卡不碰）。
//
// 权限：真实 `landing.controller.ts` 三个方法全部 `@VisibilityScope("IC")`
// （主席/指导老师；部长/干事/纯 system_admin 403）。本页不做客户端角色预判
// ——同 `privacy/retention-config`、`notification-rules` 既有先例："导航项
// 始终展示，目标页自身渲染 403 拦截态"，真实越权由后端 `VisibilityGuard`
// 决定，前端只负责把真实 401/403 渲染成可读文案。
//
// 草稿/发布模型（对齐后端 `landing.service.ts` 注释）：`PATCH` 每次都基于
// 当前完整表单值新建一条 revision 挂为 draft（不是增量 patch，故本页 state
// 用完整 `UpdateLandingContentDto` 管理，提交时整份发出）；`publish` 只是把
// `LandingContent.publishedRevisionId` 指针指向当前 draftRevisionId。因此
// "发布"作用于**已保存**的草稿，不是当前表单里尚未保存的编辑——本页用
// `dirty` 判断阻止"编辑了但没保存就点发布"的误操作（见下方 `dirty` 计算与
// 发布按钮 disabled 逻辑），这是客户端安全提示，不是后端新增的强制规则。
import { useEffect, useState } from "react";
import { Badge, Button, type BadgeTone } from "@mediahub/ui-desktop";
import {
  EMPTY_DRAFT,
  LANDING_LIMITS,
  formatDateTime,
  revisionToDraft,
  type FooterLink,
  type LandingContentRecord,
  type LandingContentResponse,
  type LandingRevisionRecord,
  type UpdateLandingContentDto,
} from "../../../lib/landing-types";
import styles from "./landing.module.css";

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      content: LandingContentRecord;
      draftRevision: LandingRevisionRecord | null;
      publishedRevision: LandingRevisionRecord | null;
    };

interface UploadResponseBody {
  fileId?: string;
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalValue(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function publishStatus(content: LandingContentRecord): { tone: BadgeTone; label: string } {
  if (!content.publishedRevisionId) return { tone: "warning", label: "尚未发布过" };
  if (content.draftRevisionId === content.publishedRevisionId) {
    return { tone: "success", label: "草稿已发布，无待发布修改" };
  }
  return { tone: "warning", label: "草稿有未发布的修改" };
}

export default function LandingContentPage(): React.ReactElement {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [draft, setDraft] = useState<UpdateLandingContentDto>(EMPTY_DRAFT);
  const [savedDraft, setSavedDraft] = useState<UpdateLandingContentDto>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [heroUploading, setHeroUploading] = useState(false);
  const [heroUploadError, setHeroUploadError] = useState<string | null>(null);
  const [heroPreviewBroken, setHeroPreviewBroken] = useState(false);

  const dirty = JSON.stringify(draft) !== JSON.stringify(savedDraft);

  async function load(): Promise<void> {
    setState({ kind: "loading" });
    const res = await fetch("/api/landing");
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
      setState({
        kind: "forbidden",
        message: body.error?.message ?? "这个操作需要更高权限，找主席或指导老师处理一下",
      });
      return;
    }
    if (!res.ok) {
      setState({ kind: "error", message: body.error?.message ?? "加载失败" });
      return;
    }
    const data = body as LandingContentResponse;
    const base = data.draftRevision ?? data.publishedRevision;
    const nextDraft = base ? revisionToDraft(base) : EMPTY_DRAFT;
    setDraft(nextDraft);
    setSavedDraft(nextDraft);
    setHeroPreviewBroken(false);
    setState({
      kind: "ready",
      content: data.content,
      draftRevision: data.draftRevision,
      publishedRevision: data.publishedRevision,
    });
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleSaveDraft(): Promise<void> {
    setSaving(true);
    setMessage(null);
    const res = await fetch("/api/landing", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "保存失败" });
      return;
    }
    setMessage({ tone: "success", text: "草稿已保存" });
    await load();
  }

  async function handlePublish(): Promise<void> {
    setPublishing(true);
    setMessage(null);
    const res = await fetch("/api/landing/publish", { method: "POST" });
    const body = await res.json().catch(() => ({}));
    setPublishing(false);
    setShowPublishConfirm(false);
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "发布失败" });
      return;
    }
    setMessage({ tone: "success", text: "已发布，访客现在能看到最新内容" });
    await load();
  }

  async function handleHeroFileChange(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setHeroUploading(true);
    setHeroUploadError(null);
    const formData = new FormData();
    formData.set("file", file);
    const res = await fetch("/api/files", { method: "POST", body: formData });
    const body = (await res.json().catch(() => ({}))) as UploadResponseBody & { error?: { message?: string } };
    setHeroUploading(false);
    if (!res.ok || !body.fileId) {
      setHeroUploadError(body.error?.message ?? "上传失败");
      return;
    }
    setHeroPreviewBroken(false);
    setDraft((prev) => ({ ...prev, hero: { ...prev.hero, heroAssetId: body.fileId as string } }));
  }

  function handleRemoveHeroImage(): void {
    setDraft((prev) => ({ ...prev, hero: { ...prev.hero, heroAssetId: null } }));
    setHeroUploadError(null);
    setHeroPreviewBroken(false);
  }

  function addFooterLink(): void {
    if (draft.footer.links.length >= LANDING_LIMITS.footerLinksMax) return;
    setDraft((prev) => ({ ...prev, footer: { ...prev.footer, links: [...prev.footer.links, { label: "", href: "/" }] } }));
  }

  function updateFooterLink(index: number, patch: Partial<FooterLink>): void {
    setDraft((prev) => ({
      ...prev,
      footer: {
        ...prev.footer,
        links: prev.footer.links.map((link, i) => (i === index ? { ...link, ...patch } : link)),
      },
    }));
  }

  function removeFooterLink(index: number): void {
    setDraft((prev) => ({ ...prev, footer: { ...prev.footer, links: prev.footer.links.filter((_, i) => i !== index) } }));
  }

  if (state.kind === "loading") {
    return (
      <div className={styles.container}>
        <PageHeader />
        <div className={styles.loading}>加载中…</div>
      </div>
    );
  }

  if (state.kind === "forbidden") {
    return (
      <div className={styles.container}>
        <PageHeader />
        <div className={styles.forbidden} role="alert">
          <p className={styles.forbiddenTitle}>{state.message}</p>
        </div>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className={styles.container}>
        <PageHeader />
        <p className={styles.errorBanner}>{state.message}</p>
      </div>
    );
  }

  const status = publishStatus(state.content);

  return (
    <div className={styles.container}>
      <PageHeader />

      <div className={styles.statusRow}>
        <Badge tone={status.tone}>{status.label}</Badge>
        <span className={styles.statusMeta}>
          草稿：第 {state.draftRevision?.revisionNumber ?? "—"} 版
          {state.draftRevision ? ` · ${formatDateTime(state.draftRevision.createdAt)}` : ""}
        </span>
        <span className={styles.statusMeta}>
          已发布：{state.publishedRevision ? `第 ${state.publishedRevision.revisionNumber} 版 · ${formatDateTime(state.publishedRevision.createdAt)}` : "尚未发布"}
        </span>
        {dirty ? <span className={styles.dirtyHint}>有未保存的修改</span> : null}
      </div>

      {message ? (
        <div className={styles.messageBanner} data-tone={message.tone} role="status">
          {message.text}
        </div>
      ) : null}

      {/* Hero 区块 */}
      <section className={styles.card}>
        <h2 className={styles.sectionTitle}>Hero 区块</h2>
        <p className={styles.sectionHint}>首页顶部主视觉——眉标、大标题、副标题、主按钮与背景图。</p>

        <div className={styles.grid2}>
          <label className={styles.field}>
            <span className={styles.label}>眉标 eyebrow（最多 {LANDING_LIMITS.heroEyebrowMax} 字）</span>
            <input
              className={styles.input}
              type="text"
              maxLength={LANDING_LIMITS.heroEyebrowMax}
              value={draft.hero.eyebrow}
              onChange={(e) => setDraft((prev) => ({ ...prev, hero: { ...prev.hero, eyebrow: e.target.value } }))}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>主按钮文案（最多 {LANDING_LIMITS.heroPrimaryCtaLabelMax} 字）</span>
            <input
              className={styles.input}
              type="text"
              maxLength={LANDING_LIMITS.heroPrimaryCtaLabelMax}
              value={draft.hero.primaryCtaLabel}
              onChange={(e) => setDraft((prev) => ({ ...prev, hero: { ...prev.hero, primaryCtaLabel: e.target.value } }))}
            />
          </label>
        </div>

        <label className={styles.field}>
          <span className={styles.label}>大标题（最多 {LANDING_LIMITS.heroTitleMax} 字）</span>
          <input
            className={styles.input}
            type="text"
            maxLength={LANDING_LIMITS.heroTitleMax}
            value={draft.hero.title}
            onChange={(e) => setDraft((prev) => ({ ...prev, hero: { ...prev.hero, title: e.target.value } }))}
          />
        </label>

        <label className={styles.field}>
          <span className={styles.label}>副标题（最多 {LANDING_LIMITS.heroSubtitleMax} 字）</span>
          <textarea
            className={styles.textarea}
            rows={2}
            maxLength={LANDING_LIMITS.heroSubtitleMax}
            value={draft.hero.subtitle}
            onChange={(e) => setDraft((prev) => ({ ...prev, hero: { ...prev.hero, subtitle: e.target.value } }))}
          />
        </label>

        <label className={styles.field}>
          <span className={styles.label}>主按钮链接</span>
          <input
            className={styles.input}
            type="text"
            maxLength={LANDING_LIMITS.hrefMax}
            value={draft.hero.primaryCtaHref}
            onChange={(e) => setDraft((prev) => ({ ...prev, hero: { ...prev.hero, primaryCtaHref: e.target.value } }))}
          />
          <p className={styles.helperText}>内部路径（以 / 开头）或 https 链接，禁止 javascript:/data: 等脚本协议。</p>
        </label>

        <div className={styles.field}>
          <span className={styles.label}>背景图</span>
          {draft.hero.heroAssetId ? (
            <div className={styles.heroPreviewBox}>
              {heroPreviewBroken ? (
                <p className={styles.heroPreviewFallback}>
                  缩略图暂时无法预览（后端已知限制：目前只有上传者本人的账号能看到，见交付报告"图片上传能力核实"节登记的缺口）。图片已正确关联，不影响保存/发布。
                </p>
              ) : (
                // 经 BFF 代理转发受保护字节（`GET /api/files/[id]`），非公开静态资源，
                // 不适用 `next/image` 远程域名优化管线，用原生 `<img>`。
                <img
                  className={styles.heroPreviewImg}
                  src={`/api/files/${draft.hero.heroAssetId}`}
                  alt="Hero 背景图预览"
                  onError={() => setHeroPreviewBroken(true)}
                />
              )}
              <div className={styles.heroPreviewActions}>
                <span className={styles.heroAssetId}>fileId: {draft.hero.heroAssetId}</span>
                <Button variant="secondary" onClick={handleRemoveHeroImage}>
                  移除图片
                </Button>
              </div>
            </div>
          ) : (
            <p className={styles.helperText}>尚未上传背景图（可选字段，留空不影响保存/发布）。</p>
          )}
          <input
            className={styles.fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={heroUploading}
            onChange={(e) => void handleHeroFileChange(e)}
          />
          {heroUploading ? <p className={styles.helperText}>上传中…</p> : null}
          {heroUploadError ? <p className={styles.fieldError}>{heroUploadError}</p> : null}
          <p className={styles.helperText}>支持 jpeg/png/webp，最大 10MB（真实上限以后端返回为准）。</p>
        </div>
      </section>

      {/* 招新区块 */}
      <section className={styles.card}>
        <div className={styles.sectionHeaderRow}>
          <div>
            <h2 className={styles.sectionTitle}>招新区块</h2>
            <p className={styles.sectionHint}>首页招新公告条，可设置起止时间。</p>
          </div>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={draft.recruitment.enabled}
              onChange={(e) => setDraft((prev) => ({ ...prev, recruitment: { ...prev.recruitment, enabled: e.target.checked } }))}
            />
            启用
          </label>
        </div>

        <div className={styles.grid2}>
          <label className={styles.field}>
            <span className={styles.label}>标题（最多 {LANDING_LIMITS.recruitmentTitleMax} 字）</span>
            <input
              className={styles.input}
              type="text"
              maxLength={LANDING_LIMITS.recruitmentTitleMax}
              value={draft.recruitment.title}
              onChange={(e) => setDraft((prev) => ({ ...prev, recruitment: { ...prev.recruitment, title: e.target.value } }))}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>按钮文案（最多 {LANDING_LIMITS.recruitmentCtaLabelMax} 字）</span>
            <input
              className={styles.input}
              type="text"
              maxLength={LANDING_LIMITS.recruitmentCtaLabelMax}
              value={draft.recruitment.ctaLabel}
              onChange={(e) => setDraft((prev) => ({ ...prev, recruitment: { ...prev.recruitment, ctaLabel: e.target.value } }))}
            />
          </label>
        </div>

        <label className={styles.field}>
          <span className={styles.label}>正文（最多 {LANDING_LIMITS.recruitmentBodyMax} 字）</span>
          <textarea
            className={styles.textarea}
            rows={3}
            maxLength={LANDING_LIMITS.recruitmentBodyMax}
            value={draft.recruitment.body}
            onChange={(e) => setDraft((prev) => ({ ...prev, recruitment: { ...prev.recruitment, body: e.target.value } }))}
          />
        </label>

        <label className={styles.field}>
          <span className={styles.label}>按钮链接</span>
          <input
            className={styles.input}
            type="text"
            maxLength={LANDING_LIMITS.hrefMax}
            value={draft.recruitment.ctaHref}
            onChange={(e) => setDraft((prev) => ({ ...prev, recruitment: { ...prev.recruitment, ctaHref: e.target.value } }))}
          />
          <p className={styles.helperText}>内部路径（以 / 开头）或 https 链接。</p>
        </label>

        <div className={styles.grid2}>
          <label className={styles.field}>
            <span className={styles.label}>开始时间（可选）</span>
            <input
              className={styles.input}
              type="datetime-local"
              value={toDatetimeLocalValue(draft.recruitment.startsAt ?? null)}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  recruitment: { ...prev.recruitment, startsAt: fromDatetimeLocalValue(e.target.value) },
                }))
              }
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>结束时间（可选）</span>
            <input
              className={styles.input}
              type="datetime-local"
              value={toDatetimeLocalValue(draft.recruitment.endsAt ?? null)}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  recruitment: { ...prev.recruitment, endsAt: fromDatetimeLocalValue(e.target.value) },
                }))
              }
            />
          </label>
        </div>
        <p className={styles.helperText}>结束时间不能早于开始时间（后端会拒绝，本页不做客户端拦截）。</p>
      </section>

      {/* 公告区块 */}
      <section className={styles.card}>
        <div className={styles.sectionHeaderRow}>
          <div>
            <h2 className={styles.sectionTitle}>公告区块</h2>
            <p className={styles.sectionHint}>首页展示最新公告的入口区块。</p>
          </div>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={draft.announcementSection.enabled}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, announcementSection: { ...prev.announcementSection, enabled: e.target.checked } }))
              }
            />
            启用
          </label>
        </div>
        <div className={styles.grid2}>
          <label className={styles.field}>
            <span className={styles.label}>标题（最多 {LANDING_LIMITS.announcementHeadingMax} 字）</span>
            <input
              className={styles.input}
              type="text"
              maxLength={LANDING_LIMITS.announcementHeadingMax}
              value={draft.announcementSection.heading}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, announcementSection: { ...prev.announcementSection, heading: e.target.value } }))
              }
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>
              展示条数（{LANDING_LIMITS.announcementMaxItemsMin}–{LANDING_LIMITS.announcementMaxItemsMax}）
            </span>
            <input
              className={styles.input}
              type="number"
              min={LANDING_LIMITS.announcementMaxItemsMin}
              max={LANDING_LIMITS.announcementMaxItemsMax}
              value={draft.announcementSection.maxItems}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  announcementSection: { ...prev.announcementSection, maxItems: Number(e.target.value) },
                }))
              }
            />
          </label>
        </div>
      </section>

      {/* 精选作品区块 */}
      <section className={styles.card}>
        <div className={styles.sectionHeaderRow}>
          <div>
            <h2 className={styles.sectionTitle}>精选作品区块</h2>
            <p className={styles.sectionHint}>首页展示精选作品的入口区块。</p>
          </div>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={draft.featuredWorksSection.enabled}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, featuredWorksSection: { ...prev.featuredWorksSection, enabled: e.target.checked } }))
              }
            />
            启用
          </label>
        </div>
        <div className={styles.grid2}>
          <label className={styles.field}>
            <span className={styles.label}>标题（最多 {LANDING_LIMITS.featuredWorksHeadingMax} 字）</span>
            <input
              className={styles.input}
              type="text"
              maxLength={LANDING_LIMITS.featuredWorksHeadingMax}
              value={draft.featuredWorksSection.heading}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, featuredWorksSection: { ...prev.featuredWorksSection, heading: e.target.value } }))
              }
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>
              展示条数（{LANDING_LIMITS.featuredWorksMaxItemsMin}–{LANDING_LIMITS.featuredWorksMaxItemsMax}）
            </span>
            <input
              className={styles.input}
              type="number"
              min={LANDING_LIMITS.featuredWorksMaxItemsMin}
              max={LANDING_LIMITS.featuredWorksMaxItemsMax}
              value={draft.featuredWorksSection.maxItems}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  featuredWorksSection: { ...prev.featuredWorksSection, maxItems: Number(e.target.value) },
                }))
              }
            />
          </label>
        </div>
      </section>

      {/* 页脚 */}
      <section className={styles.card}>
        <h2 className={styles.sectionTitle}>页脚</h2>
        <p className={styles.sectionHint}>联系方式文案与最多 {LANDING_LIMITS.footerLinksMax} 个链接。</p>

        <label className={styles.field}>
          <span className={styles.label}>联系方式文案（最多 {LANDING_LIMITS.footerContactTextMax} 字）</span>
          <input
            className={styles.input}
            type="text"
            maxLength={LANDING_LIMITS.footerContactTextMax}
            value={draft.footer.contactText}
            onChange={(e) => setDraft((prev) => ({ ...prev, footer: { ...prev.footer, contactText: e.target.value } }))}
          />
        </label>

        <div className={styles.footerLinkList}>
          {draft.footer.links.map((link, index) => (
            <div key={index} className={styles.footerLinkRow}>
              <input
                className={styles.input}
                type="text"
                placeholder="链接文案"
                maxLength={LANDING_LIMITS.footerLinkLabelMax}
                value={link.label}
                onChange={(e) => updateFooterLink(index, { label: e.target.value })}
              />
              <input
                className={styles.input}
                type="text"
                placeholder="/内部路径 或 https://..."
                maxLength={LANDING_LIMITS.hrefMax}
                value={link.href}
                onChange={(e) => updateFooterLink(index, { href: e.target.value })}
              />
              <Button variant="secondary" onClick={() => removeFooterLink(index)}>
                删除
              </Button>
            </div>
          ))}
        </div>
        <Button variant="secondary" disabled={draft.footer.links.length >= LANDING_LIMITS.footerLinksMax} onClick={addFooterLink}>
          + 添加链接
        </Button>
      </section>

      <div className={styles.formActions}>
        <Button variant="primary" disabled={saving || !dirty} onClick={() => void handleSaveDraft()}>
          {saving ? "保存中…" : "保存草稿"}
        </Button>
        <Button
          variant="secondary"
          disabled={publishing || dirty || !state.draftRevision}
          title={dirty ? "有未保存的草稿修改，请先保存草稿再发布" : undefined}
          onClick={() => setShowPublishConfirm(true)}
        >
          发布
        </Button>
        {dirty ? <span className={styles.dirtyHint}>发布前请先保存草稿</span> : null}
      </div>

      {showPublishConfirm ? (
        <div className={styles.modalOverlay} onClick={() => setShowPublishConfirm(false)}>
          <div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div className={styles.modalTitle}>确认发布</div>
              <p className={styles.modalSubtitle}>
                发布会把当前草稿（第 {state.draftRevision?.revisionNumber ?? "—"} 版）设为访客能看到的正式版本，立即生效。
              </p>
            </div>
            <div className={styles.modalFooter}>
              <Button variant="secondary" onClick={() => setShowPublishConfirm(false)}>
                取消
              </Button>
              <Button variant="primary" disabled={publishing} onClick={() => void handlePublish()}>
                {publishing ? "发布中…" : "确认发布"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PageHeader(): React.ReactElement {
  return (
    <div className={styles.header}>
      <h1 className={styles.title}>Landing 首页内容</h1>
      <p className={styles.subtitle}>官网首页文案与图片管理 · 主席/指导老师可编辑发布</p>
    </div>
  );
}
