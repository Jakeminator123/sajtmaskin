"use client";

import { useState } from "react";
import type { DeploymentHistoryRow } from "@/app/builder/useDeploymentHistory";

export function versionDeploymentUrl(
  rows: DeploymentHistoryRow[],
  chatId: string,
  versionId: string,
) {
  for (const row of rows) {
    if (
      row.chatId !== chatId ||
      row.versionId !== versionId ||
      row.status !== "ready" ||
      !row.providerUrl
    )
      continue;
    try {
      const url = new URL(
        row.providerUrl.includes("://") ? row.providerUrl : `https://${row.providerUrl}`,
      );
      if (
        url.protocol === "https:" &&
        url.hostname.endsWith(".vercel.app") &&
        !url.username &&
        !url.password &&
        !url.port
      )
        return url.origin;
    } catch {
      /* Older rows may lack a usable provider URL. */
    }
  }
  return null;
}

export function StudioVersionComparison({ before, after }: { before: string; after: string }) {
  const [split, setSplit] = useState(50);
  return (
    <div className="space-y-2">
      <div className="relative h-[40dvh] overflow-hidden rounded-lg border">
        <iframe
          title="Föregående publicerade version"
          src={before}
          tabIndex={-1}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
        <iframe
          title="Vald publicerad version"
          src={after}
          tabIndex={-1}
          style={{ clipPath: `inset(0 0 0 ${split}%)` }}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
        <span
          aria-hidden
          className="absolute inset-y-0 border-l-2 border-white shadow"
          style={{ left: `${split}%` }}
        />
      </div>
      <input
        aria-label="Fördelning mellan föregående och vald version"
        type="range"
        min={0}
        max={100}
        value={split}
        onChange={(event) => setSplit(Number(event.target.value))}
        className="w-full"
      />
      <div className="flex justify-between text-xs underline">
        <a href={before} target="_blank" rel="noopener noreferrer">
          Öppna föregående version
        </a>
        <a href={after} target="_blank" rel="noopener noreferrer">
          Öppna vald version
        </a>
      </div>
    </div>
  );
}
