// packages/ui-shared：两端共享的端无关逻辑出口。
// T33 落地首个交付物：ChatWidget 对话逻辑 hook（消息状态/mock 流式/确认卡片状态机），
// 不含任何 JSX 视觉渲染（R7 铁律：视觉实现分别在 packages/ui-desktop / packages/ui-mobile）。
export * from "./components/ChatWidget/index.js";
