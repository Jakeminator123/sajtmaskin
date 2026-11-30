"use client";

import { toBuilderStartHref } from "@/lib/ads/ads-click-params";
import { useAuthStore } from "@/lib/auth/auth-store";
import { GUIDED_BUILD_SOURCE, guidedBuildChoicesSchema } from "./guided-build-choices";
import type { InitBuildChoices } from "./init-build-choices";

export type GuidedBuildInput = {
  prompt: string;
  choices: InitBuildChoices;
  dossierIds?: string[];
  variantId?: string;
};

export class GuidedBuildLoginRequired extends Error {
  readonly status = 401;
  constructor() {
    super("Logga in för att bygga din kundsajt. Dina val finns kvar här.");
  }
}

type BuildReceipt = { success?: boolean; projectId?: string; promptId?: string; chatId?: string; consumed?: boolean; error?: string };

// Only an acknowledged click in this tab may submit a paid generation on arrival.
// An ordinary URL or a reloaded tab can still review and submit the saved choices manually.
let pendingStart: { projectId: string; promptId: string } | null = null;
let attempt: { input: string; id: string; request?: Promise<string> } | null = null;

export function takeGuidedStart(projectId: string, promptId: string): boolean {
  if (pendingStart?.projectId !== projectId || pendingStart.promptId !== promptId) return false;
  pendingStart = null;
  attempt = null;
  return true;
}

async function createHandoff(prompt: string, choices: InitBuildChoices, attemptId: string, ownerId?: string): Promise<string> {
  const response = await fetch("/api/prompts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: GUIDED_BUILD_SOURCE, prompt, guidedBuild: { attemptId, ownerId, choices } }),
  });
  if (response.status === 401) throw new GuidedBuildLoginRequired();
  const receipt: BuildReceipt | null = await response.json().catch(() => null);
  if (attempt?.id !== attemptId) throw new Error("Dina byggval har ändrats. Bygg från det aktuella förslaget.");
  if (!response.ok || !receipt?.success || !receipt.projectId || !receipt.promptId) {
    throw new Error(receipt?.error || "Kunde inte öppna byggaren. Dina val finns kvar.");
  }
  const params = new URLSearchParams({
    project: receipt.projectId,
    source: GUIDED_BUILD_SOURCE,
    buildMethod: "freeform",
    buildIntent: choices.buildTarget === "app" ? "app" : "website",
  });
  if (receipt.chatId) {
    params.set("chatId", receipt.chatId);
    return "/builder?" + params.toString();
  }
  params.set("promptId", receipt.promptId);
  if (!receipt.consumed) {
    pendingStart = { projectId: receipt.projectId, promptId: receipt.promptId };
  }
  return toBuilderStartHref(params);
}

export async function startGuidedBuild(input: GuidedBuildInput): Promise<string> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Beskriv sajten innan du bygger.");
  const choices = guidedBuildChoicesSchema.parse({
    ...input.choices,
    ...(input.dossierIds ? { dossierIds: input.dossierIds } : {}),
    ...(input.variantId ? { variantId: input.variantId } : {}),
  });
  const ownerId = useAuthStore.getState().user?.id;
  const identity = JSON.stringify([ownerId, prompt, choices]);
  if (attempt?.input !== identity) {
    pendingStart = null;
    attempt = { input: identity, id: crypto.randomUUID() };
  }
  const current = attempt;
  current.request ??= createHandoff(prompt, choices, current.id, ownerId).catch((error: unknown) => {
    // A lost response can retry the same idempotent server transaction.
    current.request = undefined;
    throw error;
  });
  return current.request;
}
