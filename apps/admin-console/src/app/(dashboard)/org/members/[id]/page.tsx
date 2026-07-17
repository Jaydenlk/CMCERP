"use client";

// 成员详情 —— D1-ORG 交付物（docs/12 §7.1"成员档案 CRUD、技能标签编辑、角色
// 任命历史查看"）。真实端点权限：`GET/PATCH /org/members/:id` = `SELF|DH+`，
// `PATCH /org/members/:id/status` = `DH+`，技能增删 = `SELF|DH+`。
//
// 权限口子复用（硬约束，同 T22/T38 先例）：本页不本地判断"我是不是 DH+"来
// 决定要不要发请求——但**是否渲染**编辑控件需要知道"我能编辑哪些字段"这一
// UI 呈现问题（不是安全边界，安全边界仍在后端白名单过滤，见
// `org.service.ts updateMember()` 头部注释）。做法：调用已存在的真实
// `GET /auth/me` 取当前登录者 `roles`，仅用于决定渲染哪一组输入框；实际
// 提交后端仍会按角色白名单静默丢弃越权字段，前后端判断不同步时以后端为准，
// 不构成新的越权口子。
import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Badge, Button } from "@mediahub/ui-desktop";
import {
  AUTH_PROVIDER_LABEL,
  BASE_ROLE_LABEL,
  DEPARTMENT_LABEL,
  MEMBER_STATUS_LABEL,
  MEMBER_STATUS_LEGAL_NEXT,
  MEMBER_STATUS_TONE,
  ROLE_ASSIGNMENT_TYPE_LABEL,
  SKILL_CATEGORY_LABEL,
  SKILL_PROFICIENCY_LABEL,
  SKILL_TAGS,
  formatDate,
  type MemberBaseRole,
  type MemberDepartment,
  type MemberFullView,
  type MemberSkill,
  type MemberStatus,
  type RoleAssignmentView,
  type SkillCategory,
  type SkillProficiency,
} from "../../../../../lib/org-types";
import styles from "../../org.module.css";

type PageState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "not_found"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; member: MemberFullView };

interface ViewerContext {
  memberId: string;
  isDHPlus: boolean;
}

const DEPARTMENT_OPTIONS: { value: MemberDepartment; label: string }[] = [
  { value: "photo", label: "摄影" },
  { value: "video", label: "摄像" },
];
const BASE_ROLE_OPTIONS: { value: MemberBaseRole; label: string }[] = [
  { value: "instructor", label: "指导老师" },
  { value: "chair", label: "主席" },
  { value: "department_head", label: "部长" },
  { value: "staff", label: "干事" },
];

export default function OrgMemberDetailPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const memberId = params.id;

  const [state, setState] = useState<PageState>({ kind: "loading" });
  const [viewer, setViewer] = useState<ViewerContext | null>(null);
  const [skills, setSkills] = useState<MemberSkill[]>([]);
  const [assignments, setAssignments] = useState<RoleAssignmentView[]>([]);

  const [draft, setDraft] = useState<Partial<MemberFullView> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const [statusDraft, setStatusDraft] = useState<MemberStatus | "">("");
  const [departedAt, setDepartedAt] = useState(() => formatDate(new Date().toISOString()));
  const [statusSaving, setStatusSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [statusBlockers, setStatusBlockers] = useState<{ outstandingTaskIds: string[]; outstandingEquipmentIds: string[] } | null>(null);

  const [skillCategory, setSkillCategory] = useState<SkillCategory>("photography");
  const [skillTag, setSkillTag] = useState<string>(SKILL_TAGS[0]!);
  const [skillProficiency, setSkillProficiency] = useState<SkillProficiency>("novice");
  const [skillSaving, setSkillSaving] = useState(false);
  const [skillMessage, setSkillMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [removingSkillId, setRemovingSkillId] = useState<string | null>(null);

  async function loadMember(): Promise<void> {
    setState({ kind: "loading" });
    const res = await fetch(`/api/org/members/${memberId}`);
    const body = await res.json();
    if (res.status === 403) {
      setState({ kind: "forbidden", message: body.error?.message ?? "这条不是你能看的内容" });
      return;
    }
    if (res.status === 404) {
      setState({ kind: "not_found", message: body.error?.message ?? "没找到这条记录" });
      return;
    }
    if (!res.ok) {
      setState({ kind: "error", message: body.error?.message ?? "加载失败" });
      return;
    }
    const member: MemberFullView = body.member;
    setState({ kind: "ready", member });
    setDraft({
      name: member.name,
      studentId: member.studentId,
      grade: member.grade,
      major: member.major ?? "",
      phone: member.phone,
      email: member.email ?? "",
      department: member.department,
      baseRole: member.baseRole,
    });
    setStatusDraft("");
    setStatusBlockers(null);
  }

  // 【已知后端缺口，见交付报告缺口登记】真实后端没有"按成员查完整技能记录
  // 列表"的端点——`GET /org/members/:id` 响应体的 `skillTags` 只是字符串数组
  // （标签值本身），不含 `id`/`proficiency`/`equipmentProficiencyTags`，无法
  // 据此单独删除某一条。本页 `skills` 状态只承载"本次会话内新增过的技能"
  // （`POST` 响应追加进来，因此带完整 `id` 可删除）；历史已登记的标签只在
  // `member.skillTags` 只读展示，不假装能删除（诚实反映契约缺口，不臆造聚合
  // 端点）。

  async function loadAssignments(): Promise<void> {
    const res = await fetch(`/api/org/role-assignments?memberId=${memberId}`);
    if (!res.ok) {
      setAssignments([]);
      return;
    }
    const body = await res.json();
    setAssignments(Array.isArray(body) ? body : []);
  }

  async function loadViewer(): Promise<void> {
    const res = await fetch("/api/auth/me");
    if (!res.ok) return;
    const body = await res.json();
    const roles: string[] = body.roles ?? [];
    setViewer({
      memberId: body.member?.id ?? "",
      isDHPlus: roles.includes("DH") || roles.includes("IC"),
    });
  }

  useEffect(() => {
    void loadMember();
    void loadAssignments();
    void loadViewer();
  }, [memberId]);

  const isSelf = viewer?.memberId === memberId;
  const canEditAll = viewer?.isDHPlus ?? false;
  const canEditBasic = canEditAll || isSelf;

  async function handleSaveProfile(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setSaveMessage(null);
    const payload: Record<string, unknown> = { major: draft.major, phone: draft.phone, email: draft.email };
    if (canEditAll) {
      payload.name = draft.name;
      payload.studentId = draft.studentId;
      payload.grade = draft.grade;
      payload.department = draft.department;
      payload.baseRole = draft.baseRole;
    }
    const res = await fetch(`/api/org/members/${memberId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    setSaving(false);
    if (!res.ok) {
      setSaveMessage({ tone: "error", text: body.error?.message ?? "保存失败" });
      return;
    }
    setSaveMessage({ tone: "success", text: "资料已更新" });
    void loadMember();
  }

  async function handleChangeStatus(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!statusDraft) return;
    setStatusSaving(true);
    setStatusMessage(null);
    setStatusBlockers(null);
    const payload: Record<string, unknown> = { status: statusDraft };
    if (statusDraft === "departed") payload.departedAt = new Date(`${departedAt}T00:00:00.000Z`).toISOString();
    const res = await fetch(`/api/org/members/${memberId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    setStatusSaving(false);
    if (!res.ok) {
      setStatusMessage({ tone: "error", text: body.error?.message ?? "状态变更失败" });
      if (body.outstandingTaskIds || body.outstandingEquipmentIds) {
        setStatusBlockers({
          outstandingTaskIds: body.outstandingTaskIds ?? [],
          outstandingEquipmentIds: body.outstandingEquipmentIds ?? [],
        });
      }
      return;
    }
    setStatusMessage({ tone: "success", text: `状态已变更为「${MEMBER_STATUS_LABEL[statusDraft]}」` });
    void loadMember();
  }

  async function handleAddSkill(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSkillSaving(true);
    setSkillMessage(null);
    const res = await fetch(`/api/org/members/${memberId}/skills`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skillCategory, skillTag, proficiency: skillProficiency }),
    });
    const body = await res.json();
    setSkillSaving(false);
    if (!res.ok) {
      setSkillMessage({ tone: "error", text: body.error?.message ?? "新增失败" });
      return;
    }
    setSkills((prev) => [...prev, body.skill as MemberSkill]);
    setSkillMessage({ tone: "success", text: "技能已登记" });
    void loadMember();
  }

  async function handleRemoveSkill(skillId: string): Promise<void> {
    setRemovingSkillId(skillId);
    setSkillMessage(null);
    const res = await fetch(`/api/org/members/${memberId}/skills/${skillId}`, { method: "DELETE" });
    const body = await res.json();
    setRemovingSkillId(null);
    if (!res.ok) {
      setSkillMessage({ tone: "error", text: body.error?.message ?? "移除失败" });
      return;
    }
    setSkills((prev) => prev.filter((s) => s.id !== skillId));
    void loadMember();
  }

  const legalNextStatuses = useMemo(() => {
    if (state.kind !== "ready") return [];
    return MEMBER_STATUS_LEGAL_NEXT[state.member.status];
  }, [state]);

  if (state.kind === "loading") {
    return (
      <div className={styles.container}>
        <div className={styles.loading}>加载中…</div>
      </div>
    );
  }

  if (state.kind === "forbidden" || state.kind === "not_found" || state.kind === "error") {
    return (
      <div className={styles.container}>
        <a className={styles.backLink} href="/org/members">
          ← 成员管理
        </a>
        <div className={styles.forbidden} role="alert">
          <p className={styles.forbiddenTitle}>{state.message}</p>
        </div>
      </div>
    );
  }

  const member = state.member;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <a className={styles.backLink} href="/org/members">
            ← 成员管理
          </a>
          <h1 className={styles.title} style={{ marginTop: 8 }}>
            {member.name}
            {isSelf ? <span className={styles.subtitle}> （我）</span> : null}
          </h1>
          <p className={styles.subtitle}>
            {DEPARTMENT_LABEL[member.department]} · {BASE_ROLE_LABEL[member.baseRole]} · {AUTH_PROVIDER_LABEL[member.authProvider]}
          </p>
        </div>
        <Badge tone={MEMBER_STATUS_TONE[member.status]}>{MEMBER_STATUS_LABEL[member.status]}</Badge>
      </div>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>基础资料</h2>
        {canEditBasic && draft ? (
          <form className={styles.fieldGrid} onSubmit={handleSaveProfile}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>姓名</span>
              {canEditAll ? (
                <input value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              ) : (
                <span className={styles.fieldValue}>{member.name}</span>
              )}
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>学号</span>
              {canEditAll ? (
                <input value={draft.studentId ?? ""} onChange={(e) => setDraft({ ...draft, studentId: e.target.value })} />
              ) : (
                <span className={styles.fieldValue}>{member.studentId}</span>
              )}
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>年级</span>
              {canEditAll ? (
                <input value={draft.grade ?? ""} onChange={(e) => setDraft({ ...draft, grade: e.target.value })} />
              ) : (
                <span className={styles.fieldValue}>{member.grade}</span>
              )}
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>专业</span>
              <input value={draft.major ?? ""} onChange={(e) => setDraft({ ...draft, major: e.target.value })} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>手机号</span>
              <input value={draft.phone ?? ""} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>邮箱</span>
              <input
                type="email"
                value={draft.email ?? ""}
                onChange={(e) => setDraft({ ...draft, email: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>部门</span>
              {canEditAll ? (
                <select
                  value={draft.department}
                  onChange={(e) => setDraft({ ...draft, department: e.target.value as MemberDepartment })}
                >
                  {DEPARTMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className={styles.fieldValue}>{DEPARTMENT_LABEL[member.department]}</span>
              )}
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>固定角色</span>
              {canEditAll ? (
                <select
                  value={draft.baseRole}
                  onChange={(e) => setDraft({ ...draft, baseRole: e.target.value as MemberBaseRole })}
                >
                  {BASE_ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className={styles.fieldValue}>{BASE_ROLE_LABEL[member.baseRole]}</span>
              )}
            </label>

            {saveMessage ? (
              <div className={styles.messageBanner} data-tone={saveMessage.tone} role="status" style={{ gridColumn: "1 / -1" }}>
                {saveMessage.text}
              </div>
            ) : null}

            <div style={{ gridColumn: "1 / -1" }}>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? "保存中…" : "保存资料"}
              </Button>
            </div>
          </form>
        ) : (
          <div className={styles.fieldGrid}>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>专业</span>
              <span className={styles.fieldValue}>{member.major ?? "—"}</span>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>手机号</span>
              <span className={styles.fieldValue}>{member.phone}</span>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>邮箱</span>
              <span className={styles.fieldValue}>{member.email ?? "—"}</span>
            </div>
          </div>
        )}
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>技能标签</h2>
        <div className={styles.skillList}>
          {member.skillTags.length === 0 ? (
            <span className={styles.staticValue}>还没有登记任何技能标签</span>
          ) : (
            member.skillTags.map((tag) => {
              const managedEntry = skills.find((s) => s.skillTag === tag);
              return (
                <span key={tag} className={styles.skillChip}>
                  {tag}
                  {managedEntry ? (
                    <button
                      type="button"
                      className={styles.skillChipRemove}
                      disabled={removingSkillId === managedEntry.id}
                      onClick={() => void handleRemoveSkill(managedEntry.id)}
                      title="移除这个技能标签"
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              );
            })
          )}
        </div>
        <p className={styles.hint}>
          本次会话新增的技能可直接点 × 移除；此前已登记的技能标签如需移除，请刷新后从下方新增记录重新操作
          （真实后端暂无"按成员查完整技能记录"聚合端点，见交付报告缺口登记）。
        </p>

        {canEditBasic ? (
          <form className={styles.filters} onSubmit={handleAddSkill}>
            <label className={styles.filterField}>
              <span>类别</span>
              <select value={skillCategory} onChange={(e) => setSkillCategory(e.target.value as SkillCategory)}>
                {(Object.keys(SKILL_CATEGORY_LABEL) as SkillCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {SKILL_CATEGORY_LABEL[cat]}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterField}>
              <span>标签</span>
              <select value={skillTag} onChange={(e) => setSkillTag(e.target.value)}>
                {SKILL_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterField}>
              <span>熟练度</span>
              <select value={skillProficiency} onChange={(e) => setSkillProficiency(e.target.value as SkillProficiency)}>
                {(Object.keys(SKILL_PROFICIENCY_LABEL) as SkillProficiency[]).map((p) => (
                  <option key={p} value={p}>
                    {SKILL_PROFICIENCY_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" variant="secondary" disabled={skillSaving}>
              {skillSaving ? "提交中…" : "新增技能"}
            </Button>
          </form>
        ) : null}
        {skillMessage ? (
          <div className={styles.messageBanner} data-tone={skillMessage.tone} role="status">
            {skillMessage.text}
          </div>
        ) : null}
      </section>

      {canEditAll ? (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>变更状态</h2>
          <form className={styles.filters} onSubmit={handleChangeStatus}>
            <label className={styles.filterField}>
              <span>迁移至</span>
              <select value={statusDraft} onChange={(e) => setStatusDraft(e.target.value as MemberStatus | "")}>
                <option value="">选择新状态</option>
                {legalNextStatuses.map((s) => (
                  <option key={s} value={s}>
                    {MEMBER_STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            {statusDraft === "departed" ? (
              <label className={styles.filterField}>
                <span>离队日期</span>
                <input type="date" value={departedAt} onChange={(e) => setDepartedAt(e.target.value)} />
              </label>
            ) : null}
            <Button type="submit" variant={statusDraft === "departed" ? "danger" : "primary"} disabled={statusSaving || !statusDraft}>
              {statusSaving ? "提交中…" : "确认变更"}
            </Button>
          </form>
          {legalNextStatuses.length === 0 ? <p className={styles.hint}>已离队是终态，不能再迁移到其他状态</p> : null}
          {statusMessage ? (
            <div className={styles.messageBanner} data-tone={statusMessage.tone} role="status">
              {statusMessage.text}
            </div>
          ) : null}
          {statusBlockers ? (
            <div className={styles.warningBanner} role="alert">
              <p style={{ margin: "0 0 6px", fontWeight: 700 }}>还有未结清事项，需先处理完才能离队：</p>
              {statusBlockers.outstandingTaskIds.length > 0 ? (
                <p style={{ margin: "4px 0" }}>未结清任务 {statusBlockers.outstandingTaskIds.length} 项：{statusBlockers.outstandingTaskIds.map((id) => id.slice(0, 8)).join("、")}</p>
              ) : null}
              {statusBlockers.outstandingEquipmentIds.length > 0 ? (
                <p style={{ margin: "4px 0" }}>
                  未归还设备 {statusBlockers.outstandingEquipmentIds.length} 项：{statusBlockers.outstandingEquipmentIds.map((id) => id.slice(0, 8)).join("、")}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className={styles.section}>
        <div className={styles.header}>
          <h2 className={styles.sectionTitle}>角色任命历史</h2>
          {viewer?.isDHPlus ? (
            <button type="button" className={styles.actionLink} onClick={() => router.push(`/org/role-assignments?memberId=${memberId}`)}>
              管理角色任命 →
            </button>
          ) : null}
        </div>
        {assignments.length === 0 ? (
          <p className={styles.staticValue}>暂无角色任命记录</p>
        ) : (
          <ul className={styles.skillList} style={{ flexDirection: "column", alignItems: "flex-start" }}>
            {assignments.map((a) => (
              <li key={a.id} className={styles.staticValue}>
                <Badge tone={a.endedAt ? "neutral" : "success"}>{a.endedAt ? "已结束" : "生效中"}</Badge>{" "}
                {ROLE_ASSIGNMENT_TYPE_LABEL[a.roleType]} · {formatDate(a.startedAt)} 起
                {a.endedAt ? ` 至 ${formatDate(a.endedAt)}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
