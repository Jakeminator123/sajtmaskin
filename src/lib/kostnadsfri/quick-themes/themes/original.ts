import { grotesk, serviceSteps } from "../fonts";
import { defineQuickTheme } from "../types";

/**
 * Det neutrala temat: företag vars bransch saknas, är «Övrigt» eller inte känns
 * igen (ägarbeslut D7, 2026-12-07). Ingen `match`, så det väljs bara som reserv.
 */
export default defineQuickTheme({
  id: "original",
  label: "Företag", nav: "Verksamhet", section: "Det här gör vi.", action: "Se verksamheten",
  headings: ["Välkommen till\n{namn}.", "Det här är\n{namn}."],
  lead: "och finns här för er",
  steps: serviceSteps("Berätta vad ni behöver hjälp med.", "Vi tar nästa steg tillsammans."),
  stepsHeading: "Så kommer vi vidare.",
  palettes: [
    ["#f5f4f0", "#1b1d22", "#565a63", "#d9d9d4", "#1b1d22", "#2456c8", "#b9d2ff"],
    ["#f6f3ee", "#22201c", "#5f5a52", "#ddd7cc", "#22201c", "#1f6a5a", "#bfe3d4"],
  ],
  display: grotesk,
  pattern: "linear-gradient(120deg,var(--tint),transparent 62%),radial-gradient(circle at 82% 22%,var(--tint),transparent 46%)",
});
