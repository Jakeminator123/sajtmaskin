/**
 * Vägen från kodrutan till inbjudans färdiga snabbförslag.
 *
 * Servern svarar med en relativ adress efter rätt kod. Klienten följer den bara
 * när den pekar på samma inbjudan, så ett manipulerat svar inte kan leda bort.
 */
export function quickProposalPath(slug: string, quickPath: string | null | undefined): string | null {
  return typeof quickPath === "string" && quickPath.startsWith(`/kostnadsfri/${slug}?visa=`) ? quickPath : null;
}

export function openQuickProposal(path: string): void {
  window.location.assign(path);
}
