import { Rocket } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { KOSTNADSFRI_STEP_EVENTS, type KostnadsfriStepEvent } from "@/lib/kostnadsfri/analytics-paths";
import {
  KOSTNADSFRI_FUNNEL_STEPS,
  type KostnadsfriFunnelGroup,
  type KostnadsfriFunnelStep,
  type KostnadsfriFunnelVariant,
  type KostnadsfriStepFunnel,
} from "@/lib/kostnadsfri/step-funnel-contract";
import { SectionCard, TechnicalDetails, formatCount } from "../ui-bits";
import { KostnadsfriFunnelDetailSection, KostnadsfriRegistrationSection } from "./kostnadsfri-funnel-detail";

const STEP_LABEL: Record<KostnadsfriFunnelStep, string> = {
  accepted: "Accepterade första mejl",
  opened: "Öppnade förslaget",
  answered: "Svarade på minst en fråga",
  pressedBuild: "Tryckte på Bygg vår sajt",
  buildStarted: "Bygget startade",
  firstBuildDone: "Första bygget klart",
  changedAgain: "Ändrade sajten igen",
  accountSaved: "Sparade kontot",
};

const STEP_EVENT_LABEL: Record<KostnadsfriStepEvent, string> = {
  alina: "Öppnade förslaget",
  "fraga1-besvarad": "Fråga 1 besvarad",
  "fraga1-hoppad": "Fråga 1 hoppad över",
  "fraga2-besvarad": "Fråga 2 besvarad",
  "fraga2-hoppad": "Fråga 2 hoppad över",
  "fraga3-besvarad": "Fråga 3 besvarad",
  "fraga3-hoppad": "Fråga 3 hoppad över",
  bygge: "Tryckte på Bygg vår sajt",
  byggstart: "Bygget startade",
};

const VARIANT_COLUMNS = [
  ["all", "Alla"],
  ["text", "Text"],
  ["animated", "Animerat"],
] as const satisfies ReadonlyArray<readonly [KostnadsfriFunnelVariant, string]>;

/** Count plus share of the same group's accepted mails; never of the previous step. */
function funnelCell(group: KostnadsfriFunnelGroup | undefined, step: KostnadsfriFunnelStep): string {
  const value = group?.counts[step] ?? null;
  if (value === null) return "—";
  const accepted = group?.counts.accepted ?? null;
  if (step === "accepted" || accepted === null || accepted <= 0) return formatCount(value);
  return `${formatCount(value)} (${Math.round((value / accepted) * 100)} %)`;
}

export function KostnadsfriStepFunnelCard({
  funnel,
  periodLabel,
}: {
  funnel: KostnadsfriStepFunnel;
  periodLabel: string;
}) {
  const byVariant = new Map(funnel.groups.map((group) => [group.variant, group]));
  const all = byVariant.get("all");
  const unknownBuildFacts = all?.buildFactsUnknown ?? 0;
  const builtWithoutSteps = all?.builtWithoutSteps ?? 0;

  return (
    <SectionCard
      title="Direktlänken från mejlet"
      description={`Mottagare vars första mejl hade direktlänken och accepterades av mejlservern, ${periodLabel}. Varje mottagare räknas en gång per steg.`}
      icon={Rocket}
    >
      {!funnel.available ? (
        <Alert variant="destructive">
          <AlertDescription>Stegen kunde inte läsas. De ska inte tolkas som noll.</AlertDescription>
        </Alert>
      ) : (
        <div className="space-y-4">
          {!funnel.complete && (
            <Alert>
              <AlertTitle>Stegen är avhuggna</AlertTitle>
              <AlertDescription>
                Perioden har fler steg än servern läser. Siffrorna är en undre gräns.
              </AlertDescription>
            </Alert>
          )}

          <Table aria-label="Direktlänkens steg">
            <TableHeader>
              <TableRow>
                <TableHead>Steg</TableHead>
                {VARIANT_COLUMNS.map(([variant, label]) => (
                  <TableHead key={variant} className="text-right">
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {KOSTNADSFRI_FUNNEL_STEPS.map((step) => (
                <TableRow key={step}>
                  <TableCell>{STEP_LABEL[step]}</TableCell>
                  {VARIANT_COLUMNS.map(([variant]) => (
                    <TableCell key={variant} className="text-right tabular-nums">
                      {funnelCell(byVariant.get(variant), step)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <Table aria-label="Frågorna, alla mejl">
            <TableHeader>
              <TableRow>
                <TableHead>Fråga (alla mejl)</TableHead>
                <TableHead className="text-right">Besvarade</TableHead>
                <TableHead className="text-right">Hoppade över</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {([1, 2, 3] as const).map((position) => {
                const question = all?.questions.find((row) => row.position === position);
                return (
                  <TableRow key={position}>
                    <TableCell>Fråga {position}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCount(question?.answered ?? null)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCount(question?.skipped ?? null)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          <div className="text-muted-foreground space-y-1 text-sm">
            <p>
              Procenten räknas mot Accepterade första mejl i samma kolumn, inte mot steget före.
            </p>
            <p>
              Öppnade förslaget kan bli för högt: länkskannrar som kör JavaScript räknas också.
              Svarade på minst en fråga och stegen efter kräver att en människa gör något.
            </p>
            <p>
              Svaren sparas när mottagaren trycker på Bygg vår sajt, så Svarade på minst en fråga
              ingår alltid i Tryckte på Bygg vår sajt.
            </p>
            <p>
              Första bygget klart räknas när byggaren har sparat det första gratis bygget som en ny
              version. Ändrade sajten igen räknas när minst två gratis byggen har sparats.
            </p>
            <p>
              Sparade kontot betyder att kampanjkontot har sparats till kundens eget konto, oavsett
              när. Det räknas bara när byggprojektet hör till just det mejlet.
            </p>
            {builtWithoutSteps > 0 && (
              <p>
                {formatCount(builtWithoutSteps)} mottagare byggde utan direktlänkens byggstart, till
                exempel innan stegen fanns, och ingår inte i Första bygget klart, Ändrade sajten igen
                eller Sparade kontot.
              </p>
            )}
            {unknownBuildFacts > 0 && (
              <p>
                Bygguppgifter saknas för {formatCount(unknownBuildFacts)} mottagare, så Första bygget
                klart, Ändrade sajten igen och Sparade kontot är en undre gräns.
              </p>
            )}
          </div>

          {funnel.detail && <KostnadsfriFunnelDetailSection detail={funnel.detail} />}
          {funnel.registration && <KostnadsfriRegistrationSection registration={funnel.registration} />}

          <TechnicalDetails summary="Utan mejlkoppling och andra mejl">
            <Table aria-label="Utan mejlkoppling och andra mejl">
              <TableHeader>
                <TableRow>
                  <TableHead>Steg</TableHead>
                  <TableHead className="text-right">Andra mejl</TableHead>
                  <TableHead className="text-right">Utan mejlkoppling</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {KOSTNADSFRI_STEP_EVENTS.map((event) => (
                  <TableRow key={event}>
                    <TableCell>{STEP_EVENT_LABEL[event]}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCount(funnel.outsideCohort?.[event] ?? null)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCount(funnel.unlinked?.[event] ?? null)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-muted-foreground mt-2 text-xs">
              Andra mejl: påminnelser, mejl före perioden eller mejl utan direktlänk. Utan
              mejlkoppling: rader utan verifierat mejl-id, räknade per inbjudan.
            </p>
          </TechnicalDetails>
        </div>
      )}
    </SectionCard>
  );
}
