/**
 * H13: on a follow-up, server/shared dossier files reach the prompt as one
 * contract line instead of their body (`sections/dossiers.ts`). These tests
 * lock the two halves of that trade:
 * 1. every contract line says only what the installed file actually does;
 * 2. a follow-up version whose model output lacks those files still gets
 *    them, byte for byte, before the import check runs.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
}));

import { devLogAppend } from "@/lib/logging/dev-log";
import type { CodeFile } from "@/lib/gen/parser";
import { mergeGeneratedProjectFiles } from "@/lib/gen/stream/finalize-merge";
import {
  getFollowUpInstalledFileContract,
  INSTALLED_DOSSIER_FILE_CONTRACTS,
} from "./installed-file-contracts";
import { projectDossierIntegration } from "./integration";
import { getDossierById, getDossierFileContent } from "./registry";
import type { DossierEntry } from "./types";
import { applyDossierVerbatimPolicy, type VerbatimRestoreEvent } from "./verbatim-policy";

const rows = Object.entries(INSTALLED_DOSSIER_FILE_CONTRACTS).flatMap(([dossierId, files]) =>
  Object.entries(files).map(([manifestPath, line]) => ({ dossierId, manifestPath, line })),
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dossier(id: string): DossierEntry {
  const entry = getDossierById(id);
  if (!entry) throw new Error(`missing dossier ${id}`);
  return entry;
}

function integrationFile(entry: DossierEntry, manifestPath: string) {
  const file = projectDossierIntegration(entry).files.find((item) => item.path === manifestPath);
  if (!file) throw new Error(`${entry.id} has no file ${manifestPath}`);
  return file;
}

function canonical(entry: DossierEntry, manifestPath: string): string {
  const content = getDossierFileContent(entry.class, entry.id, manifestPath);
  if (content === null) throw new Error(`${entry.id}:${manifestPath} is unreadable`);
  return content;
}

function languageFor(path: string): CodeFile["language"] {
  return path.endsWith(".tsx") ? "tsx" : "ts";
}

describe("H13: installed dossier file contracts match the files they replace", () => {
  it("covers at least the resend route and the visitor-counter server side", () => {
    expect(rows.map((row) => `${row.dossierId}:${row.manifestPath}`)).toEqual(
      expect.arrayContaining([
        "resend-contact-form:components/api/contact/route.ts",
        "visitor-counter:components/api/visits/route.ts",
        "visitor-counter:components/lib/visits/server.ts",
        "visitor-counter:components/lib/visits/config.ts",
      ]),
    );
  });

  it.each(rows)(
    "H13: $dossierId $manifestPath is a readable server/shared verbatim file",
    ({ dossierId, manifestPath }) => {
      const entry = dossier(dossierId);
      const file = integrationFile(entry, manifestPath);
      // Only verbatim files are installed when missing AND restored when
      // drifted; a client or rewritable file must never lose its body.
      expect(["server", "shared"]).toContain(file.role);
      expect(file.injectionMode).toBe("verbatim");
      expect(canonical(entry, manifestPath).length).toBeGreaterThan(0);
    },
  );

  it.each(rows)(
    "H13: $dossierId $manifestPath contract line matches the installed code",
    ({ dossierId, manifestPath, line }) => {
      const entry = dossier(dossierId);
      const file = integrationFile(entry, manifestPath);
      const source = canonical(entry, manifestPath);

      // Route handlers: METHOD + path is this file's exported handler.
      const handlers = [...line.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) `(\/api\/[^`]+)`/g)];
      for (const [, method, path] of handlers) {
        expect(`app${path}/route.ts`).toBe(file.outputPath);
        expect(source).toMatch(new RegExp(`export async function ${method}\\b`));
      }

      // JSON body fields are read by the route.
      for (const [, body] of line.matchAll(/JSON `\{ ([^}]*) \}`/g)) {
        for (const field of body.split(",").map((item) => item.trim().replace(/\?$/, ""))) {
          expect(source).toMatch(new RegExp(`\\b${escapeRegExp(field)}\\b`));
        }
      }

      // Every non-200 status and every quoted code is answered by the route.
      for (const [, status] of line.matchAll(/`(\d{3}) \{/g)) {
        if (status !== "200") expect(source).toContain(`status: ${status}`);
      }
      for (const [literal] of line.matchAll(/"[a-z][a-z0-9-]*"/g)) {
        expect(source).toContain(literal);
      }

      // Module exports exist, and every manifest-exposed name of this file is named.
      const exportList = /exporting ((?:`[A-Za-z_$][\w$]*`(?:, )?)+)/.exec(line)?.[1] ?? "";
      const exported = [...exportList.matchAll(/`([A-Za-z_$][\w$]*)`/g)].map(([, name]) => name);
      for (const name of exported) {
        expect(source).toMatch(
          new RegExp(`export (?:async )?(?:function|const|interface|type|class) ${name}\\b`),
        );
      }
      const importSpec = `@/${file.outputPath.replace(/\.tsx?$/, "")}`;
      for (const expose of entry.exposes ?? []) {
        if (expose.import === importSpec) expect(exported).toContain(expose.name);
      }

      // "used by" names dossier files that really import this module.
      const usedBy = /used by ((?:`[^`]+`(?:, | and )?)+)/.exec(line)?.[1] ?? "";
      const basename = file.outputPath.replace(/\.tsx?$/, "").split("/").pop()!;
      for (const [, importerPath] of usedBy.matchAll(/`([^`]+)`/g)) {
        const importer = projectDossierIntegration(entry).files.find(
          (item) => item.outputPath === importerPath,
        );
        expect(importer, `${importerPath} belongs to ${dossierId}`).toBeDefined();
        expect(canonical(entry, importer!.path)).toMatch(
          new RegExp(`from ["'](?:${escapeRegExp(importSpec)}|\\./${escapeRegExp(basename)})["']`),
        );
      }

      // Components the line tells the model to use are the dossier's own.
      const exposedNames = new Set((entry.exposes ?? []).map((expose) => expose.name));
      for (const match of line.matchAll(/`<([A-Z]\w*) \/>`|render `([A-Z]\w*)`/g)) {
        const component = match[1] ?? match[2];
        expect(exposedNames.has(component!), component).toBe(true);
      }

      // A route line names its handlers; a module line names its exports.
      expect(handlers.length > 0 || exported.length > 0).toBe(true);
    },
  );
});

describe("H13: a follow-up version without the contract-lined files still gets them", () => {
  const PREVIOUS_PAGE = `export default function Page() {
  return (
    <main>
      <section id="kontakt">
        <h1>Kontakta oss</h1>
      </section>
    </main>
  );
}
`;
  const NEXT_PAGE = `import { ContactForm } from "@/components/contact-form";
import { VisitBeacon } from "@/components/visit-beacon";
import { VisitsSummary } from "@/components/visits-summary";

export default function Page() {
  return (
    <main>
      <VisitBeacon />
      <section id="kontakt">
        <h1>Kontakta oss</h1>
        <ContactForm />
      </section>
      <VisitsSummary />
    </main>
  );
}
`;
  // Model-written code that imports an installed module it never emitted.
  const VISITS_SUMMARY = `import { readVisitStats } from "@/lib/visits/server";

export async function VisitsSummary() {
  const stats = await readVisitStats();
  return <p>{stats.demo ? "Demo" : "Live"}</p>;
}
`;
  const LAYOUT = `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body>{children}</body>
    </html>
  );
}
`;

  it("H13: installs every contract-lined file and resolves the model's own import without a stub", () => {
    const selected = [
      dossier("resend-contact-form"),
      dossier("calcom-booking"),
      dossier("visitor-counter"),
      dossier("mailchimp-newsletter"),
    ];
    const previousFiles: CodeFile[] = [
      { path: "app/layout.tsx", language: "tsx", content: LAYOUT },
      { path: "app/page.tsx", language: "tsx", content: PREVIOUS_PAGE },
    ];
    // What the model emits under the follow-up prompt: its own page code plus
    // the verbatim bodies the prompt still carries. No contract-lined file.
    const promptBodies: CodeFile[] = selected.flatMap((entry) =>
      projectDossierIntegration(entry)
        .files.filter(
          (file) =>
            file.injectionMode === "verbatim" && !getFollowUpInstalledFileContract(entry.id, file),
        )
        .map((file) => ({
          path: file.outputPath,
          language: languageFor(file.outputPath),
          content: canonical(entry, file.path),
        })),
    );
    const generatedFiles: CodeFile[] = [
      { path: "app/page.tsx", language: "tsx", content: NEXT_PAGE },
      { path: "components/visits-summary.tsx", language: "tsx", content: VISITS_SUMMARY },
      ...promptBodies,
    ];
    for (const row of rows) {
      const outputPath = integrationFile(dossier(row.dossierId), row.manifestPath).outputPath;
      expect(generatedFiles.some((file) => file.path === outputPath)).toBe(false);
    }

    vi.mocked(devLogAppend).mockClear();
    const result = mergeGeneratedProjectFiles({
      chatId: "h13-installed-contracts",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      previousFiles,
      resolvedScaffold: null,
      selectedDossiers: selected,
    });

    // The planned installs are logged as such, never as files the model forgot.
    const logged = vi.mocked(devLogAppend).mock.calls.flatMap(([, event]) => {
      const payload = event as { type?: string; files?: VerbatimRestoreEvent[] };
      return payload.type === "dossier_verbatim_restored" ? (payload.files ?? []) : [];
    });
    for (const row of rows) {
      expect(logged).toContainEqual({
        path: integrationFile(dossier(row.dossierId), row.manifestPath).outputPath,
        dossierId: row.dossierId,
        reason: "verbatim_installed_by_contract",
      });
    }
    expect(logged.filter((file) => file.reason === "verbatim_file_missing_in_llm_output")).toEqual(
      [],
    );

    expect(result.incompleteFiles).toBeUndefined();
    expect(result.crossFileStubs).toEqual([]);
    const byPath = new Map(
      (JSON.parse(result.filesJson) as CodeFile[]).map((file) => [file.path, file.content]),
    );
    for (const row of rows) {
      const entry = dossier(row.dossierId);
      const outputPath = integrationFile(entry, row.manifestPath).outputPath;
      expect(byPath.get(outputPath), outputPath).toBe(canonical(entry, row.manifestPath));
    }
    // The model's import of an un-emitted module resolved to the installed file.
    expect(byPath.has("lib/visits/server.tsx")).toBe(false);
    expect(byPath.get("components/visits-summary.tsx")).toBe(VISITS_SUMMARY);
  });

  it("H13: only a follow-up install of a contract-lined file escapes the omission reason", () => {
    const selected = [dossier("resend-contact-form"), dossier("visitor-counter")];
    const reasonsFor = (followUp: boolean) =>
      new Map(
        applyDossierVerbatimPolicy({ llmFiles: [], selectedDossiers: selected, followUp }).restored.map(
          (event) => [`${event.dossierId}:${event.path}`, event.reason],
        ),
      );
    const followUp = reasonsFor(true);
    const firstBuild = reasonsFor(false);

    let contractLined = 0;
    let bodyInPrompt = 0;
    for (const entry of selected) {
      for (const file of projectDossierIntegration(entry).files) {
        if (file.injectionMode !== "verbatim") continue;
        const key = `${entry.id}:${file.outputPath}`;
        // A first build carried every body, so a missing file is an omission.
        expect(firstBuild.get(key), key).toBe("verbatim_file_missing_in_llm_output");
        if (getFollowUpInstalledFileContract(entry.id, file)) {
          contractLined += 1;
          expect(followUp.get(key), key).toBe("verbatim_installed_by_contract");
        } else {
          bodyInPrompt += 1;
          expect(followUp.get(key), key).toBe("verbatim_file_missing_in_llm_output");
        }
      }
    }
    expect(contractLined).toBeGreaterThan(0);
    expect(bodyInPrompt).toBeGreaterThan(0);
  });
});
