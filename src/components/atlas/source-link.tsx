"use client";

import { createContext, useContext, type ReactNode } from "react";

const Revision = createContext("preview");

export function AtlasSourceProvider({ revision, children }: { revision: string; children: ReactNode }) {
  return <Revision.Provider value={revision}>{children}</Revision.Provider>;
}

export function SourceLink({ path }: { path: string }) {
  const revision = useContext(Revision);
  const url =
    "https://github.com/Jakeminator123/sajtmaskin/blob/" + encodeURIComponent(revision) + "/" +
    path.split("/").map(encodeURIComponent).join("/");
  return (
    <a href={url} target="_blank" rel="noreferrer">
      <code>{path}</code>
    </a>
  );
}
