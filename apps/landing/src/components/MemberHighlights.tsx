import { MEMBER_HIGHLIGHTS } from "../lib/site-content";
import styles from "./MemberHighlights.module.css";

// 成员风采 —— **披露**：设计基准《landing 招新.dc.html》没有对应区块，本卡
// 主基准是"逐区块照设计稿做"，这是既有交付内容（T40）的延续，非本卡新增
// 发明。保留理由：删除已交付内容属于产品/信息架构决定，超出本卡"视觉收口"
// 范围；本卡只按同一套 Warm Editorial token 重新收口视觉，并将其挪到
// `#why` 与 `#join` 之间（原位置在末尾"招新预告"活动区之后，紧邻 CTA 前更
// 符合"用证据支撑最终决策点"的转化路径，同时避免落在设计稿明确的 `#join`
// 收尾节奏之后造成注意力分散）。详见 `DELIVERY-WAVEG-LANDING.md`。
export default function MemberHighlights(): React.ReactElement {
  return (
    <section className={styles.section}>
      <div className={styles.inner}>
        <p className={styles.eyebrow}>成员怎么说</p>
        <h2 className={styles.heading}>成员风采</h2>
        <div className={styles.grid}>
          {MEMBER_HIGHLIGHTS.map((member) => (
            <blockquote key={member.id} className={styles.card}>
              <p className={styles.quote}>&ldquo;{member.quote}&rdquo;</p>
              <footer className={styles.footer}>
                <span className={styles.name}>{member.name}</span>
                <span className={styles.role}>{member.role}</span>
              </footer>
            </blockquote>
          ))}
        </div>
      </div>
    </section>
  );
}
