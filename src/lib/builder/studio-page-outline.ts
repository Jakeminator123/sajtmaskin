import { z } from "zod";

export const studioPageOutlineSchema = z.object({
  headline: z.string().trim().min(1).max(90),
  intro: z.string().trim().min(1).max(240),
  collectionTitle: z.string().trim().min(1).max(65),
  mode: z.enum(["comparison", "collection"]),
  items: z.array(z.object({
    name: z.string().trim().min(1).max(55),
    detail: z.string().trim().min(1).max(150),
  }).strict()).min(2).max(4),
}).strict().refine(({ items }) => new Set(items.map(({ name }) => name.toLocaleLowerCase("sv"))).size === items.length);

export type StudioPageOutline = z.infer<typeof studioPageOutlineSchema>;
