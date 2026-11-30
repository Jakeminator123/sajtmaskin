import { z } from "zod";
import { studioPageOutlineSchema } from "@/lib/builder/studio-page-outline";
import { applyFollowUp, createInitialVersion, type SiteVersion } from "./mock-data";
import { choicesFor } from "./studio-order";
import type { SiteType } from "./use-studio";

const shape = z.object({
  target: z.enum(["auto", "site", "app"]),
  theme: z.enum(["amber", "forest", "slate", "night"]),
  number: z.number().int().positive(),
  content: z.object({
    kind: z.enum(["custom", "cafe", "salon", "craft"]), brand: z.string(), city: z.string(),
    nav: z.array(z.string()), offerTitle: z.string(), booking: z.boolean(),
    hero: z.object({ eyebrow: z.string(), title: z.string(), lead: z.string(), cta: z.string(), secondary: z.string() }),
    offers: z.array(z.object({ name: z.string(), desc: z.string(), price: z.string() })),
    highlights: z.array(z.object({ title: z.string(), text: z.string() })),
    about: z.object({ title: z.string(), text: z.string() }),
    hours: z.array(z.object({ day: z.string(), time: z.string() })),
    contact: z.object({ address: z.string(), phone: z.string(), email: z.string() }),
  }).optional(),
  sketch: z.object({
    pageOutline: studioPageOutlineSchema.optional(),
    idea: z.string().min(1).max(8000), requests: z.array(z.string().max(8000)).max(160),
    headline: z.string().max(8000).optional(), access: z.enum(["open", "account"]).optional(),
    scaffold: z.object({ id: z.string().max(100), label: z.string().max(180) }).optional(),
    features: z.array(z.object({ id: z.string().max(100), label: z.string().max(180), status: z.string().max(400) })).max(64).optional(),
    design: z.object({
      id: z.string().max(100), scaffoldId: z.string().max(100), label: z.string().max(160),
      headingFont: z.string().max(100), bodyFont: z.string().max(100), dark: z.boolean(),
      colors: z.record(z.string(), z.string().max(256)),
    }).optional(),
  }),
});

const unavailableStorage = new Map<string, string>();

export function saveSketch(key: string, version: SiteVersion, target: SiteType) {
  const data = JSON.stringify({ target, theme: version.theme, number: version.number, sketch: choicesFor(version), content: version.content });
  try {
    sessionStorage.setItem(key, data);
    unavailableStorage.delete(key);
  } catch { unavailableStorage.set(key, data); }
}

export function readSketch(key: string) {
  return decodeSketch(sketchSnapshot(key));
}

export function clearSketch(key: string) {
  unavailableStorage.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* Storage can be disabled. */ }
}

export function sketchSnapshot(key: string) {
  try { return unavailableStorage.get(key) ?? sessionStorage.getItem(key); } catch { return null; }
}

export function decodeSketch(snapshot: string | null) {
  try {
    const saved = shape.safeParse(JSON.parse(snapshot ?? "null"));
    if (!saved.success) return null;
    const { sketch, theme, number, target, content } = saved.data;
    let version = createInitialVersion(sketch.idea, theme);
    if (content) version = { ...version, content };
    else {
      for (const note of sketch.requests) version = applyFollowUp(version, note, null);
      if (sketch.headline) version = applyFollowUp(version, sketch.headline, "hero", number, true);
    }
    return { target, version: { ...version, theme, id: `v${number}`, number, parentId: null, sketchChoices: sketch } };
  } catch { return null; }
}
