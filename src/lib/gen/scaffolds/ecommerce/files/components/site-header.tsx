"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Menu, Search } from "lucide-react";
import { CartDrawer } from "./cart-drawer";

const navItems = [
  { label: "Hem", href: "/" },
  { label: "Produkter", href: "/products" },
  { label: "Demokorg", href: "/cart" },
  { label: "Kategorier", href: "/categories" },
  { label: "Om oss", href: "/#om" },
];

export function SiteHeader() {
  return (
    <header className="bg-background/90 sticky top-0 z-50 border-b backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link href="/" className="text-lg font-bold tracking-tight">
          [Butiksnamn]
        </Link>

        <nav className="hidden items-center gap-7 md:flex">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="text-muted-foreground hover:text-foreground text-sm transition-colors"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            className="hidden md:flex"
            disabled
            aria-label="Sök (inte anslutet)"
          >
            <Search className="h-4 w-4" />
          </Button>
          <CartDrawer />
          <details className="md:hidden">
            <summary aria-label="Meny" className="inline-flex h-10 w-10 cursor-pointer list-none items-center justify-center rounded-full border [&::-webkit-details-marker]:hidden">
              <Menu aria-hidden="true" className="h-4 w-4" />
            </summary>
            <nav aria-label="Mobilmeny" className="absolute inset-x-0 top-full flex flex-col gap-3 border-y bg-background px-6 py-4">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="text-muted-foreground text-sm"
                  onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

export default SiteHeader;
