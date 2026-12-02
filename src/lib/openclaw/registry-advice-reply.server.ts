import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCustomerRegistryMcp } from "@/lib/shadcn/customer-registry-mcp";
import { consumeGatewayStream, type GatewayErrorKind } from "./gateway-response";
import { REGISTRY_ADVICE_MAX_ITEMS, registryItemIdSchema } from "./registry-advice-receipt";
import { parseOpenClawMessage } from "./text-field-actions";

const MAX_REPLY_CHARS = 15_000;
const UNVERIFIED_REPLY = "Jag kunde inte kontrollera registerposterna i den här jämförelsen. Försök igen, så jämför jag de poster som går att läsa.";
const REGISTRY_REFERENCE = /(?<![\p{L}\p{N}._@/-])@[\p{L}\p{N}_-]+\/[^\s`*[\]{}():;"'<>\\]+/gu;
const OPTION_LINE = /^[ \t]*\d+[.)][ \t]+/u;
const IMAGE_MARKUP = /!\[|<\s*img\b/iu;
const LOCAL_ADVICE = /(?<!\p{L})(?:egen|eget|egna|custom|your own|otillgänglig(?:t|a)?|unavailable|inga (?:passande|relevanta|matchande|träffar)|no (?:matching |relevant )?(?:results|matches)|kunde inte (?:läsa|nå|hitta))(?!\p{L})/iu;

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
        const item = reply.structuredContent;
        if (reply.isError || item?.id !== id || item.available !== true) return null;
        return {
          id,
          title: typeof item.title === "string" ? markdownText(item.title) : null,
          description: typeof item.description === "string" ? markdownText(item.description) : null,
          preview: typeof item.previewImageUrl === "string" ? item.previewImageUrl : null,
        };
      } catch {
        return null;
      }
    }));
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

type RegistryAdviceReply = { content: string; itemIds: string[] } | { gatewayError: GatewayErrorKind };

export async function readRegistryAdviceReply(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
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

  const content = parseOpenClawMessage(draft).visibleContent;
  const options = content.split("\n").filter((line) => OPTION_LINE.test(line));
  if (!content) return { content, itemIds: [] };
  if (!content.match(REGISTRY_REFERENCE)) {
    return { content: !IMAGE_MARKUP.test(content) && LOCAL_ADVICE.test(content) ? content : UNVERIFIED_REPLY, itemIds: [] };
  }
  const itemIds = options.map(optionId).filter((id): id is string => id !== null);
  if (itemIds.length === 0 || itemIds.length !== options.length ||
    itemIds.length > REGISTRY_ADVICE_MAX_ITEMS || itemIds.length !== new Set(itemIds).size) {
    return { content: UNVERIFIED_REPLY, itemIds: [] };
  }
  const items = (await readProposedItems(itemIds, signal)).filter((item) => item !== null);
  if (items.length !== itemIds.length) return { content: UNVERIFIED_REPLY, itemIds: [] };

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
    content: ["Här är alternativen jag kunde läsa i registret.", ...verifiedOptions].join("\n\n"),
    itemIds,
  };
}
