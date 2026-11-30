import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MAX_MEDIA_FILE_BYTES } from "@/lib/media/upload-limits";
import { playableVideoUrl, type GuideDraft } from "../_lib/rosa-guide";
import type { DemoAlinaRun } from "../_lib/alina-request";

type Selection = { scope: DemoAlinaRun; status: "pending" | "error" | "ready"; message: string };

export function useGuideVideo(
  run: RefObject<DemoAlinaRun>,
  draft: GuideDraft | null,
  onChange: (patch: Partial<GuideDraft>) => void,
) {
  const scope = draft ? run.current : null;
  const [selection, setSelection] = useState<Selection | null>(null);
  const request = useRef<AbortController | null>(null);
  const latest = useRef({ draft, onChange });
  // Placement may change in the canvas while the file is in flight.
  useLayoutEffect(() => {
    latest.current = { draft, onChange };
  }, [draft, onChange]);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [scope],
  );

  function keepCurrent() {
    request.current?.abort();
    request.current = null;
    setSelection(null);
  }

  function selectVideo(raw: string) {
    if (!scope) return;
    const url = playableVideoUrl(raw, window.location.origin);
    if (!url) {
      setSelection({
        scope,
        status: "error",
        message:
          "Använd en publik HTTPS-länk från mediebiblioteket eller en film på den här sajten.",
      });
      return;
    }
    const current = latest.current;
    if (!current.draft) return;
    current.onChange({
      mediaFrom: "customer",
      videoUrl: url,
      hero: { kind: "video", placement: current.draft.hero.kind === "none" ? "before-title" : current.draft.hero.placement, url },
    });
    setSelection({ scope, status: "ready", message: "Ditt videoval visas i skissen." });
  }

  async function upload(file: File) {
    if (!scope || request.current) return;
    if (!["video/mp4", "video/webm"].includes(file.type) || file.size > MAX_MEDIA_FILE_BYTES) {
      setSelection({ scope, status: "error", message: "Välj MP4 eller WebM på högst 4 MB." });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setSelection({ scope, status: "pending", message: "Laddar upp din video…" });
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/media/upload", {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok || typeof data.media?.url !== "string")
        throw Error(data.error || "Uppladdningen misslyckades.");
      if (!controller.signal.aborted && run.current === scope) selectVideo(data.media.url);
    } catch (error) {
      if (!controller.signal.aborted) {
        setSelection({
          scope,
          status: "error",
          message: error instanceof Error ? error.message : "Uppladdningen misslyckades.",
        });
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const current = selection?.scope === scope ? selection : null;
  const busy = current?.status === "pending";
  return {
    busy,
    blocked: busy || current?.status === "error",
    message: current?.message,
    upload,
    selectVideo,
    keepCurrent,
  };
}

export type GuideVideo = ReturnType<typeof useGuideVideo>;
