// `equipment/` 模块 HTTP 路由 — 《接口》§3.5 全部 11 个端点。
//
// 红线核对（《任务卡》T18"每个端点标注 @VisibilityScope"，同 T12 先例）：
// 11 个方法逐一标注，权限表达式逐字抄自《接口》§3.5 表格"权限"列（`DH+`
// 已隐含 `IC`，见《接口》§1.5"权限列写法约定"）。
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { AuthenticatedUser } from "../auth/strategies/jwt.strategy";
import { VisibilityScope } from "../privacy/decorators/visibility-scope.decorator";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { EquipmentService } from "./equipment.service";
import { appHttpError } from "../auth/http-error.util";
import { UuidParamPipe } from "../../common/pipes/uuid-param.pipe";
import { UpdateEquipmentCategoryDto } from "./dto/update-equipment-category.dto";
import { CreateEquipmentCategoryDto } from "./dto/create-equipment-category.dto";
import { CreateEquipmentDto } from "./dto/create-equipment.dto";
import { UpdateEquipmentDto } from "./dto/update-equipment.dto";
import { ListEquipmentQueryDto } from "./dto/list-equipment-query.dto";
import { CreateBorrowRecordDto } from "./dto/create-borrow-record.dto";
import { RejectBorrowRecordDto } from "./dto/reject-borrow-record.dto";
import { PickupBorrowRecordDto } from "./dto/pickup-borrow-record.dto";
import { ListBorrowRecordsQueryDto } from "./dto/list-borrow-records-query.dto";

interface AuthenticatedRequest {
  user: AuthenticatedUser;
}

@Controller("equipment")
@UseGuards(JwtAuthGuard, VisibilityGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    // 《接口》§1.3 统一错误信封，与 `../task/task.controller.ts` 同一约定。
    exceptionFactory: () =>
      appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        "提交的内容有问题，检查一下再试",
      ),
  }),
)
export class EquipmentController {
  constructor(private readonly equipmentService: EquipmentService) {}

  // 《接口》§3.5 行1：全体可见
  @Get("categories")
  @VisibilityScope("SELF|DH+|+PL|+EM|+SA")
  listCategories() {
    return this.equipmentService.listCategories();
  }

  // G8（docs/14 §4 缺口台账）：《接口》§3.5 原表格未登记本端点，权限门照抄
  // 同表"分级调整"行（`PATCH categories/:id`）既有写操作角色门。
  @Post("categories")
  @VisibilityScope("DH+|+EM")
  createCategory(@Req() req: AuthenticatedRequest, @Body() dto: CreateEquipmentCategoryDto) {
    return this.equipmentService.createCategory(req.user.memberId, dto);
  }

  // 《接口》§3.5 行2
  @Patch("categories/:id")
  @VisibilityScope("DH+|+EM")
  updateCategory(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateEquipmentCategoryDto,
  ) {
    return this.equipmentService.updateCategory(req.user.memberId, id, dto);
  }

  // 《接口》§3.5 行3：全体可见
  @Get()
  @VisibilityScope("SELF|DH+|+PL|+EM|+SA")
  listEquipment(@Query() query: ListEquipmentQueryDto) {
    return this.equipmentService.listEquipment(query);
  }

  // 《接口》§3.5 行4
  @Post()
  @VisibilityScope("DH+|+EM")
  createEquipment(@Req() req: AuthenticatedRequest, @Body() dto: CreateEquipmentDto) {
    return this.equipmentService.createEquipment(req.user.memberId, dto);
  }

  // 《接口》§3.5 行5
  @Patch(":id")
  @VisibilityScope("DH+|+EM")
  updateEquipment(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: UpdateEquipmentDto,
  ) {
    return this.equipmentService.updateEquipment(req.user.memberId, id, dto);
  }

  // 《接口》§3.5 行6
  @Post("borrow-records")
  @VisibilityScope("SELF")
  createBorrowRecord(@Req() req: AuthenticatedRequest, @Body() dto: CreateBorrowRecordDto) {
    return this.equipmentService.createBorrowRecord(req.user.memberId, dto);
  }

  // 《接口》§3.5 行7
  @Post("borrow-records/:id/approve")
  @VisibilityScope("DH+|+EM")
  approveBorrowRecord(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.equipmentService.approveBorrowRecord(req.user.memberId, id);
  }

  // 《接口》§3.5 行8
  @Post("borrow-records/:id/reject")
  @VisibilityScope("DH+|+EM")
  rejectBorrowRecord(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: RejectBorrowRecordDto,
  ) {
    return this.equipmentService.rejectBorrowRecord(req.user.memberId, id, dto);
  }

  // 《接口》§3.5 行9
  @Post("borrow-records/:id/pickup")
  @VisibilityScope("SELF")
  pickupBorrowRecord(
    @Req() req: AuthenticatedRequest,
    @Param("id", UuidParamPipe) id: string,
    @Body() dto: PickupBorrowRecordDto,
  ) {
    return this.equipmentService.pickupBorrowRecord(req.user.memberId, id, dto);
  }

  // 《接口》§3.5 行10
  @Post("borrow-records/:id/return")
  @VisibilityScope("SELF|DH+|+EM")
  returnBorrowRecord(@Req() req: AuthenticatedRequest, @Param("id", UuidParamPipe) id: string) {
    return this.equipmentService.returnBorrowRecord(req.user.memberId, id);
  }

  // 《接口》§3.5 行11
  @Get("borrow-records")
  @VisibilityScope("SELF|DH+|+EM")
  listBorrowRecords(@Req() req: AuthenticatedRequest, @Query() query: ListBorrowRecordsQueryDto) {
    return this.equipmentService.listBorrowRecords(req.user.memberId, query);
  }

  // G10（docs/14 §4 缺口台账）：借还审批队列聚合视图，权限门与
  // `equipment.service.ts` `isDHOrEquipmentManager()` 判据一致（DH/IC/+EM），
  // 与 `admin-console` 侧此前的入口判断口径一致（见 `equipment.service.ts`
  // `listApprovalsAggregate()` 头部注释）。
  @Get("approvals")
  @VisibilityScope("DH+|+EM")
  listApprovalsAggregate(@Req() req: AuthenticatedRequest) {
    return this.equipmentService.listApprovalsAggregate(req.user.memberId);
  }
}
