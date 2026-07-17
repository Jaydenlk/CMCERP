import type { Metadata } from "next";
import { fontVariables } from "./fonts";
import "./globals.css";

// 品牌/文案对齐设计基准《landing 招新.dc.html》：MediaHub / 浙江理工大学
// 全媒体中心 · 摄影 × 摄像。
export const metadata: Metadata = {
  title: "MediaHub · 浙江理工大学全媒体中心",
  description: "MediaHub 对外公网主页：中心介绍、作品墙、往期活动与招新入口。",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <html lang="zh-CN" className={fontVariables}>
      <body>
        <div className="grainOverlay" aria-hidden="true" />
        {children}
      </body>
    </html>
  );
}
