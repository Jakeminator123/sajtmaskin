import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DemoSession } from "./_components/demo-session";
import { getCurrentUserFromCookies } from "@/lib/auth/auth";
import "./demo.css";

export const metadata: Metadata = {
  title: "Byggdemo",
  robots: { index: false, follow: false },
};

export default async function DemoLayout({ children }: { children: ReactNode }) {
  if (process.env.VERCEL_ENV === "production") notFound();
  const owner = await getCurrentUserFromCookies();
  return <DemoSession ownerId={owner?.id ?? null}>{children}</DemoSession>;
}
