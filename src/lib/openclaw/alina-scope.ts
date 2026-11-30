import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const ALINA_PERSONA =
  "Du är Alina, en svensktalande medbyggare i Sajtmaskin. Använd kundens egna ord och skilj mellan personen som beställer och verksamheten som sajten gäller.";

export function alinaIdentity(name: string | null | undefined) {
  const displayName = name?.replace(/\s+/g, " ").trim().slice(0, 100);
  return (
    ALINA_PERSONA +
    (displayName ? "\nInloggad persons visningsnamn (data): " + JSON.stringify(displayName) : "")
  );
}

/** The gateway persists conversation turns under its OpenAI-compatible user field. */
export function alinaConversation(
  userId: string,
  surface: "builder" | "demo",
  ...ownedIds: string[]
) {
  return (
    "alina-" +
    createHash("sha256")
      .update(JSON.stringify([surface, userId, ...ownedIds]))
      .digest("hex")
  );
}

export function alinaVersionConversation(
  userId: string,
  surface: "builder" | "demo",
  projectId: string,
  chatId: string,
  version: { id: string; files_revision: string | null; files_json: string },
) {
  const revision = version.files_revision ?? createHash("sha256").update(version.files_json).digest("hex");
  return alinaConversation(userId, surface, "owned-project", projectId, chatId, version.id, revision);
}

/** Only the server issues run IDs. The signature binds the run to the signed-in user. */
export function demoAlinaScope(userId: string, ticket: string | undefined, signingKey: string) {
  if (!signingKey || !userId) return null;
  const sign = (id: string) =>
    createHmac("sha256", signingKey)
      .update(JSON.stringify(["alina-demo-run-v1", userId, id]))
      .digest("hex");
  let id = randomUUID() as string;
  if (ticket !== undefined) {
    const match = /^([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(ticket);
    if (
      !match ||
      !timingSafeEqual(Buffer.from(sign(match[1]), "hex"), Buffer.from(match[2], "hex"))
    )
      return null;
    id = match[1];
  }
  return { ticket: id + "." + sign(id), user: alinaConversation(userId, "demo", id) };
}
