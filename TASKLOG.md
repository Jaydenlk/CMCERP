# T18 断点记录

- 已完成：三实体（EquipmentCategory/Equipment/BorrowRecord）+ conflict-detector.ts（危险区，7条全绿）+ 两条独立状态机守卫 equipment-status.util.ts/borrow-record-state-machine.ts（各10条全绿）；commit 577d3ed。
- 下一步：DTO + equipment-http-error.util.ts + equipment.service.ts（借还全流程，调用 ApprovalService）+ equipment.controller.ts（《接口》§3.5 十一端点）+ equipment.module.ts + test-support/fake-equipment-db.ts + equipment.spec.ts（REST 层）；随后手写迁移 + entities.ts 登记 + app.module.ts 接线 + boot/curl 401 验证。
- 验证坐标：`pnpm --filter api test -- --config apps/api/jest.config.ts --testPathPattern="(equipment|equipment-conflict)\.spec\.ts$"`；迁移真验 `node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --reverts 1`；总门禁 `node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod "(equipment|equipment-conflict)\.spec\.ts$" --expect <N> --regress-min 267`。
