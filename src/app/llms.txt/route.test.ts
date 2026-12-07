import { describe, expect, it } from "vitest";
import { CREDIT_PACKAGES } from "@/lib/billing/credit-packages";
import { PUBLIC_CANONICAL_ORIGIN } from "@/lib/public-canonical-url";
import { buildLlmsTxt, GET } from "./route";

describe("llms.txt", () => {
  it("describes the product, live credit packages and key canonical pages", async () => {
    const body = buildLlmsTxt();
    expect(body).toContain("Sajtmaskin är en svensk AI-hemsidebyggare");
    expect(body).toContain("Pretty Good B.V.");
    expect(body).toContain("En credit kostar 1 kr i Startpaketet, och större paket ger fler credits per krona.");
    expect(body).not.toContain("1 kr = 1 credit");
    for (const pkg of CREDIT_PACKAGES) {
      expect(body).toContain(`${pkg.name}: ${pkg.price} kr (${pkg.credits} credits`);
    }
    expect(body).toContain("- Storpaket: 720 kr (850 credits, 0,85 kr per credit · Spara 15 %)");
    expect(body).toContain(`${PUBLIC_CANONICAL_ORIGIN}/priser`);
    expect(body).toContain(`${PUBLIC_CANONICAL_ORIGIN}/skapa-hemsida`);
    // H25: tre gratis versioner, ett bygge och två ändringar, upp till Hög.
    expect(body).toContain("De tre första färdiga versionerna är gratis");
    expect(body).toContain("ett bygge och två ändringar, upp till nivån Hög");

    const response = GET();
    expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe(body);
  });
});
