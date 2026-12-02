import ts from "typescript";
import {
  normalizeTelephone,
  orderedPhoneLiterals,
  readCustomerContactOrder,
} from "@/lib/builder/customer-contact-order";
import type { CustomerStructuralEdit } from "@/lib/builder/customer-intent";
import { isEnvArtifactPath } from "@/lib/integrations/stub-env-filter";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { createTsxSourceFile } from "../autofix/rules/import-binding-ast";
import type { CodeFile } from "../parser";
import { resolveLocalImportPath } from "../preview/utils";
import { findAppRouterPageFiles } from "../route-plan/path-utils";
import { buildStructuralSnapshot, isConfirmedMarkup, normalizeStructuralReference } from "./structural-markup";

type ProjectFile = Pick<CodeFile, "path" | "content">;

export type CustomerFormReplacement = {
  file: CodeFile;
  edit: CustomerStructuralEdit;
};

const EXCLUSIVE_FORM_REPLACEMENT = /^(?:(?:ersätt (?:bara|endast|enbart) kontaktformuläret på startsidan med|byt (?:bara|endast|enbart) ut kontaktformuläret på startsidan mot) två klickbara kontaktuppgifter|replace only the contact form on the (?:home page|homepage) with two clickable contact details)\s*:\s*(.+)$/iu;
const KEEP = /^(?:behåll |keep |ändra inget annat$|change nothing else$)/iu;
const SECOND_ACTION = uWordRegex("men|but|samtidigt|while|förutom|except|byt|lägg till|ta bort|ändra|skriv|visa|länka|sätt|gör|ersätt|replace|add|remove|change|write|show|use|link|set|make");
const CONTACT_REGION = uWordRegex("kontakt|contact");
const FORM_CONTENT = new Set(["div", "p", "span", "fieldset", "legend", "label", "input", "select", "option", "optgroup", "textarea", "button", "small"]);
const CONTACT_FIELD = /(?:e-?mail|e-?post|telefon|telephone|phone|meddelande|message)/iu;

function readFormOrder(prompt: string) {
  const [sentence, ...rest] = prompt.trim().split(/[.!?](?=\s|$)/u).map((text) => text.trim()).filter(Boolean);
  const destination = sentence?.match(EXCLUSIVE_FORM_REPLACEMENT)?.[1];
  if (!destination || rest.some((clause) =>
    !KEEP.test(clause) || SECOND_ACTION.test(clause.replace(/^(?:ändra inget annat|change nothing else)$/iu, "")))) {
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
  return { sentence, destination, email: email.address, phone, replaceEmailFirst: destination.indexOf(email.address) < destination.indexOf(phone) };
}

export function isExclusiveHomepageContactFormOrder(prompt: string): boolean {
  return readFormOrder(prompt) !== null;
}

function contactFormStart(source: ts.SourceFile, start: number, end: number): number | undefined {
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
      if (literal(node.openingElement, "role")?.toLowerCase().split(/\s+/).includes("search")) return;
      let contactField = false;
      let searchField = false;
      function field(child: ts.Node) {
        if (ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) {
          const tag = child.tagName.getText(source);
          if (tag === "input" || tag === "textarea") {
            const type = literal(child, "type")?.toLowerCase();
            searchField ||= type === "search";
            contactField ||= type === "email" || type === "tel" || CONTACT_FIELD.test(literal(child, "name") ?? "");
          }
        }
        ts.forEachChild(child, field);
      }
      node.children.forEach(field);
      if (contactField && !searchField) position = node.getStart(source);
      return;
    }
    if (node.pos <= start && node.end >= end) ts.forEachChild(node, visit);
  }
  visit(source);
  return position;
}

function isPageImported(page: CodeFile, files: readonly CodeFile[]): boolean {
  const byPath = new Map(files.map((file) => [file.path, file]));
  return files.some(({ path, content }) => path !== page.path && /\.[cm]?[jt]sx?$/i.test(path) &&
    ts.preProcessFile(content, true, true).importedFiles.some(({ fileName }) =>
      resolveLocalImportPath(byPath, path, fileName) === page.path));
}

/**
 * An exclusive literal edit can be prepared from the saved source. Only a
 * confirmed native form in a named contact section within the home page file
 * is eligible. Callers must fail closed if an exclusive order cannot bind
 * to an independent form.
 */
export function prepareCustomerFormReplacement(
  prompt: string,
  previousFiles: readonly CodeFile[],
): CustomerFormReplacement | null {
  const order = readFormOrder(prompt);
  if (!order) return null;
  const [page, ...duplicates] = findAppRouterPageFiles(previousFiles, "/");
  if (!page || duplicates.length || isPageImported(page, previousFiles)) return null;
  const source = createTsxSourceFile(/\.js$/i.test(page.path) ? page.path + "x" : page.path, page.content);
  const forms = buildStructuralSnapshot(previousFiles).occurrences.filter(({ kind, route, context, markup }) =>
    kind === "form" && route === "/" && context.path === page.path && context.chain.length === 1 &&
    isConfirmedMarkup(context, markup) &&
    [...markup.anchors, ...markup.scopes].some((value) => CONTACT_REGION.test(normalizeStructuralReference(value))),
  ).flatMap(({ context, markup }) => {
    const tagStart = contactFormStart(source, markup.start, markup.end);
    return tagStart === undefined ? [] : [{ context, markup, tagStart }];
  });
  const [form, ...otherForms] = forms;
  if (!form || otherForms.length) return null;
  const { start, end } = form.markup;
  if (form.context.markup.some((item) => item.start > start && item.end < end && !FORM_CONTENT.has(item.tag))) {
    return null;
  }
  const phone = '<a href="tel:' + normalizeTelephone(order.phone) + '">' + order.phone + "</a>";
  const email = '<a href="mailto:' + order.email + '">' + order.email + "</a>";
  const links = order.replaceEmailFirst ? [email, phone] : [phone, email];
  return {
    file: { ...page, content: page.content.slice(0, form.tagStart) + "<p>" + links.join(" · ") + "</p>" + page.content.slice(end) },
    edit: {
      action: "replace", kind: "form", route: "/", instance: "kontaktformuläret",
      evidence: order.sentence, destination: order.destination,
    },
  };
}

export function customerFormReplacementDrift(
  replacement: CustomerFormReplacement,
  previousFiles: readonly ProjectFile[],
  files: readonly ProjectFile[],
): string[] {
  const expected = new Map(previousFiles.filter(({ path }) => !isEnvArtifactPath(path)).map(({ path, content }) =>
    [path, path === replacement.file.path ? replacement.file.content : content]));
  const actual = new Map(files.filter(({ path }) => !isEnvArtifactPath(path)).map(({ path, content }) => [path, content]));
  return [...new Set([...expected.keys(), ...actual.keys()])].filter((path) => expected.get(path) !== actual.get(path));
}
