"use client";

import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Check,
  Copy,
  Eye,
  KeyRound,
  Link2,
  LogIn,
  Mail,
  Rocket,
  Send,
  Users,
  Wand2,
  X,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminResource } from "../../lib/use-admin-resource";
import {
  DataState,
  RefreshButton,
  SectionCard,
  StatCard,
  StatusBadge,
  TechnicalDetails,
  formatCount,
} from "../ui-bits";
import {
  EMPTY_QUICK_STATS,
  classifyKostnadsfriSlug,
  isQuickEvent,
  type KostnadsfriQuickStats,
  type KostnadsfriSlugKind,
  type QuickMailStatus,
} from "@/lib/kostnadsfri/analytics-paths";
import { cn } from "@/lib/utils";
import type { KostnadsfriAdminPayload, KostnadsfriInvitePayload } from "../types";
import { KostnadsfriMailFeedback } from "./kostnadsfri-mail-feedback";
import { KostnadsfriStepFunnelCard } from "./kostnadsfri-step-funnel";

const CONSENT_TITLE = "Kräver cookie-samtycke, undre gräns.";

const PERIODS = [
  { value: "30", label: "Senaste 30 dagarna" },
  { value: "90", label: "Senaste 90 dagarna" },
  { value: "365", label: "Senaste året" },
  { value: "3650", label: "Allt" },
];

const EVENT_LABEL: Record<KostnadsfriAdminPayload["recent"][number]["event"], string> = {
  besok: "Besökte länken",
  verifierad: "Angav rätt lösenord",
  wizard: "Klar med wizarden",
  konto: "Fick inloggningsrutan",
  skapad: "Skickades till buildern",
  snabbvisning: "Öppnade snabbdemon",
  demokonto: "Kopplade konto till demon",
  nedladdning: "Hämtade demosidan",
  demoonskemal: "Begärde demoändring",
  demoandring: "Sparade demoändring",
  demofel: "Demoändringen misslyckades",
};

const EVENT_TONE: Record<
  KostnadsfriAdminPayload["recent"][number]["event"],
  "off" | "ok" | "warn"
> = {
  besok: "off",
  verifierad: "warn",
  wizard: "warn",
  konto: "warn",
  skapad: "ok",
  snabbvisning: "off",
  demokonto: "ok",
  nedladdning: "ok",
  demoonskemal: "off",
  demoandring: "ok",
  demofel: "warn",
};

const QUICK_METRICS = [
  ["views", "Visningar"], ["accounts", "Kontokopplingar"], ["downloads", "Nedladdningar"],
  ["requests", "Ändringsönskemål"], ["edits", "Sparade textändringar"], ["errors", "Ändringsfel"],
] as const satisfies ReadonlyArray<readonly [keyof KostnadsfriQuickStats, string]>;

const MAIL_STATUS_LABELS = {
  confirmed: "Matchat SMTP-kvitto",
  reported: "Rapporterat mejl-id",
  unattributed: "Utan mejl-id",
} satisfies Record<QuickMailStatus, string>;

function QuickCounts({ stats }: { stats: KostnadsfriQuickStats | null }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
      {QUICK_METRICS.map(([key, label]) => (
        <div key={key}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium tabular-nums">{formatCount(stats?.[key] ?? null)}</dd>
        </div>
      ))}
    </dl>
  );
}

const KIND_LABEL: Record<KostnadsfriSlugKind, string> = {
  utskick: "Registrerad",
  ej_utskick: "Oregistrerad",
  skrap: "Okänd path",
};

const KIND_TONE: Record<KostnadsfriSlugKind, "ok" | "off" | "warn"> = {
  utskick: "ok",
  ej_utskick: "off",
  skrap: "warn",
};

type KostnadsfriRow = {
  slug: string;
  kind: KostnadsfriSlugKind;
  companyName: string | null;
  saved: boolean;
  status: string | null;
  industry: string | null;
  contactEmail: string | null;
  sentAt: string | null;
  source: string | null;
  mailType: KostnadsfriAdminPayload["pages"][number]["mailType"];
  generation: KostnadsfriAdminPayload["pages"][number]["generation"];
  quickBuilder: KostnadsfriAdminPayload["pages"][number]["quickBuilder"];
  stats: KostnadsfriAdminPayload["stats"][number] | null;
};

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("sv-SE");
}

/** Date only — the send register is read per day, not per second. */
function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("sv-SE", { day: "numeric", month: "short", year: "numeric" });
}


type CountFilter = "any" | "gt0" | "eq0";

function isSameLocalDay(iso: string | null | undefined, day: Date = new Date()): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === day.getFullYear() &&
    date.getMonth() === day.getMonth() &&
    date.getDate() === day.getDate()
  );
}

/** Prefer Senast (lastSeen) when present; otherwise fall back to Skickat. */
function matchesTodayActivity(row: KostnadsfriRow): boolean {
  if (row.stats?.lastSeen) return isSameLocalDay(row.stats.lastSeen);
  return isSameLocalDay(row.sentAt);
}

function matchesCountFilter(value: number, filter: CountFilter): boolean {
  if (filter === "gt0") return value > 0;
  if (filter === "eq0") return value === 0;
  return true;
}

function FilterChip({
  active,
  onClick,
  children,
  title,
  disabled = false,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      title={title}
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-7 rounded-full px-2.5 text-xs font-medium",
        active
          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-200"
          : "text-muted-foreground",
      )}
    >
      {children}
    </Button>
  );
}

function cycleCountFilter(current: CountFilter, next: "gt0" | "eq0"): CountFilter {
  return current === next ? "any" : next;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="gap-1.5"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error("Kunde inte kopiera");
        }
      }}
      aria-label={`Kopiera ${label}`}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Kopierat" : "Kopiera"}
    </Button>
  );
}

export function KostnadsfriSection() {
  const [days, setDays] = useState("90");
  const resource = useAdminResource<KostnadsfriAdminPayload>(
    `/api/admin/kostnadsfri?days=${days}`,
    { errorMessage: "Kunde inte hämta kostnadsfri-data" },
  );
  const data = resource.data;

  // ── Generator ──────────────────────────────────────────────────────────
  const [companyName, setCompanyName] = useState("");
  const [saveRecord, setSaveRecord] = useState(false);
  const [contactEmail, setContactEmail] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<KostnadsfriInvitePayload | null>(null);

  const handleGenerate = async (event: FormEvent) => {
    event.preventDefault();
    if (!companyName.trim() || generating) return;
    setGenerating(true);
    try {
      const expires = Number.parseInt(expiresInDays, 10);
      const response = await fetch("/api/admin/kostnadsfri", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: companyName.trim(),
          saveRecord,
          contactEmail: saveRecord && contactEmail.trim() ? contactEmail.trim() : undefined,
          expiresInDays:
            saveRecord && Number.isFinite(expires) && expires > 0 ? expires : undefined,
        }),
      });
      const json = (await response.json().catch(() => null)) as
        (Partial<KostnadsfriInvitePayload> & { success?: boolean; error?: string }) | null;

      if (!json) {
        toast.error(`Kunde inte skapa länk (HTTP ${response.status})`);
        return;
      }
      if (json.invite) {
        // A 409/500 still carries the invite; `warning` says whether a saved
        // DB row makes the shown link or password unusable.
        setResult({ invite: json.invite, saved: Boolean(json.saved), warning: json.warning });
      }
      if (!response.ok || json.success === false) {
        toast.error(json.error || "Kunde inte skapa länk");
        return;
      }
      toast.success(json.saved ? "Länk skapad och sparad" : "Länk skapad");
      if (json.saved) void resource.reload({ silent: true });
    } catch {
      toast.error("Kunde inte skapa länk");
    } finally {
      setGenerating(false);
    }
  };

  // ── Merge DB rows and visit stats into one table keyed by slug ─────────
  const registeredSlugs = useMemo(() => new Set((data?.pages ?? []).map((page) => page.slug)), [data]);

  const rows = useMemo(() => {
    if (!data) return [];
    const bySlug = new Map<string, KostnadsfriRow>();
    for (const page of data.pages) {
      bySlug.set(page.slug, {
        slug: page.slug,
        kind: classifyKostnadsfriSlug(page.slug, true),
        companyName: page.companyName,
        saved: true,
        status: page.status,
        industry: page.industry?.trim() || null,
        contactEmail: page.contactEmail,
        sentAt: page.sentAt,
        source: page.source,
        mailType: page.mailType,
        generation: page.generation,
        quickBuilder: page.quickBuilder,
        stats: null,
      });
    }
    for (const stat of data.stats) {
      const existing = bySlug.get(stat.slug);
      if (existing) {
        existing.stats = stat;
      } else {
        bySlug.set(stat.slug, {
          slug: stat.slug,
          kind: classifyKostnadsfriSlug(stat.slug, registeredSlugs.has(stat.slug)),
          companyName: null,
          saved: false,
          status: null,
          industry: null,
          contactEmail: null,
          sentAt: null,
          source: null,
          mailType: "unregistered",
          generation: { state: "unknown", completedAt: null, siteId: null },
          quickBuilder: null,
          stats: stat,
        });
      }
    }
    // Sent rows first (newest send on top) — this is a send register. Rows
    // without a send keep the old "last visit" ordering below them.
    return [...bySlug.values()].sort((a, b) => {
      if (a.sentAt && b.sentAt && a.sentAt !== b.sentAt) return a.sentAt < b.sentAt ? 1 : -1;
      if (Boolean(a.sentAt) !== Boolean(b.sentAt)) return a.sentAt ? -1 : 1;
      const aLast = a.stats?.lastSeen ?? "";
      const bLast = b.stats?.lastSeen ?? "";
      return aLast < bLast ? 1 : aLast > bLast ? -1 : a.slug.localeCompare(b.slug);
    });
  }, [data, registeredSlugs]);

  const [rowFilter, setRowFilter] = useState("");
  const [showOtherPaths, setShowOtherPaths] = useState(false);
  const [quickMailStatus, setQuickMailStatus] = useState<QuickMailStatus>("confirmed");
  const [todayOnly, setTodayOnly] = useState(false);
  const [unikaGt0, setUnikaGt0] = useState(false);
  const [verifiedFilter, setVerifiedFilter] = useState<CountFilter>("any");
  const [startedFilter, setStartedFilter] = useState<CountFilter>("any");

  const hasActiveTableFilters =
    todayOnly || unikaGt0 || verifiedFilter !== "any" || startedFilter !== "any";

  const clearTableFilters = () => {
    setTodayOnly(false);
    setUnikaGt0(false);
    setVerifiedFilter("any");
    setStartedFilter("any");
    setRowFilter("");
  };

  const filteredRows = useMemo(() => {
    const needle = rowFilter.trim().toLowerCase();
    return rows.filter((row) => {
      if (!showOtherPaths && row.kind !== "utskick") return false;
      if (todayOnly && !matchesTodayActivity(row)) return false;
      if (data?.analytics.available) {
        if (unikaGt0 && (row.stats?.uniqueVisitors ?? 0) <= 0) return false;
        if (!matchesCountFilter(row.stats?.verified ?? 0, verifiedFilter)) return false;
        if (!matchesCountFilter(row.stats?.started ?? 0, startedFilter)) return false;
      }
      if (!needle) return true;
      return [row.companyName, row.industry, row.slug, row.contactEmail].some((field) =>
        field?.toLowerCase().includes(needle),
      );
    });
  }, [rows, rowFilter, showOtherPaths, todayOnly, unikaGt0, verifiedFilter, startedFilter, data?.analytics.available]);

  const recentRows = useMemo(() => {
    if (!data) return [];
    return data.recent.map((row) => ({
      ...row,
      kind: classifyKostnadsfriSlug(row.slug, registeredSlugs.has(row.slug)),
    }));
  }, [data, registeredSlugs]);

  const visibleRecent = useMemo(
    () => (showOtherPaths ? recentRows : recentRows.filter((row) => row.kind === "utskick")),
    [recentRows, showOtherPaths],
  );

  const totals = useMemo(() => {
    const registeredStats = (data?.stats ?? []).filter(
      (stat) => classifyKostnadsfriSlug(stat.slug, registeredSlugs.has(stat.slug)) === "utskick",
    );
    const sentSlugs = new Set((data?.pages ?? []).filter((page) => page.sentAt).map((page) => page.slug));
    const inviteStats = registeredStats.filter((stat) => sentSlugs.has(stat.slug));
    const quick = { ...EMPTY_QUICK_STATS };
    const builder = { activated: 0, completedEdits: 0, firstBuildDone: 0, changedAgain: 0, unknown: 0 };
    for (const page of data?.pages ?? []) {
      if (!page.quickBuilder) {
        builder.unknown++;
      } else if (page.quickBuilder.activated) {
        builder.activated++;
        builder.completedEdits += page.quickBuilder.completedEdits;
        if (page.quickBuilder.completedEdits >= 1) builder.firstBuildDone++;
        if (page.quickBuilder.completedEdits >= 2) builder.changedAgain++;
      }
    }
    for (const stat of registeredStats) {
      for (const [key] of QUICK_METRICS) quick[key] += stat.quickByMail[quickMailStatus][key];
    }
    return {
      quick,
      builder,
      slugs: inviteStats.filter((stat) => stat.visits > 0).length,
      visits: inviteStats.reduce((sum, s) => sum + s.visits, 0),
      verified: inviteStats.reduce((sum, s) => sum + s.verified, 0),
      wizardDone: inviteStats.reduce((sum, s) => sum + s.wizardDone, 0),
      authShown: inviteStats.reduce((sum, s) => sum + s.authShown, 0),
      started: inviteStats.reduce((sum, s) => sum + s.started, 0),
      // Sends are lifetime facts on the DB row, not period statistics.
      sent: sentSlugs.size,
      textGenerated: (data?.pages ?? []).filter(
        (page) => page.mailType === "text" && page.generation.state === "succeeded",
      ).length,
      animatedGenerated: (data?.pages ?? []).filter(
        (page) => page.mailType === "animated" && page.generation.state === "succeeded",
      ).length,
    };
  }, [data, registeredSlugs, quickMailStatus]);

  const periodLabel = PERIODS.find((p) => p.value === days)?.label.toLowerCase() ?? "";
  const builderCountsKnown = totals.builder.unknown === 0 || totals.builder.unknown < (data?.pages.length ?? 0);
  const textMailStats = data?.mailStats.byVariant.find((row) => row.variant === "text");
  const animatedMailStats = data?.mailStats.byVariant.find((row) => row.variant === "animated");

  return (
    <div className="space-y-6">
      {data && !data.configured && (
        <Alert variant="destructive">
          <KeyRound className="h-4 w-4" />
          <AlertTitle>Lösenordsseed saknas</AlertTitle>
          <AlertDescription>
            <code className="font-mono text-xs">KOSTNADSFRI_PASSWORD_SEED</code> är inte satt i den
            här miljön. Länkar kan varken skapas eller verifieras.
          </AlertDescription>
        </Alert>
      )}

      {data?.truncated && (
        <Alert>
          <AlertTitle>Statistiken är avhuggen</AlertTitle>
          <AlertDescription>
            Perioden har fler händelser än servern räknar (5 000). Siffrorna nedan är en undre gräns
            — välj en kortare period för exakta tal.
          </AlertDescription>
        </Alert>
      )}

      {data && !data.analytics.available && (
        <Alert variant="destructive">
          <AlertTitle>Besöksanalysen är inte tillgänglig</AlertTitle>
          <AlertDescription>
            Utskicksregistret visas fortfarande. Besök, verifieringar och senare steg är okända — de
            ska inte tolkas som noll. Besöksfilter är avstängda tills analysen är tillgänglig igen.
          </AlertDescription>
        </Alert>
      )}

      <SectionCard
        title="Skapa länk"
        description="Skriv företagsnamnet. Slug och lösenord räknas fram från namnet och seeden, så samma namn ger alltid samma länk och lösenord — även utan att spara något."
        icon={Wand2}
      >
        <form onSubmit={handleGenerate} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="kostnadsfri-company">Företagsnamn</Label>
              <Input
                id="kostnadsfri-company"
                value={companyName}
                onChange={(event) => setCompanyName(event.target.value)}
                placeholder="t.ex. Jakobs Företag AB"
                autoComplete="off"
              />
            </div>
            <Button type="submit" disabled={!companyName.trim() || generating} className="gap-2">
              <Link2 className="h-4 w-4" />
              {generating ? "Skapar…" : "Skapa länk"}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Switch id="kostnadsfri-save" checked={saveRecord} onCheckedChange={setSaveRecord} />
              <Label htmlFor="kostnadsfri-save" className="text-sm">
                Spara i databasen (ger företagsnamn med rätt stavning, kontakt och giltighetstid)
              </Label>
            </div>
          </div>

          {saveRecord && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="kostnadsfri-email">Kontakt-e-post (valfritt)</Label>
                <Input
                  id="kostnadsfri-email"
                  type="email"
                  value={contactEmail}
                  onChange={(event) => setContactEmail(event.target.value)}
                  placeholder="namn@foretag.se"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kostnadsfri-expires">Giltig i dagar (valfritt)</Label>
                <Input
                  id="kostnadsfri-expires"
                  type="number"
                  min={1}
                  value={expiresInDays}
                  onChange={(event) => setExpiresInDays(event.target.value)}
                  placeholder="t.ex. 30"
                />
              </div>
            </div>
          )}
        </form>

        {result && (
          <div className="border-border bg-muted/30 mt-5 space-y-3 rounded-md border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium">{result.invite.companyName}</p>
              <StatusBadge tone={result.saved ? "ok" : "off"}>
                {result.saved ? "Sparad i databasen" : "Bara länk (inget sparat)"}
              </StatusBadge>
            </div>
            {result.warning && (
              <Alert variant={result.warning.level === "error" ? "destructive" : "default"}>
                <AlertTitle>
                  {result.warning.level === "error"
                    ? "Uppgifterna nedan går inte att skicka"
                    : "Kontroll mot databasen"}
                </AlertTitle>
                <AlertDescription>{result.warning.message}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <p className="text-muted-foreground text-xs">Länk</p>
                <div className="flex items-center gap-2">
                  <code className="bg-background flex-1 truncate rounded border px-2 py-1.5 font-mono text-xs">
                    {result.invite.url}
                  </code>
                  <CopyButton value={result.invite.url} label="länk" />
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-muted-foreground text-xs">Lösenord</p>
                {/* Never hand out credentials the verify route will reject: a saved
                    row with its own password or an expired page wins over the
                    derived password, so the derived one is hidden in that case. */}
                {result.warning?.level === "error" ? (
                  <p className="text-muted-foreground rounded border border-dashed px-2 py-1.5 text-xs">
                    Dolt — gäller inte för den här sluggen (se rutan ovan).
                  </p>
                ) : (
                  <div className="flex items-center gap-2">
                    <code className="bg-background flex-1 rounded border px-2 py-1.5 font-mono text-xs">
                      {result.invite.password}
                    </code>
                    <CopyButton value={result.invite.password} label="lösenord" />
                  </div>
                )}
              </div>
            </div>
            {result.warning?.level !== "error" && (
              <div className="flex flex-wrap items-center gap-2">
                <CopyButton
                  value={`Hej!\n\nHär är er kostnadsfria webbsida från Sajtmaskin:\n${result.invite.url}\n\nLösenord: ${result.invite.password}\n`}
                  label="mejltext"
                />
                <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
                  <Mail className="h-3.5 w-3.5" /> Kopierar en färdig mejltext med länk och
                  lösenord. Mejlet skickas manuellt — det finns ingen utskickare.
                </span>
              </div>
            )}
          </div>
        )}
      </SectionCard>

      <div className="flex flex-wrap items-center gap-2">
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-56" aria-label="Välj period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((period) => (
              <SelectItem key={period.value} value={period.value}>
                {period.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <RefreshButton onClick={() => void resource.reload()} loading={resource.loading} />
      </div>

      <DataState
        loading={resource.loading && !data}
        error={resource.error}
        isEmpty={!data}
        onRetry={() => void resource.reload()}
        emptyTitle="Ingen data"
        skeletonRows={4}
      >
        {data && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-5">
              <StatCard
                label="Företag med skickatdatum"
                value={totals.sent}
                hint="företag, inte enskilda mejl"
                icon={Send}
              />
              <StatCard
                label="Länkar med besök"
                value={data.analytics.available ? totals.slugs : "—"}
                hint={`med skickatdatum, kräver cookie-samtycke, undre gräns, ${periodLabel}`}
                icon={Link2}
              />
              <StatCard
                label="Enskilda mejl"
                value={data.mailStats.available ? (data.mailStats.total ?? "—") : "—"}
                hint="alla eventrader"
                icon={Mail}
              />
              <StatCard
                label="Text genererade"
                value={data.generationStatus.available ? totals.textGenerated : "—"}
                hint="visat företagsregister, inklusive historik"
                icon={Send}
              />
              <StatCard
                label="Animerat genererade"
                value={data.generationStatus.available ? totals.animatedGenerated : "—"}
                hint="visat företagsregister, inklusive historik"
                icon={Send}
              />
              <StatCard
                label="Besök"
                value={data.analytics.available ? totals.visits : "—"}
                hint={`med skickatdatum, kräver cookie-samtycke, undre gräns, ${periodLabel}`}
                icon={Eye}
              />
              <StatCard
                label="Rätt lösenord"
                value={data.analytics.available ? totals.verified : "—"}
                hint={periodLabel}
                icon={KeyRound}
              />
              <StatCard
                label="Klar med wizard"
                value={data.analytics.available ? totals.wizardDone : "—"}
                hint={`klientrapporterat, ${periodLabel}`}
                icon={Wand2}
              />
              <StatCard
                label="Fick inloggning"
                value={data.analytics.available ? totals.authShown : "—"}
                hint={`klientrapporterat, ${periodLabel}`}
                icon={LogIn}
              />
              <StatCard
                label="Till buildern"
                value={data.analytics.available ? totals.started : "—"}
                hint={`efter inloggning, ${periodLabel}`}
                icon={Rocket}
              />
            </div>
            <p className="text-muted-foreground text-sm">
              Genereringarna gäller visat företagsregister, inklusive historik utan mailEvent.
              {" "}För snabbspåret räknar Text och Animerat genererade grundversionen från aktiveringen. Riktiga byggen visas under Snabbspårets byggprojekt.
              {data.mailStats.available
                ? ` Eventregistret har ${textMailStats?.firstAccepted ?? 0} textföretag och ${animatedMailStats?.firstAccepted ?? 0} animerade företag med accepterat första mejl.`
                : " Eventregistret är inte tillgängligt."}
              {" "}Underlagen ska inte divideras till en konverteringsgrad.
            </p>

            <KostnadsfriMailFeedback data={data} />
            {data.stepFunnel && (
              <KostnadsfriStepFunnelCard funnel={data.stepFunnel} periodLabel={periodLabel} />
            )}
            <SectionCard title="Snabbspåret" description={`Händelser för registrerade företag, ${periodLabel}. Ett matchat kvitto innebär att mejlservern accepterade mejlet för företaget. Visningar från mejlets korta länk räknas på servern utan cookie-samtycke sedan förslagssidan fick Alinas frågor (2026-12-07). Övriga visningar, på den klassiska vägen och från tidigare, räknas först efter samtycke och är en undre gräns.`} icon={Eye}>
              <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Mejlkoppling i snabbspåret">
                {(["confirmed", "reported", "unattributed"] as const).map((status) => (
                  <FilterChip key={status} active={quickMailStatus === status} onClick={() => setQuickMailStatus(status)}>
                    {MAIL_STATUS_LABELS[status]}
                  </FilterChip>
                ))}
              </div>
              <QuickCounts stats={data.analytics.available ? totals.quick : null} />
            </SectionCard>

            <SectionCard title="Snabbspårets byggprojekt" description="Sedan start för företagen med kända bygguppgifter." icon={Rocket}>
              <dl className="flex flex-wrap gap-6 text-sm">
                <div><dt>Grundversioner (aktiverade projekt)</dt><dd>{builderCountsKnown ? totals.builder.activated : "—"}</dd></div>
                <div><dt>Första bygget klart</dt><dd>{builderCountsKnown ? totals.builder.firstBuildDone : "—"}</dd></div>
                <div><dt>Ändrade igen</dt><dd>{builderCountsKnown ? totals.builder.changedAgain : "—"}</dd></div>
                <div><dt>Sparade kodändringar</dt><dd>{builderCountsKnown ? totals.builder.completedEdits : "—"}</dd></div>
              </dl>
              <p className="text-muted-foreground mt-2 text-sm">Det första bygget räknas som en av de tre gratis ändringarna.</p>
              {totals.builder.unknown > 0 && <p className="mt-2 text-sm">Uppgifter saknas för {totals.builder.unknown} företag.</p>}
            </SectionCard>

            <SectionCard
              title="Per företag"
              description="Visar registrerade inbjudningar, även förberedda. Skickat visar registrerat utskicksdatum. Stegen från besök till buildern summeras för företag med skickatdatum."
              icon={Users}
            >
              <div className="mb-4 space-y-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div className="max-w-sm flex-1">
                    <Label htmlFor="kostnadsfri-filter" className="sr-only">
                      Sök i registret
                    </Label>
                    <Input
                      id="kostnadsfri-filter"
                      value={rowFilter}
                      onChange={(event) => setRowFilter(event.target.value)}
                      placeholder="Sök företag, bransch, slug eller e-post"
                      autoComplete="off"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-2">
                      <Switch
                        id="kostnadsfri-other-paths"
                        checked={showOtherPaths}
                        onCheckedChange={setShowOtherPaths}
                      />
                      <Label htmlFor="kostnadsfri-other-paths" className="text-sm">
                        Visa övriga pathar
                      </Label>
                    </div>
                    {(hasActiveTableFilters || rowFilter.trim()) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                        onClick={clearTableFilters}
                      >
                        <X className="h-3.5 w-3.5" />
                        Rensa filter
                      </Button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <FilterChip
                    active={todayOnly}
                    onClick={() => setTodayOnly((value) => !value)}
                    title="Senast idag om raden har aktivitet, annars skickat idag"
                  >
                    Idag
                  </FilterChip>
                  <FilterChip disabled={!data.analytics.available} active={data.analytics.available && unikaGt0} onClick={() => setUnikaGt0((value) => !value)}>
                    Unika {">"} 0
                  </FilterChip>
                  <FilterChip
                    disabled={!data.analytics.available}
                    active={data.analytics.available && verifiedFilter === "gt0"}
                    onClick={() => setVerifiedFilter((value) => cycleCountFilter(value, "gt0"))}
                  >
                    Rätt lösenord {">"} 0
                  </FilterChip>
                  <FilterChip
                    disabled={!data.analytics.available}
                    active={data.analytics.available && verifiedFilter === "eq0"}
                    onClick={() => setVerifiedFilter((value) => cycleCountFilter(value, "eq0"))}
                  >
                    Rätt lösenord = 0
                  </FilterChip>
                  <FilterChip
                    disabled={!data.analytics.available}
                    active={data.analytics.available && startedFilter === "gt0"}
                    onClick={() => setStartedFilter((value) => cycleCountFilter(value, "gt0"))}
                  >
                    Till buildern {">"} 0
                  </FilterChip>
                  <FilterChip
                    disabled={!data.analytics.available}
                    active={data.analytics.available && startedFilter === "eq0"}
                    onClick={() => setStartedFilter((value) => cycleCountFilter(value, "eq0"))}
                  >
                    Till buildern = 0
                  </FilterChip>
                </div>
              </div>
              <DataState
                isEmpty={filteredRows.length === 0}
                emptyTitle={
                  rowFilter.trim() || hasActiveTableFilters ? "Inga träffar" : "Inga länkar ännu"
                }
                emptyDescription={
                  rowFilter.trim() || hasActiveTableFilters
                    ? "Ingen rad matchar sökningen eller filtren. Rensa för att se hela registret."
                    : showOtherPaths
                      ? "Ingen kostnadsfri-länk har besökts under perioden och ingen sida är sparad."
                      : "Inga registrerade inbjudningar. Slå på «Visa övriga pathar» för osparade adresser."
                }
                emptyIcon={Link2}
              >
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Företag / slug</TableHead>
                      <TableHead>Bransch</TableHead>
                      <TableHead>Path</TableHead>
                      <TableHead>Skickat</TableHead>
                      <TableHead>Mejltyp</TableHead>
                      <TableHead>Generering</TableHead>
                      <TableHead className="text-right" title={CONSENT_TITLE}>Besök</TableHead>
                      <TableHead className="text-right" title={CONSENT_TITLE}>Unika</TableHead>
                      <TableHead className="text-right">Rätt lösenord</TableHead>
                      <TableHead
                        className="text-right"
                        title="Klientrapporterat när kunden nått Alinas steg. Kan blåsas upp."
                      >
                        Wizard klar
                      </TableHead>
                      <TableHead
                        className="text-right"
                        title="Klientrapporterat när inloggnings-/registreringsrutan visats. Kan blåsas upp."
                      >
                        Inloggning
                      </TableHead>
                      <TableHead
                        className="text-right"
                        title="Räknas server-side när prompt-handoffen skapas efter inloggning — före buildern. Säger inte om en sajt faktiskt genererades."
                      >
                        Till buildern
                      </TableHead>
                      <TableHead>Senast</TableHead>
                      <TableHead>Snabbspår</TableHead>
                      <TableHead>Byggprojekt</TableHead>
                      <TableHead className="text-right">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRows.map((row) => (
                      <TableRow key={row.slug}>
                        <TableCell>
                          <p className="font-medium">
                            {row.kind === "skrap" ? "—" : (row.companyName ?? "—")}
                          </p>
                          <p className="text-muted-foreground font-mono text-xs">
                            /kostnadsfri/{row.slug}
                          </p>
                          <p className="text-muted-foreground text-xs">{row.contactEmail || "—"}</p>
                        </TableCell>
                        <TableCell>{row.industry || "Ej angiven"}</TableCell>
                        <TableCell>
                          <StatusBadge tone={KIND_TONE[row.kind]}>{KIND_LABEL[row.kind]}</StatusBadge>
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap">
                          <p>{formatDate(row.sentAt)}</p>
                          {row.source && (
                            <p className="text-muted-foreground text-[11px]">{row.source}</p>
                          )}
                        </TableCell>
                        <TableCell>
                          <StatusBadge tone={row.mailType === "unregistered" ? "off" : "ok"}>
                            {row.mailType === "text"
                              ? "Text"
                              : row.mailType === "animated"
                                ? "Animerat"
                                : "Ej registrerad"}
                          </StatusBadge>
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            tone={
                              row.generation.state === "succeeded"
                                ? (row.quickBuilder?.activated && row.quickBuilder.completedEdits < 1 ? "off" : "ok")
                                : row.generation.state === "failed"
                                  ? "warn"
                                  : "off"
                            }
                          >
                            {row.generation.state === "succeeded"
                              ? (row.quickBuilder?.activated
                                ? (row.quickBuilder.completedEdits >= 1 ? "Byggd" : "Grundversion sparad")
                                : "Genererad")
                              : row.generation.state === "in-progress"
                                ? "Pågår"
                                : row.generation.state === "failed"
                                  ? "Misslyckad"
                                  : row.generation.state === "not-started"
                                    ? "Ej startad"
                                    : "Okänd"}
                          </StatusBadge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCount(
                            data.analytics.available ? (row.stats?.visits ?? 0) : null,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCount(
                            data.analytics.available ? (row.stats?.uniqueVisitors ?? 0) : null,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCount(
                            data.analytics.available ? (row.stats?.verified ?? 0) : null,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCount(
                            data.analytics.available ? (row.stats?.wizardDone ?? 0) : null,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCount(
                            data.analytics.available ? (row.stats?.authShown ?? 0) : null,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCount(
                            data.analytics.available ? (row.stats?.started ?? 0) : null,
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs">
                          {formatTime(row.stats?.lastSeen)}
                        </TableCell>
                        <TableCell>
                          {data.analytics.available ? (
                            <details>
                              <summary className="cursor-pointer whitespace-nowrap">
                                Händelser ({Object.values(row.stats?.quick ?? EMPTY_QUICK_STATS).reduce((sum, n) => sum + n, 0)})
                              </summary>
                              <QuickCounts stats={row.stats?.quick ?? EMPTY_QUICK_STATS} />
                            </details>
                          ) : "—"}
                        </TableCell>
                        <TableCell className="text-xs">
                          {row.quickBuilder?.activated ? (
                            <>
                              <p>Aktiverat · {row.quickBuilder.completedEdits} {row.quickBuilder.completedEdits === 1 ? "kodändring" : "kodändringar"}</p>
                              {row.quickBuilder.mailMessageId && (
                                <p className="font-mono">Mejlkvitto {row.quickBuilder.mailMessageId}</p>
                              )}
                            </>
                          ) : row.quickBuilder ? "Ej aktiverat" : "Uppgift saknas"}
                        </TableCell>
                        <TableCell className="text-right">
                          {row.saved ? (
                            <StatusBadge tone={row.status === "expired" ? "warn" : "ok"}>
                              {row.status === "expired" ? "Utgången" : "Sparad"}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="off">Bara länk</StatusBadge>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </DataState>
            </SectionCard>

            <SectionCard
              title="Senaste händelser"
              description="Vem som gjorde vad, nyast först. E-post visas när besökaren var inloggad, annars IP-adress. Skräpsluggar märks som okänd path."
              icon={Eye}
            >
              <DataState
                isEmpty={visibleRecent.length === 0}
                emptyTitle="Inga händelser"
                emptyDescription={
                  showOtherPaths
                    ? "Ingen har besökt en kostnadsfri-länk under perioden."
                    : "Inga händelser för registrerade inbjudningar under perioden."
                }
                emptyIcon={Eye}
              >
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>När</TableHead>
                      <TableHead>Slug</TableHead>
                      <TableHead>Path</TableHead>
                      <TableHead>Händelse</TableHead>
                      <TableHead>Mejlkoppling</TableHead>
                      <TableHead>Besökare</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleRecent.map((row, index) => (
                      <TableRow key={`${row.at}-${row.slug}-${index}`}>
                        <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
                          {formatTime(row.at)}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{row.slug}</TableCell>
                        <TableCell>
                          <StatusBadge tone={KIND_TONE[row.kind]}>{KIND_LABEL[row.kind]}</StatusBadge>
                        </TableCell>
                        <TableCell>
                          <StatusBadge tone={EVENT_TONE[row.event]}>
                            {EVENT_LABEL[row.event]}
                          </StatusBadge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {row.mail ? (
                            <>
                              <p>{MAIL_STATUS_LABELS[row.mail.status]} · {row.mail.variant === "animated" ? "Animerat" : row.mail.variant === "text" ? "Text" : "Okänd variant"}</p>
                              <code>{row.mail.messageId}</code>
                            </>
                          ) : isQuickEvent(row.event) ? "Utan mejl-id · okänd källa" : "Saknar händelsekoppling"}
                        </TableCell>
                        <TableCell className="text-xs">
                          <p>{row.userEmail ?? row.ipAddress ?? "okänd"}</p>
                          {row.userAgent && (
                            <TechnicalDetails summary="Webbläsare">
                              <p className="text-muted-foreground max-w-[360px] font-mono text-[11px] break-words">
                                {row.userAgent}
                              </p>
                            </TechnicalDetails>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </DataState>
            </SectionCard>
          </>
        )}
      </DataState>
    </div>
  );
}
