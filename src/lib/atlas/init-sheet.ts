import previewIndex from "../../../public/demo/scaffold-previews/index.json";
import { buildInitCatalog } from "./init-catalog";

export function buildInitSheet() {
  const { scaffolds } = buildInitCatalog();
  return {
    scaffolds: scaffolds.map((scaffold) => ({
      ...scaffold,
      preview: previewIndex.previews.find((item) => item.id === scaffold.id) ?? null,
    })),
  };
}

export type InitSheet = ReturnType<typeof buildInitSheet>;
