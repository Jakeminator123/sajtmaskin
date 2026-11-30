import {
  buildPaletteInstruction,
  getDefaultPaletteState,
  type PaletteSelection,
} from "../builder/palette";
import { SHADCN_COMPONENTS } from "../gen/data/shadcn-components";
import { renderToolkitBlock } from "../gen/system-prompt/sections/scaffold-stack";

const defaults = getDefaultPaletteState().selections;
const modules = new Set(Object.values(SHADCN_COMPONENTS));

export function isKnownPaletteModule(id: string) {
  return modules.has(id);
}

/** The probe changes only component preferences. Both text fragments use the builder's writers. */
export function buildComponentPaletteProbe(ids?: string[]) {
  const selections: PaletteSelection[] =
    ids === undefined
      ? defaults
      : Array.from(new Set(ids)).map((id) => {
          if (!isKnownPaletteModule(id)) throw new Error("Okänd UI-modul: " + id);
          return (
            defaults.find((entry) => entry.id === id) ?? {
              id,
              label: id,
              source: "shadcn-component",
            }
          );
        });
  const state = { selections };
  const options = { resolvedScaffold: null, capabilityHints: undefined, compact: false };
  const baseline = new Set(renderToolkitBlock({ ...options, componentPalette: null }));
  const toolkit = renderToolkitBlock({ ...options, componentPalette: state }).filter(
    (line) => line && !baseline.has(line),
  );
  return {
    selected: selections.map(({ id, label }) => ({ id, label })),
    instruction: buildPaletteInstruction(state),
    toolkit: toolkit.join("\n"),
  };
}

export type ComponentPaletteProbe = ReturnType<typeof buildComponentPaletteProbe>;
