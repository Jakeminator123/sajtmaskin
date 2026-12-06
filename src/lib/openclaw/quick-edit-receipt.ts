import { z } from "zod";

export const quickEditReceiptSchema = z.object({
  actionId: z.string().min(1).max(120),
  turnId: z.string().min(1).max(120).optional(),
  baseVersionId: z.string().min(1).max(200),
  baseFilesRevision: z.string().max(128).nullable().optional(),
  outcome: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("saved"),
      versionId: z.string().min(1).max(200),
      filesRevision: z.string().max(128).nullable().optional(),
      changedFiles: z.array(z.string().max(512)).max(50),
      previewError: z.string().max(2_000).optional(),
    }),
    z.object({
      status: z.enum(["rejected", "unknown"]),
      error: z.string().min(1).max(2_000),
    }),
  ]),
});

export type QuickEditReceipt = z.infer<typeof quickEditReceiptSchema>;

export function describeQuickEditReceipt(receipt: QuickEditReceipt): string {
  const { baseVersionId, outcome } = receipt;
  if (outcome.status !== "saved") {
    const summary = outcome.status === "unknown"
      ? `Sparstatus på ${baseVersionId} kunde inte bekräftas.`
      : `Snabbändringen på ${baseVersionId} genomfördes inte.`;
    return `${summary} ${outcome.error}`;
  }
  const preview = outcome.previewError ? " Förhandsvisningen kunde inte uppdateras." : "";
  const changed = outcome.changedFiles.length ? ` Ändrade filer: ${outcome.changedFiles.join(", ")}.` : "";
  return `Snabbändringen sparades från ${baseVersionId} som ${outcome.versionId}.${preview}${changed}`;
}
