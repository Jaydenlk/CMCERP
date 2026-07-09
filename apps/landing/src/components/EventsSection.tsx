import type { EventItem } from "../lib/site-content";
import styles from "./EventsSection.module.css";

interface EventsSectionProps {
  id?: string;
  heading: string;
  events: EventItem[];
  tone?: "past" | "upcoming";
}

export default function EventsSection({ id, heading, events, tone = "past" }: EventsSectionProps): React.ReactElement {
  return (
    <section id={id} className={styles.section}>
      <div className={styles.inner}>
        <h2 className={styles.heading}>{heading}</h2>
        <div className={styles.list}>
          {events.map((event) => (
            <article key={event.id} className={styles.card}>
              <span className={tone === "upcoming" ? styles.badgeUpcoming : styles.badgePast}>{event.date}</span>
              <h3 className={styles.cardTitle}>{event.title}</h3>
              <p className={styles.cardLocation}>{event.location}</p>
              <p className={styles.cardSummary}>{event.summary}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
