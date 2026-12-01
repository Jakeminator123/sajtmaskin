import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CodeFile } from "@/lib/gen/parser";
import fixture from "./fixtures/byggkvalitet/data.json";

type VersionReference = { id: string | null; fileRevision: string | null; replayFilesSha256?: string };

/** The DEV revision includes env.example. Only the code projection is distributed. */
export function readCustomerOrderVersion(ref: VersionReference): CodeFile[] {
  if (!ref.id || !ref.fileRevision || !ref.replayFilesSha256) throw new Error("Missing saved customer-order version");
  const filename = join(process.cwd(), "src/lib/gen/eval/fixtures/byggkvalitet/versions", ref.id + ".json");
  const files: CodeFile[] = JSON.parse(readFileSync(filename, "utf8"));
  const checksum = createHash("sha256").update(JSON.stringify(files)).digest("hex");
  if (checksum !== ref.replayFilesSha256) throw new Error("Unexpected replay files for " + ref.id);
  return files;
}

export function frozenFollowUpOrders() {
  return fixture.cases.flatMap((site) => {
    const rerun = site.runs.find((run) => run.id === "rerun");
    if (!rerun) return [];
    const versions: (VersionReference & { label: string; variant?: string })[] =
      rerun.outcomes.flatMap((outcome) => outcome.resultVersions);
    return site.orders.filter((order) => order.baseVersion !== null).map((order) => {
      const base = versions.find((version) => version.label === order.baseVersion);
      if (!base) throw new Error("Missing base for " + site.id + "/" + order.id);
      return {
        id: site.id + "-" + order.id,
        title: site.title,
        message: order.text,
        previousFiles: readCustomerOrderVersion(base),
        model: site.settings.model,
        scaffold: site.settings.scaffold,
        variant: base.variant ?? site.settings.variant,
      };
    });
  });
}
