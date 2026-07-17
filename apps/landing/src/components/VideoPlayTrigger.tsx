"use client";

import { useState } from "react";
import styles from "./VideoPlayTrigger.module.css";

interface VideoPlayTriggerProps {
  size?: "sm" | "lg";
  label?: string;
}

// 播放按钮 + 预告片弹层 —— 设计基准《landing 招新.dc.html》`h.openReel`/
// `#reel` 弹层：摄像部代表作卡片、作品墙视频封面格均复用同一交互。
//
// **诚实占位披露**：真实宣传片/剪辑合集素材尚未交付，点击后不假装播放
// （不接入无效视频源），而是复刻设计稿弹层本身的文案——"showreel 播放区 ·
// 上线时在这里接入宣传片/剪辑合集"，如实告知访客这是预告位而非真实播放器
// （反屎山铁律：不伪造播放行为掩盖"暂无真实视频"这一事实）。
export default function VideoPlayTrigger({ size = "lg", label }: VideoPlayTriggerProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const buttonSize = size === "lg" ? 74 : 52;
  const iconSize = size === "lg" ? 26 : 18;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={styles.trigger}
        style={{ width: buttonSize, height: buttonSize }}
        aria-label={label ?? "播放预告片"}
      >
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </button>

      {open ? (
        <div className={styles.overlay} onClick={() => setOpen(false)} role="presentation">
          <div className={styles.modal} onClick={(event) => event.stopPropagation()}>
            <div className={styles.stage}>
              <div className={styles.stagePlay}>
                <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5.5v13l11-6.5z" />
                </svg>
              </div>
              <div className={styles.stageTitle}>showreel 播放区</div>
              <p className={styles.stageBody}>
                上线时在这里接入宣传片 / 剪辑合集（B 站、视频号嵌入，或本地文件均可）。
              </p>
            </div>
            <div className={styles.modalFooter}>
              <button type="button" onClick={() => setOpen(false)} className={styles.closeButton}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
