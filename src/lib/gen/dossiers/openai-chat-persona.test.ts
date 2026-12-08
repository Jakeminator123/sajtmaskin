// @vitest-environment node
/**
 * openai-chat keeps its route verbatim and its persona rewritable. The route
 * imports `./assistant-persona`, so every save that installs the
 * route must leave that module in the project too. These tests lock the three
 * ways a version reaches that state.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
}));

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

  it("upgrades a version built before the persona file in one pass: new route plus seeded persona", () => {
    // What an earlier integrations build left behind: the self-contained route.
    const olderRoute = canonical(ROUTE_SOURCE)
      .replace('import { ASSISTANT_SYSTEM_PROMPT } from "./assistant-persona";\n', "")
      .replace(
        "system: ASSISTANT_SYSTEM_PROMPT,",
        'system: "You are a helpful assistant for this site\'s visitors.",',
      );
    expect(olderRoute).not.toContain("assistant-persona");
    const previousFiles: CodeFile[] = [
      { path: "app/layout.tsx", language: "tsx", content: LAYOUT },
      { path: "app/page.tsx", language: "tsx", content: CHAT_PAGE },
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
      { path: ROUTE_PATH, language: "ts", content: olderRoute },
    ];
    const generatedFiles: CodeFile[] = [
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "openai-chat-persona-upgrade",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      previousFiles,
      resolvedScaffold: null,
      selectedDossiers: [openaiChat()],
    });

    const byPath = filesByPath(result.filesJson);
    expect(result.crossFileStubs).toEqual([]);
    expect(byPath.get(ROUTE_PATH)).toBe(canonical(ROUTE_SOURCE));
    expect(byPath.get(PERSONA_PATH)).toBe(canonical(PERSONA_SOURCE));
  });

  it("leaves an older built version alone on a design follow-up: old route, no dangling import", () => {
    const olderRoute = canonical(ROUTE_SOURCE)
      .replace('import { ASSISTANT_SYSTEM_PROMPT } from "./assistant-persona";\n', "")
      .replace(
        "system: ASSISTANT_SYSTEM_PROMPT,",
        'system: "You are a helpful assistant for this site\'s visitors.",',
      );
    const previousFiles: CodeFile[] = [
      { path: "app/layout.tsx", language: "tsx", content: LAYOUT },
      { path: "app/page.tsx", language: "tsx", content: CHAT_PAGE },
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
      { path: ROUTE_PATH, language: "ts", content: olderRoute },
    ];
    const generatedFiles: CodeFile[] = [
      { path: "components/chat-panel.tsx", language: "tsx", content: CHAT_PANEL },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "openai-chat-persona-preserved",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      previousFiles,
      resolvedScaffold: null,
      selectedDossiers: [],
      preservedDossiers: [openaiChat()],
    });

    const byPath = filesByPath(result.filesJson);
    expect(result.crossFileStubs).toEqual([]);
    expect(byPath.get(ROUTE_PATH)).toBe(olderRoute);
    expect(byPath.has(PERSONA_PATH)).toBe(false);
  });
});
