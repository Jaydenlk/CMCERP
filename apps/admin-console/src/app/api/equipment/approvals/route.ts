// `GET /equipment/approvals` —— 借还审批队列聚合视图（同 `mock-task-service.ts`
// `listPendingApprovals()` 思路，真实后端只读端点按单一 subjectId 查询，看板场景
// 由前端对 `GET /equipment/borrow-records?status=pending_approval` 结果聚合）。
//
// 【接线】fanout/equipment：docs/11 §2.1 明确标注"聚合视图，真实需前端自行拼
// `GET borrow-records?status=pending_approval`，非契约端点"。本层在 route.ts
// 内做三次真实调用后 join（不发明后端没有的持久化聚合端点，不编造数据）：
// 1. `GET /equipment/borrow-records?status=pending_approval`（VisibilityScope
//    `SELF|DH+|+EM`，真实服务层已按调用者角色做可见性收窄——R9：非 DH/器材
//    管理员调用会被下推的 `getCallerContext`/`isDHOrEquipmentManager` 逻辑
//    自然限制在"仅自己的记录"里，不会看到别人的待审批项，但页面本身只对
//    DH/EM 开放入口，此处不重复造一层前端权限判断）。
// 2. `GET /equipment?pageSize=100`（真实端点分页，MAX_PAGE_SIZE=100，见
//    `equipment.service.ts`；诚实限制：设备总数超过 100 时本聚合会漏掉超出
//    部分对应的 equipment 详情，已知缺口，非本次接线范围能解决，见 runbook）。
// 3. `GET /equipment/categories`（无分页，全量）。
// 三者在本层用 `equipmentId`/`categoryId` 内存 join，拼成页面既有消费形状
// `{ record, equipment, category }[]`，与 mock 阶段 `listPendingBorrowApprovals()`
// 返回形状一致，页面组件零改动。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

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
