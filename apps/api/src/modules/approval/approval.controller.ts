// `approval/` 模块 HTTP 路由 — 目前仅提供只读查询端点。
//
// 范围说明（交付报告"关键决定"一节）：《接口设计》文档未给出任何独立的
// `approval/` REST 路由（设备/招新审批走各自模块自己的端点，见
// `../../../../docs/05-接口设计.md` §3.5/§3.11，均在各自模块内部调用
// `ApprovalService`，不经本控制器）；立项审批（`task_self_creation`）当前
// 也未有任何已落地的 HTTP 触发入口（`task.service.ts` 的 `createTask()`
// 只置位 `requiresApprovalToPublish`，审批动作本身由谁在何时通过何种界面
// 触发不在《任务卡》T13 范围内，见交付报告）。为避免发明一个未经文档定义、
// 且需要服务端可信角色计算（禁止由客户端请求体自报角色，防伪造）的通用
// 审批"写"端点，本控制器只落地一个安全、无副作用、对齐"便于被
// equipment/recruitment 复用"诉求的只读查询端点，供未来 admin-console 任务
// 详情页展示审批历史/双审进度；真正的"写"操作统一通过 `ApprovalService`
// 被各业务模块（`task/`已接入，`equipment/`/`recruitment/`落地后接入）以
// 依赖注入方式直接调用，由各业务模块自己的 Controller 负责鉴权与角色计算
// （与 `../task/task.service.ts` `reviewTask()` 的既有分工一致）。
import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { ApprovalService } from "./approval.service";
import { ListApprovalsQueryDto } from "./dto/list-approvals-query.dto";
import { toApprovalView } from "./approval-view.util";

@Controller("approvals")
@UseGuards(JwtAuthGuard, VisibilityGuard)
export class ApprovalController {
  constructor(private readonly approvalService: ApprovalService) {}

  /** 审批记录含审核意见/驳回理由，视为敏感信息，收紧到 `DH+`（含 `IC`）。 */
  @Get()
  @VisibilityScope("DH+")
  async listBySubject(@Query() query: ListApprovalsQueryDto) {
    const records = await this.approvalService.findBySubject(query.subjectType, query.subjectId);
    return { data: records.map(toApprovalView) };
  }
}
