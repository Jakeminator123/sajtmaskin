import { BuilderPageClient } from "./BuilderPageClient";

export default function BuilderPage() {
  return <BuilderPageClient studioAvailable={process.env.VERCEL_ENV !== "production"} />;
}
