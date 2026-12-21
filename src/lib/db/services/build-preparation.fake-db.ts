/**
 * Test support for `build-preparation.ts`: drizzle's real query builder over
 * a driver that keeps `prompt_handoffs` and the project owners in memory.
 * It answers exactly the statement shapes the service builds and evaluates
 * their conditions; a predicate it does not know fails the test instead of
 * being ignored, so a change to the SQL has to come with a change here.
 * `scripts/db/build-preparation.postgres.test.ts` runs the same statements
 * against Postgres (the Postgres lane), which is what proves this fake right.
 * The frozen sources (L4 PR E) travel inside the confirmation's `payload`
 * through the same INSERT. The confirmation's G7 guard adds the keyless
 * live-order lookup and the pointer's `is not distinct from` condition.
 * The pointer move under the draft row's lock (N4) adds a transaction: the
 * proxy driver has none, so the fake runs it on the same driver between a
 * logged `begin` and `commit` (or `rollback`), with its idle timeout and its
 * `for update` select. Only the Postgres lane proves the lock itself.
 */
import { drizzle } from "drizzle-orm/pg-proxy";

export type FakeHandoffRow = {
  id: string;
  prompt: string;
  source: string | null;
  project_id: string | null;
  user_id: string | null;
  session_id: string | null;
  payload: Record<string, unknown> | null;
  /** Milliseconds since the epoch; a row without one was written just now. */
  created_at?: number;
};

type Statement = { text: string; params: unknown[] };

const clone = <T>(value: T): T => structuredClone(value);
const ROW = `"prompt_handoffs"`;
const INSERT_WHILE_OWNED =
  `insert into ${ROW} ("id", "prompt", "source", "project_id", "user_id", "session_id", "payload", "consumed_at", "created_at") ` +
  `select $1::text as "id", $2::text as "prompt", $3::text as "source", "id", "user_id", null::text as "session_id", ` +
  `$4::jsonb as "payload", null::timestamptz as "consumed_at", now() as "created_at" ` +
  `from "app_projects" where ("app_projects"."id" = $5 and "app_projects"."user_id" = $6) for share ` +
  `on conflict ("id") do nothing returning "id"`;

/**
 * `otherLiveOrder` as rendered: another live receipt on the confirmation. The
 * `<>` on the receipt id is absent when no key is given (a confirmation asks
 * about every order, L4 PR E); its group is then undefined.
 */
const LIVE_ORDER = String.raw`\("receipt"\."source" = \$(\d+) and "receipt"\."user_id" = \$(\d+) and "receipt"\."project_id" = \$(\d+) and "receipt"\."payload"->'preparation'->>'id' = \$(\d+)(?: and "receipt"\."id" <> \$(\d+))? and coalesce\("receipt"\."payload"->>'failed', ''\) <> 'true' and \(coalesce\("receipt"\."payload"->>'stopRequested', ''\) <> 'true' or "receipt"\."payload"->>'versionId' is not null or \("receipt"\."payload"->>'pending' = 'true' and coalesce\("receipt"\."payload"->>'settled', ''\) <> 'true' and "receipt"\."created_at" > now\(\) - \$(\d+) \* interval '1 second'\)\)\)`;
// A single-table select names the column without the alias.
const SELECT_LIVE_ORDER = new RegExp(String.raw`^select "payload" from ${ROW} "receipt" where ${LIVE_ORDER} limit \$(\d+)$`);
/** `movePointerUnderLock` (N4): the transaction's idle timeout and lock timeout (R1 on #2262), then the draft row's lock. */
const SET_IDLE_TIMEOUT = "select set_config('idle_in_transaction_session_timeout', $1, true)";
const SET_LOCK_TIMEOUT = "select set_config('lock_timeout', $1, true)";
const SELECT_FOR_UPDATE = new RegExp(String.raw`^select "id" from ${ROW} where (.*) for update$`);

export function createPreparationFakeDb() {
  const rows = new Map<string, FakeHandoffRow>();
  const projectOwners = new Map<string, string>();
  const statements: Statement[] = [];

  const param = (params: unknown[], index: string) => params[Number(index) - 1];

  /** The receipts `LIVE_ORDER` matches, with its capture groups 1–6. */
  const liveOrders = (m: RegExpExecArray, params: unknown[]) => [...rows.values()].filter((receipt) => {
    const payload = receipt.payload ?? {};
    const preparation = payload.preparation as { id?: unknown } | undefined;
    const now = Date.now();
    const stillRunning = String(payload.pending) === "true" && String(payload.settled) !== "true" &&
      (receipt.created_at ?? now) > now - Number(param(params, m[6]!)) * 1000;
    return receipt.source === param(params, m[1]!) && receipt.user_id === param(params, m[2]!) &&
      receipt.project_id === param(params, m[3]!) && preparation?.id === param(params, m[4]!) &&
      (m[5] === undefined || receipt.id !== param(params, m[5])) && String(payload.failed) !== "true" &&
      (String(payload.stopRequested) !== "true" || (payload.versionId ?? null) !== null || stillRunning);
  });

  /** Every predicate the service writes, as a regex over the rendered WHERE and its check. */
  function evaluateWhere(where: string, params: unknown[], row: FakeHandoffRow): boolean {
    let rest = where;
    let ok = true;
    const take = (pattern: RegExp, check: (match: RegExpExecArray) => boolean) => {
      for (;;) {
        const match = pattern.exec(rest);
        if (!match) return;
        ok = check(match) && ok;
        rest = rest.slice(0, match.index) + rest.slice(match.index + match[0].length);
      }
    };
    const confirmed = () => (row.payload?.confirmed ?? null) as Record<string, unknown> | null;
    const startedBy = () => (confirmed()?.startedBy as string | null | undefined) ?? null;
    // The claim's live-order subquery first: it reads other rows, the receipts.
    take(
      new RegExp(String.raw`not exists \(select 1 from ${ROW} "receipt" where ${LIVE_ORDER}\)`),
      (m) => liveOrders(m, params).length === 0,
    );
    // The holder clause before the bare `coalesce`, which it contains.
    take(
      new RegExp(String.raw`\(coalesce\(${ROW}\."payload"->'confirmed'->>'startedBy', \$(\d+)\) = \$(\d+) or ${ROW}\."payload"->'confirmed'->>'startedBy' = \$(\d+)\)`),
      (m) => (startedBy() ?? param(params, m[1])) === param(params, m[2]) || startedBy() === param(params, m[3]),
    );
    take(new RegExp(String.raw`coalesce\(${ROW}\."payload"->'confirmed'->>'startedBy', \$(\d+)\) = \$(\d+)`), (m) =>
      (startedBy() ?? param(params, m[1])) === param(params, m[2]));
    take(
      new RegExp(String.raw`exists \(select 1 from "app_projects" where \("app_projects"\."id" = \$(\d+) and "app_projects"\."user_id" = \$(\d+)\)\)`),
      (m) => projectOwners.get(String(param(params, m[1]))) === param(params, m[2]),
    );
    take(new RegExp(String.raw`${ROW}\."(id|user_id|project_id|source)" = \$(\d+)`), (m) =>
      row[m[1] as "id"] === param(params, m[2]));
    take(new RegExp(String.raw`\(${ROW}\."payload"->>'revision'\)::int = \$(\d+)`), (m) =>
      Number(row.payload?.revision) === Number(param(params, m[1])));
    take(new RegExp(String.raw`${ROW}\."payload"->>'digest' = \$(\d+)`), (m) => row.payload?.digest === param(params, m[1]));
    take(new RegExp(String.raw`\(${ROW}\."payload"->'confirmed'->>'id'\) is distinct from \$(\d+)`), (m) =>
      (confirmed()?.id ?? null) !== param(params, m[1]));
    take(new RegExp(String.raw`\(${ROW}\."payload"->'confirmed'->>'id'\) is not distinct from \$(\d+)::text`), (m) =>
      (confirmed()?.id ?? null) === (param(params, m[1]) ?? null));
    take(new RegExp(String.raw`${ROW}\."payload"->'confirmed'->>'id' = \$(\d+)`), (m) =>
      confirmed()?.id === param(params, m[1]));
    if (rest.replace(/[()\s]|\band\b/g, "") !== "") throw new Error(`Fake DB: unknown predicate in ${rest}`);
    return ok;
  }

  function applySet(set: string, params: unknown[], row: FakeHandoffRow) {
    let rest = set;
    const take = (pattern: RegExp, apply: (match: RegExpExecArray) => void) => {
      const match = pattern.exec(rest);
      if (!match) return;
      apply(match);
      rest = rest.slice(0, match.index) + rest.slice(match.index + match[0].length);
    };
    take(/"prompt" = \$(\d+)/, (m) => { row.prompt = String(param(params, m[1])); });
    take(new RegExp(String.raw`"payload" = ${ROW}\."payload" \|\| \$(\d+)::jsonb`), (m) => {
      row.payload = { ...row.payload, ...JSON.parse(String(param(params, m[1]))) };
    });
    take(new RegExp(String.raw`"payload" = jsonb_set\(${ROW}\."payload", '\{confirmed\}', \$(\d+)::jsonb\)`), (m) => {
      row.payload = { ...row.payload, confirmed: JSON.parse(String(param(params, m[1]))) };
    });
    take(new RegExp(String.raw`"payload" = jsonb_set\(${ROW}\."payload", '\{confirmed,startedBy\}', to_jsonb\(\$(\d+)::text\)\)`), (m) => {
      row.payload = { ...row.payload, confirmed: { ...(row.payload?.confirmed as object), startedBy: param(params, m[1]) } };
    });
    if (rest.replace(/[,\s]/g, "") !== "") throw new Error(`Fake DB: unknown assignment in ${rest}`);
  }

  /** A test's hook, called with each statement before the fake answers it (`onStatement`). */
  let beforeAnswer: ((text: string) => void) | null = null;

  const proxy = drizzle(async (text: string, params: unknown[]) => {
    statements.push({ text, params });
    beforeAnswer?.(text);
    if (text === SET_IDLE_TIMEOUT || text === SET_LOCK_TIMEOUT) return { rows: [] };
    const lock = SELECT_FOR_UPDATE.exec(text);
    if (lock) {
      return { rows: [...rows.values()].filter((row) => evaluateWhere(lock[1]!, params, row)).map((row) => [row.id]) };
    }
    const liveOrderSelect = SELECT_LIVE_ORDER.exec(text);
    if (liveOrderSelect) {
      const [found] = liveOrders(liveOrderSelect, params);
      return { rows: found ? [[clone(found.payload)]] : [] };
    }
    if (text.startsWith(`select ${ROW}."payload" from ${ROW} inner join "app_projects"`)) {
      const where = /where (.*) limit \$\d+$/.exec(text)![1]!;
      const ownerMatch = new RegExp(String.raw` and "app_projects"\."user_id" = \$(\d+)\)$`).exec(where)!;
      const handoffWhere = where.slice(0, ownerMatch.index) + ")";
      const found = [...rows.values()].find((row) =>
        evaluateWhere(handoffWhere, params, row) &&
        row.project_id !== null && projectOwners.get(row.project_id) === param(params, ownerMatch[1]!));
      return { rows: found ? [[clone(found.payload)]] : [] };
    }
    if (text.startsWith(`insert into ${ROW}`)) {
      // `insertWhileOwned`: the owner columns come from the project row, which must still be the account's.
      if (text !== INSERT_WHILE_OWNED) throw new Error(`Fake DB: unknown insert ${text}`);
      const [id, prompt, source, payload, projectId, userId] = params as [string, string, string, string, string, string];
      if (projectOwners.get(projectId) !== userId || rows.has(id)) return { rows: [] };
      rows.set(id, { id, prompt, source, project_id: projectId, user_id: userId, session_id: null,
        payload: JSON.parse(payload) });
      return { rows: [[id]] };
    }
    if (text.startsWith(`update ${ROW} set `)) {
      // Lazy: the WHERE has its own `where` inside the ownership subquery.
      const match = /^update "prompt_handoffs" set (.*?) where (.*) returning "id"$/.exec(text);
      if (!match) throw new Error(`Fake DB: unknown update ${text}`);
      const updated: string[] = [];
      for (const row of rows.values()) {
        if (!evaluateWhere(match[2]!, params, row)) continue;
        applySet(match[1]!, params, row);
        updated.push(row.id);
      }
      return { rows: updated.map((id) => [id]) };
    }
    throw new Error(`Fake DB: unknown statement ${text}`);
  });

  const db = Object.assign(proxy, {
    async transaction<T>(run: (tx: typeof proxy) => Promise<T>): Promise<T> {
      statements.push({ text: "begin", params: [] });
      try {
        const result = await run(proxy);
        statements.push({ text: "commit", params: [] });
        return result;
      } catch (error) {
        statements.push({ text: "rollback", params: [] });
        throw error;
      }
    },
  });

  return {
    db,
    rows,
    projectOwners,
    statements,
    /** Lets a test change the rows as a given statement arrives (another writer landing in between). */
    onStatement(hook: (text: string) => void) {
      beforeAnswer = hook;
    },
    reset() {
      rows.clear();
      projectOwners.clear();
      statements.length = 0;
      beforeAnswer = null;
    },
  };
}

/** One instance per test file: the `@/lib/db/client` mock and the test share it. */
export const preparationFakeDb = createPreparationFakeDb();
