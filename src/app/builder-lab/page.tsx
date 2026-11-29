import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { BuilderLab } from "./_components/builder-lab";
import "./builder-lab.css";

export const metadata: Metadata = {
  title: "Builder-labb",
  robots: { index: false, follow: false },
};

type Params = Record<string, string | string[] | undefined>;

export default async function BuilderLabPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (process.env.VERCEL_ENV === "production") notFound();
  const params = await searchParams;
  if (params.demo === "1") return <BuilderLab />;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) value.forEach((item) => query.append(key, item));
    else if (value !== undefined) query.set(key, value);
  }
  query.delete("demo");
  query.set("ui", "studio");
  redirect(`/builder?${query}`);
}
