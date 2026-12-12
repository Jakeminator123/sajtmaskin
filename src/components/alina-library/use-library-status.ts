"use client";

import { useCallback, useEffect, useState } from "react";
import type { LibraryStatus } from "@/lib/alina-library/contract";
import type { LibraryStatusLoader } from "./library-api";
import { describeStreamError } from "./library-stream";

export interface LibraryStatusState {
  status: LibraryStatus | null;
  loading: boolean;
  /** Why the status could not be read at all (not the library's own `problem`). */
  error: string | null;
  refresh(): void;
}

/** Reads the library status once on mount and on demand. */
export function useLibraryStatus(loader: LibraryStatusLoader): LibraryStatusState {
  const [status, setStatus] = useState<LibraryStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loader(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setStatus(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setStatus(null);
        setError(describeStreamError(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [loader, attempt]);

  const refresh = useCallback(() => {
    setLoading(true);
    setAttempt((n) => n + 1);
  }, []);

  return { status, loading, error, refresh };
}
