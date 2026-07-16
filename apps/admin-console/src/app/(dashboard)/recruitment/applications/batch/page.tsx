"use client";

// 批量审批页 —— 《任务卡》T41 交付物，PRD §4.13"审批分流"判据落地
// （≥5人一批走网页批量审批，入口由 Bot 在飞书对话里下发一次性深链）。
//
// 硬约束（任务卡"禁止触碰清单"第2条）：本页必须接收并校验一次性深链
// `token`（query 参数），无效/失效 token 一律拦截并展示"链接已失效"——
// 文案逐字复用 T14 `apps/admin-console/src/app/(dashboard)/tasks/batch/[action]/
// page.tsx` 的固定口径，不另造新文案。校验请求打给真实接线端点
// `/api/recruitment/applications/batch-token`——token 簿记本身是 BFF 本地
// 状态（真实后端无批量 token 基建，见 `real-recruitment-batch-token.store.ts`
// 头部注释，同 G48 处置口径），但 token 校验通过后返回的报名记录已改为
// 真实 `GET /recruitment/applications` 数据，不是编出来的固定值。
//
// 入口说明（frontend-logic-design "孤岛页面"判定，非缺陷）：本页无法从
// `/recruitment/applications` 常规导航跳转进入——批量审批链接由 Bot 主动
// 下发（对应"审批分流"场景②"一批（≥5人）：Bot 给跳转链接，到网页端批量
// 审批"），报名列表页仅以提示文案说明该入口存在，不提供可点击跳转（同 T14
// 批量派发页设计原则：批量操作的入口收敛在 Bot 侧，网页只承接执行）。
//
// 【G45 修复】`useSearchParams()` 必须在 `<Suspense>` 边界内使用（Next16
// 构建要求，见 docs/14 台账 G45）：真实 layout 改读真实 session 后触发该子树
// 预渲染，未包 Suspense 会导致 `next build` exit1。拆出 `BatchReviewContent`
// 承载原有全部逻辑，外层 `RecruitmentBatchReviewPage` 只负责包裹 Suspense +
// 加载态 fallback。
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button, Table, type TableColumn } from "@mediahub/ui-desktop";
import type { RecruitmentApplicationView } from "../../../../../lib/bff-contracts/batch-review";
import styles from "./batch.module.css";

type PageState = "loading" | "invalid" | "ready" | "submitting" | "done";

export default function RecruitmentBatchReviewPage(): React.ReactElement {
  return (
    <Suspense fallback={<div className={styles.center}>校验链接中…</div>}>
      <BatchReviewContent />
    </Suspense>
  );
}

function BatchReviewContent(): React.ReactElement {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [state, setState] = useState<PageState>("loading");
  const [applications, setApplications] = useState<RecruitmentApplicationView[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<{ approved: string[]; failed: { id: string; message: string }[] } | null>(
    null,
  );

  useEffect(() => {
    if (!token) {
      setState("invalid");
      return;
    }
    fetch(`/api/recruitment/applications/batch-token?token=${encodeURIComponent(token)}`)
      .then((res) => res.json())
      .then((body) => {
        if (!body.valid) {
          setState("invalid");
          return;
        }
        setApplications(body.applications ?? []);
        setSelected(new Set((body.applications ?? []).map((a: RecruitmentApplicationView) => a.id)));
        setState("ready");
      })
      .catch(() => setState("invalid"));
  }, [token]);

  const columns: TableColumn<RecruitmentApplicationView>[] = [
    { key: "name", header: "姓名", width: "100px", render: (a) => String(a.name ?? "—") },
    { key: "phone", header: "手机号", width: "130px", render: (a) => String(a.phone ?? "—") },
    { key: "email", header: "邮箱", render: (a) => String(a.email ?? "—") },
  ];

  async function handleSubmit(decision: "approved" | "rejected"): Promise<void> {
    setState("submitting");
    const res = await fetch("/api/recruitment/applications/batch-review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, applicationIds: Array.from(selected), decision }),
    });
    if (res.status === 409) {
      setState("invalid");
      return;
    }
    const body = await res.json();
    setResult(body.data);
    setState("done");
  }

  if (state === "loading") {
    return <div className={styles.center}>校验链接中…</div>;
  }

  if (state === "invalid") {
    return (
      <div className={styles.center}>
        <h1 className={styles.invalidTitle}>链接已失效</h1>
        <p className={styles.hint}>这条批量操作链接不能用了，回到飞书 Bot 对话重新发起一次</p>
      </div>
    );
  }

  if (state === "done" && result) {
    return (
      <div className={styles.container}>
        <h1 className={styles.title}>批量审批已完成</h1>
        <p className={styles.hint}>
          成功 {result.approved.length} 条，失败 {result.failed.length} 条
        </p>
        {result.failed.length > 0 ? (
          <ul className={styles.failedList}>
            {result.failed.map((f) => (
              <li key={f.id}>
                {f.id}：{f.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>批量审批新人报名</h1>
      <p className={styles.hint}>共 {applications.length} 条报名，来自 Bot 深链一次性授权</p>

      <Table
        columns={columns}
        rows={applications}
        rowKey={(a) => a.id}
        selectable
        selectedKeys={selected}
        onToggleRow={(key) => {
          setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
        }}
        onToggleAll={(checked) => setSelected(checked ? new Set(applications.map((a) => a.id)) : new Set())}
      />

      <div className={styles.formRow}>
        <Button
          variant="danger"
          disabled={selected.size === 0 || state === "submitting"}
          onClick={() => void handleSubmit("rejected")}
        >
          驳回 {selected.size} 条
        </Button>
        <Button
          variant="primary"
          disabled={selected.size === 0 || state === "submitting"}
          onClick={() => void handleSubmit("approved")}
        >
          {state === "submitting" ? "提交中…" : `通过 ${selected.size} 条`}
        </Button>
      </div>
    </div>
  );
}
