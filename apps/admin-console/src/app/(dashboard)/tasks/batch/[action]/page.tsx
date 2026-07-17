"use client";

// 批量派发页 —— 《任务卡》T14 交付物，《架构》§4.3 深链批量判据落地。
// 波B 批次8（B-TASK-BFF #19/#20）接线：`/api/tasks/batch-token`、
// `/api/tasks/batch-dispatch` 均已切真实端点（G48），页面本身零改动
// （BFF 层响应形状保持一致），仅本文件头部注释与 `handleSubmit()` 内
// 响应体解包（真实响应无 `data` 外层包裹）随之更新。
//
// 硬约束（任务卡"禁止触碰清单"）：本页必须接收并校验 Bot 生成的一次性深链
// `token`（query 参数），无效/失效 token 一律拦截并展示"链接已失效"（边界
// 场景②固定文案，任务卡 line 728/1543）。校验请求打给真实
// `GET /tasks/batch-token`，不在前端本地硬编码"看起来正确"的 token 白名单——
// token 的有效性判定权在后端。
import { Suspense, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { Button, Table, type TableColumn } from "@mediahub/ui-desktop";
import type { MockTask } from "../../../../../lib/mock-task-data";
import { TASK_STATUS_LABEL } from "../../../../../lib/mock-task-types";
import styles from "./batch.module.css";

type PageState = "loading" | "invalid" | "ready" | "submitting" | "done";

// G45（docs/14 §4 台账，2026-07-16 B-AUTH 暴露）：Next16 对 `useSearchParams()`
// 强制要求 Suspense 边界，否则静态预渲染阶段直接 build exit1（baseline mock
// session 下这棵子树此前恰好走动态渲染而未触发，B-AUTH 把 layout 改真实
// session 校验后暴露）。修法：把依赖 `useSearchParams()` 的内容抽成独立
// 组件，`export default` 的 page 组件只负责用 `<Suspense>` 包裹它。
export default function BatchActionPage(): React.ReactElement {
  return (
    <Suspense fallback={<div className={styles.center}>校验链接中…</div>}>
      <BatchActionPageInner />
    </Suspense>
  );
}

function BatchActionPageInner(): React.ReactElement {
  const params = useParams<{ action: string }>();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [state, setState] = useState<PageState>("loading");
  const [tasks, setTasks] = useState<MockTask[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [inviteeId, setInviteeId] = useState("mock-member-staff-001");
  const [result, setResult] = useState<{ dispatched: string[]; failed: { taskId: string; message: string }[] } | null>(
    null,
  );

  useEffect(() => {
    if (!token) {
      setState("invalid");
      return;
    }
    fetch(`/api/tasks/batch-token?token=${encodeURIComponent(token)}`)
      .then((res) => res.json())
      .then((body) => {
        if (!body.valid) {
          setState("invalid");
          return;
        }
        setTasks(body.tasks ?? []);
        setSelected(new Set((body.tasks ?? []).map((t: MockTask) => t.id)));
        setState("ready");
      })
      .catch(() => setState("invalid"));
  }, [token]);

  const columns: TableColumn<MockTask>[] = [
    { key: "taskNo", header: "任务编号", width: "140px", render: (t) => t.taskNo },
    { key: "title", header: "标题", render: (t) => t.title },
    { key: "status", header: "当前状态", width: "140px", render: (t) => TASK_STATUS_LABEL[t.status] },
  ];

  async function handleSubmit(): Promise<void> {
    setState("submitting");
    const res = await fetch("/api/tasks/batch-dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        taskIds: Array.from(selected),
        method: "assign_confirm",
        inviteeMemberId: inviteeId,
      }),
    });
    if (res.status === 409) {
      setState("invalid");
      return;
    }
    const body = await res.json();
    setResult(body);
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
        <h1 className={styles.title}>批量派发已完成</h1>
        <p className={styles.hint}>
          成功 {result.dispatched.length} 条，失败 {result.failed.length} 条
        </p>
        {result.failed.length > 0 ? (
          <ul className={styles.failedList}>
            {result.failed.map((f) => (
              <li key={f.taskId}>
                {f.taskId}：{f.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>批量{params.action === "dispatch" ? "派发" : params.action}</h1>
      <p className={styles.hint}>共 {tasks.length} 条任务，来自 Bot 深链一次性授权</p>

      <Table
        columns={columns}
        rows={tasks}
        rowKey={(t) => t.id}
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
        onToggleAll={(checked) => setSelected(checked ? new Set(tasks.map((t) => t.id)) : new Set())}
      />

      <div className={styles.formRow}>
        <label>
          <span>统一指派给</span>
          <select value={inviteeId} onChange={(e) => setInviteeId(e.target.value)}>
            <option value="mock-member-staff-001">陈干事</option>
            <option value="mock-member-staff-002">刘干事</option>
          </select>
        </label>
        <Button variant="primary" disabled={selected.size === 0 || state === "submitting"} onClick={() => void handleSubmit()}>
          {state === "submitting" ? "提交中…" : `一次性派发 ${selected.size} 条`}
        </Button>
      </div>
    </div>
  );
}
