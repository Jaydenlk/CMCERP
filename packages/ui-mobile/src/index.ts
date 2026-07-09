// packages/ui-mobile：移动端专用组件库（T10 起不再为空导出）。
// 仅供 apps/mobile-portal 使用；禁止被 packages/ui-desktop 或 apps/admin-console 引用（红线 R7）。
export * from "./tokens";
export * from "./components/BigButton";
export * from "./components/Card";
export * from "./components/TabBar";
export * from "./components/TaskCard";
// T33 增量：系统级 ChatBot 移动端视觉包装（全屏对话窗 + 确认卡片），
// 消费 @mediahub/ui-shared 的端无关 useChatWidget hook（R7 铁律：视觉实现仅此一份）。
export * from "./components/ChatWidget/ChatBubble";
export * from "./components/ChatWidget/ConfirmCard";
export * from "./components/ChatWidget/ChatWindow";
