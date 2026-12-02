import { z } from "zod";

export const RESTAURANT_MENU_CHOICES = {
  "@sajtmaskin/restaurant-menu-list": "Meny som lista",
  "@sajtmaskin/restaurant-menu-tabs": "Meny med flikar",
} as const;

export const REGISTRY_MENU_SECTION = "Meny";
const versionRevisionSchema = z.string().regex(/^[a-f0-9]{32}$/);
const planRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/);
const menuRouteSchema = z.string().max(120).regex(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/);

export const registryChoiceBaseSchema = z.object({
  versionId: z.string().min(1).max(200),
  filesRevision: versionRevisionSchema,
  planRevision: planRevisionSchema,
});

export const acceptedRegistryChoiceSchema = registryChoiceBaseSchema.extend({
  itemId: z.enum(["@sajtmaskin/restaurant-menu-list", "@sajtmaskin/restaurant-menu-tabs"]),
  route: menuRouteSchema,
  section: z.literal(REGISTRY_MENU_SECTION),
}).strict();

export type AcceptedRegistryChoice = z.infer<typeof acceptedRegistryChoiceSchema>;
export type RegistryChoiceBase = z.infer<typeof registryChoiceBaseSchema>;
export type RegistryMenuChoice = AcceptedRegistryChoice["itemId"];
export type RegistryMenuRoute = AcceptedRegistryChoice["route"];

export function resolveMenuChoiceRoutes(routes: readonly string[]): RegistryMenuRoute[] {
  return [...new Set(["/meny", "/menu", "/", ...routes])]
    .filter((route) => routes.includes(route) && menuRouteSchema.safeParse(route).success);
}

export function readRestaurantMenuChoices(text: string): RegistryMenuChoice[] {
  const ids = text.match(/(?<![a-zA-Z0-9._@/-])@sajtmaskin\/restaurant-menu-(?:list|tabs)(?![a-zA-Z0-9_/@-])/g) ?? [];
  return [...new Set(ids)].filter((id): id is RegistryMenuChoice => Object.hasOwn(RESTAURANT_MENU_CHOICES, id));
}

export function registryChoiceCustomerOrder(choice: AcceptedRegistryChoice): string {
  return `Använd den valda menyn "${RESTAURANT_MENU_CHOICES[choice.itemId]}" på ${choice.route}. Ändra bara menysektionen. Behåll kundens maträtter, priser, typografi, palett och resten av sidan.`;
}
