import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCustomerRegistryMcp } from "@/lib/shadcn/customer-registry-mcp";
import { consumeGatewayStream } from "./gateway-response";
import { REGISTRY_ADVICE_MAX_ITEMS } from "./registry-advice-receipt";
import { parseOpenClawMessage } from "./text-field-actions";

const MAX_REPLY_CHARS = 15_000;
const UNVERIFIED_REPLY = "Jag kunde inte kontrollera registerposterna i den här jämförelsen. Försök igen, så jämför jag de poster som går att läsa.";
// Match the entire ID, including any invalid suffix. A valid prefix inside a
// longer ID, URL or e-mail address is not a proposed registry item.
const ITEM_REFERENCE = /(?<![\p{L}\p{N}._@/-])@(?:shadcn|sajtmaskin)\/[a-zA-Z0-9][a-zA-Z0-9_-]*(?![\p{L}\p{N}_/@-])/gu;

function itemReferences(text: string): string[] {
  return [...new Set(text.match(ITEM_REFERENCE) ?? [])];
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
        return { id, preview: typeof item.previewImageUrl === "string" ? item.previewImageUrl : null };
      } catch {
        return null;
      }
    }));
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}

export async function readRegistryAdviceReply(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  let draft = "";
  let overflow = false;
  let gatewayError: string | null = null;
  try {
    const summary = await consumeGatewayStream(reader, (event) => {
      if (event.type === "error") {
        gatewayError = event.description.kind;
        return;
      }
      if (draft.length + event.text.length > MAX_REPLY_CHARS) overflow = true;
      if (!overflow) draft += event.text;
    });
    if (gatewayError) return { gatewayError };
    if (overflow || !summary.sawDoneMarker) return { content: UNVERIFIED_REPLY, itemIds: [] };
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const content = parseOpenClawMessage(draft).visibleContent;
  const itemIds = itemReferences(content);
  if (itemIds.length === 0) return { content, itemIds };
  if (itemIds.length > REGISTRY_ADVICE_MAX_ITEMS) return { content: UNVERIFIED_REPLY, itemIds: [] };
  const items = await readProposedItems(itemIds, signal);
  if (items.some((item) => item === null)) return { content: UNVERIFIED_REPLY, itemIds: [] };

  const previews = items.flatMap((item) => item?.preview ? [`![Förhandsbild för ${item.id}](${item.preview})`] : []);
  const answer = content.replace(/!\[[^\]\n]*\]\([^\n)]*\)/g, "").trim();
  const numberedOptions = answer.split("\n").filter((line) => /^\s*\d+[.)]\s/u.test(line));
  return {
    content: [answer, ...previews].join("\n\n"),
    itemIds: itemReferences(numberedOptions.join("\n")),
  };
}
