// `GET /equipment/approvals` —— 借还审批队列聚合视图（同 `mock-task-service.ts`
// `listPendingApprovals()` 思路，真实后端只读端点按单一 subjectId 查询，看板场景
// 由前端对 `GET /equipment/borrow-records?status=pending_approval` 结果聚合）。
//
// 【接线】fanout/equipment：docs/11 §2.1 明确标注"聚合视图，真实需前端自行拼
// `GET borrow-records?status=pending_approval`，非契约端点"。
//
// R9 边界核对（实测发现，返修记录）：真实 `listBorrowRecords()` 对非 DH/器材
// 管理员调用者会把 `status=pending_approval` 查询自动收窄到"仅自己的记录"
// （非报错，是静默过滤），单独调这一个端点不会 403——用干事身份实测
// `?status=pending_approval` 返回 200 + 该干事自己的待审批记录，不是空
// 数组也不是拒绝。但本页面（`borrow-records/page.tsx`，队列看板）产品语义上
// 只对 DH/器材管理员开放入口，原 mock 版本在此显式 403。若不在本层加一道
// 入口判断，干事直接命中这个 route 会看到"自己那一条"待审批记录被当成
// "审批队列"展示，语义错误（虽不构成越权查看他人数据，但页面身份判断会
// 失真）。修复：先调真实 `GET /auth/me`（`auth.service.ts` `me()`，真实
// `computeRoleCodes()` 算出的角色码，非本层自行推断/伪造）确认调用者角色码
// 含 `DH`/`IC`/`+EM`（与 `equipment.service.ts` `isDHOrEquipmentManager()`
// 判据字面一致）才继续聚合，否则 403——用真实端点的真实计算结果做入口判断，
// 不是重新发明一套权限逻辑，下游三个聚合调用本身的 R9 仍由各自真实服务层
// 独立把关（双重保险，非单点依赖本层判断）。
//
// 聚合三次真实调用（不发明后端没有的持久化聚合端点，不编造数据）：
// 1. `GET /equipment/borrow-records?status=pending_approval`。
// 2. `GET /equipment?pageSize=100`（真实端点分页，MAX_PAGE_SIZE=100，见
//    `equipment.service.ts`；诚实限制：设备总数超过 100 时本聚合会漏掉超出
//    部分对应的 equipment 详情，已知缺口，非本次接线范围能解决，见 runbook）。
// 3. `GET /equipment/categories`（无分页，全量）。
// 三者在本层用 `equipmentId`/`categoryId` 内存 join，拼成页面既有消费形状
// `{ record, equipment, category }[]`，与 mock 阶段 `listPendingBorrowApprovals()`
// 返回形状一致，页面组件零改动。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

const MANAGER_ROLE_CODES = new Set(["DH", "IC", "+EM"]);

async function callerIsDHOrEquipmentManager(): Promise<boolean> {
  const meRes = await fetchRealApi("/auth/me");
  if (!meRes.ok) return false;
  const meBody = (await forwardRealApiResponseBody(meRes)) as { roles?: string[] };
  return (meBody.roles ?? []).some((code) => MANAGER_ROLE_CODES.has(code));
}

interface RealBorrowRecord {
  id: string;
  equipmentId: string;
  status: string;
  requestedStartAt: string;
  requestedEndAt: string;
  conditionPhotoAttachment: string[] | null;
  signatureAttachment: string[] | null;
  [key: string]: unknown;
}

interface RealEquipment {
  id: string;
  categoryId: string;
  [key: string]: unknown;
}

interface RealEquipmentCategory {
  id: string;
  [key: string]: unknown;
}

export async function GET(): Promise<NextResponse> {
  try {
    if (!(await callerIsDHOrEquipmentManager())) {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "只有部长或器材管理员可以查看借还审批队列" } },
        { status: 403 },
      );
    }

    const [recordsRes, equipmentRes, categoriesRes] = await Promise.all([
      fetchRealApi("/equipment/borrow-records?status=pending_approval"),
      fetchRealApi("/equipment?pageSize=100"),
      fetchRealApi("/equipment/categories"),
    ]);

    for (const res of [recordsRes, equipmentRes, categoriesRes]) {
      if (!res.ok) {
        const body = (await forwardRealApiResponseBody(res)) as { error?: { code?: string; message?: string } };
        return NextResponse.json(
          { error: { code: body.error?.code ?? "INTERNAL_ERROR", message: body.error?.message ?? "加载借还审批队列失败" } },
          { status: res.status },
        );
      }
    }

    const recordsBody = (await forwardRealApiResponseBody(recordsRes)) as { data: RealBorrowRecord[] };
    const equipmentBody = (await forwardRealApiResponseBody(equipmentRes)) as { data: RealEquipment[] };
    const categoriesBody = (await forwardRealApiResponseBody(categoriesRes)) as { data: RealEquipmentCategory[] };

    const equipmentById = new Map(equipmentBody.data.map((e) => [e.id, e]));
    const categoryById = new Map(categoriesBody.data.map((c) => [c.id, c]));

    const data = recordsBody.data.map((record) => {
      const equipment = equipmentById.get(record.equipmentId) ?? null;
      const category = equipment ? categoryById.get(equipment.categoryId) ?? null : null;
      return { record, equipment, category };
    });

    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
