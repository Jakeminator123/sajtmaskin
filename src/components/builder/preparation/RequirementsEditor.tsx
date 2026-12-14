"use client";

/**
 * Kraven i kundens egna ord (L5b PR M): mål, ton, «ska med» och «ska inte
 * med» som redigerbara punkter. Bara det kunden själv skrivit eller lagt
 * till står här; Alinas förslag står bredvid som «Lägg till» och blir krav
 * först när kunden klickar. Inget anropar en modell.
 */
import { useId, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PreparationBasisV1 } from "@/lib/builder/preparation/types";

type Requirements = PreparationBasisV1["requirements"];
type ListKey = "goals" | "include" | "exclude";

/** The schema's limits (`schema.ts`): longer text or more points would not save. */
const TEXT_MAX = 500;
const LIST_MAX = 30;

const LISTS: { key: ListKey; label: string; placeholder: string }[] = [
  { key: "goals", label: "Mål", placeholder: "Till exempel: fler bokningar" },
  { key: "include", label: "Ska med", placeholder: "Till exempel: meny med priser" },
  { key: "exclude", label: "Ska inte med", placeholder: "Till exempel: webbutik" },
];

function PointList({
  label,
  placeholder,
  items,
  disabled,
  onChange,
}: {
  label: string;
  placeholder: string;
  items: readonly string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState("");
  const inputId = useId();
  const add = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim().slice(0, TEXT_MAX);
    if (!value || items.includes(value) || items.length >= LIST_MAX) return;
    onChange([...items, value]);
    setText("");
  };
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="text-foreground text-xs font-medium">
        {label}
      </label>
      {items.length > 0 ? (
        <ul className="space-y-1">
          {items.map((item) => (
            <li key={item} className="bg-background/40 border-border/60 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-sm">
              <span className="text-foreground min-w-0 flex-1 break-words">{item}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                onClick={() => onChange(items.filter((other) => other !== item))}
              >
                <X className="size-3.5" aria-hidden="true" />
                <span className="sr-only">Ta bort {item}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="flex gap-2" onSubmit={add}>
        <Input
          id={inputId}
          value={text}
          maxLength={TEXT_MAX}
          placeholder={placeholder}
          disabled={disabled || items.length >= LIST_MAX}
          onChange={(event) => setText(event.target.value)}
          className="h-8 text-sm"
        />
        <Button type="submit" variant="outline" size="sm" className="h-8" disabled={disabled || !text.trim()}>
          <Plus className="size-3.5" aria-hidden="true" />
          Lägg till
          <span className="sr-only"> under {label}</span>
        </Button>
      </form>
    </div>
  );
}

export interface RequirementsEditorProps {
  requirements: Requirements;
  suggestions: PreparationBasisV1["suggestions"];
  disabled?: boolean;
  onChange: (next: Requirements) => void;
}

export function RequirementsEditor({ requirements, suggestions, disabled = false, onChange }: RequirementsEditorProps) {
  const toneId = useId();
  const [tone, setTone] = useState(requirements.tone ?? "");
  const [syncedTone, setSyncedTone] = useState(requirements.tone);
  // The server's tone (a reload, another tab) replaces the field; typing does not.
  if (syncedTone !== requirements.tone) {
    setSyncedTone(requirements.tone);
    setTone(requirements.tone ?? "");
  }
  const open = suggestions.filter((suggestion) => !requirements.goals.includes(suggestion.text));

  return (
    <div className="space-y-4">
      {LISTS.map(({ key, label, placeholder }) => (
        <PointList
          key={key}
          label={label}
          placeholder={placeholder}
          items={requirements[key]}
          disabled={disabled}
          onChange={(next) => onChange({ ...requirements, [key]: next })}
        />
      ))}
      <div className="space-y-1.5">
        <label htmlFor={toneId} className="text-foreground text-xs font-medium">
          Ton i texterna
        </label>
        <Input
          id={toneId}
          value={tone}
          maxLength={TEXT_MAX}
          placeholder="Till exempel: varm och personlig"
          disabled={disabled}
          onChange={(event) => setTone(event.target.value)}
          onBlur={() => {
            const next = tone.trim() || null;
            if (next !== requirements.tone) onChange({ ...requirements, tone: next });
          }}
          className="h-8 text-sm"
        />
      </div>
      {open.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-foreground text-xs font-medium">Alinas förslag</p>
          <ul className="flex flex-wrap gap-1.5">
            {open.map((suggestion) => (
              <li key={suggestion.id}>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-7 max-w-full px-2 text-xs"
                  disabled={disabled || requirements.goals.length >= LIST_MAX}
                  onClick={() => onChange({ ...requirements, goals: [...requirements.goals, suggestion.text.slice(0, TEXT_MAX)] })}
                >
                  <Plus className="size-3" aria-hidden="true" />
                  <span className="truncate">Lägg till: {suggestion.text}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
