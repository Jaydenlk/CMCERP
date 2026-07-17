"use client";

// 成员管理 —— D1-ORG 交付物（docs/12 §7.1，`GET /org/members` 权限 `ST|DH+`，
// 即任意已登录成员均可访问，真实后端按调用者角色返回打码精简视角或完整
// 视角，见 `org.service.ts#listMembers()`）。
//
// 设计判断（frontend-logic-design L0 概览 + docs/15 §3 视觉纪律）：
// - L0 概览层：筛选（部门/状态/技能标签）+ 分页表格，点击行进入
//   `/org/members/[id]` 详情（编辑资料/技能/状态/角色任命历史在详情页承载，
//   不在列表页塞入表单，同 T21 设备台账"点击行跳转"模式）。
// - 形状判别：真实响应按调用者角色返回 `MemberFullView`（含 studentId/状态/
//   角色）或 `MemberRosterListItem`（仅姓名/部门/技能/打码手机号）两种形状
//   之一，本页用 `isMemberFullView()` 判别并据此渲染列，不额外请求角色信息
//   来猜测——后端已经替前端做了这个判断（docs/15 §8 决策树：真后端已定形状，
//   前端按需渲染，不重复造轮子）。
// - "角色任命"入口：链接到 `/org/role-assignments`（同 T41 报名/邀请码两页
//   互链模式），非 DH+ 用户点入后由该页自身渲染 403（不在本页提前隐藏，
//   同 T22/T38 先例：入口不可用要说明原因而非静默消失）。
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Pagination, Table, type TableColumn } from "@mediahub/ui-desktop";
import {
  DEPARTMENT_LABEL,
  MEMBER_STATUS_LABEL,
  MEMBER_STATUS_TONE,
  SKILL_TAGS,
  isMemberFullView,
  type MemberDepartment,
  type MemberListRow,
  type MemberStatus,
} from "../../../../lib/org-types";
import styles from "../org.module.css";

const DEPARTMENT_OPTIONS: { value: MemberDepartment | ""; label: string }[] = [
  { value: "", label: "全部部门" },
  { value: "photo", label: "摄影" },
  { value: "video", label: "摄像" },
];

const STATUS_OPTIONS: { value: MemberStatus | ""; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "active", label: "在岗" },
  { value: "on_leave", label: "请假" },
  { value: "dormant", label: "休眠" },
  { value: "departed", label: "已离队" },
];

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: MemberListRow[]; total: number };

export default function OrgMembersPage(): React.ReactElement {
  const router = useRouter();
  const [department, setDepartment] = useState<MemberDepartment | "">("");
  const [status, setStatus] = useState<MemberStatus | "">("");
  const [skillTag, setSkillTag] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    const params = new URLSearchParams();
    if (department) params.set("department", department);
    if (status) params.set("status", status);
    if (skillTag) params.set("skillTag", skillTag);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));

    fetch(`/api/org/members?${params.toString()}`)
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (res.status === 403) {
          setState({ kind: "forbidden", message: body.error?.message ?? "需要登录才能查看成员名录" });
          return;
        }
        if (!res.ok) {
          setState({ kind: "error", message: body.error?.message ?? "加载失败" });
          return;
        }
        setState({ kind: "ready", data: body.data ?? [], total: body.meta?.total ?? 0 });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: "error", message: "系统开小差了，请稍后再试" });
      });
    return () => {
      cancelled = true;
    };
  }, [department, status, skillTag, page, pageSize]);

  const rows = state.kind === "ready" ? state.data : [];
  const showFullColumns = useMemo(() => rows.length > 0 && isMemberFullView(rows[0]!), [rows]);

  const columns: TableColumn<MemberListRow>[] = useMemo(() => {
    const base: TableColumn<MemberListRow>[] = [
      { key: "name", header: "姓名", width: "110px", render: (m) => m.name },
      { key: "department", header: "部门", width: "80px", render: (m) => DEPARTMENT_LABEL[m.department] },
      {
        key: "skillTags",
        header: "技能标签",
        render: (m) =>
          m.skillTags.length === 0 ? (
            <span className={styles.staticValue}>未登记</span>
          ) : (
            <div className={styles.skillList}>
              {m.skillTags.map((tag) => (
                <span key={tag} className={styles.skillChip}>
                  {tag}
                </span>
              ))}
            </div>
          ),
      },
      { key: "phone", header: "手机号", width: "130px", render: (m) => m.phone },
    ];

    if (showFullColumns) {
      base.push(
        {
          key: "studentId",
          header: "学号",
          width: "110px",
          render: (m) => (isMemberFullView(m) ? m.studentId : "—"),
        },
        {
          key: "status",
          header: "状态",
          width: "90px",
          render: (m) =>
            isMemberFullView(m) ? <Badge tone={MEMBER_STATUS_TONE[m.status]}>{MEMBER_STATUS_LABEL[m.status]}</Badge> : "—",
        },
      );
    }
    return base;
  }, [showFullColumns]);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>成员管理</h1>
          <p className={styles.subtitle}>全体成员名录 · 干事视角仅见基础信息与打码手机号，部长/管理层可见完整档案</p>
        </div>
        <a className={styles.backLink} href="/org/role-assignments">
          角色任命 →
        </a>
      </div>

      {state.kind === "forbidden" ? (
        <div className={styles.messageBanner} data-tone="error" role="status">
          {state.message}
        </div>
      ) : (
        <>
          <div className={styles.filters}>
            <label className={styles.filterField}>
              <span>部门</span>
              <select
                value={department}
                onChange={(e) => {
                  setDepartment(e.target.value as MemberDepartment | "");
                  setPage(1);
                }}
              >
                {DEPARTMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterField}>
              <span>状态</span>
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value as MemberStatus | "");
                  setPage(1);
                }}
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterField}>
              <span>技能标签</span>
              <select
                value={skillTag}
                onChange={(e) => {
                  setSkillTag(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">全部标签</option>
                {SKILL_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {state.kind === "error" ? <p className={styles.errorText}>{state.message}</p> : null}

          {state.kind === "loading" ? (
            <div className={styles.loading}>加载中…</div>
          ) : (
            <>
              <Table
                columns={columns}
                rows={rows}
                rowKey={(m) => m.id}
                onRowClick={(m) => router.push(`/org/members/${m.id}`)}
                emptyMessage="没有符合条件的成员"
              />
              {state.kind === "ready" ? (
                <Pagination page={page} pageSize={pageSize} total={state.total} onPageChange={setPage} />
              ) : null}
            </>
          )}
        </>
      )}
    </div>
  );
}
