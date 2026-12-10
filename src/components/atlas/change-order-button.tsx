"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { buildChangeOrder, type EnvStatus } from "@/lib/atlas/change-order";
import type { ControlRow } from "@/lib/atlas/control-map";

type CopyState = "idle" | "copied" | "failed";

/**
 * The owner's wish plus a copy button for one editable control-map row. The
 * order is built here from the row, the deployed revision and the status of
 * the row's environment variables (status words from the server, never
 * values); nothing is sent or stored.
 */
export function ChangeOrderButton({
  row,
  revision,
  envStatus,
}: {
  row: ControlRow;
  revision: string;
  envStatus?: Readonly<Record<string, EnvStatus>>;
}) {
  const [wish, setWish] = useState("");
  const [state, setState] = useState<CopyState>("idle");
  const wishId = useId();
  const order = buildChangeOrder(row, { revision, wish, envStatus });
  if (!order) return null;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed p-2" data-testid={`change-order-${row.id}`}>
      <label htmlFor={wishId} className="text-xs font-medium">
        Vad vill du ändra?
      </label>
      <input
        id={wishId}
        value={wish}
        onChange={(event) => {
          setWish(event.target.value);
          setState("idle");
        }}
        placeholder="Till exempel: mörkare primärfärg"
        className="border-input bg-background h-8 rounded-md border px-2 text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(order);
              setState("copied");
            } catch {
              setState("failed");
            }
          }}
        >
          Kopiera ändringsorder
        </Button>
        <span className="text-muted-foreground text-xs" aria-live="polite">
          {state === "copied" && "Kopierad. Klistra in den till en agent."}
          {state === "failed" && "Kunde inte kopiera. Markera texten under «Visa ordern»."}
        </span>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer">Visa ordern</summary>
        <pre className="bg-muted/40 mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded p-2">{order}</pre>
      </details>
    </div>
  );
}
