import type { Metadata } from "next";
import type { ReactNode } from "react";
import { publicIndexRobots, publicPageAlternates } from "@/lib/public-canonical-url";
import { V0_CATEGORIES } from "@/lib/templates/template-data";

// The registry descriptions are short card copy (22–38 characters), too short for a meta
// description. The cards keep them; the meta description adds what the page offers.
const CATEGORY_META_SUFFIX =
  "Välj en mall som startpunkt eller beskriv med egna ord vad du vill skapa och fortsätt sedan i Sajtmaskins byggare.";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ type: string }>;
}): Promise<Metadata> {
  const { type } = await params;
  const category = V0_CATEGORIES[type];
  return {
    title: category?.title ?? "Templates",
    description: category ? `${category.description}. ${CATEGORY_META_SUFFIX}` : undefined,
    alternates: publicPageAlternates(`/category/${type}`),
    robots: { ...publicIndexRobots(), index: false },
  };
}

export default function CategoryLayout({ children }: { children: ReactNode }) {
  return children;
}
