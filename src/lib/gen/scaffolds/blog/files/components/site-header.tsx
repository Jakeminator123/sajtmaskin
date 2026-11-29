"use client";

import { Menu } from "lucide-react";
import Link from "next/link";

const navItems = [
  { label: "Start", href: "/" },
  { label: "Blogg", href: "/blog" },
];

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link href="/" className="font-semibold tracking-tight">
          Blogg
        </Link>

        <nav className="hidden items-center gap-7 md:flex">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <details className="md:hidden">
          <summary aria-label="Meny" className="inline-flex h-10 w-10 cursor-pointer list-none items-center justify-center rounded-full border [&::-webkit-details-marker]:hidden">
            <Menu aria-hidden="true" className="h-4 w-4" />
          </summary>
          <nav aria-label="Mobilmeny" className="absolute inset-x-0 top-full flex flex-col gap-3 border-y bg-background px-6 py-4">
            {navItems.map((item) => (
              <Link key={item.href} href={item.href} className="text-sm text-muted-foreground" onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}>
                {item.label}
              </Link>
            ))}
          </nav>
        </details>
      </div>
    </header>
  );
}

export default SiteHeader;
