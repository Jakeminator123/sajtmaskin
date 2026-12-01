import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createCustomerRegistryMcp } from "@/lib/shadcn/customer-registry-mcp";

export const runtime = "nodejs";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function POST(request: Request) {
  const token = process.env.SAJTAGENT_SHADCN_MCP_TOKEN?.trim();
  if (!token) return new Response(null, { status: 404 });
  const supplied = request.headers.get("authorization");
  if (!supplied || !timingSafeEqual(digest(supplied), digest(`Bearer ${token}`))) {
    return new Response(null, { status: 401 });
  }

  const server = createCustomerRegistryMcp();
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
