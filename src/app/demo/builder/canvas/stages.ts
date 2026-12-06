export const stages = {
  prompt: {
    title: "Beställning",
    caption: "Prompt & byggval",
    column: 0,
    row: 0,
    owner: "src/lib/builder/composer-route.ts",
    detail:
      "En beställning av en ny sajt går till byggmotorn. I byggaren kan användaren också ange exempelvis sajttyp, stil och sidantal.",
  },
  agent: {
    title: "OpenClaw",
    caption: "Valfri sidogren",
    column: 0,
    row: 1,
    owner: "src/lib/openclaw/edit-system-prompt.ts",
    detail:
      "Sajtagenten kan diskutera idén och besvara frågor. Med rätt befogenhet kan den skicka en byggorder med start_build. Ordern går till samma byggmotor som en manuell beställning. Scaffold, variant och dossiers väljs där.",
  },
  hint: {
    title: "Förmatchning",
    caption: "Tidigt stilförslag",
    column: 1,
    row: 0,
    owner: "src/lib/api/engine/chats/create-chat-stream-post.ts",
    detail:
      "Init matchar råtexten mot en scaffold och en variant med nyckelord. Resultatet ger den eventuella serverbriefen designledtrådar. Den färdiga briefen kan senare ändra båda valen.",
  },
  brief: {
    title: "Deep Brief",
    caption: "Strukturerad JSON",
    column: 2,
    row: 0,
    owner: "src/lib/builder/site-brief-generation.ts",
    detail:
      "Klientens brief kan redan finnas före förmatchningen. Servern kan annars skapa en brief efter förmatchningen eller fortsätta med råtext.",
  },
  scaffold: {
    title: "Scaffold",
    caption: "Startfiler & kontrakt",
    column: 2,
    row: 1,
    owner: "src/lib/gen/orchestrate/resolve-base.ts",
    detail:
      "Byggmotorn väger råtext, förmågor och briefens sid- och domänsignaler. Den valda grundstrukturen bidrar med startfiler, en ruttstruktur och kvalitetskrav. Prova en annan grund och jämför följderna.",
  },
  pages: {
    title: "Sidor & media",
    caption: "Rubriker & placering",
    column: 1,
    row: 2,
    owner: "src/lib/gen/route-plan/route-plan-builder.ts",
    detail:
      "Ruttplanen väger ihop prompt, brief och scaffold. Briefen kan ange rubriker och bildmotiv. Här kan du skissa en placering för varje sektion före kodgenerering.",
  },
  dossiers: {
    title: "Dossiers",
    caption: "Funktionspaket",
    column: 0,
    row: 2,
    owner: "src/lib/gen/orchestrate/resolve-base.ts",
    detail:
      "Önskade funktioner matchas mot dossierregistret. Designsteget F2 kan använda gränssnittspaket och skjuta upp integrationer till F3. Ett dossierbeslut beskriver planerat arbete.",
  },
  variant: {
    title: "Variant",
    caption: "Form, färg & typ",
    column: 2,
    row: 2,
    owner: "src/lib/gen/orchestrate/scaffold-variant-resolver.ts",
    detail:
      "Den slutliga scaffolden avgör vilka varianter som finns. Briefens stilord och ton hjälper till att välja typsnitt, layoutmönster och visuella kännetecken.",
  },
  reference: {
    title: "Inspiration",
    caption: "En referensmall",
    column: 2,
    row: 3,
    owner: "src/lib/gen/scaffold-variants/template-inspiration.ts",
    detail:
      "Av variantens referenser väljs högst en berättigad sajt eller app. Matchningen väger prompt, brief och tillgängliga referenser. Mallens stillbild kan följa med som stilreferens.",
  },
  addendum: {
    title: "Addendum",
    caption: "Mallutdrag",
    column: 1,
    row: 3,
    owner: "src/lib/gen/scaffold-variants/variant-template-addendum.ts",
    detail:
      "Registrerade kodutdrag är knutna till inspirationsmallens arkivversion med SHA. Vid en giltig träff kan korta strukturutdrag följa med. En saknad eller inaktuell post lämnar utdragen tomma.",
  },
  package: {
    title: "Byggunderlag",
    caption: "BuildSpec & prompt",
    column: 0,
    row: 3,
    owner: "src/lib/gen/orchestrate/generation-package.ts",
    detail:
      "Rutter, kontrakt, dossierplan och designval samlas i byggunderlaget. Systempromptens budget avgör vilka delar som ryms. Den verkliga körningens källkvitto skrivs efter budgeteringen.",
  },
  code: {
    title: "Kodgenerering",
    caption: "Modellström",
    column: 0,
    row: 4,
    owner: "src/lib/gen/engine.ts",
    detail:
      "Byggmotorn skickar sitt sammanställda underlag till kodmodellen och strömmar status och filutdata till byggaren. Init använder POST /api/engine/chats/stream.",
  },
  verify: {
    title: "Verifiering",
    caption: "Filer & kontroller",
    column: 1,
    row: 4,
    owner: "src/lib/gen/stream/finalize-version/fast-path.ts",
    detail:
      "Finalize normaliserar filer och hanterar eventuella bilder. Preflight sätter ihop projektet och kontrollerar bland annat rutter och dossiers. En riskstyrd granskare kan begära rättning.",
  },
  preview: {
    title: "Förhandsvisning",
    caption: "Version & preview",
    column: 2,
    row: 4,
    owner: "src/lib/gen/preview/preview-session.ts",
    detail:
      "Efter godkänd kandidat sparas versionen. Preview-hosten förbereder och visar den sparade sajtversionen. Här slutar kartan över det första bygget.",
  },
} as const;
export type StageId = keyof typeof stages;

export function isStageId(value: unknown): value is StageId {
  return typeof value === "string" && Object.hasOwn(stages, value);
}
export const tour: readonly StageId[] = [
  "prompt",
  "hint",
  "brief",
  "scaffold",
  "pages",
  "dossiers",
  "variant",
  "reference",
  "addendum",
  "package",
  "code",
  "verify",
  "preview",
];
export const choiceStops: readonly StageId[] = ["scaffold", "pages", "dossiers", "variant"];
export const edges: { from: StageId; to: StageId; path: string; optional?: boolean }[] = [
  { from: "prompt", to: "hint", path: "M100 50H300" },
  { from: "prompt", to: "agent", path: "M100 50V150", optional: true },
  { from: "agent", to: "hint", path: "M100 150H300V50", optional: true },
  { from: "prompt", to: "brief", path: "M100 50V8H500V50", optional: true },
  { from: "hint", to: "brief", path: "M300 50H500", optional: true },
  { from: "hint", to: "scaffold", path: "M300 50V101H500V150", optional: true },
  { from: "brief", to: "scaffold", path: "M500 50V150", optional: true },
  { from: "scaffold", to: "dossiers", path: "M500 150V202H100V250" },
  { from: "scaffold", to: "pages", path: "M500 150V202H300V250" },
  { from: "scaffold", to: "variant", path: "M500 150V250" },
  { from: "variant", to: "reference", path: "M500 250V350", optional: true },
  { from: "reference", to: "addendum", path: "M500 350H300", optional: true },
  { from: "addendum", to: "package", path: "M300 350H100", optional: true },
  { from: "variant", to: "package", path: "M500 250V298H100V350" },
  { from: "dossiers", to: "package", path: "M100 250V350" },
  { from: "pages", to: "package", path: "M300 250V298H100V350" },
  { from: "package", to: "code", path: "M100 350V450" },
  { from: "code", to: "verify", path: "M100 450H300" },
  { from: "verify", to: "preview", path: "M300 450H500" },
];
