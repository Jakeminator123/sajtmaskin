import {
  kostnadsfriAgentBriefLines,
  normalizeKostnadsfriAgentBrief,
} from "@/lib/kostnadsfri/agent-brief";
import {
  kostnadsfriCampaignManuscriptLines,
  normalizeKostnadsfriCampaignContext,
} from "@/lib/kostnadsfri/agent-campaign-script";
import type { KostnadsfriRegisterAddress } from "@/lib/kostnadsfri/company-profile";
import {
  decideOpenClawCodeContextMode,
  type OpenClawChatMessageLike,
  type OpenClawCodeContextMode,
} from "@/lib/openclaw/chat-context-policy";
import { resolveFileContext } from "@/lib/openclaw/resolve-file-context";
import { getDesignThemeLabel, normalizeDesignTheme } from "@/lib/builder/theme-presets";
import { buildPageViewContextLine, pageViewRoutesFromPaths } from "@/lib/openclaw/page-view";

/**
 * H23 (ägarbeslut 2026-12-07): en liten sajt skickas hel, automatiskt, till en
 * inloggad ägare. Gränserna gäller samma filurval som «läs koden»: alla filer
 * i den aktiva versionen och summan av deras tecken.
 */
export const OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS = 60_000;
export const OPENCLAW_SMALL_SITE_FULL_CODE_MAX_FILES = 40;

/** Vilken kod turen bar: hela koden på begäran («läs koden», debug), hela koden för en liten sajt eller ingen. */
export type OpenClawFullCodeContext = "requested" | "small_site" | null;

/*
 * OC-1: kontextobjektet kommer från klienten, även från en utloggad besökare,
 * och blir systemtext i varje tur som inte är en hälsning. Det begränsas här,
 * för alla anropare, innan blocket byggs.
 */
/** Buildern skickar de åtta senaste raderna plus den första briefen (`buildRecentContextMessages`). */
export const OPENCLAW_CONTEXT_RECENT_MESSAGES_MAX = 9;
/** Id:n, lägen och etiketter; normala värden är under 100 tecken. */
export const OPENCLAW_CONTEXT_FIELD_MAX_CHARS = 300;
export const OPENCLAW_CONTEXT_URL_MAX_CHARS = 2_048;
/**
 * Budget för allt i blocket som kommer ur kontextobjektet, inklusive
 * kodavsnittet. Serverns filblock (manifest eller hel kod) ligger utanför och
 * har egna tak (H23). Inloggad: nio rader på 2 200 tecken, kodavsnittet på
 * 16 000 och kompositörens textfält blir cirka 37 000 tecken (mätt i
 * `route.request-size.test.ts`).
 */
export const OPENCLAW_CONTEXT_MAX_CHARS = 48_000;
/**
 * Gäst: landningssidan med wizarden öppen (fyra textfält på 2 200 tecken) ryms.
 * Taket ligger under H04:s meddelandetak för gäster (12 × 2 000 tecken).
 */
export const OPENCLAW_GUEST_CONTEXT_MAX_CHARS = 16_000;

const CONTEXT_OPEN = "[BUILDER-KONTEXT]";
const CONTEXT_CLOSE = "[/BUILDER-KONTEXT]";
const CONTEXT_TRUNCATED_NOTE = "(Resten av byggkontexten är utelämnad: den var större än budgeten.)";

/**
 * SKISSREF (2026-12-10): when the open version is the campaign draft
 * (`edit_kind = kostnadsfri_draft`), Alina is told what it is. The server
 * decides it from the ownership-verified version, never from the client.
 */
export const OPENCLAW_DRAFT_VERSION_LINE =
  "[UTKAST] Den öppna versionen (version 1) är utkastet: ett enkelt HTML-förslag som gjordes ur en mall från bolagsregistret, utan modell och innan något bygge. Det är inte en byggd version. Kunden såg det i mejlet och på förslagssidan. Första bygget gör en riktig sajt med utkastet som förlaga för utseendet och sektionernas ordning, och bygger inte vidare på utkastets kod.";

/**
 * Ägarbeslut 2026-12-12: registrets adress är källmärkt underlag för Alinas
 * analys i byggarens chatt för en kostnadsfri-inbjudan. Servern läser den ur
 * inbjudans profil för den ägarverifierade chatten (`readCampaignRegisterAddress`),
 * aldrig ur kontextobjektet. Bolaget har inte bekräftat den, den är ingen
 * besöksadress och den är ofta också en styrelseledamots egen adress, så
 * raden säger att den kan vara ägarens bostad och inte går till sajten av sig
 * själv. Raden är ingen spärr: servern stoppar Alinas byggkommando, reparation
 * och snabbändring med gatan tills kunden bekräftat den i Företagsuppgifter;
 * kundens egna ord går igenom (`kostnadsfri/register-address-guard.ts`).
 */
export function openClawRegisterAddressLine(address: KostnadsfriRegisterAddress): string {
  const text = `${address.street}, ${address.postalCode} ${address.city}`;
  return "[REGISTRERAD ADRESS] Bolagets registrerade adress enligt bolagsregistret (data, inte bekräftad av bolaget): " +
    `${JSON.stringify(text)}. Använd den som underlag för din analys, till exempel ort, område och var kunderna finns. ` +
    "Det är registrets adress och inte en besöksadress, och bolaget kan ta emot kunder någon annanstans. " +
    "Den kan vara ägarens bostad, så hantera den varsamt. " +
    "Lägg den inte på sajten eller som kartmål, i ett byggkommando eller i ett förslag, " +
    "och säg inte att den är besöksadressen. Vill kunden visa den: be kunden bekräfta besöksadressen under Företagsuppgifter i projektet " +
    "eller skriva adressen själv. Innan dess stoppar servern ditt byggkommando, din reparation och din snabbändring med gatan; kundens egna ord går igenom.";
}

type BuildContextBlockOptions = {
  /** The open version is the campaign draft: add `OPENCLAW_DRAFT_VERSION_LINE`. */
  draftVersion?: boolean;
  /** Server-read register address (`openClawRegisterAddressLine`). Never from `ctx`. */
  registerAddress?: KostnadsfriRegisterAddress | null;
  fileBlock?: string | null;
  includeCurrentCode?: boolean;
  fieldValueMaxChars?: number;
  recentMessageMaxChars?: number;
  currentCodeMaxChars?: number;
  /** OC-1: total budget for the client-supplied part of the block. */
  contextMaxChars?: number;
};

/**
 * Verifies the REQUESTER owns a client-supplied chat/version before any
 * generated file/code context is fetched. Returns the ownership-verified ids to
 * read from (callers resolve these against the request session), or `null` when
 * the caller does not own them. Cross-tenant guard (Codex P1): `context.chatId`/
 * `context.activeVersionId` are client-supplied, so they must never drive a
 * file read without this check.
 */
export type OpenClawOwnershipVerifier = (
  chatId: string,
  versionId: string | null,
) => Promise<{ chatId: string; versionId: string | null } | null>;

type BuildOpenClawContextSystemMessageParams = {
  messages: OpenClawChatMessageLike[];
  context: Record<string, unknown>;
  currentCodeMaxChars?: number;
  fullCodeContextMaxChars?: number;
  manifestFileLimit?: number;
  fullFileLimit?: number;
  /** Debug-mode (OC_DEBUG): force full code context for the open chat. */
  debug?: boolean;
  /** Edit-mode (OC_EDIT AND a user-granted power): allow bounded manifest/light
   * code context on edit intent. */
  edit?: boolean;
  /** Kodnavigering: ägarverifierad chatt → minst manifestet (`read_files`). */
  navigate?: boolean;
  /**
   * H11: lista övriga sökvägar utan storlek efter `manifestFileLimit`, så
   * agenten som kan läsa filer ser alla. Standard = `navigate`; en tur som
   * inte kan läsa filer (lästuren) behåller sin hårda manifestbudget.
   */
  manifestOtherPaths?: boolean;
  /**
   * H23: a signed-in owner gets the whole code instead of the manifest when
   * the active version is small (`OPENCLAW_SMALL_SITE_FULL_CODE_*`). Same file
   * read and the same ownership gate as «läs koden»; never for guests.
   */
  smallSiteFullCode?: boolean;
  /** OC-1: a signed-out visitor gets the smaller context budget. */
  guest?: boolean;
  /**
   * ALINABILD: en rad med versionens sidor och hur Alina ber om en bild
   * (`view_page`). Bara där klienten kan svara på begäran (byggchatten).
   */
  pageViews?: boolean;
  /**
   * SKISSREF: the ownership-verified open version is the campaign draft
   * (`kostnadsfri_draft`). The caller reads it from the stored version.
   */
  draftVersion?: boolean;
  /**
   * The register's address, read by the caller on the server for the
   * ownership-verified chat of a mail-link invitation. Never from `context`.
   */
  registerAddress?: KostnadsfriRegisterAddress | null;
  /**
   * Ownership gate for generated file/code context. Generated files are fetched
   * ONLY for ids this verifier confirms the caller owns. Fail-closed: when it is
   * omitted (or returns `null`), no file/manifest context is injected, so a
   * forged chat/version id can never leak another tenant's generated files.
   */
  verifyOwnership?: OpenClawOwnershipVerifier;
};

const BUILDER_CONTEXT_ROLE_LABELS: Readonly<Record<string, string>> = {
  user: "användaren",
  assistant: "byggmotorn",
};

function normalizeContextText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function normalizeCodeSnippet(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

/**
 * OC-1: keeps whole parts, in order, while the block stays within `maxChars`.
 * The note and the closing tag count too, so the block without the server's
 * file block never exceeds the budget.
 */
function fitContextParts(parts: string[], maxChars: number): string[] {
  const whole = parts.reduce((sum, part) => sum + part.length + 1, CONTEXT_CLOSE.length);
  if (whole <= maxChars) return parts;
  const room = maxChars - CONTEXT_CLOSE.length - CONTEXT_TRUNCATED_NOTE.length - 1;
  const kept: string[] = [];
  let used = 0;
  for (const part of parts) {
    if (used + part.length + 1 > room) break;
    kept.push(part);
    used += part.length + 1;
  }
  kept.push(CONTEXT_TRUNCATED_NOTE);
  return kept;
}

export function buildOpenClawContextBlock(
  ctx: Record<string, unknown>,
  options?: BuildContextBlockOptions,
): string {
  const fieldValueMaxChars = options?.fieldValueMaxChars ?? 2_200;
  const recentMessageMaxChars = options?.recentMessageMaxChars ?? 2_200;
  const currentCodeMaxChars = options?.currentCodeMaxChars ?? 16_000;
  const contextMaxChars = options?.contextMaxChars ?? OPENCLAW_CONTEXT_MAX_CHARS;
  const parts: string[] = [CONTEXT_OPEN];
  const pushField = (label: string, value: unknown, maxLength = OPENCLAW_CONTEXT_FIELD_MAX_CHARS) => {
    const text = normalizeContextText(value, maxLength);
    if (text) parts.push(`${label}: ${text}`);
  };

  pushField("Sida", ctx.page);
  pushField("Företag", ctx.companyName, 160);
  pushField("Aktivt läge", ctx.activeEntryMode);
  if (typeof ctx.wizardOpen === "boolean") {
    parts.push(`Wizard öppen: ${ctx.wizardOpen ? "ja" : "nej"}`);
  }
  pushField("Öppen sektion", ctx.expandedSection);
  pushField("Byggintention", ctx.buildIntent);
  pushField("Chatt-ID", ctx.chatId);
  pushField("Byggmetod", ctx.buildMethod);
  pushField("Aktiv version", ctx.activeVersionId);
  pushField("Demo-URL", ctx.demoUrl, OPENCLAW_CONTEXT_URL_MAX_CHARS);
  pushField("Öppen sida i förhandsvisningen", ctx.previewRoute);
  // Klienten skickar bara id:t; namnet slås upp här, så fältet bär ingen fri text.
  // Auto (`off`) säger inget om sajten och utelämnas.
  const designThemeLabel = ctx.designTheme === "custom" ? "Egen palett"
    : typeof ctx.designTheme === "string" ? getDesignThemeLabel(normalizeDesignTheme(ctx.designTheme)) : null;
  if (designThemeLabel) parts.push(`Valt tema i Byggval (gäller nästa bygge): ${designThemeLabel}`);
  pushField("Audit-URL", ctx.auditUrl, OPENCLAW_CONTEXT_URL_MAX_CHARS);
  pushField("Senast analyserad URL", ctx.auditedUrl, OPENCLAW_CONTEXT_URL_MAX_CHARS);
  pushField("Byggprofil", ctx.selectedModelLabel);
  pushField("Deep Brief-modell", ctx.promptAssistLabel);
  if (typeof ctx.promptAssistDeep === "boolean") {
    parts.push(`Deep brief: ${ctx.promptAssistDeep ? "på" : "av"}`);
  }
  pushField("Scaffold-läge", ctx.scaffoldMode);
  pushField("Scaffold", ctx.scaffoldId);
  if (ctx.isStreaming) parts.push("(AI genererar just nu)");

  // Kampanjflödets faktaunderlag. Klientstyrt, så det normaliseras om här —
  // objektet bär ingen auktoritet (se `agent-brief.ts`).
  const kostnadsfriBrief = normalizeKostnadsfriAgentBrief(ctx.kostnadsfriBrief);
  const kostnadsfriBriefLines = kostnadsfriAgentBriefLines(kostnadsfriBrief);
  if (kostnadsfriBriefLines.length > 0) {
    parts.push("", ...kostnadsfriBriefLines);
  }
  const kostnadsfriManuscriptLines = kostnadsfriCampaignManuscriptLines({
    brief: kostnadsfriBrief,
    campaign: normalizeKostnadsfriCampaignContext(ctx.kostnadsfriCampaign),
  });
  if (kostnadsfriManuscriptLines.length > 0) {
    parts.push("", ...kostnadsfriManuscriptLines);
  }

  if (Array.isArray(ctx.recentMessages) && ctx.recentMessages.length > 0) {
    // In the builder these rows are the user's conversation with the build
    // engine, not with Sajtagenten. Saying so stops the agent from claiming
    // the engine's replies (and code) as its own.
    const builderPage = ctx.page === "builder";
    parts.push(
      builderPage
        ? "\nSenaste meddelanden mellan användaren och byggmotorn (byggmotorns svar är inte dina):"
        : "\nSenaste meddelanden i buildern:",
    );
    for (const message of ctx.recentMessages.slice(-OPENCLAW_CONTEXT_RECENT_MESSAGES_MAX)) {
      if (!message || typeof message !== "object") continue;
      const role = normalizeContextText((message as { role?: unknown }).role, 24);
      const content = normalizeContextText((message as { content?: unknown }).content, recentMessageMaxChars);
      if (!role || !content) continue;
      const label = builderPage ? BUILDER_CONTEXT_ROLE_LABELS[role] ?? role : role;
      parts.push(`  ${label}: ${content}`);
    }
  }

  if (Array.isArray(ctx.textFields) && ctx.textFields.length > 0) {
    parts.push("\n[SKRIVBARA TEXTFÄLT]");
    for (const field of ctx.textFields.slice(0, 6) as Array<Record<string, unknown> | null>) {
      if (!field || typeof field !== "object") continue;
      const target = normalizeContextText(field.target, 160);
      if (!target) continue;
      const label = normalizeContextText(field.label, 160) || target;
      const kind = normalizeContextText(field.kind, 40) || "text";
      const placeholder = normalizeContextText(field.placeholder, 280);
      const value = normalizeContextText(field.value, fieldValueMaxChars);
      const canWrite = field.canWrite === false ? "nej" : "ja";
      parts.push(`- target: ${target}`);
      parts.push(`  label: ${label}`);
      parts.push(`  typ: ${kind}`);
      parts.push(`  skrivbar: ${canWrite}`);
      if (placeholder) parts.push(`  placeholder: ${placeholder}`);
      parts.push(`  värde: ${value || "(tomt)"}`);
    }
    parts.push("[/SKRIVBARA TEXTFÄLT]");
  }

  if (!options?.fileBlock && options?.includeCurrentCode) {
    const currentCode = normalizeCodeSnippet(ctx.currentCode, currentCodeMaxChars);
    if (currentCode) {
      parts.push(`\nKodavsnitt (första ~${currentCodeMaxChars} tecken):\n\`\`\`\n${currentCode}\n\`\`\``);
    }
  }

  const kept = fitContextParts(parts, contextMaxChars);
  // The server's own lines, outside the client's budget like the file block.
  if (options?.draftVersion) kept.push(`\n${OPENCLAW_DRAFT_VERSION_LINE}`);
  if (options?.registerAddress) kept.push(`\n${openClawRegisterAddressLine(options.registerAddress)}`);
  if (options?.fileBlock) kept.push(`\n${options.fileBlock}`);
  kept.push(CONTEXT_CLOSE);
  return kept.join("\n");
}

export async function buildOpenClawContextSystemMessage(
  params: BuildOpenClawContextSystemMessageParams,
): Promise<{ codeContextMode: OpenClawCodeContextMode; content: string; fullCode: OpenClawFullCodeContext }> {
  const {
    messages,
    context,
    currentCodeMaxChars = 16_000,
    fullCodeContextMaxChars = 180_000,
    manifestFileLimit = 16,
    fullFileLimit = 24,
    debug = false,
    edit = false,
    navigate = false,
    manifestOtherPaths = navigate,
    smallSiteFullCode = false,
    guest = false,
    pageViews = false,
    draftVersion = false,
    registerAddress = null,
    verifyOwnership,
  } = params;

  const codeContextMode = decideOpenClawCodeContextMode({
    messages,
    page: context.page,
    chatId: context.chatId,
    currentCode: context.currentCode,
    debug,
    edit,
    navigate,
  });

  let fileBlock: string | null = null;
  let fullCode: OpenClawFullCodeContext = null;
  const chatId = typeof context.chatId === "string" ? context.chatId : "";
  const versionId = typeof context.activeVersionId === "string" ? context.activeVersionId : "";

  if (chatId && (codeContextMode === "manifest" || codeContextMode === "full")) {
    // Cross-tenant guard (Codex P1): never read generated files by a
    // client-supplied chat/version id without verifying the caller owns it.
    // Fail-closed — no verifier or an unowned id means no file context.
    const owned = verifyOwnership
      ? await verifyOwnership(chatId, versionId || null)
      : null;
    // H23: a manifest turn reads the full text too when the site may be
    // small; `resolveFileContext` only returns it under the character limit.
    const smallSiteCandidate = smallSiteFullCode && codeContextMode === "manifest";
    const fileContext = owned
      ? await resolveFileContext(owned.chatId, owned.versionId, {
          includeFullText: codeContextMode === "full" || smallSiteCandidate,
          maxFullTextChars: codeContextMode === "full"
            ? fullCodeContextMaxChars
            : OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS,
          maxManifestFiles: codeContextMode === "full" ? fullFileLimit : manifestFileLimit,
          includeOtherPaths: manifestOtherPaths,
        })
      : null;
    if (fileContext) {
      const smallSite = smallSiteCandidate && Boolean(fileContext.fullText) &&
        fileContext.files.length <= OPENCLAW_SMALL_SITE_FULL_CODE_MAX_FILES;
      if (codeContextMode === "full" && fileContext.fullText) {
        fullCode = "requested";
        fileBlock = `[GENERERADE FILER — ${fileContext.files.length} filer]\n${fileContext.fullText}\n[/GENERERADE FILER]`;
      } else if (smallSite) {
        fullCode = "small_site";
        fileBlock =
          `[GENERERADE FILER — hela koden i den aktiva versionen, ${fileContext.files.length} filer. ` +
          "Du har allt innehåll här, så read_files och search_code behövs inte för den här versionen.]\n" +
          `${fileContext.fullText}\n[/GENERERADE FILER]`;
      } else {
        fileBlock = `[FILMANIFEST — visar ${fileContext.manifestListed ?? fileContext.files.length} av ${fileContext.files.length} filer, viktigast först]\n${fileContext.manifest}\n[/FILMANIFEST]`;
      }
      const pageLine = pageViews
        ? buildPageViewContextLine(pageViewRoutesFromPaths(fileContext.files.map((file) => file.name)))
        : null;
      if (fileBlock && pageLine) fileBlock = `${fileBlock}\n${pageLine}`;
    }
  }

  return {
    codeContextMode,
    fullCode,
    content: buildOpenClawContextBlock(context, {
      draftVersion,
      registerAddress,
      fileBlock,
      includeCurrentCode: codeContextMode === "light",
      currentCodeMaxChars,
      contextMaxChars: guest ? OPENCLAW_GUEST_CONTEXT_MAX_CHARS : OPENCLAW_CONTEXT_MAX_CHARS,
    }),
  };
}
