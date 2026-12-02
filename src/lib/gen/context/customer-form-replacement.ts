import {
  normalizeTelephone,
  orderedPhoneLiterals,
  readCustomerContactOrder,
} from "@/lib/builder/customer-contact-order";
import type { CustomerStructuralEdit } from "@/lib/builder/customer-intent";
import { isEnvArtifactPath } from "@/lib/integrations/stub-env-filter";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { CodeFile } from "../parser";
import { findAppRouterPageFiles } from "../route-plan/path-utils";
import { buildStructuralSnapshot, isConfirmedMarkup, normalizeStructuralReference } from "./structural-markup";

type ProjectFile = Pick<CodeFile, "path" | "content">;

export type CustomerFormReplacement = {
  file: CodeFile;
  edit: CustomerStructuralEdit;
};

const EXCLUSIVE_FORM_REPLACEMENT = /^(?:(?:ersätt (?:bara|endast|enbart) kontaktformuläret på startsidan med|byt (?:bara|endast|enbart) ut kontaktformuläret på startsidan mot) två klickbara kontaktuppgifter|replace only the contact form on the (?:home page|homepage) with two clickable contact details)\s*:\s*(.+)$/iu;
const KEEP = /^(?:behåll |keep |ändra inget annat$|change nothing else$)/iu;
const CONTRAST = uWordRegex("men|but|samtidigt|while|förutom|except|byt|lägg till|ta bort|ändra|replace|add|remove|change");
const CONTACT_REGION = uWordRegex("kontakt|contact");
const FORM_CONTENT = new Set(["div", "p", "span", "fieldset", "legend", "label", "input", "select", "option", "optgroup", "textarea", "button", "small"]);

function readFormOrder(prompt: string) {
  const [sentence, ...rest] = prompt.trim().split(/[.!?](?=\s|$)/u).map((text) => text.trim()).filter(Boolean);
  const destination = sentence?.match(EXCLUSIVE_FORM_REPLACEMENT)?.[1];
  if (!destination || rest.some((clause) =>
    !KEEP.test(clause) || CONTRAST.test(clause.replace(/^(?:ändra inget annat|change nothing else)$/iu, "")))) {
    return null;
  }
  const [email, ...otherEmails] = readCustomerContactOrder(sentence).visible;
  const [phone, ...otherPhones] = orderedPhoneLiterals(sentence);
  if (!email?.requireMailto || !/^[\w.%+-]+@[\w.-]+$/u.test(email.address) ||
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

/**
 * An exclusive literal edit can be prepared from the saved source. Only a
 * confirmed native form in a named contact section within the home page file
 * is eligible. Shared components or ambiguous render sites stay with the
 * general structural edit pipeline.
 */
export function prepareCustomerFormReplacement(
  prompt: string,
  previousFiles: readonly CodeFile[],
): CustomerFormReplacement | null {
  const order = readFormOrder(prompt);
  if (!order) return null;
  const [page, ...duplicates] = findAppRouterPageFiles(previousFiles, "/");
  if (!page || duplicates.length) return null;
  const forms = buildStructuralSnapshot(previousFiles).occurrences.filter(({ kind, route, context, markup }) =>
    kind === "form" && route === "/" && isConfirmedMarkup(context, markup) &&
    [...markup.anchors, ...markup.scopes].some((value) => CONTACT_REGION.test(normalizeStructuralReference(value))),
  );
  const [form, ...otherForms] = forms;
  if (!form || otherForms.length || form.context.path !== page.path || form.context.chain.length !== 1) return null;
  const { start, end } = form.markup;
  if (form.context.markup.some((item) => item.start > start && item.end < end && !FORM_CONTENT.has(item.tag))) {
    return null;
  }
  const source = page.content.slice(start, end);
  // Keep the source indentation outside the replaced JSX node.
  const tag = source.search(/<form(?=\s|\/?>)/u);
  if (tag < 0 || !/^\s*$/u.test(source.slice(0, tag))) return null;
  const phone = '<a href="tel:' + normalizeTelephone(order.phone) + '">' + order.phone + "</a>";
  const email = '<a href="mailto:' + order.email + '">' + order.email + "</a>";
  const links = order.replaceEmailFirst ? [email, phone] : [phone, email];
  return {
    file: { ...page, content: page.content.slice(0, start + tag) + "<p>" + links.join(" · ") + "</p>" + page.content.slice(end) },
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
