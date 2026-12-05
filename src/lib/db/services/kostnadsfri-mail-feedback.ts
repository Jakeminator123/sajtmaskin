import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { db } from "@/lib/db/client";
import { kostnadsfriMailEvents as events, kostnadsfriMailFeedback as feedback, kostnadsfriMailboxChecks as checks } from "@/lib/db/schema";

const observation = z.object({
  messageId: z.string().regex(/^[0-9a-f]{32}$/),
  // IMAP can return valid legacy addresses outside z.email's registration policy.
  // The exact stored envelope recipient is the authority for attribution.
  recipient: z.string().min(3).max(254),
  kind: z.enum(["reply", "automatic", "delivered", "bounced", "delayed"]),
  observedAt: z.iso.datetime({ offset: true }).refine(s => Date.parse(s) <= Date.now() + 300_000),
}).strict();

export const mailboxReport = z.object({
  mailbox: z.email().max(254).transform(value => value.toLowerCase()),
  observations: z.array(observation).max(64),
  scanComplete: z.boolean(),
}).strict();

export async function registerMailboxReport(report: z.infer<typeof mailboxReport>) {
  return db.transaction(async tx => {
    let matched = 0;
    for (const item of report.observations) {
      const time = new Date(item.observedAt);
      // Only a previously accepted message with the same sender and intended recipient can match.
      // Use the mailbox's INTERNALDATE; an immediate DSN can precede recording the SMTP receipt.
      const [event] = await tx.select({ id: events.message_id }).from(events).where(and(
        eq(events.message_id, item.messageId), eq(events.outcome, "accepted"),
        sql`lower(${events.sender}) = ${report.mailbox}`,
        sql`lower(${events.recipient}) = ${item.recipient.toLowerCase()}`,
        sql`${events.smtp_accepted_at} <= ${time.toISOString()}::timestamptz + interval '5 minutes'`,
      ));
      if (!event) continue;
      const earliest = sql`least(${feedback.observed_at}, excluded.observed_at)`;
      await tx.insert(feedback).values({ message_id: event.id, kind: item.kind, observed_at: time })
        .onConflictDoUpdate({ target: [feedback.message_id, feedback.kind], set: { observed_at: earliest } });
      if (item.kind === "reply" || item.kind === "delivered") {
        const field = item.kind === "reply" ? "replied_at" : "delivered_at";
        await tx.update(events).set({
          [field]: sql`least(${events[field]}, ${time.toISOString()}::timestamptz)`,
          updated_at: sql`now()`,
        }).where(and(eq(events.message_id, event.id),
          sql`(${events[field]} IS NULL OR ${events[field]} > ${time.toISOString()}::timestamptz)`));
      }
      matched++;
    }
    if (report.scanComplete) {
      await tx.insert(checks).values({ mailbox: report.mailbox, checked_at: sql`statement_timestamp()` })
        .onConflictDoUpdate({ target: checks.mailbox, set: { checked_at: sql`greatest(${checks.checked_at}, excluded.checked_at)` } });
    }
    return matched;
  });
}

export async function getMailboxFeedback() {
  const senders = db
    .selectDistinct({ address: sql<string>`lower(${events.sender})`.as("accepted_sender_address") })
    .from(events)
    .where(eq(events.outcome, "accepted"))
    .as("accepted_senders");
  const mailbox = sql<string>`coalesce(${senders.address}, ${checks.mailbox})`;
  const [mailboxes, counts, recent] = await Promise.all([
    db.select({
      mailbox,
      checked_at: checks.checked_at,
      hasAcceptedMail: sql<boolean>`${senders.address} is not null`,
    }).from(senders).fullJoin(checks, eq(senders.address, checks.mailbox)).orderBy(mailbox),
    db.select({ kind: feedback.kind, count: sql<number>`count(*)::int` }).from(feedback).groupBy(feedback.kind),
    db.select({ messageId: feedback.message_id, kind: feedback.kind, at: feedback.observed_at,
      slug: events.slug, recipient: events.recipient }).from(feedback)
      .innerJoin(events, eq(events.message_id, feedback.message_id)).orderBy(desc(feedback.observed_at), feedback.message_id, feedback.kind).limit(25),
  ]);
  return { mailboxes, counts: Object.fromEntries(counts.map(row => [row.kind, row.count])), recent };
}
