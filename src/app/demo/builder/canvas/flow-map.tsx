import {
  Aperture,
  BookOpenText,
  Boxes,
  Braces,
  DraftingCompass,
  FileCode2,
  FileStack,
  GitFork,
  Images,
  Layers3,
  MessageSquareText,
  Monitor,
  ScanLine,
  ShieldCheck,
} from "lucide-react";
import { edges, stages, tour, type StageId } from "./stages";
import type { InitPlan } from "./inspect-init";

export const stageIcons = {
  prompt: MessageSquareText,
  agent: GitFork,
  hint: ScanLine,
  brief: Braces,
  scaffold: Layers3,
  pages: DraftingCompass,
  dossiers: Boxes,
  variant: Aperture,
  reference: Images,
  addendum: BookOpenText,
  package: FileStack,
  code: FileCode2,
  verify: ShieldCheck,
  preview: Monitor,
};

export function FlowMap({
  active,
  plan,
  onSelect,
}: {
  active: StageId;
  plan: InitPlan | null;
  onSelect?: (id: StageId) => void;
}) {
  const outcomes: Partial<Record<StageId, string>> = plan
    ? {
        agent: "Ej anropad",
        hint: plan.hint.scaffold ?? "Ingen träff",
        brief:
          plan.briefSource === "example"
            ? "Exempelbrief"
            : plan.briefSource === "imported"
              ? "Importerad JSON"
              : "Utan brief",
        scaffold: plan.scaffold?.id ?? "Ingen scaffold",
        pages: plan.routes.routes.length + " rutter",
        dossiers:
          plan.dossiers.selected.length + " valda · " + plan.dossiers.deferred.length + " till F3",
        variant: plan.variant?.id ?? "Ingen variant",
        reference: plan.reference?.title ?? "Ingen referens",
        addendum: plan.addendum ? plan.addendum.paths.length + " utdrag" : "Utan utdrag",
        package: plan.buildSpec.previewPolicy,
        code: "Ej körd",
        verify: "Ej körd",
        preview: "Ingen byggd version",
      }
    : {};
  return (
    <nav className="init-map" aria-label="Genereringens nodträd">
      <svg
        viewBox="0 0 600 500"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="init-wires"
      >
        {edges.map(({ from, to, path, optional }) => (
          <path
            key={from + to}
            d={path}
            data-from={from}
            data-to={to}
            className={from === active || to === active ? "connected" : undefined}
            strokeDasharray={optional ? "4 5" : undefined}
          />
        ))}
      </svg>
      {(Object.keys(stages) as StageId[]).map((id) => {
        const node = stages[id];
        const Icon = stageIcons[id];
        return (
          <button
            type="button"
            key={id}
            className="init-node"
            data-stage-node={id}
            aria-current={active === id ? "step" : undefined}
            data-branch={id === "agent" || undefined}
            style={{
              left: ((node.column + 0.5) * 100) / 3 + "%",
              top: (node.row + 0.5) * 20 + "%",
            }}
            onClick={onSelect ? () => onSelect(id) : undefined}
          >
            <span className="init-node-meta">
              <Icon size={15} aria-hidden="true" />
              <span>
                {id === "agent" ? "SIDOGREN" : String(tour.indexOf(id) + 1).padStart(2, "0")}
              </span>
            </span>
            <strong>{node.title}</strong>
            <small title={outcomes[id]}>{outcomes[id] ?? node.caption}</small>
          </button>
        );
      })}
    </nav>
  );
}
