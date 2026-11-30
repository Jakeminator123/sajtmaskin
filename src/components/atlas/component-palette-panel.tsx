import type { ComponentPaletteProbe } from "../../lib/atlas/component-palette";
import type { InitSheet } from "../../lib/atlas/init-sheet";
import { SourceLink } from "./source-link";

export function ComponentPalettePanel({
  probe,
  modules,
  onChange,
  busy,
}: {
  probe: ComponentPaletteProbe;
  modules: InitSheet["componentModules"];
  onChange?: (ids: string[]) => void;
  busy?: boolean;
}) {
  const ids = probe.selected.map((entry) => entry.id);
  return (
    <details className="sf-components" data-component-palette="">
      <summary>Komponentpaletten i byggprompten</summary>
      <p>
        Byggaren kan skicka UI-önskemål tillsammans med beställningen. De ger modellen ett
        förstahandsval. Komponentfiler tas med när kundprojektets kod importerar dem.
      </p>
      <ul className="pk-palette-list">
        {probe.selected.map((entry) => (
          <li key={entry.id}>
            <span>{entry.label}</span>
            {onChange && (
              <button
                type="button"
                disabled={busy}
                aria-label={"Ta bort " + entry.label + " från provpaletten"}
                onClick={() => onChange(ids.filter((id) => id !== entry.id))}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      {ids.length === 0 && <p>Provpaletten är tom.</p>}
      {onChange && (
        <form
          key={ids.join("|")}
          onSubmit={(event) => {
            event.preventDefault();
            const choice = new FormData(event.currentTarget).get("module");
            if (typeof choice === "string" && choice && !ids.includes(choice))
              onChange([...ids, choice]);
          }}
        >
          <label>
            UI-modul att prova
            <select disabled={busy} name="module" required defaultValue="">
              <option value="" disabled>
                Välj en modul
              </option>
              {modules
                .filter((item) => !ids.includes(item.path))
                .map((item) => (
                  <option key={item.path} value={item.path}>
                    {item.path}
                  </option>
                ))}
            </select>
          </label>
          <button
            className="sf-action"
            disabled={busy || ids.length >= modules.length}
            type="submit"
          >
            Lägg till i provpaletten
          </button>
        </form>
      )}
      <details>
        <summary>Se den faktiska instruktionstexten</summary>
        <p>
          Byggarens palettinstruktion tar upp till 16 val. Motorns fulla verktygsavsnitt tar de
          första 12. Ordningen påverkar vilka önskemål som ryms.
        </p>
        <h4>Byggarens palettinstruktion</h4>
        {probe.instruction ? <pre>{probe.instruction}</pre> : <p>Inga palettval.</p>}
        <h4>Palettens tillägg i motorns fulla verktygsavsnitt</h4>
        {probe.toolkit ? <pre>{probe.toolkit}</pre> : <p>Inga palettrader.</p>}
      </details>
      <SourceLink path="src/lib/builder/palette.ts" />
    </details>
  );
}
