/**
 * Engelska texter som `createProject` och `POST /api/projects` kan kasta. De
 * når aldrig kunden; i stället visas det svenska reservbeskedet.
 */
const ENGLISH_PROJECT_ERRORS = new Set([
  "Failed to create project",
  "Invalid request body",
  "Project name is required",
  "Invalid project data",
]);

export const PROJECT_CREATE_FALLBACK_MESSAGE =
  "Kunde inte skapa projektet. Försök igen om en stund.";

/**
 * Beskedet kunden ser när ett projekt inte kunde skapas från kategorisidan.
 *
 * Serverns egna svenska besked (projekttaket, inloggning) är det kunden behöver
 * för att gå vidare och visas som de är. Nätfel (`TypeError` från fetch), ett
 * svar som inte är JSON (`SyntaxError`) och de engelska reservtexterna blir
 * ett svenskt besked.
 */
export function projectCreateErrorMessage(error: unknown): string {
  if (!(error instanceof Error) || error instanceof TypeError || error instanceof SyntaxError) {
    return PROJECT_CREATE_FALLBACK_MESSAGE;
  }
  const message = error.message.trim();
  if (!message || ENGLISH_PROJECT_ERRORS.has(message)) return PROJECT_CREATE_FALLBACK_MESSAGE;
  return message;
}
