"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";

const OpenClawChat = dynamic(
  () => import("./OpenClawChat").then((m) => m.OpenClawChat),
  { ssr: false },
);

export function OpenClawChatLazy() {
  const pathname = usePathname();
  if (
    pathname === "/demo" || pathname?.startsWith("/demo/") ||
    pathname === "/atlas/chatt" || pathname === "/rosa" || pathname === "/builder-lab" ||
    pathname === "/alina" || pathname === "/alina/chatt" ||
    // The library lab has its own conversation with Alina; a second bubble would cover its cards.
    pathname === "/admin/alina-bibliotek"
  ) return null;
  return <OpenClawChat />;
}
