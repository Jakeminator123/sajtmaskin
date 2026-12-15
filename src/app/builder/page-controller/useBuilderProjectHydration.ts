"use client";

import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { useEffect, useRef } from "react";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { toast } from "sonner";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_PROJECT_NAME } from "@/lib/builder/project-name-suggestion";
import { createProject, getProject } from "@/lib/projects/project-client";
import { debugLog } from "@/lib/utils/debug";
import type { BuilderEntryKind } from "../builder-entry";
import { asRecord, parsePreviewOverride } from "../builder-page-preview-helpers";

type Params = {
  appProjectId: string | null;
  chatId: string | null;
  chatIdParam: string | null;
  entryKind: BuilderEntryKind;
  forceNew: boolean;
  hasEntryParams: boolean;
  isAuthLoading: boolean;
  projectParam: string | null;
  autoProjectInitRef: MutableRefObject<boolean>;
  lastProjectIdRef: MutableRefObject<string | null>;
  router: { replace: (url: string) => void };
  searchParams: ReadonlyURLSearchParams;
  setAppProjectId: Dispatch<SetStateAction<string | null>>;
  setAppProjectName: Dispatch<SetStateAction<string | null>>;
  setAuthModalReason: Dispatch<SetStateAction<"builder" | "save" | "generation" | "refine" | "credits" | null>>;
  setClearedPreviewVersionId: Dispatch<SetStateAction<string | null>>;
  setEntryIntentActive: Dispatch<SetStateAction<boolean>>;
  setServerProjectChatId: Dispatch<SetStateAction<string | null>>;
  setServerProjectDemoUrl: Dispatch<SetStateAction<string | null>>;
  setServerProjectMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setServerProjectPreviewOverrideUrl: Dispatch<SetStateAction<string | null>>;
  setServerProjectPreviewOverrideVersionId: Dispatch<SetStateAction<string | null>>;
};

const LAST_PROJECT_KEY = "sajtmaskin:lastProjectId";

function isMissingProject(error: unknown): boolean {
  return error instanceof Error && "status" in error && error.status === 404;
}

function rememberProject(id: string) {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch {
    // Storage may be disabled.
  }
}

function forgetMissingProject(id: string) {
  try {
    if (localStorage.getItem(LAST_PROJECT_KEY) === id) localStorage.removeItem(LAST_PROJECT_KEY);
  } catch {
    // Storage may be disabled.
  }
}

/**
 * Project hydration: remembers the last project, auto-creates one for a blank
 * entry, and loads the project row (name, palette, messages, demo URL and the
 * persisted preview override) whenever the active project changes.
 */
export function useBuilderProjectHydration({
  appProjectId,
  chatId,
  chatIdParam,
  entryKind,
  forceNew,
  hasEntryParams,
  isAuthLoading,
  projectParam,
  autoProjectInitRef,
  lastProjectIdRef,
  router,
  searchParams,
  setAppProjectId,
  setAppProjectName,
  setAuthModalReason,
  setClearedPreviewVersionId,
  setEntryIntentActive,
  setServerProjectChatId,
  setServerProjectDemoUrl,
  setServerProjectMessages,
  setServerProjectPreviewOverrideUrl,
  setServerProjectPreviewOverrideVersionId,
}: Params) {
  const creation = useRef<ReturnType<typeof createProject> | null>(null);
  const restore = useRef<{ id: string; request: ReturnType<typeof getProject> } | null>(null);

  // AppProjectId localStorage persist
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!appProjectId) return;
    rememberProject(appProjectId);
  }, [appProjectId]);

  // Auto project init
  useEffect(() => {
    if (appProjectId || projectParam || chatId || chatIdParam || hasEntryParams) {
      creation.current = null;
      if (restore.current?.id !== appProjectId) restore.current = null;
      return;
    }
    if (typeof window === "undefined" || isAuthLoading || autoProjectInitRef.current) return;

    let active = true;
    const initialize = async () => {
      let remembered: string | null = null;
      if (!forceNew && !creation.current) {
        try {
          remembered = localStorage.getItem(LAST_PROJECT_KEY);
        } catch {
          // Storage may be disabled.
        }
      }

      // Never bind the preparation or URL to an unverified localStorage id.
      // Share the read across effect replays and with the hydration effect below.
      if (remembered) {
        if (restore.current?.id !== remembered) {
          restore.current = { id: remembered, request: getProject(remembered) };
        }
        try {
          await restore.current.request;
        } catch (error) {
          if (!active) return;
          restore.current = null;
          if (!isMissingProject(error)) throw error;
          forgetMissingProject(remembered);
          remembered = null;
        }
      }
      if (!active) return;

      let id = remembered;
      if (!id) {
        creation.current ??= createProject(DEFAULT_PROJECT_NAME);
        const project = await creation.current;
        if (!active) return;
        id = project.id;
        creation.current = null;
        rememberProject(id);
      }

      autoProjectInitRef.current = true;
      setAppProjectId(id);
      const params = new URLSearchParams(searchParams.toString());
      params.delete("new");
      params.set("project", id);
      router.replace(`/builder?${params.toString()}`);
    };

    void initialize().catch((error) => {
      if (!active) return;
      creation.current = null;
      debugLog("builder", "Auto project init failed", error);
      if ((error as { status?: number })?.status === 401) {
        setAuthModalReason("builder");
      } else {
        toast.error("Kunde inte öppna eller skapa projektet. Försök igen eller logga in.");
      }
    });
    return () => { active = false; };
  }, [
    appProjectId,
    chatId,
    projectParam,
    chatIdParam,
    hasEntryParams,
    forceNew,
    isAuthLoading,
    autoProjectInitRef,
    setAppProjectId,
    router,
    searchParams,
    setAuthModalReason,
  ]);

  // Consume new=1 after a handoff that already created/selected a project so a
  // later session that reopens the URL does not look like a fresh ads start.
  // Blank `/builder?new=1` is left to auto-init above (it also deletes `new`).
  useEffect(() => {
    if (!forceNew) return;
    if (!projectParam && !hasEntryParams) return;
    const params = new URLSearchParams(searchParams.toString());
    if (params.get("new") !== "1") return;
    params.delete("new");
    const query = params.toString();
    router.replace(query ? `/builder?${query}` : "/builder");
  }, [forceNew, projectParam, hasEntryParams, searchParams, router]);

  // Entry intent sync
  useEffect(() => {
    setEntryIntentActive(entryKind === "prompt-handoff" || entryKind === "audit");
  }, [entryKind, setEntryIntentActive]);

  useEffect(() => {
    if (chatId) setEntryIntentActive(false);
  }, [chatId, setEntryIntentActive]);

  // Project name / palette / messages / demoUrl load
  useEffect(() => {
    if (!appProjectId) {
      setAppProjectName(null);
      lastProjectIdRef.current = null;
      setServerProjectChatId(null);
      setServerProjectMessages([]);
      setServerProjectDemoUrl(null);
      setServerProjectPreviewOverrideUrl(null);
      setServerProjectPreviewOverrideVersionId(null);
      setClearedPreviewVersionId(null);
      return;
    }
    const previousProjectId = lastProjectIdRef.current;
    lastProjectIdRef.current = appProjectId;
    if (previousProjectId !== appProjectId) {
      setServerProjectChatId(null);
      setServerProjectMessages([]);
      setServerProjectDemoUrl(null);
      setServerProjectPreviewOverrideUrl(null);
      setServerProjectPreviewOverrideVersionId(null);
      setClearedPreviewVersionId(null);
    }
    let isActive = true;
    const request = restore.current?.id === appProjectId ? restore.current.request : getProject(appProjectId);
    restore.current = null;
    request
      .then((result) => {
        if (!isActive) return;
        setAppProjectName(result.project?.name ?? null);
        const serverChatId =
          typeof result.data?.chat_id === "string" && result.data.chat_id.trim().length > 0
            ? result.data.chat_id.trim()
            : null;
        setServerProjectChatId(serverChatId);

        const serverMsgs = Array.isArray(result.data?.messages) ? result.data.messages : [];
        setServerProjectMessages(serverMsgs as ChatMessage[]);

        const serverDemoUrl =
          typeof result.data?.demo_url === "string" ? result.data.demo_url : null;
        setServerProjectDemoUrl(serverDemoUrl);
        const previewOverride = parsePreviewOverride(asRecord(result.data?.meta)?.previewOverride);
        setServerProjectPreviewOverrideUrl(previewOverride.url);
        setServerProjectPreviewOverrideVersionId(previewOverride.versionId);
      })
      .catch((error) => {
        if (!isActive) return;
        debugLog("builder", "Failed to load project name", error);
        if (isMissingProject(error)) {
          forgetMissingProject(appProjectId);
          if (typeof window !== "undefined") {
            const params = new URLSearchParams(window.location.search);
            if (params.get("project") === appProjectId) {
              params.delete("project");
              const query = params.toString();
              window.history.replaceState(null, "", query ? `/builder?${query}` : "/builder");
            }
          }
          setAppProjectId(null);
        }
      });
    return () => {
      isActive = false;
    };
  }, [
    appProjectId,
    setAppProjectName,
    lastProjectIdRef,
    setServerProjectChatId,
    setServerProjectMessages,
    setServerProjectDemoUrl,
    setServerProjectPreviewOverrideUrl,
    setServerProjectPreviewOverrideVersionId,
    setClearedPreviewVersionId,
    setAppProjectId,
  ]);
}
