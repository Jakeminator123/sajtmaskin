import {
  Activity,
  Blocks,
  CircleDollarSign,
  Coins,
  Compass,
  Database,
  FileText,
  Key,
  Layers,
  LayoutDashboard,
  LibraryBig,
  Link2,
  Users,
  type LucideIcon,
} from "lucide-react";

/**
 * What a section does to the system — rendered as a badge in the menu and on the
 * overview page so it is obvious where you only *look* and where you *change*.
 */
export type AdminSectionKind = "read" | "write" | "danger";

export interface AdminSection {
  /** Route href. Must match a real `page.tsx` under `src/app/admin/` (see admin-nav.test.ts). */
  href: string;
  /** Short Swedish menu label. */
  label: string;
  /** One-line description in plain Swedish — no jargon, no file paths. */
  description: string;
  icon: LucideIcon;
  kind: AdminSectionKind;
}

export const ADMIN_SECTION_KIND_LABEL: Record<AdminSectionKind, string> = {
  read: "Läser",
  write: "Ändrar",
  danger: "Kan radera",
};

/**
 * Single source of truth for the admin console navigation. The sidebar, the
 * overview page and the nav parity test all read this list — never a second
 * hand-maintained copy.
 */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    href: "/admin",
    label: "Översikt",
    description:
      "Läget just nu: databas, cache, miljö, senaste aktivitet, konton, nedladdningar, tratten till köp och creditköp.",
    icon: LayoutDashboard,
    kind: "read",
  },
  ...(process.env.NODE_ENV === "development" ? [{
    href: "/admin/alina", label: "Alina", description: "Ställ in Alinas scen, rörelser och röst i den lokala studion.",
    icon: LayoutDashboard, kind: "write" as const,
  }] : []),
  {
    href: "/admin/statistik",
    label: "Statistik",
    description: "Besök, nya användare och nya projekt över tid.",
    icon: Activity,
    kind: "read",
  },
  {
    href: "/admin/genereringar",
    label: "Genereringar",
    description: "Självkostnad, användardebitering och påslag per AI-generering.",
    icon: Coins,
    kind: "write",
  },
  {
    href: "/admin/priser",
    label: "Priser",
    description: "Domänpåslag, creditpriser och avräkningsregeln för genereringar.",
    icon: CircleDollarSign,
    kind: "write",
  },
  {
    href: "/admin/kostnadsfri",
    label: "Kostnadsfri",
    description: "Kampanjmejlens register, besök och tratt. Klassiska länkar med lösenord skapas också här.",
    icon: Link2,
    kind: "write",
  },
  {
    href: "/admin/anvandare",
    label: "Användare",
    description: "Sök konton, skapa testanvändare och tilldela krediter. Radera oanvända konton.",
    icon: Users,
    kind: "danger",
  },
  {
    href: "/admin/data",
    label: "Data & lagring",
    description: "Innehåll i databasen, cache och uppladdade filer. Städning finns här.",
    icon: Database,
    kind: "danger",
  },
  {
    href: "/admin/miljo",
    label: "Miljö",
    description: "Nycklar, integrationer och kopplingen till Vercel.",
    icon: Key,
    kind: "read",
  },
  {
    href: "/admin/loggar",
    label: "Loggar",
    description: "Lokal körningslogg (bara i dev) och sparade promptar.",
    icon: FileText,
    kind: "read",
  },
  {
    href: "/admin/byggblock",
    label: "Byggblock",
    description: "Alla byggblock: vad de levererar, hur de väljs, vilka som utesluter varandra och senaste provet.",
    icon: Blocks,
    kind: "read",
  },
  {
    href: "/admin/alina-bibliotek",
    label: "Alinas bibliotek",
    description:
      "Prova hur Alina letar bland byggblocken och lägger upp en skiss, steg för steg, innan riktiga sidan byggs.",
    icon: LibraryBig,
    kind: "write",
  },
  {
    href: "/admin/promptatlas",
    label: "Promptatlas",
    description:
      "Kodmodellens systemprompt per scaffold, variant och look, och vem som bestämmer integrationer, hero och typsnitt.",
    icon: Compass,
    kind: "read",
  },
  {
    href: "/admin/grundval",
    label: "Byggets grundval",
    description: "Vad varje bygge valde från start: scaffold, variant, look, sidor, byggblock, modellnivå och ingång.",
    icon: Layers,
    kind: "read",
  },
  {
    href: "/admin/atlas",
    label: "Styrkarta",
    description: "Allt som styr kundernas sajter: vad som får ändras, vad som är låst och varför, och aktuella värden.",
    icon: Compass,
    kind: "read",
  },
] as const;

/** Longest-prefix match so `/admin/data` wins over `/admin` on sub-paths. */
export function resolveActiveSection(pathname: string): AdminSection | undefined {
  const candidates = ADMIN_SECTIONS.filter(
    (section) => pathname === section.href || pathname.startsWith(`${section.href}/`),
  );
  return candidates.sort((a, b) => b.href.length - a.href.length)[0];
}
