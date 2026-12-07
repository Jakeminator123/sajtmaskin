import { notFound } from "next/navigation";
import { alinaAudience } from "@/lib/avatar/alina-audience";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { readAlinaSpeechDay } from "@/lib/avatar/alina-speech-budget";

const usd = (cents: number) =>
  (cents / 100).toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " USD";

/** Who hosted speech serves (H30): admin always, then accounts and the mail link's visitors. */
function audienceText(): string {
  const audience = alinaAudience();
  const parts = ["admin", ...(audience.accounts ? ["inloggade konton"] : []),
    ...(audience.campaign ? ["mejllänkens besökare"] : [])];
  return parts.length === 1 ? "bara admin" : parts.join(", ");
}

export default async function AlinaAdminPage() {
  if (process.env.NODE_ENV !== "development" && !hostedAlina()) notFound();
  // H30: today's spoken replies for customers against the shared daily cap.
  const day = hostedAlina() ? await readAlinaSpeechDay() : null;
  return (
    <div className="space-y-3">
      {hostedAlina() ? (
        <p className="text-muted-foreground text-sm" data-testid="alina-speech-day">
          {day
            ? `Kundernas tal ${day.day} (UTC): ${usd(day.usedCents)} av ${usd(day.globalCents)}. ` +
              `${day.capped} konton och kampanjsidor har nått sitt tak (${usd(day.userCents)} per konto, ` +
              `${usd(day.campaignCents)} per kampanjsida). Publik: ${audienceText()}.`
            : "Dagens förbrukning för kundernas tal kunde inte läsas."}
        </p>
      ) : null}
      <iframe
        title="Regissörsvy för Alina"
        src="/video/alina/presenter-v2/SCEN/index.html?edit=1"
        allow="autoplay"
        className="h-[84dvh] w-full rounded-xl border border-white/10"
      />
    </div>
  );
}
