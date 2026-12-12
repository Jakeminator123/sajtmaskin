import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CAMPAIGN_REGISTER_INTENTS, type CampaignRegisterIntent } from "@/lib/kostnadsfri/campaign-account";
import { KOSTNADSFRI_FUNNEL_RETENTION_DAYS } from "@/lib/kostnadsfri/funnel-events";
import {
  KOSTNADSFRI_DETAIL_CTAS,
  KOSTNADSFRI_DETAIL_STAGES,
  kostnadsfriDetailPreviousStage,
  type KostnadsfriDetailCta,
  type KostnadsfriDetailRow,
  type KostnadsfriDetailStage,
  type KostnadsfriFunnelDetail,
  type KostnadsfriRegistrationCounts,
  type KostnadsfriRegistrationFunnel,
  type KostnadsfriRegistrationScope,
} from "@/lib/kostnadsfri/step-funnel-contract";
import { TechnicalDetails, formatCount } from "../ui-bits";

/**
 * Detaljtratten i kortet «Direktlänken från mejlet» (2026-12-08): steg till
 * steg, var mottagarna stannade, frågorna med tid till svar, engagemang,
 * knapptryck och samma tratt per kampanj, bransch och dag. Registreringen vid
 * åtgärd visas i en egen sektion (`KostnadsfriRegistrationSection`).
 */

const STAGE_LABEL: Record<KostnadsfriDetailStage, string> = {
  accepted: "Accepterade första mejl",
  clicked: "Klickade på länken",
  loaded: "Förslaget laddades",
  answered: "Svarade på eller hoppade över en fråga",
  pressedBuild: "Tryckte på Bygg vår sajt",
  buildStarted: "Bygget startade",
  versionSaved: "Bygget sparade en version",
  pageUsable: "Sidan går att använda (godkänd)",
  registerOpened: "Tryckte på Ladda ner, GitHub eller Publicera",
  accountSaved: "Registrerade sig (kontot sparat)",
};

/** Kortare rubriker för uppdelningstabellerna. */
const STAGE_SHORT: Record<KostnadsfriDetailStage, string> = {
  accepted: "Mejl",
  clicked: "Klick",
  loaded: "Laddat",
  answered: "Fråga",
  pressedBuild: "Bygg",
  buildStarted: "Start",
  versionSaved: "Sparad",
  pageUsable: "Användbar",
  registerOpened: "Åtgärd",
  accountSaved: "Konto",
};

const INTENT_LABEL: Record<CampaignRegisterIntent, string> = {
  download: "Ladda ner (ZIP och export)",
  github: "Exportera till GitHub",
  publish: "Publicera",
};

function RegistrationTable({ label, scope }: { label: string; scope: KostnadsfriRegistrationScope }) {
  const rows: Array<[string, KostnadsfriRegistrationCounts | null]> = [
    ...CAMPAIGN_REGISTER_INTENTS.map((intent): [string, KostnadsfriRegistrationCounts] => [
      INTENT_LABEL[intent],
      scope.byIntent[intent],
    ]),
    ["Åtgärd okänd", null],
    ["Alla åtgärder", scope.total],
  ];
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>{label}</TableHead>
          <TableHead className="text-right">Rutan öppnades</TableHead>
          <TableHead className="text-right">Registrerade sig</TableHead>
          <TableHead className="text-right">Åtgärden fortsatte</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(([rowLabel, counts]) => (
          <TableRow key={rowLabel}>
            <TableCell>{rowLabel}</TableCell>
            <TableCell className="text-right tabular-nums">{counts ? formatCount(counts.opened) : "—"}</TableCell>
            <TableCell className="text-right tabular-nums">
              {counts
                ? `${formatCount(counts.done)} (${percent(counts.done, counts.opened)})`
                : formatCount(scope.doneWithoutIntent)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {counts ? `${formatCount(counts.resumed)} (${percent(counts.resumed, counts.done)})` : "—"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Registreringen vid Ladda ner, GitHub och Publicera (ägarbeslut 2026-12-08). */
export function KostnadsfriRegistrationSection({ registration }: { registration: KostnadsfriRegistrationFunnel }) {
  return (
    <section aria-label="Registreringen" className="space-y-4">
      <h3 className="text-sm font-semibold">Registreringen vid Ladda ner, GitHub och Publicera</h3>
      {!registration.available && (
        <Alert>
          <AlertTitle>Registreringens steg kunde inte läsas</AlertTitle>
          <AlertDescription>Talen nedan är nollor tills läsningen fungerar.</AlertDescription>
        </Alert>
      )}
      {registration.available && !registration.complete && (
        <Alert>
          <AlertTitle>Registreringens steg är avhuggna</AlertTitle>
          <AlertDescription>Perioden har fler rader än servern läser. Siffrorna är en undre gräns.</AlertDescription>
        </Alert>
      )}
      <RegistrationTable label="Mejlets kampanjkonton" scope={registration.cohort} />
      <RegistrationTable label="Alla kampanjkonton" scope={registration.all} />
      <div className="text-muted-foreground space-y-1 text-sm">
        <p>
          Ett kampanjkonto per inbjudan, räknat en gång per steg och åtgärd. Procenten för Registrerade
          sig räknas mot Rutan öppnades, och Åtgärden fortsatte mot Registrerade sig. Exportera i
          versionshistoriken räknas som Ladda ner.
        </p>
        <p>
          Mejlets kampanjkonton är inbjudningar vars bygge hör till ett mejl i kohorten ovan. Alla
          kampanjkonton tar även med den klassiska vägen (länk och kod). Åtgärd okänd: webbläsaren hade
          inte kvar vad kunden tryckte på. Rader utan känt kampanjkonto:{" "}
          {formatCount(registration.unlinkedRows)}.
        </p>
      </div>
    </section>
  );
}

const CTA_LABEL: Record<KostnadsfriDetailCta, string> = {
  "cta-byggaren": "Öppna i byggaren (förslaget)",
  "cta-fortsatt": "Fortsätt i byggaren (förslaget)",
  "cta-ladda-ned": "Ladda ned sajten",
  "cta-projekt": "Öppna projektet",
  "cta-titta-forst": "Titta på utkastet först",
};

/** «12 s», «3 min 20 s», «1 h 5 min»; streck när mätning saknas. */
export function formatDurationMs(value: number | null): string {
  if (value === null) return "—";
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 60)} h`;
}

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)} %` : "—";
}

function BreakdownTable({ label, rows }: { label: string; rows: readonly KostnadsfriDetailRow[] }) {
  if (rows.length === 0) return <p className="text-muted-foreground text-sm">Inga mejl i perioden.</p>;
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>{label}</TableHead>
          {KOSTNADSFRI_DETAIL_STAGES.map((stage) => (
            <TableHead key={stage} className="text-right" title={STAGE_LABEL[stage]}>
              {STAGE_SHORT[stage]}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell>{row.label}</TableCell>
            {KOSTNADSFRI_DETAIL_STAGES.map((stage) => (
              <TableCell key={stage} className="text-right tabular-nums">
                {stage === "accepted"
                  ? formatCount(row.reached.accepted)
                  : `${formatCount(row.reached[stage])} (${percent(row.reached[stage], row.reached.accepted)})`}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function KostnadsfriFunnelDetailSection({ detail }: { detail: KostnadsfriFunnelDetail }) {
  const reached = detail.overall.reached;
  const engagement = detail.engagement;
  const engagementRows: Array<[string, string]> = [
    ["Besök mätta på förslaget", formatCount(engagement.visited)],
    ["Kom tillbaka minst 30 min senare", formatCount(engagement.revisited)],
    ["Median tid på förslaget (alla besök)", formatDurationMs(engagement.medianPageMs)],
    ["Median tid till Bygg vår sajt", formatDurationMs(engagement.medianToBuildClickMs)],
    ["Alinas röst spelades", formatCount(engagement.voicePlayed)],
    ["Stängde av rösten", formatCount(engagement.voiceOff)],
    ["Rösten gick inte att spela", formatCount(engagement.voiceFailed)],
    ["Tittade på utkastet mitt i frågorna", formatCount(engagement.peeked)],
    ["Bygg vår sajt gav fel", formatCount(engagement.buildClickFailed)],
    ["Öppnade byggaren", formatCount(engagement.builderVisited)],
    ["Median tid i byggaren", formatDurationMs(engagement.medianBuilderMs)],
    ["Bygget misslyckades", engagement.buildLogAvailable ? formatCount(engagement.buildFailed) : "—"],
    ["Median byggtid", engagement.buildLogAvailable ? formatDurationMs(engagement.medianBuildMs) : "—"],
  ];

  return (
    <section aria-label="Detaljtratten" className="space-y-4">
      <h3 className="text-sm font-semibold">Detaljtratten</h3>
      <p className="text-muted-foreground text-xs">
        Trattloggen sparas i {KOSTNADSFRI_FUNNEL_RETENTION_DAYS} dagar (två år). Klick, tider, röst
        och knapptryck täcker därför högst de senaste {KOSTNADSFRI_FUNNEL_RETENTION_DAYS} dagarna,
        även när perioden är Allt. Stegen i besöksstatistiken (frågornas utfall, trycket på Bygg
        vår sajt, byggstarten och registreringen) och svaren i förslaget raderas inte automatiskt.
      </p>
      {!detail.available && (
        <Alert>
          <AlertTitle>Trattloggen kunde inte läsas</AlertTitle>
          <AlertDescription>
            Klick, tider, röst och knapptryck saknas, till exempel innan migrationen är applicerad.
            Tratten nedan bygger då bara på serverns steg och byggfakta.
          </AlertDescription>
        </Alert>
      )}
      {detail.available && !detail.complete && (
        <Alert>
          <AlertTitle>Trattloggen är avhuggen</AlertTitle>
          <AlertDescription>Perioden har fler händelser än servern läser. Siffrorna är en undre gräns.</AlertDescription>
        </Alert>
      )}

      <Table aria-label="Steg för steg">
        <TableHeader>
          <TableRow>
            <TableHead>Steg</TableHead>
            <TableHead className="text-right">Nådde</TableHead>
            <TableHead className="text-right">Av steget före</TableHead>
            <TableHead className="text-right">Av accepterade</TableHead>
            <TableHead className="text-right">Stannade här</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {KOSTNADSFRI_DETAIL_STAGES.map((stage, index) => {
            const previousStage = kostnadsfriDetailPreviousStage(stage);
            const previous = previousStage ? reached[previousStage] : null;
            return (
              <TableRow key={stage}>
                <TableCell>{STAGE_LABEL[stage]}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(reached[stage])}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {previous === null ? "—" : percent(reached[stage], previous)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {index === 0 ? "—" : percent(reached[stage], reached.accepted)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(detail.stoppedAt[stage])}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Table aria-label="Frågorna i detalj">
        <TableHeader>
          <TableRow>
            <TableHead>Fråga</TableHead>
            <TableHead className="text-right">Visad</TableHead>
            <TableHead className="text-right">Besvarad</TableHead>
            <TableHead className="text-right">Hoppad över</TableHead>
            <TableHead className="text-right">Lämnade här</TableHead>
            <TableHead className="text-right">Median tid till svar</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {detail.questions.map((question) => (
            <TableRow key={question.position}>
              <TableCell>Fråga {question.position}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(question.shown)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(question.answered)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(question.skipped)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(question.leftHere)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatDurationMs(question.medianMs)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="grid gap-4 md:grid-cols-2">
        <Table aria-label="Engagemang">
          <TableHeader>
            <TableRow>
              <TableHead>Engagemang</TableHead>
              <TableHead className="text-right">Mottagare / tid</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {engagementRows.map(([label, value]) => (
              <TableRow key={label}>
                <TableCell>{label}</TableCell>
                <TableCell className="text-right tabular-nums">{value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Table aria-label="Knapptryck">
          <TableHeader>
            <TableRow>
              <TableHead>Knapp</TableHead>
              <TableHead className="text-right">Mottagare</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {KOSTNADSFRI_DETAIL_CTAS.map((cta) => (
              <TableRow key={cta}>
                <TableCell>{CTA_LABEL[cta]}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(detail.ctas[cta])}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <BreakdownTable label="Per kampanj" rows={detail.byCampaign} />
      <BreakdownTable label="Per bransch" rows={detail.byIndustry} />
      <TechnicalDetails summary="Per dag (mejlet accepterat, svensk tid)">
        <BreakdownTable label="Per dag" rows={detail.byDay} />
      </TechnicalDetails>

      <div className="text-muted-foreground space-y-1 text-sm">
        <p>
          Ett steg räknas som nått när mottagaren nått det eller ett senare steg. Undantagen är
          frågan, sparad version och användbar sida: bygget kräver inga svar, och knapparna Ladda
          ner, GitHub och Publicera finns också efter ett misslyckat bygge. De räknas bara när
          mottagaren nådde dem, och «av steget före» jämförs då med närmaste steg som krävs (för
          användbar sida: sparad version). Stannade här är det sista steget mottagaren nådde.
          Procenten i uppdelningarna räknas mot radens egna mejl.
        </p>
        <p>
          Sparad version är en version som AI-bygget gjorde efter byggstarten; sidan går att använda
          när en sådan version klarade granskningen och befordrades. Skissen och annan importerad
          HTML räknas aldrig.
          {!engagement.buildVersionsAvailable &&
            " Byggarens versioner kunde inte läsas: de två stegen bygger nu bara på genereringsloggen och godkända ändringar och är en undre gräns."}
        </p>
        <p>
          Klickade på länken räknar även länkskannrar. Förslaget laddades kräver att sidan körde i en
          webbläsare. Tider är synlig tid, mätt i webbläsaren.
        </p>
        <p>
          Kampanj är avsändarens kampanjetikett, annars utskicksflödet. Bransch är temat mottagaren
          mötte: mejlets eget, annars förslagets sparade tema, annars registrets branschetikett.
        </p>
        <p>
          Klick i perioden per miljö: produktion {formatCount(detail.clicksByEnv.production)},
          preview {formatCount(detail.clicksByEnv.preview)}, utveckling{" "}
          {formatCount(detail.clicksByEnv.development)}. Rader utanför kohorten:{" "}
          {formatCount(detail.outsideCohortRows)}.
        </p>
      </div>
    </section>
  );
}
