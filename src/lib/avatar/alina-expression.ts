const expressionIds = { arg: "arg", glad: "glad", imponerad: "imponerad", förvirrad: "forvirrad" } as const;
export type AlinaExpression = (typeof expressionIds)[keyof typeof expressionIds];

export function requestedAlinaExpression(text?: string): AlinaExpression | undefined {
  const request = text?.trim().toLocaleLowerCase("sv").replace(/\s+/gu, " ");
  if (!request) return;
  const command = request
    .replace(/^(?:hej[ ,]+)?alina[ ,]+/u, "")
    .replace(/^(?:(?:kan|vill) du|skulle du kunna) /u, "")
    .replace(/[.!?]+$/u, "").trim();
  for (const [word, id] of Object.entries(expressionIds)) {
    if ([`se ${word} ut`, `visa att du är ${word}`, `visa hur du ser ut när du är ${word}`,
      `visa mig hur du ser ut när du är ${word}`, `spela ${word}`].includes(command)) return id;
  }
}
