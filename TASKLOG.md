# T18 断点记录

- 已完成：T18 全部交付物，gates.mjs 全绿（锚定31/回归318），迁移真验 pass:true，boot+curl 401 验证通过。任务完成，DELIVER-T18.md 已写。
- 下一步：无（等待 leader 派审计，不自行合 dev）。
- 验证坐标：`node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod "(equipment|equipment-conflict)\.spec\.ts$" --expect 31 --regress-min 267`；迁移 `node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --reverts 1`。分支 task/t18，HEAD=7dfca8d。
