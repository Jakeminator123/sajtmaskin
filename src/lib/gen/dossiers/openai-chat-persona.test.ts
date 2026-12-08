// @vitest-environment node
/**
 * openai-chat keeps its route verbatim and its persona rewritable. The route
 * imports `./assistant-persona`, so every save that installs the
 * route must leave that module in the project too. These tests lock how a
 * version reaches that state, and what happens to a version built before the
 * persona file existed.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
}));

import { getPreGenerationContractsConfigFromManifest } from "@/lib/ai-models/load-manifest";
import { detectProjectProviderEvidence } from "@/lib/gen/contract/project-provider-evidence";
import {
  buildDossierIntegrationPlan,
  resolveExistingDossierCorePlan,
} from "@/lib/gen/contract/provider-compatibility";
import type { CodeFile } from "@/lib/gen/parser";
import { mergeGeneratedProjectFiles } from "@/lib/gen/stream/finalize-merge";
import { projectDossierIntegration } from "./integration";
import { getDossierById, getDossierFileContent } from "./registry";
import type { DossierEntry } from "./types";
import { resolveDossierIdsPresentInVersion } from "./version-presence";

const ROUTE_SOURCE = "components/api/chat/route.ts";
const PERSONA_SOURCE = "components/api/chat/assistant-persona.ts";
const ROUTE_PATH = "app/api/chat/route.ts";
const PERSONA_PATH = "app/api/chat/assistant-persona.ts";

function openaiChat(): DossierEntry {
  const entry = getDossierById("openai-chat");
  if (!entry) throw new Error("missing dossier openai-chat");
  return entry;
}

function canonical(manifestPath: string): string {
  const entry = openaiChat();
  const content = getDossierFileContent(entry.class, entry.id, manifestPath);
  if (content === null) throw new Error(`openai-chat:${manifestPath} is unreadable`);
  return content;
}

const LAYOUT = `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body>{children}</body>
    </html>
  );
}
`;
const DESIGN_PAGE = `export default function Page() {
  return (
    <main>
      <h1>Fiskboden</h1>
    </main>
  );
}
`;
const CHAT_PAGE = `import { ChatPanel } from "@/components/chat-panel";

export default function Page() {
  return (
    <main>
      <h1>Fiskboden</h1>
      <ChatPanel />
    </main>
  );
}
`;
const CHAT_PANEL = `"use client";

export function ChatPanel() {
  return <section aria-label="Chatt">Fråga oss</section>;
}
`;
const SITE_PERSONA = `export const ASSISTANT_SYSTEM_PROMPT: string =
  "Du är Fiskbodens assistent. Svara kort på svenska om öppettider och dagens fångst.";
`;

function designVersion(): CodeFile[] {
  return [
    { path: "app/layout.tsx", language: "tsx", content: LAYOUT },
    { path: "app/page.tsx", language: "tsx", content: DESIGN_PAGE },
  ];
}

/**
 * What an integrations build left behind before the persona file existed: the
 * self-contained route, and the `package.json` every saved version carries
 * with the dossier's SDK in it.
 */
function versionBuiltBeforePersona(): { olderRoute: string; previousFiles: CodeFile[] } {
  const olderRoute = canonical(ROUTE_SOURCE)
    .replace('import { ASSISTANT_SYSTEM_PROMPT } from "./assistant-persona";\n', "")
    .replace(
      "system: ASSISTANT_SYSTEM_PROMPT,",
      'system: "You are a helpful assistant for this site\'s visitors.",',
    );
  if (olderRoute.includes("assistant-persona")) {
    throw new Error("the older route must not import the persona file");
  }
  return {
    olderRoute,
    previousFiles: [
      {
        path: "package.json",
        language: "json",
        content: JSON.stringify({
          dependencies: { ai: "^6", "@ai-sdk/openai": "^3", "@ai-sdk/react": "^3" },
        }),
      },
      { path: "app/layout.tsx", language: "tsx", content: LAYOUT },
      { path: "app/page.tsx", language: "tsx", content: CHAT_PAGE },
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
      { path: ROUTE_PATH, language: "ts", content: olderRoute },
    ],
  };
}

/**
 * The two decisions production takes from the previous version before a merge:
 * orchestration filters the dossier selection, finalize names the cores to
 * freeze. Merging with any other pair locks a state no build produces.
 */
function plansForPreviousVersion(previousFiles: CodeFile[]) {
  const projectProviderEvidence = detectProjectProviderEvidence(
    previousFiles,
    getPreGenerationContractsConfigFromManifest().providerRules,
  );
  const selection = buildDossierIntegrationPlan({
    contracts: { dataMode: "unknown", integrations: [], envVars: [] },
    dossierSelection: {
      selected: [{ entry: openaiChat(), reason: "capability-match", configured: false }],
      poolSize: 0,
      byCapability: { "ai-chat": ["openai-chat"] },
    },
    projectFiles: previousFiles,
    projectProviderEvidence,
  });
  const existingCore = resolveExistingDossierCorePlan({
    contracts: [],
    projectFiles: previousFiles,
    projectProviderEvidence,
  });
  return { selection, existingCore };
}

function filesByPath(filesJson: string): Map<string, string> {
  return new Map((JSON.parse(filesJson) as CodeFile[]).map((file) => [file.path, file.content]));
}

describe("openai-chat: the verbatim route and its rewritable persona", () => {
  it("maps the two files to the paths the route's import expects", () => {
    const files = projectDossierIntegration(openaiChat()).files;
    const route = files.find((file) => file.path === ROUTE_SOURCE);
    const persona = files.find((file) => file.path === PERSONA_SOURCE);
    expect(route).toMatchObject({ outputPath: ROUTE_PATH, injectionMode: "verbatim" });
    expect(persona).toMatchObject({ outputPath: PERSONA_PATH, injectionMode: "rewritable" });
    expect(canonical(ROUTE_SOURCE)).toContain(
      'import { ASSISTANT_SYSTEM_PROMPT } from "./assistant-persona";',
    );
    expect(canonical(ROUTE_SOURCE)).toContain("system: ASSISTANT_SYSTEM_PROMPT,");
  });

  // The persona is not a `server` file: presence asks for every server file,
  // so a version built before the persona existed must still count as built.
  it("still counts a version built before the persona file as having the chat", () => {
    expect(
      resolveDossierIdsPresentInVersion([
        "app/layout.tsx",
        "app/page.tsx",
        "components/chat-panel.tsx",
        ROUTE_PATH,
      ]),
    ).toContain("openai-chat");
  });

  it("seeds the default persona when the integrations build emits the route without it", () => {
    const generatedFiles: CodeFile[] = [
      { path: "app/page.tsx", language: "tsx", content: CHAT_PAGE },
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
      { path: ROUTE_PATH, language: "ts", content: canonical(ROUTE_SOURCE) },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "openai-chat-persona-seed",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      previousFiles: designVersion(),
      resolvedScaffold: null,
      selectedDossiers: [openaiChat()],
    });

    const byPath = filesByPath(result.filesJson);
    // Seeded before the import check, so the route's import never gets a stub.
    expect(result.crossFileStubs).toEqual([]);
    expect(byPath.has("app/api/chat/assistant-persona.tsx")).toBe(false);
    expect(byPath.get(PERSONA_PATH)).toBe(canonical(PERSONA_SOURCE));
    expect(byPath.get(ROUTE_PATH)).toBe(canonical(ROUTE_SOURCE));
  });

  it("keeps the persona the model wrote and still restores the route", () => {
    const driftedRoute = canonical(ROUTE_SOURCE).replace(
      "system: ASSISTANT_SYSTEM_PROMPT,",
      'system: "You sell fish.",',
    );
    expect(driftedRoute).not.toBe(canonical(ROUTE_SOURCE));
    const generatedFiles: CodeFile[] = [
      { path: "app/page.tsx", language: "tsx", content: CHAT_PAGE },
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
      { path: ROUTE_PATH, language: "ts", content: driftedRoute },
      { path: PERSONA_PATH, language: "ts", content: SITE_PERSONA },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "openai-chat-persona-kept",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      previousFiles: designVersion(),
      resolvedScaffold: null,
      selectedDossiers: [openaiChat()],
    });

    const byPath = filesByPath(result.filesJson);
    expect(result.crossFileStubs).toEqual([]);
    expect(byPath.get(PERSONA_PATH)).toBe(SITE_PERSONA);
    expect(byPath.get(ROUTE_PATH)).toBe(canonical(ROUTE_SOURCE));
  });

  // Known limit, locked so nobody reads the persona as reaching sites that
  // already have the chat. Their route differs from today's catalog bytes and
  // the SDK in `package.json` proves the provider, so the dossier leaves the
  // selection (context only) and the existing core is frozen. Such a site
  // keeps its self-contained route and gets no persona file: nothing dangles,
  // and nothing is upgraded either.
  it("does not upgrade a version built before the persona file: the core is frozen as it is", () => {
    const { olderRoute, previousFiles } = versionBuiltBeforePersona();
    const { selection, existingCore } = plansForPreviousVersion(previousFiles);
    expect(selection.dossierSelection.selected).toEqual([]);
    expect(selection.decisions).toContainEqual(
      expect.objectContaining({
        dossierId: "openai-chat",
        disposition: "context-only",
        reasonCode: "existing-provider-core",
      }),
    );
    expect(existingCore.preservedDossiers.map((dossier) => dossier.id)).toEqual(["openai-chat"]);
    expect(existingCore.migrationRequired).toBe(false);
    // The model may still re-emit the route in today's shape; a frozen path
    // ignores it.
    const generatedFiles: CodeFile[] = [
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
      { path: ROUTE_PATH, language: "ts", content: canonical(ROUTE_SOURCE) },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "openai-chat-persona-frozen-core",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      previousFiles,
      resolvedScaffold: null,
      selectedDossiers: selection.dossierSelection.selected.map((selected) => selected.entry),
      preservedDossiers: existingCore.preservedDossiers,
    });

    const byPath = filesByPath(result.filesJson);
    expect(result.crossFileStubs).toEqual([]);
    expect(byPath.get(ROUTE_PATH)).toBe(olderRoute);
    expect(byPath.has(PERSONA_PATH)).toBe(false);
  });
});
