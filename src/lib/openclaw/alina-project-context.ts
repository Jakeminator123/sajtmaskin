import { createHash } from "node:crypto";
import ts from "typescript";
import { z } from "zod";
import type { Version } from "@/lib/db/chat-repository-pg";
import { parseStoredCodeFilesJson } from "@/lib/gen/stored-code-files";
import { extractAppRoutePathsFromFilePaths } from "@/lib/gen/route-plan/path-utils";
import { resolveDossierIdsPresentInVersion } from "@/lib/gen/dossiers/version-presence";
import { alinaConversation } from "./alina-scope";

const id = z.string().trim().min(1).max(160);
export const alinaProjectBinding = z
  .object({
    projectId: id,
    chatId: id.optional(),
    versionId: id.optional(),
  })
  .strict()
  .refine((value) => !value.versionId || !!value.chatId, {
    message: "En version kräver ett chatt-id.",
  });

export type AlinaProjectBinding = z.infer<typeof alinaProjectBinding>;

function codeFacts(file: { path: string; content: string }) {
  const source = ts.createSourceFile(
    file.path,
    file.content,
    ts.ScriptTarget.Latest,
    false,
    file.path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const tags = new Set<string>();
  const tables: { name: string; modelFields: string[] }[] = [];
  const tableFactories = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "drizzle-orm/pg-core"
    )
      continue;
    const named = statement.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const spec of named.elements) {
      if ((spec.propertyName ?? spec.name).text === "pgTable") tableFactories.add(spec.name.text);
    }
  }
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName) && tags.size < 32) tags.add(node.tagName.text.slice(0, 80));
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      tableFactories.has(node.expression.text)
    ) {
      const [name, columns] = node.arguments;
      if (
        name &&
        ts.isStringLiteral(name) &&
        /^[\w-]{1,64}$/.test(name.text) &&
        columns &&
        ts.isObjectLiteralExpression(columns) &&
        tables.length < 12
      ) {
        const fields = columns.properties
          .flatMap((prop) =>
            ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)
              ? [prop.name.text.slice(0, 64)]
              : [],
          )
          .slice(0, 30);
        tables.push({ name: name.text, modelFields: fields });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { path: file.path, jsxTags: [...tags], declaredPgTables: tables };
}

/** Structural evidence only. Strings, comments, env files and row values never enter the model context. */
export function projectCodeFacts(files: { path: string; content: string }[]) {
  const paths = files.map((f) => f.path);
  const source = files.filter(
    (f) =>
      /^(?:src\/)?(?:app|components|lib|db)\/[\w/()[\].@-]+\.[jt]sx?$/.test(f.path) &&
      !f.path.split("/").some((p) => p === ".." || p.startsWith(".")) &&
      f.content.length <= 65_536,
  );
  function rank(path: string) {
    if (/(?:^|\/)schema(?:\/|\.[jt]sx?$)/i.test(path)) return 0;
    if (/(?:^|\/)(?:hero|page)\.[jt]sx?$/i.test(path)) return 1;
    return 2;
  }
  const inspected = [];
  let budget = 6000;
  for (const file of source.sort((a, b) => rank(a.path) - rank(b.path)).slice(0, 16)) {
    const summary = codeFacts(file);
    const cost = JSON.stringify(summary).length;
    if (cost <= budget) {
      inspected.push(summary);
      budget -= cost;
    }
  }
  return {
    fileCount: files.length,
    pagePaths: extractAppRoutePathsFromFilePaths(source.map((f) => f.path)).slice(0, 50),
    dossiersWithOwnedFiles: resolveDossierIdsPresentInVersion(paths),
    inspectedFiles: inspected,
  };
}

export function alinaVersionFacts(version: Version) {
  const files = parseStoredCodeFilesJson(version.files_json);
  return {
    id: version.id,
    number: version.version_number,
    stage: version.lifecycle_stage,
    verification: version.verification_state,
    code: files ? projectCodeFacts(files) : null,
  };
}

/** Authenticate against the signed-in customer's app project, then bind the exact engine row. */
export async function readAlinaProject(
  request: Request,
  userId: string,
  binding: AlinaProjectBinding,
) {
  const { getProjectByIdForOwner } = await import("@/lib/db/services/projects");
  const project = await getProjectByIdForOwner(binding.projectId, { userId });
  if (!project || project.user_id !== userId) return null;
  if (!binding.chatId) {
    return {
      conversation: alinaConversation(userId, "demo", "owned-project", project.id),
      facts: { projectName: project.name, version: null },
    };
  }
  const { getEngineVersionForChatByIdForRequest, getLatestEngineVersionForChatForRequest } =
    await import("@/lib/tenant");
  const owned = binding.versionId
    ? await getEngineVersionForChatByIdForRequest(request, binding.chatId, binding.versionId)
    : await getLatestEngineVersionForChatForRequest(request, binding.chatId);
  if (
    !owned ||
    owned.chat.project_id !== project.id ||
    owned.chat.id !== binding.chatId ||
    owned.version.chat_id !== owned.chat.id ||
    (binding.versionId && owned.version.id !== binding.versionId)
  )
    return null;
  const v = owned.version;
  const revision = v.files_revision ?? createHash("sha256").update(v.files_json).digest("hex");
  return {
    conversation: alinaConversation(
      userId,
      "demo",
      "owned-project",
      project.id,
      owned.chat.id,
      v.id,
      revision,
    ),
    facts: {
      projectName: project.name,
      version: alinaVersionFacts(v),
    },
  };
}
export type AlinaProjectFacts = NonNullable<Awaited<ReturnType<typeof readAlinaProject>>>["facts"];
