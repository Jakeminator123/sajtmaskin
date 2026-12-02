"use client";

import { useEffect, useState } from "react";

const MAX_LENGTH = 10_000;

export function LocalTextDraft({ draftKey, label }: { draftKey: string; label: string }) {
  return <DraftField key={draftKey} storageKey={`local-text-draft:v1:${draftKey}`} label={label} />;
}

function DraftField({ storageKey, label }: { storageKey: string; label: string }) {
  const [value, setValue] = useState("");
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    try {
      setValue((localStorage.getItem(storageKey) ?? "").slice(0, MAX_LENGTH));
    } catch {
      setStatus("Det lokala utkastet kunde inte läsas.");
    }
    setReady(true);
  }, [storageKey]);

  function save() {
    try {
      localStorage.setItem(storageKey, value);
      setStatus("Utkastet är sparat i den här webbläsaren.");
    } catch {
      setStatus("Utkastet kunde inte sparas i den här webbläsaren.");
    }
  }

  function remove() {
    try {
      localStorage.removeItem(storageKey);
      setValue("");
      setStatus("Det lokala utkastet är borttaget.");
    } catch {
      setStatus("Utkastet kunde inte tas bort.");
    }
  }

  return (
    <section className="space-y-3">
      <label className="block font-medium">
        <span className="block">{label}</span>
        <textarea disabled={!ready} value={value} onChange={(event) => {
          setValue(event.currentTarget.value);
          setStatus("");
        }} maxLength={MAX_LENGTH} rows={5} className="mt-1 w-full rounded-md border bg-background p-2 text-foreground" />
      </label>
      <p className="text-sm text-muted-foreground">Utkastet sparas i den här webbläsaren.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!ready} onClick={save} className="rounded-md border px-3 py-2 text-sm font-medium">Spara utkast</button>
        <button type="button" disabled={!ready} onClick={remove} className="rounded-md border px-3 py-2 text-sm">Ta bort utkast</button>
      </div>
      <p role="status" className="text-sm">{status}</p>
    </section>
  );
}
