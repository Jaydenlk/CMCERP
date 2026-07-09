import { DEPARTMENTS } from "../lib/site-content";
import styles from "./DepartmentsSection.module.css";

export default function DepartmentsSection(): React.ReactElement {
  return (
    <section id="departments" className={styles.section}>
      <div className={styles.inner}>
        <h2 className={styles.heading}>两个部门，各有分工</h2>
        <div className={styles.grid}>
          {DEPARTMENTS.map((dept) => (
            <div key={dept.id} className={styles.card}>
              <h3 className={styles.cardTitle}>{dept.name}</h3>
              <ul className={styles.list}>
                {dept.responsibilities.map((item) => (
                  <li key={item} className={styles.listItem}>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
