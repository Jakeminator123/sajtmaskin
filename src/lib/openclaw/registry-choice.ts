import { z } from "zod";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "./message-validation";

export const REGISTRY_CHOICES = {
  "@sajtmaskin/restaurant-menu-list": { title: "Meny som lista", section: "Meny", dataProps: [] },
  "@sajtmaskin/restaurant-menu-tabs": { title: "Meny med flikar", section: "Meny", dataProps: [] },
  "@sajtmaskin/saas-hero": { title: "Hero med produktöversikt", section: "Hero", dataProps: ["title"] },
  "@sajtmaskin/pricing-section": { title: "Prisdel med jämförelsekort", section: "Priser", dataProps: ["title", "tiers"] },
  "@sajtmaskin/faq-accordion": { title: "Vanliga frågor med utfällbara svar", section: "FAQ", dataProps: ["title", "items"] },
} as const;

export type RegistryChoiceId = keyof typeof REGISTRY_CHOICES;
export const registrySourceRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/);
const versionRevisionSchema = z.string().regex(/^[a-f0-9]{32}$/);
const registryRouteSchema = z.string().max(120).regex(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/);

export const registryChoiceBaseSchema = z.object({
  versionId: z.string().min(1).max(200),
  filesRevision: versionRevisionSchema,
  planRevision: registrySourceRevisionSchema,
});

export const acceptedRegistryChoiceSchema = registryChoiceBaseSchema.extend({
  itemId: z.enum(Object.keys(REGISTRY_CHOICES) as [RegistryChoiceId, ...RegistryChoiceId[]]),
  route: registryRouteSchema,
  section: z.enum(["Meny", "Hero", "Priser", "FAQ"]),
  sourceRevision: registrySourceRevisionSchema.optional(),
}).strict().refine(
  ({ itemId, section, sourceRevision }) =>
    REGISTRY_CHOICES[itemId].section === section && (section === "Meny" || Boolean(sourceRevision)),
);

export type AcceptedRegistryChoice = z.infer<typeof acceptedRegistryChoiceSchema>;
export type RegistryChoiceBase = z.infer<typeof registryChoiceBaseSchema>;

export function resolveRegistryChoiceRoutes(routes: readonly string[], preferMenu = false): string[] {
  const preferred = preferMenu ? ["/meny", "/menu", "/"] : ["/"];
  return [...new Set([...preferred, ...routes])]
    .filter((route) => routes.includes(route) && registryRouteSchema.safeParse(route).success);
}

export function filterRegistryChoices(
  ids: readonly string[],
  revisions?: Readonly<Record<string, string>>,
): RegistryChoiceId[] {
  return [...new Set(ids)].filter((id): id is RegistryChoiceId =>
    Object.hasOwn(REGISTRY_CHOICES, id) &&
    (revisions ? Object.hasOwn(revisions, id) : REGISTRY_CHOICES[id as RegistryChoiceId].section === "Meny"),
  );
}

export const registryCustomerRequestSchema = z.string().min(1).max(OPENCLAW_CHAT_MAX_CONTENT_CHARS);
export const registryImageRedactionsSchema = z.array(z.string().max(2048).url().regex(/^https?:\/\//i)).max(12);

export function registryChoiceCustomerOrder(choice: AcceptedRegistryChoice): string {
  const { title } = REGISTRY_CHOICES[choice.itemId];
  if (choice.section === "Meny") {
    return `Använd den valda menyn "${title}" på ${choice.route}. Ändra bara menysektionen. Behåll kundens maträtter, priser, typografi, palett och resten av sidan.`;
  }
  return `Använd registerblocket "${title}" i sektionen ${choice.section} på ${choice.route}. Monteringen ska använda kundens uppgifter. Behåll typografi, palett och resten av sidan.`;
}
