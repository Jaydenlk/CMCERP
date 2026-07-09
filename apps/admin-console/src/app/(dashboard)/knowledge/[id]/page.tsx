"use client";

// 知识库详情页 —— 《任务卡》T27 交付物，含 draft 详情非本人创建时的 403 拦截。
//
// 硬约束（任务卡 T27 逐字，最高优先级）："知识库 draft 详情非本人创建的 403
// 拦截，必须复用 T24 后端已实现的可见性判定结果，禁止前端另建权限判断"
// （呼应 T04 总原则"可见性判断不得由前端隐藏字段实现"）。
//
// 本页严格遵循与 `contribution/weight-config/page.tsx`（T22）同一实现纪律：
// `LoadState` 状态机的 `forbidden` 分支只由 `res.status === 403` 触发，本文件
// 不读取/比较 `item.createdByMemberId`、不读取 `session.baseRole` 来"提前"
// 判断是否该展示内容——403 之前，前端甚至拿不到 `item` 数据本身（mock BFF
// `getKnowledgeItemById()` 在权限判定失败时直接抛错，不把 `item` 返回给
// 调用方），物理上杜绝"前端偷看到数据后自行决定要不要展示"的口子。
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Badge, Button } from "@mediahub/ui-desktop";
import type { MockKnowledgeItem, MockKnowledgeItemType, MockKnowledgePublishStatus } from "../../../../lib/mock-knowledge-data";
import styles from "../knowledge.module.css";

const TYPE_LABEL: Record<MockKnowledgeItemType, string> = {
  sop: "SOP",
  tutorial: "教程",
  portfolio: "作品",
  daily_digest: "日报",
};

const STATUS_LABEL: Record<MockKnowledgePublishStatus, string> = {
  draft: "草稿",
  pending_review: "待审核",
  published: "已发布",
};

const STATUS_TONE: Record<MockKnowledgePublishStatus, "neutral" | "warning" | "success"> = {
  draft: "neutral",
  pending_review: "warning",
  published: "success",
};

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "not_found"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; item: MockKnowledgeItem };

export default function KnowledgeDetailPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const itemId = params.id;

  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [actionMessage, setActionMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    const res = await fetch(`/api/knowledge/items/${itemId}`);
    const body = await res.json();
    if (res.status === 403) {
      setState({ kind: "forbidden", message: body.error?.message ?? "这条不是你能看的内容" });
      return;
    }
    if (res.status === 404) {
      setState({ kind: "not_found", message: body.error?.message ?? "没找到这条记录，可能已经被删掉了" });
      return;
    }
    if (!res.ok) {
      setState({ kind: "error", message: body.error?.message ?? "加载失败" });
      return;
    }
    setState({ kind: "ready", item: body.data });
  }, [itemId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handlePublish(): Promise<void> {
    setActionMessage(null);
    const res = await fetch(`/api/knowledge/items/${itemId}/publish`, { method: "POST" });
    const body = await res.json();
    if (!res.ok) {
      setActionMessage({ tone: "error", text: body.error?.message ?? "发布失败" });
      return;
    }
    setActionMessage({ tone: "success", text: "已发布" });
    void load();
  }

  if (state.kind === "loading") {
    return <div className={styles.loading}>加载中…</div>;
  }

  if (state.kind === "forbidden") {
    return (
      <div className={styles.container}>
        <button type="button" className={styles.backLink} onClick={() => router.push("/knowledge")}>
          ← 返回知识库
        </button>
        <div className={styles.forbidden} role="alert">
          <p className={styles.forbiddenTitle}>{state.message}</p>
          <p className={styles.subtitle}>这是一份未发布的草稿，只有创建人本人和部长以上能查看</p>
        </div>
      </div>
    );
  }

  if (state.kind === "not_found" || state.kind === "error") {
    return (
      <div className={styles.container}>
        <p>{state.message}</p>
        <Button variant="secondary" onClick={() => router.push("/knowledge")}>
          返回知识库
        </Button>
      </div>
    );
  }

  const { item } = state;

  return (
    <div className={styles.container}>
      <button type="button" className={styles.backLink} onClick={() => router.push("/knowledge")}>
        ← 返回知识库
      </button>

      <div className={styles.headerRow}>
        <div>
          <div className={styles.itemMeta}>{TYPE_LABEL[item.itemType]}</div>
          <h1 className={styles.title}>{item.title}</h1>
          <div className={styles.tagRow}>
            {item.tags?.map((tag) => (
              <Badge key={tag} tone="neutral">
                {tag}
              </Badge>
            ))}
            {item.isImportant ? <Badge tone="danger">重要</Badge> : null}
          </div>
        </div>
        <Badge tone={STATUS_TONE[item.publishStatus]}>{STATUS_LABEL[item.publishStatus]}</Badge>
      </div>

      {actionMessage ? (
        <div className={actionMessage.tone === "error" ? styles.errorBanner : styles.messageBanner} role="alert">
          {actionMessage.text}
        </div>
      ) : null}

      <section className={styles.card}>
        <h2 className={styles.sectionTitle}>摘要</h2>
        <p className={styles.summary}>{item.contentSummary ?? "暂无摘要"}</p>
        <p className={styles.itemMeta}>
          正文以飞书文档为准
          {item.feishuDocId ? `（文档 ID：${item.feishuDocId}）` : "（尚未生成飞书文档）"}
        </p>
      </section>

      {item.publishStatus === "draft" ? (
        <section className={styles.card}>
          <h2 className={styles.sectionTitle}>操作</h2>
          <div className={styles.actionsRow}>
            <Button variant="primary" onClick={() => void handlePublish()}>
              {item.isImportant ? "提交审核" : "发布"}
            </Button>
          </div>
        </section>
      ) : null}

      {item.publishStatus === "pending_review" ? (
        <section className={styles.card}>
          <h2 className={styles.sectionTitle}>操作</h2>
          <p className={styles.itemMeta}>
            这份重要文档已提交审核，前往
            <a href="/knowledge/review-queue" style={{ margin: "0 4px" }}>
              发布审核队列
            </a>
            处理。
          </p>
        </section>
      ) : null}
    </div>
  );
}
