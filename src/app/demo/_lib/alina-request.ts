/** Shared by chat and optional canvas advice within one simulated project. */
export type DemoAlinaRun = { ticket?: string; opening?: Promise<void> };

export async function requestDemoAlina(
  path: "/api/demo/alina/chat" | "/api/demo/alina/advice",
  payload: object,
  run: DemoAlinaRun,
  signal: AbortSignal,
): Promise<Response> {
  if (!run.ticket && run.opening) {
    await run.opening;
    return requestDemoAlina(path, payload, run, signal);
  }
  signal.throwIfAborted();
  const response = fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, run: run.ticket }),
    signal,
  }).then((res) => {
    const ticket = res.ok ? res.headers.get("X-Alina-Demo-Run") : null;
    if (ticket) run.ticket = ticket;
    return res;
  });
  if (!run.ticket)
    run.opening = response
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        delete run.opening;
      });
  return response;
}
