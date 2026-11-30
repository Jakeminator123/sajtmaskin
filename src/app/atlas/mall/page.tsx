import type { Metadata } from "next";
import { TemplateEditor } from "./template-editor";
import "./mall.css";

export const metadata: Metadata = { title: "Mallverkstad · Sajtmaskins atlas" };
export default async function TemplatePage({
  searchParams,
}: {
  searchParams: Promise<{ utkast?: string; resume?: string }>;
}) {
  const { utkast, resume } = await searchParams;
  const id = typeof utkast === "string" ? utkast : typeof resume === "string" ? resume : "";
  const draftId = /^[a-f\d-]{36}$/i.test(id) ? id : "egen";
  return (
    <TemplateEditor
      key={draftId}
      draftId={draftId}
      resume={typeof resume === "string" ? resume : undefined}
    />
  );
}
