/**
 * Snabbspårets teman: tretton branschteman som täcker utskicksverktygets
 * branschregister (JakobScrape `schemas/branscher.json`, 53 etiketter), och det
 * neutrala temat `original`.
 *
 * Tema-id:na är desamma som mejlens visuella teman, så ett företag möter samma
 * känsla i mejlet och på förslaget. Här finns ingen egen branschlista:
 * etiketten kommer som fritext i `industry` och sorteras med nyckelord, och en
 * okänd etikett gissas aldrig. Nya förslag får aldrig det neutrala temat; det
 * finns kvar för att förslag som redan är sparade med det ska kunna visas.
 */

export const QUICK_THEME_IDS = [
  "bygg", "fastighet", "handel", "industri", "it", "kreativ", "mat",
  "natur", "original", "radgivning", "service", "transport", "utbildning", "vard",
] as const;

export type QuickThemeId = (typeof QUICK_THEME_IDS)[number];

export function isQuickThemeId(value: unknown): value is QuickThemeId {
  return QUICK_THEME_IDS.some((id) => id === value);
}

type Step = { title: string; description: string };

export type QuickTheme = {
  /** Kategori när branschetiketten saknas eller inte går att visa. */
  label: string;
  /** Menyns och sektionens namn för utbudet. */
  nav: string;
  section: string;
  action: string;
  /** Två rubriker per tema. `{namn}` byts mot företagets namn. */
  headings: readonly [string, string];
  /** Avslutar ingressen när verksamhetsbeskrivningen saknas. */
  lead: string;
  steps: readonly [Step, Step, Step];
  /** Två färgställningar: papper, bläck, dämpad text, linje, djup yta, accent, ljus accent. */
  palettes: readonly [readonly string[], readonly string[]];
  /** Rubrikens typsnitt och om rubriker sätts i versaler. */
  display: string;
  upper?: boolean;
  /** Dekoren i hjältebilden. Bara CSS, inga bilder. */
  pattern: string;
};

const serif = 'Georgia,"Iowan Old Style","Palatino Linotype","Times New Roman",serif';
const grotesk = '"Segoe UI","Helvetica Neue",Arial,sans-serif';
const poster = 'Impact,"Arial Narrow Bold","Haettenschweiler","Arial Black",sans-serif';
const rounded = '"Trebuchet MS","Segoe UI",Arial,sans-serif';
const mono = 'ui-monospace,"Cascadia Code",Consolas,"Courier New",monospace';

const serviceSteps = (first: string, last: string): QuickTheme["steps"] => [
  { title: "Hör av er", description: first },
  { title: "Få ett förslag", description: "Vi återkommer med ett upplägg och nästa steg." },
  { title: "Vi sätter igång", description: last },
];

export const QUICK_THEMES: Record<QuickThemeId, QuickTheme> = {
  bygg: {
    label: "Bygg & installation", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
    headings: ["Byggt för att\nhålla.", "Hantverk från\ngrunden."],
    lead: "med hantverket i centrum",
    steps: serviceSteps("Berätta vad som ska göras och när det passar.", "Arbetet planeras och utförs tillsammans med er."),
    palettes: [
      ["#f6f1e7", "#1d1a16", "#5d554a", "#dcd3c2", "#1d1a16", "#ac4e0c", "#f2b33d"],
      ["#f2f0ea", "#16202a", "#4f5a64", "#d3d6d6", "#16202a", "#a8480c", "#f0c14b"],
    ],
    display: poster, upper: true,
    pattern: "repeating-linear-gradient(135deg,var(--tint) 0 22px,transparent 22px 44px)",
  },
  fastighet: {
    label: "Fastigheter", nav: "Verksamhet", section: "Det här arbetar vi med.", action: "Se verksamheten",
    headings: ["Långsiktigt,\nmed omsorg.", "Värden som\nbestår."],
    lead: "med ett långsiktigt perspektiv",
    steps: serviceSteps("Berätta vad ni söker eller vill veta mer om.", "Vi tar nästa steg tillsammans."),
    palettes: [
      ["#f5f3ee", "#1c2530", "#56606b", "#d8d9d6", "#1c2530", "#846639", "#d9c39a"],
      ["#f3f1ec", "#202a26", "#55605a", "#d6d8d0", "#202a26", "#7b6b46", "#d5cba6"],
    ],
    display: serif,
    pattern: "linear-gradient(var(--tint) 2px,transparent 2px) 0 0/54px 68px,linear-gradient(90deg,var(--tint) 2px,transparent 2px) 0 0/54px 68px",
  },
  handel: {
    label: "Handel", nav: "Sortiment", section: "Det här hittar ni hos oss.", action: "Se sortimentet",
    headings: ["Rätt saker,\nnära till hands.", "Välkommen in\ntill oss."],
    lead: "med ett utbud valt med omsorg",
    steps: [
      { title: "Se utbudet", description: "Här presenterar vi det vi säljer." },
      { title: "Ställ en fråga", description: "Hör av er om ni undrar över något." },
      { title: "Handla", description: "Beställ eller kom förbi när det passar." },
    ],
    palettes: [
      ["#fbf6ee", "#2a211c", "#665a50", "#e3d8c9", "#2a211c", "#b23a2e", "#f1c9a5"],
      ["#f6f4ee", "#1f2a2c", "#566366", "#d8dcd6", "#1f2a2c", "#1f6f6b", "#bfe0d6"],
    ],
    display: rounded,
    pattern: "radial-gradient(circle at 12px 12px,var(--tint) 5px,transparent 6px) 0 0/36px 36px",
  },
  industri: {
    label: "Industri & teknik", nav: "Verksamhet", section: "Det här gör vi.", action: "Se verksamheten",
    headings: ["Precision i\nvarje led.", "Teknik som\nlevererar."],
    lead: "med teknik och precision i fokus",
    steps: serviceSteps("Beskriv behovet, volymen och tidsramen.", "Leveransen planeras tillsammans med er."),
    palettes: [
      ["#eff1f2", "#161b20", "#4d565f", "#cfd5d9", "#161b20", "#b34c16", "#f2c230"],
      ["#eef1ef", "#18211d", "#4e5a54", "#cdd6d0", "#18211d", "#2b7856", "#cfe36a"],
    ],
    display: poster, upper: true,
    pattern: "repeating-linear-gradient(60deg,var(--tint) 0 2px,transparent 2px 30px),repeating-linear-gradient(-60deg,var(--tint) 0 2px,transparent 2px 30px)",
  },
  it: {
    label: "IT & digitalt", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
    headings: ["Digitalt som\nbara fungerar.", "Från idé till\nfärdig lösning."],
    lead: "med teknik som gör vardagen enklare",
    steps: serviceSteps("Berätta om idén eller problemet ni vill lösa.", "Vi bygger, testar och levererar i tydliga steg."),
    palettes: [
      ["#f3f4f8", "#101426", "#4c5270", "#d5d8e6", "#101426", "#4b3fe0", "#8ee6d3"],
      ["#f1f5f6", "#0d1b21", "#48606a", "#cfdde1", "#0d1b21", "#0b7a86", "#b6f08a"],
    ],
    display: mono,
    pattern: "radial-gradient(circle at 2px 2px,var(--tint) 2px,transparent 3px) 0 0/26px 26px",
  },
  kreativ: {
    label: "Kreativ studio", nav: "Arbete", section: "Det här gör vi.", action: "Se vad vi gör",
    headings: ["Idéer som\nsyns.", "Form med en\ntanke bakom."],
    lead: "med idé och form i fokus",
    steps: serviceSteps("Berätta om uppdraget och vad ni vill uppnå.", "Vi arbetar fram resultatet tillsammans med er."),
    palettes: [
      ["#fbf5ef", "#1f1722", "#62566a", "#e6dbe0", "#1f1722", "#c52f64", "#ffd166"],
      ["#f5f3fb", "#161629", "#56567a", "#dcdaee", "#161629", "#5b35d5", "#ff9e6d"],
    ],
    display: serif,
    pattern: "conic-gradient(from 45deg at 50% 50%,var(--tint) 0 25%,transparent 0 50%,var(--tint) 0 75%,transparent 0) 0 0/72px 72px",
  },
  mat: {
    label: "Mat & upplevelser", nav: "Utbud", section: "Det här bjuder vi på.", action: "Se vårt utbud",
    headings: ["Smaker att\nlängta till.", "Välkommen\ntill bords."],
    lead: "med gästen i centrum",
    steps: [
      { title: "Se utbudet", description: "Här presenterar vi det vi erbjuder." },
      { title: "Hör av er", description: "Fråga gärna om bokning eller önskemål." },
      { title: "Välkommen", description: "Vi ser fram emot ert besök." },
    ],
    palettes: [
      ["#fbf4ea", "#2b1d16", "#6a574a", "#e7d8c5", "#2b1d16", "#a9441f", "#f0c987"],
      ["#f6f3e8", "#1f2a1f", "#566355", "#dadcc8", "#1f2a1f", "#4d6b2f", "#e9cf7a"],
    ],
    display: serif,
    pattern: "radial-gradient(circle at 50% 50%,transparent 20px,var(--tint) 21px 23px,transparent 24px 34px,var(--tint) 35px 36px,transparent 37px) 0 0/96px 96px",
  },
  natur: {
    label: "Natur & fritid", nav: "Verksamhet", section: "Det här gör vi.", action: "Se verksamheten",
    headings: ["Nära naturen,\nvarje dag.", "Ute i det\nfria."],
    lead: "med naturen som utgångspunkt",
    steps: serviceSteps("Berätta vad ni är intresserade av.", "Vi planerar resten tillsammans."),
    palettes: [
      ["#f4f3e9", "#1b2a20", "#52614f", "#d6dbc8", "#1b2a20", "#2f6b47", "#d9c56b"],
      ["#eef4f5", "#12262f", "#4a626c", "#cddde2", "#12262f", "#1c6b8a", "#f0c98a"],
    ],
    display: rounded,
    pattern: "repeating-radial-gradient(circle at 20% 110%,transparent 0 26px,var(--tint) 26px 28px)",
  },
  original: {
    label: "Företag", nav: "Verksamhet", section: "Det här gör vi.", action: "Se verksamheten",
    headings: ["Välkommen till\n{namn}.", "Det här är\n{namn}."],
    lead: "och finns här för er",
    steps: serviceSteps("Berätta vad ni behöver hjälp med.", "Vi tar nästa steg tillsammans."),
    palettes: [
      ["#f5f4f0", "#1b1d22", "#565a63", "#d9d9d4", "#1b1d22", "#2456c8", "#b9d2ff"],
      ["#f6f3ee", "#22201c", "#5f5a52", "#ddd7cc", "#22201c", "#1f6a5a", "#bfe3d4"],
    ],
    display: grotesk,
    pattern: "linear-gradient(120deg,var(--tint),transparent 62%),radial-gradient(circle at 82% 22%,var(--tint),transparent 46%)",
  },
  radgivning: {
    label: "Rådgivning", nav: "Tjänster", section: "Det här hjälper vi till med.", action: "Se våra tjänster",
    headings: ["Råd som gör\nskillnad.", "Klarhet inför\nvarje beslut."],
    lead: "med kunskap och ett tydligt arbetssätt",
    steps: serviceSteps("Berätta om läget och vad ni vill uppnå.", "Vi arbetar strukturerat mot målet."),
    palettes: [
      ["#f4f2ec", "#141d2b", "#515b6b", "#d5d6d2", "#141d2b", "#1d3f72", "#c8b27a"],
      ["#f3f1ee", "#231a1c", "#62565a", "#dad3d2", "#231a1c", "#6e2436", "#d6c08d"],
    ],
    display: serif,
    pattern: "repeating-linear-gradient(90deg,var(--tint) 0 1px,transparent 1px 16px)",
  },
  service: {
    label: "Service & trygghet", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
    headings: ["Ordning och\nreda.", "Trygg service\nnär det behövs."],
    lead: "med ordning och pålitlighet som grund",
    steps: serviceSteps("Berätta vad ni behöver hjälp med och hur ofta.", "Vi kommer överens om upplägget och startar."),
    palettes: [
      ["#f1f6f7", "#11242b", "#4a626a", "#cfe0e3", "#11242b", "#0f7a8a", "#a8e0d1"],
      ["#f3f4fa", "#151b34", "#525a7c", "#d6d9ea", "#151b34", "#2f46b8", "#f3c969"],
    ],
    display: grotesk,
    pattern: "linear-gradient(45deg,transparent 46%,var(--tint) 46% 54%,transparent 54%) 0 0/34px 34px",
  },
  transport: {
    label: "Fordon & transport", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
    headings: ["Hela vägen\nfram.", "Alltid på\nväg."],
    lead: "med fokus på att allt ska rulla",
    steps: serviceSteps("Berätta vad som ska göras, var och när.", "Vi planerar uppdraget och genomför det."),
    palettes: [
      ["#f3f3ef", "#16181c", "#51555c", "#d6d6d0", "#16181c", "#c8301f", "#f4cf3a"],
      ["#eff3f6", "#101c28", "#4a5b6b", "#cdd8e0", "#101c28", "#1763b8", "#f0b429"],
    ],
    display: poster, upper: true,
    pattern: "repeating-linear-gradient(0deg,var(--tint) 0 3px,transparent 3px 21px,var(--tint) 21px 22px,transparent 22px 46px)",
  },
  utbildning: {
    label: "Kompetens & utveckling", nav: "Tjänster", section: "Det här erbjuder vi.", action: "Se vad vi erbjuder",
    headings: ["Kunskap som\nväxer.", "Rätt kompetens\npå rätt plats."],
    lead: "med människor och lärande i fokus",
    steps: serviceSteps("Berätta om behovet och vilka det gäller.", "Vi lägger upp arbetet tillsammans."),
    palettes: [
      ["#fbf7ec", "#1e2233", "#5a5f74", "#e3ddca", "#1e2233", "#2f4bb0", "#f2c14e"],
      ["#f4f6ee", "#1d2a22", "#56645a", "#d7ddcb", "#1d2a22", "#2c7a52", "#f3b760"],
    ],
    display: rounded,
    pattern: "repeating-linear-gradient(0deg,transparent 0 31px,var(--tint) 31px 32px)",
  },
  vard: {
    label: "Hälsa & välmående", nav: "Tjänster", section: "Det här erbjuder vi.", action: "Se vad vi erbjuder",
    headings: ["Omsorg i\nvarje möte.", "Tid för\ndig."],
    lead: "med omtanke i varje möte",
    steps: [
      { title: "Hör av er", description: "Berätta vad ni önskar hjälp med." },
      { title: "Boka en tid", description: "Vi hittar en tid som passar." },
      { title: "Välkommen", description: "Vi tar hand om resten." },
    ],
    palettes: [
      ["#f8f3f0", "#2a2024", "#6a5a60", "#e7d9d8", "#2a2024", "#a8506a", "#f2cdbf"],
      ["#f1f6f3", "#16272a", "#4f6568", "#d2e0db", "#16272a", "#287a73", "#cfe8c9"],
    ],
    display: serif,
    pattern: "radial-gradient(ellipse at 30% 30%,var(--tint),transparent 58%),radial-gradient(ellipse at 76% 70%,var(--tint),transparent 52%)",
  },
};

/** Systemtypsnitten har olika naturlig vikt; Impact och serifer sätts i normal. */
export function quickDisplayWeight(theme: QuickTheme): number {
  if (theme.display === poster || theme.display === serif) return 400;
  return theme.display === mono ? 600 : 700;
}

function plain(text: string): string {
  return text.toLocaleLowerCase("sv-SE").normalize("NFKD").replace(/\p{M}/gu, "").trim();
}

// Ordningen avgör: «IT – Infrastruktur/Säkerhet» är IT före bevakning,
// «Fastighetsservice/Städ» är service före fastigheter och «VVS/Energi» är
// bygg före energi. Engelska id:n kommer från wizardens taxonomi.
const INDUSTRY_RULES: ReadonlyArray<readonly [QuickThemeId, RegExp]> = [
  ["it", /^it\b|^tech$|programvara|mjukvara|webbutveckling|spelutveckling/],
  ["radgivning", /^konsult|^consulting$|ekonomi|redovisning|revision|juridik|finans|forsakring/],
  ["service", /fastighetsservice|\bstad\b|stadning|bevakning|^sakerhet|brandskydd/],
  ["fastighet", /^fastighet|^realestate$|investering|forvaltning|maklare/],
  ["natur", /sjofart|\bmarin|lantbruk|hast\b|\bsport|fritid|djurvard|veterinar/],
  ["bygg", /^bygg|snickeri|^el\b|vvs|^mark\b|tradgard|malare|maleri|plattsattning/],
  ["handel", /^handel|^retail$|^ecommerce$|e-handel|butik/],
  ["transport", /^fordon|transport|akeri|taxi|logistik|flyg|dronare|bilverkstad/],
  ["mat", /restaurang|^restaurant$|[ck]afe|catering|livsmedel|hotell|boende|event|turism|bageri|konditori/],
  ["vard", /frisor|skonhet|^vard|omsorg|halsa|^health$|life science|lakemedel|tandvard|massage/],
  ["utbildning", /utbildning|^education$|coaching|bemanning|rekrytering/],
  ["kreativ", /marknadsforing|kommunikation|foto|video|media|kultur|konst|design|arkitekt|^creative$/],
  ["industri", /^industri|tillverkning|^energi|miljo|uthyrning/],
];

/** `null` när etiketten saknas, är «Övrigt» eller inte känns igen. */
export function quickThemeForIndustry(industry: string | null | undefined): QuickThemeId | null {
  const label = plain(industry ?? "");
  if (!label || label === "ovrigt") return null;
  for (const [theme, rule] of INDUSTRY_RULES) if (rule.test(label)) return theme;
  return null;
}

/** Etiketten «IT – Webb/Utveckling» visas som «IT · Webb & utveckling». */
export function quickCategoryLabel(industry: string | null | undefined, theme: QuickThemeId): string {
  const label = (industry ?? "").replace(/\s+/g, " ").trim();
  if (!label || label.length > 60 || !/^[\p{L}\p{N} .&/–-]+$/u.test(label) || plain(label) === "ovrigt") {
    return QUICK_THEMES[theme].label;
  }
  return label.split(/\s+[–-]\s+/).map((group, groupIndex) => {
    const parts = group.split("/").map((part) => part.trim()).filter(Boolean);
    const words = parts.map((part, index) => {
      const keep = index === 0 || /^\p{Lu}{2,}/u.test(part);
      return keep ? part : part.charAt(0).toLocaleLowerCase("sv-SE") + part.slice(1);
    });
    const joined = words.length > 1 ? `${words.slice(0, -1).join(", ")} & ${words.at(-1)}` : (words[0] ?? "");
    return groupIndex === 0 ? joined : joined.charAt(0).toLocaleUpperCase("sv-SE") + joined.slice(1);
  }).filter(Boolean).join(" · ");
}

/** Etikettens delar som reservutbud: «Snickeri/Inredning» ger två rader. */
export function quickLabelParts(industry: string | null | undefined): string[] {
  const label = (industry ?? "").replace(/\s+/g, " ").trim();
  if (!label || label.length > 60 || !/^[\p{L}\p{N} .&/–-]+$/u.test(label) || plain(label) === "ovrigt") return [];
  const groups = label.split(/\s+[–-]\s+/);
  const specific = groups.at(-1) ?? "";
  const parts = specific.split("/").map((part) => part.trim()).filter((part) => part.length > 1);
  // «Handel – Detalj» säger mer som «Detalj» tillsammans med huvudordet.
  if (groups.length > 1 && parts.length === 1) return [`${groups[0]} · ${parts[0]}`];
  return parts.slice(0, 4);
}
