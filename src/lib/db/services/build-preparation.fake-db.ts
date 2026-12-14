/**
 * Test support for `build-preparation.ts`: drizzle's real query builder over
 * a driver that keeps `prompt_handoffs` and the project owners in memory.
 * It answers exactly the statement shapes the service builds and evaluates
 * their conditions; a predicate it does not know fails the test instead of
 * being ignored, so a change to the SQL has to come with a change here.
 * The real statements run against Postgres nowhere in this repo's local
 * suite; see the PR's verification notes.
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
};

type Statement = { text: string; params: unknown[] };

const clone = <T>(value: T): T => structuredClone(value);
const ROW = `"prompt_handoffs"`;

export function createPreparationFakeDb() {
  const rows = new Map<string, FakeHandoffRow>();
  const projectOwners = new Map<string, string>();
  const statements: Statement[] = [];

  const param = (params: unknown[], index: string) => params[Number(index) - 1];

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
    // The claim's holder clause first: it contains the simpler predicates below.
    take(
      new RegExp(
        String.raw`\(coalesce\(${ROW}\."payload"->'confirmed'->>'startedBy', \$(\d+)\) = \$(\d+) or \(${ROW}\."payload"->'confirmed'->>'startedBy' = \$(\d+) and not exists \(select 1 from ${ROW} "receipt" where \("receipt"\."id" = \$(\d+) and "receipt"\."user_id" = \$(\d+) and coalesce\("receipt"\."payload"->>'digest', ''\) <> 'stopped'\)\)\)\)`,
      ),
      (m) => {
        const startedBy = (confirmed()?.startedBy as string | null | undefined) ?? null;
        const key = param(params, m[2]);
        if ((startedBy ?? param(params, m[1])) === key) return true;
        const receipt = rows.get(String(param(params, m[4])));
        const accepted = receipt && receipt.user_id === param(params, m[5]) && (receipt.payload?.digest ?? "") !== "stopped";
        return startedBy === param(params, m[3]) && !accepted;
      },
    );
    take(new RegExp(String.raw`coalesce\(${ROW}\."payload"->'confirmed'->>'startedBy', \$(\d+)\) = \$(\d+)`), (m) =>
      ((confirmed()?.startedBy as string | null | undefined) ?? param(params, m[1])) === param(params, m[2]));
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

  const db = drizzle(async (text: string, params: unknown[]) => {
    statements.push({ text, params });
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
      const [id, prompt, source, projectId, userId, sessionId, payload] = params as [string, string, string, string, string, string | null, string];
      if (rows.has(id)) return { rows: [] };
      rows.set(id, { id, prompt, source, project_id: projectId, user_id: userId, session_id: sessionId,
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

  return {
    db,
    rows,
    projectOwners,
    statements,
    reset() {
      rows.clear();
      projectOwners.clear();
      statements.length = 0;
    },
  };
}

/** One instance per test file: the `@/lib/db/client` mock and the test share it. */
export const preparationFakeDb = createPreparationFakeDb();
