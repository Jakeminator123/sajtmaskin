export const BUILDER_VERSION_SAVED_EVENT = "sajtmaskin:builder-version-saved";

export interface BuilderVersionSavedDetail {
  chatId: string;
  versionId: string;
  baseVersionId?: string;
  actionId?: string;
  turnId?: string;
  /**
   * The guards reverted the whole change and no version was created
   * (`changeNotApplied` on `done`): `versionId` is the base, which stays
   * current. The reason is written for the owner.
   */
  changeNotApplied?: { reason: string };
  /**
   * Tells two results for the same version apart: an unchanged result names
   * the base, which may already have had its own result (the build order id).
   */
  outcomeId?: string;
}

export function dispatchBuilderVersionSaved(detail: BuilderVersionSavedDetail): void {
  window.dispatchEvent(new CustomEvent(BUILDER_VERSION_SAVED_EVENT, { detail }));
}
