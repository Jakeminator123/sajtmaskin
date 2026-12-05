import { Mail } from "lucide-react";
import type { KostnadsfriAdminPayload } from "../types";
import { SectionCard, StatCard } from "../ui-bits";

const labels: Record<string, string> = {
  reply: "Svar", automatic: "Autosvar", delivered: "Leveranskvitto",
  bounced: "Permanent leveransfel", delayed: "Förseningsbesked",
};

function stockholm(time: string) {
  return new Date(time).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" });
}

export function KostnadsfriMailFeedback({ data }: { data: KostnadsfriAdminPayload }) {
  const inbox = data.mailboxFeedback;
  const stats = data.mailStats;
  const checked = Boolean(inbox?.mailboxes.length);
  const fresh = checked && inbox!.mailboxes.every(row =>
    Date.parse(data.registry.checkedAt) - Date.parse(row.checked_at) <= 15 * 60_000);
  const count = (value: number | null | undefined) => value === 0 && !fresh ? "—" : value ?? "—";
  return (
    <SectionCard title="Svar och leveransbesked" icon={Mail}
      description="Hela utskickshistoriken. Varje kvitto räknas en gång per mejl och typ. Leverans utan kvitto är okänd.">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard label="Accepterade av SMTP" value={stats.available ? stats.accepted ?? "—" : "—"} />
        <StatCard label="Matchade svar" value={count(stats.available ? stats.replied : null)} />
        <StatCard label="Bekräftad leverans" value={count(stats.available ? stats.delivered : null)} />
        <StatCard label="Autosvar" value={count(inbox && (inbox.counts.automatic ?? 0))} />
        <StatCard label="Permanenta leveransfel" value={count(inbox && (inbox.counts.bounced ?? 0))} />
        <StatCard label="Förseningsbesked" value={count(inbox && (inbox.counts.delayed ?? 0))} />
      </div>
      <div className="mt-3 text-sm text-muted-foreground">
        {checked ? inbox?.mailboxes.map(row => (
          <p key={row.mailbox}>{row.mailbox} · Senast kontrollerad {stockholm(row.checked_at)} (svensk tid)</p>
        )) : <p>Inkorgens senaste kontroll är okänd.</p>}
        {checked && !fresh && <p>Inkorgskontrollen är försenad. Nyare besked kan saknas.</p>}
        <a className="underline" href="https://mail.one.com/" target="_blank" rel="noreferrer">Öppna webbmailen och läs hela svaret</a>
      </div>
      {!!inbox?.recent.length && <ul className="mt-4 space-y-1 text-sm" aria-label="Senaste matchade mejlbesked">
        {inbox.recent.map(row => <li key={row.messageId + row.kind}>
          {stockholm(row.at)} · {labels[row.kind] ?? row.kind} · {row.recipient} · {row.slug}
        </li>)}
      </ul>}
    </SectionCard>
  );
}
