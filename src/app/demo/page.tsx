import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BuilderLab } from "../builder-lab/_components/builder-lab";
import "../builder-lab/builder-lab.css";

export const metadata: Metadata = {
  title: "Byggdemo",
  robots: { index: false, follow: false },
};

export default function DemoPage() {
  if (process.env.VERCEL_ENV === "production") notFound();
  return <BuilderLab />;
}
