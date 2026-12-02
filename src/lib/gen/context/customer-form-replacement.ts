import ts from "typescript";
import {
  normalizeTelephone,
  orderedPhoneLiterals,
  readCustomerContactOrder,
} from "@/lib/builder/customer-contact-order";
import {
  customerPreservesContactForm,
  readCustomerIntentForPrompt,
  readCustomerStructuralEditForPrompt,
  readGroundedContactLinks,
  type CustomerIntent,
  type CustomerStructuralEdit,
} from "@/lib/builder/customer-intent";
import { isIntegrationManifestPath } from "@/lib/integrations/integration-manifest";
import { isEnvArtifactPath } from "@/lib/integrations/stub-env-filter";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { createTsxSourceFile } from "../autofix/rules/import-binding-ast";
import type { CodeFile } from "../parser";
import { resolveLocalImportPath } from "../preview/utils";
import { findAppRouterPageFiles } from "../route-plan/path-utils";
import { resolveStructuralEditRoute, resolveStructuralEditTarget } from "./structural-edits";
import {
  buildStructuralSnapshot, isConfirmedMarkup, normalizeStructuralReference, readConfirmedMarkupText, type StructuralOccurrence,
} from "./structural-markup";

type ProjectFile = Pick<CodeFile, "path" | "content">;

export type CustomerFormReplacement = {
  source: CodeFile;
  start: number;
  end: number;
  canonicalFile?: CodeFile;
  contacts: readonly { href: string; text: string }[];
  edit: CustomerStructuralEdit;
  route: string;
};

const EXCLUSIVE_FORM_REPLACEMENT = /^(?:(?:ersätt (?:bara|endast|enbart) kontaktformuläret på startsidan med|byt (?:bara|endast|enbart) ut kontaktformuläret på startsidan mot) två klickbara kontaktuppgifter|replace only the contact form on the (?:home page|homepage) with two clickable contact details)\s*:\s*(.+)$/iu;
const KEEP = /^(?:behåll |keep |ändra inget annat$|change nothing else$)/iu;
const SECOND_ACTION = uWordRegex("men|but|samtidigt|while|förutom|except|byt|lägg till|ta bort|ändra|skriv|visa|länka|sätt|gör|ersätt|replace|add|remove|change|write|show|use|link|set|make");
const CONTACT_REGION = uWordRegex("kontakt|contact");
const FORM_CONTENT = new Set(["div", "p", "span", "fieldset", "legend", "label", "input", "select", "option", "optgroup", "textarea", "button", "small"]);
const CONTACT_FIELD = /(?:e-?mail|e-?post|telefon|telephone|phone)/iu;
const CONTACT_FORM = uWordRegex("kontakt(?:a|formulär(?:et)?)?|contact(?:[-_ ]?form)?|meddelande|message");
const CONTACT_LINK_CONTENT = new Set(["div", "p", "span", "a", "small"]);

function isPreservationClause(value: string): boolean {
  const clause = value.trim().replace(/[.!?]+$/u, "");
  return KEEP.test(clause) && !SECOND_ACTION.test(clause.replace(/^(?:ändra inget annat|change nothing else)$/iu, ""));
}

function readFormOrder(prompt: string) {
  const [sentence, ...rest] = prompt.trim().split(/[.!?](?=\s|$)/u).map((text) => text.trim()).filter(Boolean);
  const destination = sentence?.match(EXCLUSIVE_FORM_REPLACEMENT)?.[1];
  if (!destination || rest.some((clause) => !isPreservationClause(clause)) ||
      customerPreservesContactForm(sentence, prompt, "kontaktformuläret")) {
    return null;
  }
  const [email, ...otherEmails] = readCustomerContactOrder(sentence).visible;
  const [phone, ...otherPhones] = orderedPhoneLiterals(sentence);
  if (!email?.requireMailto || !/^[\w.+-]+@[\w.-]+$/u.test(email.address) ||
      !phone || otherEmails.length || otherPhones.length) return null;
  const remainder = destination.replace(email.address, "").replace(phone, "").trim();
  if (!/^(?:telefon(?:nummer)?|phone(?: number)?)\s+(?:och|and)\s+(?:e-post|mejl|email)$/iu.test(remainder) &&
      !/^(?:e-post|mejl|email)\s+(?:och|and)\s+(?:telefon(?:nummer)?|phone(?: number)?)$/iu.test(remainder)) {
    return null;
  }
  return { sentence, destination, email: email.address, phone };
}

export function isExclusiveHomepageContactFormOrder(prompt: string): boolean {
  return readFormOrder(prompt) !== null;
}

export function resolveContactFormEdit(prompt: string, value: CustomerIntent | null | undefined): CustomerStructuralEdit | undefined {
  const intent = readCustomerIntentForPrompt(value, prompt);
  const [edit, ...otherEdits] = intent?.structuralEdits ?? [];
  if (!intent || !edit || otherEdits.length || !readGroundedContactLinks(edit) ||
      intent.designDecisions?.length || intent.references.length) return;
  const evidence = edit.evidence.normalize("NFC");
  if ([...intent.requested, ...intent.excluded].some((claim) =>
    (claim.capability !== null && claim.capability !== "contact-form") ||
    !evidence.includes(claim.evidence.normalize("NFC")))) return;
  // An unmatched clause may contain an order the classifier missed.
  let rest = prompt.normalize("NFC").replace(evidence, "");
  for (const { evidence: preserve } of intent.preserve) {
    if (isPreservationClause(preserve)) {
      rest = rest.replace(preserve.normalize("NFC"), "");
    }
  }
  if (!/[\p{L}\p{N}]/u.test(rest)) return edit;
}

function isDirectExportReturn(node: ts.JsxElement, exportName: string): boolean {
  let value: ts.Node = node;
  while (ts.isJsxElement(value.parent) || ts.isJsxFragment(value.parent) || ts.isParenthesizedExpression(value.parent)) {
    value = value.parent;
  }
  const returned = value.parent;
  const owner = ts.isReturnStatement(returned) && ts.isBlock(returned.parent)
    ? returned.parent.parent
    : returned;
  const isExportedBinding = (name: string, statement: ts.FunctionDeclaration | ts.VariableStatement): boolean => {
    if (!ts.isSourceFile(statement.parent)) return false;
    if (name === exportName && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      return true;
    }
    return statement.parent.statements.some((candidate) => {
      if (ts.isExportAssignment(candidate) && !candidate.isExportEquals && ts.isIdentifier(candidate.expression)) {
        return exportName === "default" && candidate.expression.text === name;
      }
      return ts.isExportDeclaration(candidate) && !candidate.moduleSpecifier && candidate.exportClause &&
        ts.isNamedExports(candidate.exportClause) && candidate.exportClause.elements.some((item) =>
          !candidate.isTypeOnly && !item.isTypeOnly && item.name.text === exportName &&
          (item.propertyName ?? item.name).text === name);
    });
  };
  if (ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)) {
    if (ts.isExportAssignment(owner.parent)) return exportName === "default" && !owner.parent.isExportEquals;
    const binding = owner.parent;
    if (!ts.isVariableDeclaration(binding) || !ts.isIdentifier(binding.name) ||
        !ts.isVariableDeclarationList(binding.parent) || !(binding.parent.flags & ts.NodeFlags.Const) ||
        !ts.isVariableStatement(binding.parent.parent)) return false;
    return isExportedBinding(binding.name.text, binding.parent.parent);
  }
  if (!ts.isFunctionDeclaration(owner) || !ts.isSourceFile(owner.parent)) return false;
  const flags = ts.getCombinedModifierFlags(owner);
  if (exportName === "default" && (flags & ts.ModifierFlags.Default)) return true;
  return Boolean(owner.name && isExportedBinding(owner.name.text, owner));
}

function contactFormStart(source: ts.SourceFile, start: number, end: number, exportName: string): number | undefined {
  let position: number | undefined;
  const literal = (opening: ts.JsxOpeningLikeElement, name: string) => {
    const attribute = opening.attributes.properties.find((item) =>
      ts.isJsxAttribute(item) && item.name.getText(source) === name);
    if (!attribute || !ts.isJsxAttribute(attribute)) return;
    const value = attribute.initializer;
    if (value && ts.isStringLiteral(value)) return value.text;
    if (value && ts.isJsxExpression(value) && value.expression && ts.isStringLiteral(value.expression)) return value.expression.text;
  };
  function visit(node: ts.Node) {
    if (node.pos === start && node.end === end && ts.isJsxElement(node) &&
        node.openingElement.tagName.getText(source) === "form") {
      if (!isDirectExportReturn(node, exportName) || node.openingElement.attributes.properties.some(ts.isJsxSpreadAttribute) ||
          literal(node.openingElement, "role")?.toLowerCase().split(/\s+/).includes("search")) return;
      let contactField = false;
      let searchField = false;
      let customerEmail = false;
      let submit = false;
      const names = ["name", "id", "aria-label"].map((key) => literal(node.openingElement, key) ?? "");
      let contactPurpose = names.some((name) => CONTACT_FORM.test(name));
      function field(child: ts.Node) {
        if (ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) {
          const tag = child.tagName.getText(source);
          if (tag === "input" || tag === "textarea") {
            const type = literal(child, "type")?.toLowerCase();
            const name = literal(child, "name") ?? "";
            searchField ||= type === "search";
            contactField ||= type === "email" || type === "tel" || CONTACT_FIELD.test(name);
            contactPurpose ||= /^(?:meddelande|message)$/iu.test(name);
            customerEmail ||= /^(?:customer email|kund e post)$/.test(normalizeStructuralReference(name));
          }
        }
        if (ts.isJsxElement(child) && child.openingElement.tagName.getText(source) === "button") {
          const caption = child.children.filter(ts.isJsxText).map((text) => text.getText(source)).join("").trim();
          contactPurpose ||= CONTACT_FORM.test(caption);
          submit ||= /^(?:skicka|send)$/iu.test(caption);
        }
        ts.forEachChild(child, field);
      }
      node.children.forEach(field);
      if ((contactPurpose || (!names.some(Boolean) && customerEmail && submit)) && contactField && !searchField) {
        position = node.getStart(source);
      }
      return;
    }
    if (node.pos <= start && node.end >= end) ts.forEachChild(node, visit);
  }
  visit(source);
  return position;
}

function hasIndependentImport(file: CodeFile, files: readonly CodeFile[], onlyImporter?: string): boolean {
  const byPath = new Map(files.map((file) => [file.path, file]));
  return files.some(({ path, content }) => path !== file.path && path !== onlyImporter && /\.[cm]?[jt]sx?$/i.test(path) &&
    ts.preProcessFile(content, true, true).importedFiles.some(({ fileName }) =>
      resolveLocalImportPath(byPath, path, fileName) === file.path));
}

/** Bind the replacement to one confirmed, unshared form in the saved source. */
export function prepareCustomerFormReplacement(
  prompt: string,
  previousFiles: readonly CodeFile[],
  decidedEdit?: CustomerStructuralEdit,
): CustomerFormReplacement | null {
  const edit = decidedEdit ? readCustomerStructuralEditForPrompt(decidedEdit, prompt) : undefined;
  const links = edit && readGroundedContactLinks(edit);
  const legacy = decidedEdit ? null : readFormOrder(prompt);
  const order = links ?? legacy;
  const destination = edit?.destination ?? legacy?.destination;
  if (!order || !destination) return null;
  const route = edit?.route ? resolveStructuralEditRoute(edit.route) : "/";
  const [page, ...duplicates] = findAppRouterPageFiles(previousFiles, route);
  if (!page || duplicates.length) return null;
  const snapshot = buildStructuralSnapshot(previousFiles);
  const target = edit ? resolveStructuralEditTarget(snapshot, edit) : null;
  if (edit && !target) return null;
  const matches: StructuralOccurrence[] = target ? [target.element] : snapshot.occurrences
    .filter(({ markup, context }) => [...markup.anchors, ...markup.scopes, ...context.anchors, ...context.scopes]
      .some((value) => CONTACT_REGION.test(normalizeStructuralReference(value))));
  const forms = matches.flatMap(({ kind, route: formRoute, context, markup }) => {
    if (kind !== "form" || formRoute !== route || context.chain[0] !== page.path ||
        !isConfirmedMarkup(context, markup)) return [];
    const file = previousFiles.find(({ path }) => path === context.path);
    if (!file) return [];
    const source = createTsxSourceFile(/\.js$/i.test(file.path) ? file.path + "x" : file.path, file.content);
    const tagStart = contactFormStart(source, markup.start, markup.end, context.exportName);
    return tagStart === undefined ? [] : [{ context, markup, tagStart, file }];
  });
  const [form, ...otherForms] = forms;
  if (!form || otherForms.length) return null;
  const { start, end } = form.markup;
  const mountPath = form.context.chain;
  const mountedPaths = [...snapshot.contextsByRoute.values()].flatMap((contexts) => contexts.map(({ path }) => path));
  const sharedMount = mountPath.some((path) => mountedPaths.filter((mounted) => mounted === path).length > 1);
  const sharedImport = mountPath.some((path, index) => {
    const file = previousFiles.find((item) => item.path === path);
    return file && hasIndependentImport(file, previousFiles, mountPath[index - 1]);
  });
  if (sharedMount || sharedImport ||
      form.context.markup.some((item) => item.start > start && item.end < end && !FORM_CONTENT.has(item.tag))) {
    return null;
  }
  const phone = { href: "tel:" + normalizeTelephone(order.phone), text: order.phone };
  const email = { href: "mailto:" + order.email, text: order.email };
  const contacts = destination.indexOf(order.email) < destination.indexOf(order.phone) ? [email, phone] : [phone, email];
  const canonical = Boolean(edit) || form.file.path === page.path && mountPath.length === 1;
  const replacement = "<p>" + contacts.map(({ href, text }) => '<a href="' + href + '">' + text + "</a>").join(" · ") + "</p>";
  return {
    source: form.file,
    start: form.tagStart,
    end,
    contacts,
    route,
    canonicalFile: canonical ? { ...form.file, content: form.file.content.slice(0, form.tagStart) + replacement + form.file.content.slice(end) } : undefined,
    edit: edit ?? {
      action: "replace", kind: "form", route: "/", instance: "kontaktformuläret",
      evidence: legacy?.sentence ?? prompt, destination,
    },
  };
}

function provesContactLinks(replacement: CustomerFormReplacement, files: readonly ProjectFile[], content: string): boolean {
  const prefix = replacement.source.content.slice(0, replacement.start);
  const suffix = replacement.source.content.slice(replacement.end);
  if (!content.startsWith(prefix) || !content.endsWith(suffix)) return false;
  const replacementEnd = content.length - suffix.length;
  const contexts = buildStructuralSnapshot(files).contextsByRoute.get(replacement.route) ?? [];
  const [context, ...others] = contexts.filter(({ path }) => path === replacement.source.path);
  if (!context || others.length) return false;
  const items = context.markup.filter(({ end }) => end > replacement.start && end <= replacementEnd);
  const anchors = items.filter(({ tag }) => tag === "a");
  return items.every(({ tag }) => CONTACT_LINK_CONTENT.has(tag)) && anchors.length === replacement.contacts.length &&
    replacement.contacts.every(({ href, text }) => anchors.some((item) =>
      item.href === href && readConfirmedMarkupText(context, item).trim() === text));
}

export function customerFormReplacementDrift(
  replacement: CustomerFormReplacement,
  previousFiles: readonly ProjectFile[],
  files: readonly ProjectFile[],
  repairManifestBase?: readonly ProjectFile[],
): string[] {
  // Finalize rebuilds the internal manifest from the prepared source. Server
  // repair has no such injection and receives its existing bytes separately.
  const isProjectSource = ({ path }: ProjectFile) => !isEnvArtifactPath(path) && !isIntegrationManifestPath(path);
  const expectedFiles = previousFiles.filter(isProjectSource);
  if (repairManifestBase) expectedFiles.push(...repairManifestBase.filter(({ path }) => isIntegrationManifestPath(path)));
  const expected = new Map(expectedFiles.map(({ path, content }) => [path, content]));
  const actual = new Map(files.filter((file) => isProjectSource(file) ||
    (repairManifestBase && isIntegrationManifestPath(file.path))).map(({ path, content }) => [path, content]));
  const path = replacement.source.path;
  const content = actual.get(path);
  const drift = [...new Set([...expected.keys(), ...actual.keys()])].filter((file) => file !== path && expected.get(file) !== actual.get(file));
  if (content === undefined || (replacement.canonicalFile
    ? replacement.canonicalFile.content !== content
    : !provesContactLinks(replacement, files, content))) drift.push(path);
  return drift;
}
