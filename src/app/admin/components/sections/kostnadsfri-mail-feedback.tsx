import { Mail } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import type { KostnadsfriAdminPayload } from "../types";
import { SectionCard, StatCard } from "../ui-bits";

const labels: Record<string, string> = {
  reply: "Svar", automatic: "Autosvar", delivered: "Leveranskvitto",
  bounced: "Permanent leveransfel", delayed: "Förseningsbesked",
};

function stockholm(time: string) {
  return new Date(time).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" });
}

const CHECK_MAX_AGE = 15 * 60_000;

function useFreshUntil(deadline: number) {
  const subscribe = useCallback((notify: () => void) => {
    const remaining = deadline - Date.now();
    if (!(remaining > 0)) return () => {};
    const timer = window.setTimeout(notify, remaining);
    document.addEventListener("visibilitychange", notify);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", notify);
    };
  }, [deadline]);
  return useSyncExternalStore(subscribe, () => Date.now() < deadline, () => false);
}

export function KostnadsfriMailFeedback({ data }: { data: KostnadsfriAdminPayload }) {
  const inbox = data.mailboxFeedback;
  const stats = data.mailStats;
  const mailboxes = inbox?.mailboxes ?? [];
  const senders = mailboxes.filter(row => row.hasAcceptedMail);
  const required = senders.length ? senders : mailboxes;
  const missing = required.some(row => !row.checked_at || typeof row.hasAcceptedMail !== "boolean");
  const deadline = required.length && !missing
    ? Math.min(...required.map(row => Date.parse(row.checked_at!))) + CHECK_MAX_AGE
    : 0;
  const fresh = useFreshUntil(deadline);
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
        {mailboxes.length ? mailboxes.map(row => (
          <p key={row.mailbox}>{row.mailbox} · {row.checked_at
            ? `Senast kontrollerad ${stockholm(row.checked_at)} (svensk tid)`
            : "Ingen slutförd kontroll"}</p>
        )) : <p>Inkorgens senaste kontroll är okänd.</p>}
        {missing && <p>Kontroll saknas för en eller flera avsändare. Antalen visar hittills matchade besked.</p>}
        {!!mailboxes.length && !missing && !fresh && <p>Inkorgskontrollen är försenad. Nyare besked kan saknas.</p>}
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
