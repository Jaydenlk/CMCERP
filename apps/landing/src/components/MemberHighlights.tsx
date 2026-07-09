import { MEMBER_HIGHLIGHTS } from "../lib/site-content";
import styles from "./MemberHighlights.module.css";

export default function MemberHighlights(): React.ReactElement {
  return (
    <section className={styles.section}>
      <div className={styles.inner}>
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
