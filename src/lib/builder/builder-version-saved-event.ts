export const BUILDER_VERSION_SAVED_EVENT = "sajtmaskin:builder-version-saved";

export interface BuilderVersionSavedDetail {
  chatId: string;
  versionId: string;
  baseVersionId?: string;
  actionId?: string;
  turnId?: string;
}

export function dispatchBuilderVersionSaved(detail: BuilderVersionSavedDetail): void {
  window.dispatchEvent(new CustomEvent(BUILDER_VERSION_SAVED_EVENT, { detail }));
}
