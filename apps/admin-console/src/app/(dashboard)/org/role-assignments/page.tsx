"use client";

// 角色任命 —— D1-ORG 交付物（docs/12 §7.1"角色任命历史查看"，`POST/GET
// /org/role-assignments` + `PATCH /org/role-assignments/:id/end` 权限
// `DH+`/`DH+|SELF`）。承载"叠加角色"（项目组长/器材管理员/系统管理员）的
// 组织架构总览——部长/主席/系统管理员在此任命角色、查看当前生效名单、结束
// 任命；干事本人无写权限，访问本页会由后端 403（本页不本地判断，同 T38
// 先例，403 拦截态由后端响应驱动）。
//
// 已知契约差异（登记，非臆造）：真实 `RoleAssignmentView` 不 join 成员/项目
// 姓名（`org.service.ts toRoleAssignmentView()` 只回落 FK id），本页额外拉取
// `GET /org/members`（DH+ 视角含 name）与 `GET /projects` 两个已存在的真实
// 端点在客户端做 id→name 映射展示，不是后端聚合端点、不编造字段——两次真实
// 请求的结果各自独立可验证。
//
// 【G45 同类修复】`useSearchParams()` 必须在 `<Suspense>` 边界内使用（Next16
// 构建要求，docs/14 台账 G45 先例，`recruitment/applications/batch/page.tsx`
// 同一处置：拆出 `RoleAssignmentsContent` 承载原逻辑，外层只包 Suspense。
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Badge, Table, type TableColumn } from "@mediahub/ui-desktop";
import {
  ROLE_ASSIGNMENT_TYPE_LABEL,
  formatDate,
  isMemberFullView,
  type MemberListRow,
  type RoleAssignmentType,
  type RoleAssignmentView,
} from "../../../../lib/org-types";
import styles from "../org.module.css";

interface ProjectOption {
  id: string;
  name: string;
}

const ROLE_TYPE_OPTIONS: RoleAssignmentType[] = ["project_leader", "equipment_manager", "system_admin"];

export default function OrgRoleAssignmentsPage(): React.ReactElement {
  return (
    <Suspense fallback={<div className={styles.loading}>加载中…</div>}>
      <RoleAssignmentsContent />
    </Suspense>
  );
}

function RoleAssignmentsContent(): React.ReactElement {
  const searchParams = useSearchParams();
  const initialMemberId = searchParams.get("memberId") ?? "";

  const [memberId, setMemberId] = useState(initialMemberId);
  const [roleType, setRoleType] = useState<RoleAssignmentType | "">("");
  const [activeOnly, setActiveOnly] = useState(true);

  const [assignments, setAssignments] = useState<RoleAssignmentView[]>([]);
  const [members, setMembers] = useState<MemberListRow[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [formMemberId, setFormMemberId] = useState("");
  const [formRoleType, setFormRoleType] = useState<RoleAssignmentType>("project_leader");
  const [formScopeProjectId, setFormScopeProjectId] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function loadAssignments(): Promise<void> {
    setLoading(true);
    const params = new URLSearchParams();
    if (memberId) params.set("memberId", memberId);
    if (roleType) params.set("roleType", roleType);
    if (activeOnly) params.set("activeOnly", "true");
    const res = await fetch(`/api/org/role-assignments?${params.toString()}`);
    if (res.status === 403) {
      const body = await res.json();
      setForbidden(body.error?.message ?? "只有部长/主席/系统管理员可以管理角色任命");
      setLoading(false);
      return;
    }
    setForbidden(null);
    const body = await res.json();
    setAssignments(Array.isArray(body) ? body : []);
    setLoading(false);
  }

  useEffect(() => {
    void loadAssignments();
  }, [memberId, roleType, activeOnly]);

  useEffect(() => {
    fetch("/api/org/members?pageSize=100")
      .then((res) => res.json())
      .then((body) => setMembers(body.data ?? []))
      .catch(() => setMembers([]));
    fetch("/api/projects?status=active&pageSize=100")
      .then((res) => res.json())
      .then((body) => setProjects((body.data ?? []).map((p: { id: string; name: string }) => ({ id: p.id, name: p.name }))))
      .catch(() => setProjects([]));
  }, []);

  const memberNameOf = useMemo(() => {
    const map = new Map(members.map((m) => [m.id, m.name]));
    return (id: string) => map.get(id) ?? `${id.slice(0, 8)}…`;
  }, [members]);

  const projectNameOf = useMemo(() => {
    const map = new Map(projects.map((p) => [p.id, p.name]));
    return (id: string | null) => (id ? (map.get(id) ?? `${id.slice(0, 8)}…`) : "—");
  }, [projects]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setCreateError(null);
    if (!formMemberId) {
      setCreateError("请选择要任命的成员");
      return;
    }
    if (formRoleType === "project_leader" && !formScopeProjectId) {
      setCreateError("项目组长任命需要指定所带的项目");
      return;
    }
    setCreating(true);
    const res = await fetch("/api/org/role-assignments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        memberId: formMemberId,
        roleType: formRoleType,
        scopeProjectId: formRoleType === "project_leader" ? formScopeProjectId : undefined,
      }),
    });
    const body = await res.json();
    setCreating(false);
    if (!res.ok) {
      setCreateError(body.error?.message ?? "任命失败");
      return;
    }
    setMessage({ tone: "success", text: `已任命 ${memberNameOf(formMemberId)} 为${ROLE_ASSIGNMENT_TYPE_LABEL[formRoleType]}` });
    setFormMemberId("");
    setFormScopeProjectId("");
    void loadAssignments();
  }

  async function handleEnd(id: string): Promise<void> {
    setBusyId(id);
    setMessage(null);
    const res = await fetch(`/api/org/role-assignments/${id}/end`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endedAt: new Date().toISOString() }),
    });
    const body = await res.json();
    setBusyId(null);
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "结束任命失败" });
      return;
    }
    setMessage({ tone: "success", text: "已结束该任命" });
    void loadAssignments();
  }

  const columns: TableColumn<RoleAssignmentView>[] = [
    { key: "member", header: "成员", width: "140px", render: (a) => memberNameOf(a.memberId) },
    {
      key: "roleType",
      header: "角色",
      width: "120px",
      render: (a) => <Badge tone="info">{ROLE_ASSIGNMENT_TYPE_LABEL[a.roleType]}</Badge>,
    },
    { key: "scope", header: "所属项目", render: (a) => projectNameOf(a.scopeProjectId) },
    { key: "startedAt", header: "开始时间", width: "110px", render: (a) => formatDate(a.startedAt) },
    {
      key: "status",
      header: "状态",
      width: "90px",
      render: (a) => <Badge tone={a.endedAt ? "neutral" : "success"}>{a.endedAt ? "已结束" : "生效中"}</Badge>,
    },
    {
      key: "actions",
      header: "操作",
      width: "110px",
      render: (a) =>
        a.endedAt ? (
          <span className={styles.staticValue}>—</span>
        ) : (
          <button type="button" className={styles.actionLinkDanger} disabled={busyId === a.id} onClick={() => void handleEnd(a.id)}>
            {busyId === a.id ? "处理中…" : "结束任命"}
          </button>
        ),
    },
  ];

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>角色任命</h1>
          <p className={styles.subtitle}>项目组长 / 器材管理员 / 系统管理员 —— 叠加性角色的组织架构总览</p>
        </div>
        <a className={styles.backLink} href="/org/members">
          ← 成员管理
        </a>
      </div>

      {forbidden ? (
        <div className={styles.messageBanner} data-tone="error" role="status">
          {forbidden}
        </div>
      ) : (
        <>
          <form className={styles.section} onSubmit={handleCreate}>
            <h2 className={styles.sectionTitle}>任命新角色</h2>
            <div className={styles.filters}>
              <label className={styles.filterField}>
                <span>成员</span>
                <select value={formMemberId} onChange={(e) => setFormMemberId(e.target.value)}>
                  <option value="">选择成员</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {isMemberFullView(m) ? `（${m.studentId}）` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.filterField}>
                <span>角色</span>
                <select value={formRoleType} onChange={(e) => setFormRoleType(e.target.value as RoleAssignmentType)}>
                  {ROLE_TYPE_OPTIONS.map((rt) => (
                    <option key={rt} value={rt}>
                      {ROLE_ASSIGNMENT_TYPE_LABEL[rt]}
                    </option>
                  ))}
                </select>
              </label>
              {formRoleType === "project_leader" ? (
                <label className={styles.filterField}>
                  <span>所带项目</span>
                  <select value={formScopeProjectId} onChange={(e) => setFormScopeProjectId(e.target.value)}>
                    <option value="">选择项目</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <button type="submit" className={styles.actionLinkPrimary} disabled={creating}>
                {creating ? "提交中…" : "确认任命"}
              </button>
            </div>
            {createError ? <p className={styles.errorText}>{createError}</p> : null}
          </form>

          {message ? (
            <div className={styles.messageBanner} data-tone={message.tone} role="status">
              {message.text}
            </div>
          ) : null}

          <div className={styles.filters}>
            <label className={styles.filterField}>
              <span>角色类型</span>
              <select value={roleType} onChange={(e) => setRoleType(e.target.value as RoleAssignmentType | "")}>
                <option value="">全部角色</option>
                {ROLE_TYPE_OPTIONS.map((rt) => (
                  <option key={rt} value={rt}>
                    {ROLE_ASSIGNMENT_TYPE_LABEL[rt]}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterField}>
              <span>成员筛选</span>
              <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                <option value="">全部成员</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterField}>
              <span>
                <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> 仅看生效中
              </span>
            </label>
          </div>

          {loading ? (
            <div className={styles.loading}>加载中…</div>
          ) : (
            <Table columns={columns} rows={assignments} rowKey={(a) => a.id} emptyMessage="没有符合条件的角色任命记录" />
          )}
        </>
      )}
    </div>
  );
}
