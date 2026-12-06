import { GripVertical, Image as ImageIcon, Video } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import type { InitPlan } from "./inspect-init";
import "./page-plan.css";

export type PageSketch = Record<string, { heading?: string; media?: string }>;

const placements = {
  before: "före rubrik",
  after: "efter rubrik",
} as const;
const mediaKinds = ["Bild", "Video"] as const;
type Placement = keyof typeof placements;
type MediaKind = (typeof mediaKinds)[number];

function mediaChoice(kind: MediaKind, position: Placement) {
  return kind + " " + placements[position];
}

function SectionSketch({
  section,
  sectionType,
  row,
  onChange,
}: {
  section: { heading: string; bullets: string[] };
  sectionType: string;
  row: PageSketch[string] | undefined;
  onChange: (change: PageSketch[string]) => void;
}) {
  const [dragTarget, setDragTarget] = useState<Placement | null>(null);
  const draggedMedia = useRef<MediaKind | null>(null);
  const heading = row?.heading ?? section.heading;
  const media = row?.media ?? "";

  function startDrag(event: DragEvent<HTMLSpanElement>, kind: MediaKind) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", kind);
    draggedMedia.current = kind;
  }

  function finishDrag() {
    draggedMedia.current = null;
    setDragTarget(null);
  }

  function dropMedia(event: DragEvent<HTMLDivElement>, position: Placement) {
    const kind = draggedMedia.current;
    if (!kind) return;
    event.preventDefault();
    onChange({ media: mediaChoice(kind, position) });
    finishDrag();
  }

  function renderMediaToken(kind: MediaKind) {
    const Icon = kind === "Video" ? Video : ImageIcon;
    return (
      <span
        key={kind}
        className="init-media-token"
        draggable
        onDragStart={(event) => startDrag(event, kind)}
        onDragEnd={finishDrag}
      >
        <GripVertical size={14} aria-hidden="true" />
        <Icon size={16} aria-hidden="true" />
        {kind}
      </span>
    );
  }

  function renderDropZone(position: Placement, label: string) {
    const selectedKind = mediaKinds.find((kind) => media === mediaChoice(kind, position));
    return (
      <div
        className="init-media-drop"
        role="group"
        aria-label={label}
        data-drag-target={dragTarget === position}
        onDragOver={(event) => {
          if (!draggedMedia.current) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragTarget(position);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          setDragTarget(null);
        }}
        onDrop={(event) => dropMedia(event, position)}
      >
        {selectedKind ? renderMediaToken(selectedKind) : <span>Släpp {placements[position]}</span>}
      </div>
    );
  }

  return (
    <div className="init-section">
      <span className="init-kicker">{sectionType}</span>
      <label>
        Rubrik
        <input
          value={heading}
          placeholder="Skriv en provrubrik"
          onChange={(event) => onChange({ heading: event.target.value })}
        />
      </label>
      {section.bullets.length > 0 && <p>{section.bullets.join(" · ")}</p>}
      <label>
        Medieplacering
        <select value={media} onChange={(event) => onChange({ media: event.target.value })}>
          <option value="">Öppen i skissen</option>
          {mediaKinds.flatMap((kind) =>
            (["before", "after"] as const).map((position) => {
              const choice = mediaChoice(kind, position);
              return <option key={choice}>{choice}</option>;
            }),
          )}
          <option>Ingen media</option>
        </select>
      </label>
      <figure className="init-wireframe" aria-label={"Sektionsskiss för " + (heading || "rubrik")}>
        <figcaption>Din sektionsskiss</figcaption>
        <div className="init-media-sources" role="group" aria-label="Föreslagna medier">
          {mediaKinds.map(renderMediaToken)}
        </div>
        <small>Dra en bild eller video till en plats, eller välj Medieplacering.</small>
        {renderDropZone("before", "Före rubrik")}
        <strong>{heading || "Din rubrik"}</strong>
        {renderDropZone("after", "Efter rubrik")}
        <small className="init-media-status" role="status">
          {media || "Öppen i skissen"}
        </small>
      </figure>
    </div>
  );
}

export function PagePlan({
  plan,
  sketch,
  onSketch,
}: {
  plan: InitPlan;
  sketch: PageSketch;
  onSketch: (key: string, change: PageSketch[string]) => void;
}) {
  return (
    <>
      <p className="init-note">
        Ruttplan från {plan.routes.provenance.sources.join(" + ")}. Placeringen är din lokala skiss.
      </p>
      {plan.routes.routes.map((route) => {
        const page = plan.brief?.pages?.find((item) => item.path === route.path);
        const sections = page?.sections ?? [];
        const file = plan.routeFiles[route.path];
        return (
          <details className="init-route" key={route.path} open={route.path === "/" || undefined}>
            <summary>
              {page?.name ?? route.name} <code>{route.path}</code>
            </summary>
            <p>{page?.purpose || route.intent}</p>
            {file?.source === "ambiguous" ? (
              <div className="init-route-file">
                <span>Flera möjliga sidfiler i scaffolden</span>
                {file.paths.map((path) => (
                  <code key={path}>{path}</code>
                ))}
              </div>
            ) : (
              file && (
                <div className="init-route-file">
                  <span>
                    {file.source === "scaffold" ? "Sidfil i scaffolden" : "Förslag på ny sidfil"}
                  </span>
                  <code>{file.path}</code>
                </div>
              )
            )}
            {(sections.length
              ? sections
              : [{ type: "Egen sektion", heading: "", bullets: [] }]
            ).map((section, index) => {
              const key = route.path + "#" + index;
              return (
                <SectionSketch
                  key={key}
                  section={section}
                  sectionType={section.type}
                  row={sketch[key]}
                  onChange={(change) => onSketch(key, change)}
                />
              );
            })}
          </details>
        );
      })}
      {plan.brief?.imagery && (
        <div className="init-group">
          <h3>Briefens bildmotiv</h3>
          {plan.brief.imagery.suggestedSubjects.length ? (
            <ul className="init-tokens">
              {plan.brief.imagery.suggestedSubjects.map((subject) => (
                <li key={subject}>{subject}</li>
              ))}
            </ul>
          ) : (
            <p>Inga</p>
          )}
        </div>
      )}
    </>
  );
}
