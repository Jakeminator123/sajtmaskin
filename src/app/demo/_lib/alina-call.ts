import {
  isActionableSiteProposal,
  isFirstBuildReference,
  isPoliteSiteChange,
  isReadOnlyComposerRequest,
} from "@/lib/builder/composer-route";
import { SECTION_LABELS, SITE_THEMES, visibleSections } from "./mock-data";
import type { Studio, StudioState } from "./use-studio";

export type DemoProposal = { instruction: string; versionId: string | null; pendingSince: number | null };

export function currentDemoProposal(state: StudioState) {
  const last = state.messages.at(-1);
  const proposal = last?.role === "assistant" ? last.demoProposal : undefined;
  return proposal && proposal.versionId === state.activeVersionId &&
    proposal.pendingSince === (state.pending?.startedAt ?? null) ? proposal : undefined;
}

export function describeDemo(studio: Studio) {
  const { state, activeVersion } = studio;
  return {
    project: state.projectName.slice(0, 240),
    version: activeVersion?.number ?? null,
    heading: activeVersion?.content.hero.title.slice(0, 500) ?? "",
    theme: activeVersion ? SITE_THEMES[activeVersion.theme].label : "",
    sections: activeVersion ? visibleSections(activeVersion.content).map((id) => SECTION_LABELS[id]) : [],
    step: state.pending?.steps[state.pending.stepIndex]?.label ?? null,
    queued: state.queue.length,
  };
}

export function demoCallOrder(studio: Studio, text: string) {
  if (studio.state.composerMode === "ask" || isReadOnlyComposerRequest(text)) return null;
  if (isFirstBuildReference(text)) {
    const proposal = currentDemoProposal(studio.state);
    if (!proposal) return { clarify: true } as const;
    return { instruction: proposal.instruction + "\n" + text } as const;
  }
  if (isActionableSiteProposal(text) || isPoliteSiteChange(text)) return { instruction: text } as const;
  return null;
}
