export const BUILDER_VERSION_SAVED_EVENT = "sajtmaskin:builder-version-saved";

export interface BuilderVersionSavedDetail {
  chatId: string;
  versionId: string;
  baseVersionId?: string;
  actionId?: string;
  turnId?: string;
  /**
   * The guards reverted the whole change and the version is a copy of its
   * base (`changeNotApplied` on `done`). The reason is written for the owner.
   */
  changeNotApplied?: { reason: string };
}

export function dispatchBuilderVersionSaved(detail: BuilderVersionSavedDetail): void {
  window.dispatchEvent(new CustomEvent(BUILDER_VERSION_SAVED_EVENT, { detail }));
}
