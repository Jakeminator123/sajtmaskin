import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createCustomerRegistryMcp } from "@/lib/shadcn/customer-registry-mcp";
import { readRegistryInstallation } from "@/lib/sajtmaskin-registry/installation";
import { consumeGatewayStream, type GatewayErrorKind } from "./gateway-response";
import { REGISTRY_ADVICE_MAX_ITEMS, registryItemIdSchema } from "./registry-advice-receipt";
import { parseOpenClawMessage } from "./text-field-actions";

const MAX_REPLY_CHARS = 15_000;
const UNVERIFIED_REPLY = "Jag kunde inte kontrollera registerposterna i den här jämförelsen. Försök igen, så jämför jag de poster som går att läsa.";
const REGISTRY_REFERENCE = /(?<![\p{L}\p{N}._@/-])@[\p{L}\p{N}_-]+\/[^\s`*[\]{}():;"'<>\\]+/gu;
const OPTION_LINE = /^[ \t]*\d+[.)][ \t]+/u;
const IMAGE_MARKUP = /!\[|<\s*img\b/iu;
const LOCAL_ADVICE = /^(?:\*\*)?(?:(?:egen lösning|eget förslag)\b|(?:(?:det (?:officiella|efterfrågade) )?registret|@(?:shadcn|sajtmaskin)(?:-registret)?)\s+(?:gick inte att nå|gav inga träffar|(?:är|verkar) (?:tillfälligt )?otillgängligt)|(?:the (?:requested )?registry|@(?:shadcn|sajtmaskin)) (?:is unavailable|returned no matches))/iu;
const TYPOGRAPHY_LINE = /^[ \t]*(?:\*\*)?TYPSNITT:(?:\*\*)?[ \t]*(.*)$/iu;
const FONT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u;
const availableRegistryItem = z.object({
  id: registryItemIdSchema,
  available: z.literal(true),
  title: z.string().optional(),
  description: z.string().optional(),
  previewImageUrl: z.string().optional(),
});

export type RegistryAdviceTypography = { headings?: string; body?: string };

function fontName(value?: string) {
  const firstFamily = value?.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
  return firstFamily && FONT_NAME.test(firstFamily) ? firstFamily : undefined;
}

function typographyAdvice(saved: RegistryAdviceTypography, suggested?: string) {
  const headings = fontName(saved.headings);
  const body = fontName(saved.body);
  const proposal = fontName(suggested);
  if (!headings && !body && !proposal) return null;
  const headingAdvice = headings
    ? `Behåll **${markdownText(headings)}** i menyrubrikerna.`
    : proposal ? `Prova **${markdownText(proposal)}** i menyrubrikerna.` : "";
  const bodyAdvice = body
    ? `Använd sajtens **${markdownText(body)}** för rätternas namn och priser.`
    : "Låt rätternas namn och priser följa sajtens brödtypografi.";
  return "### Typsnitt\n" + [headingAdvice, bodyAdvice].filter(Boolean).join(" ");
}

function optionId(line: string): string | null {
  const [wholeId, extra] = line.match(REGISTRY_REFERENCE) ?? [];
  // Match a whole token before validating it. A known prefix of an arbitrary
  // namespace, filename or nested path must never be treated as the exact ID.
  const id = wholeId?.replace(/[.!?,]+$/u, "");
  const parsed = registryItemIdSchema.safeParse(id);
  return parsed.success && !extra ? parsed.data : null;
}

function markdownText(value: string) {
  return value.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>]/g, "\\$&");
}

async function readProposedItems(itemIds: string[], signal: AbortSignal) {
  // Use the same MCP handler and schema as the native gateway. A linked local
  // transport avoids self-fetches and works on protected Preview deployments.
  const server = createCustomerRegistryMcp();
  const client = new Client({ name: "sajtmaskin-registry-advice", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await Promise.all(itemIds.map(async (id) => {
      try {
        const reply = await client.callTool({ name: "read_registry_item", arguments: { id } }, undefined, { signal });
        const parsed = availableRegistryItem.safeParse(reply.structuredContent);
        if (reply.isError || !parsed.success || parsed.data.id !== id) return null;
        const { title, description, previewImageUrl } = parsed.data;
        return {
          id,
          title: title ? markdownText(title) : null,
          description: description ? markdownText(description) : null,
          preview: previewImageUrl ?? null,
          sourceRevision: readRegistryInstallation(id)?.sourceRevision,
        };
      } catch {
        return null;
      }
    }));
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

type RegistryAdviceReply =
  | { content: string; itemIds: string[]; sourceRevisions?: Record<string, string> }
  | { gatewayError: GatewayErrorKind };

export async function readRegistryAdviceReply(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  typography?: RegistryAdviceTypography,
): Promise<RegistryAdviceReply> {
  const reader = body.getReader();
  let draft = "";
  let overflow = false;
  const gatewayError: { kind: GatewayErrorKind | null } = { kind: null };
  try {
    const summary = await consumeGatewayStream(reader, (event) => {
      if (event.type === "error") {
        gatewayError.kind = event.description.kind;
        return;
      }
      if (draft.length + event.text.length > MAX_REPLY_CHARS) overflow = true;
      if (!overflow) draft += event.text;
    });
    if (gatewayError.kind) return { gatewayError: gatewayError.kind };
    if (overflow || !summary.sawDoneMarker) return { content: UNVERIFIED_REPLY, itemIds: [] };
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const lines = parseOpenClawMessage(draft).visibleContent.split("\n");
  const fontLine = lines.map((line) => TYPOGRAPHY_LINE.exec(line)).find((line) => line !== null);
  const fontAdvice = typography ? typographyAdvice(typography, fontLine?.[1]) : null;
  const withTypography = (content: string) => [content, fontAdvice].filter(Boolean).join("\n\n");
  const content = lines.filter((line) => !TYPOGRAPHY_LINE.test(line)).join("\n").trim();
  const options = content.split("\n").filter((line) => OPTION_LINE.test(line));
  if (!content) return { content: withTypography(content), itemIds: [] };
  if (!content.match(REGISTRY_REFERENCE)) {
    const localAdvice = !IMAGE_MARKUP.test(content) && LOCAL_ADVICE.test(content);
    return { content: withTypography(localAdvice ? content : UNVERIFIED_REPLY), itemIds: [] };
  }
  const itemIds = options.map(optionId).filter((id): id is string => id !== null);
  if (itemIds.length === 0 || itemIds.length !== options.length ||
    itemIds.length > REGISTRY_ADVICE_MAX_ITEMS || itemIds.length !== new Set(itemIds).size) {
    return { content: withTypography(UNVERIFIED_REPLY), itemIds: [] };
  }
  const items = (await readProposedItems(itemIds, signal)).filter((item) => item !== null);
  if (items.length !== itemIds.length) return { content: withTypography(UNVERIFIED_REPLY), itemIds: [] };

  const verifiedOptions = items.map(({ id, title, description, preview }, index) => {
    const idLabel = "`" + id + "`";
    const header = title ? `**${title}** (${idLabel})` : idLabel;
    return [
      `${index + 1}. ${header}`,
      ...(description ? [`   ${description}`] : []),
      ...(preview ? [`   ![Förhandsbild för ${id}](${preview})`] : []),
    ].join("\n");
  });
  return {
    content: withTypography(["Här är alternativen jag kunde läsa i registret.", ...verifiedOptions].join("\n\n")),
    itemIds,
    sourceRevisions: Object.fromEntries(items.flatMap(({ id, sourceRevision }) =>
      sourceRevision ? [[id, sourceRevision]] : [])),
  };
}
