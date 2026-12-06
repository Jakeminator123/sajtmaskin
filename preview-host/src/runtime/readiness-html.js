"use strict";

const { parse } = require("parse5");

const NON_CONTENT = new Set(["script", "style", "template", "noscript", "svg", "nextjs-portal"]);
const PENDING_BOUNDARIES = new Set(["$?", "$!", "$~"]);
const MIN_BODY_TEXT = 50;
const normalize = text => text.replace(/[\s\p{Default_Ignorable_Code_Point}]+/gu, " ").trim();

// React emits fallback children between these sibling comments. Completed
// boundaries use `$` and their content can be inspected normally.
function renderedChildren(node) {
  let pendingDepth = 0;
  return node.childNodes.filter(child => {
    if (child.nodeName !== "#comment") return pendingDepth === 0;
    if (PENDING_BOUNDARIES.has(child.data) || (pendingDepth && child.data === "$")) pendingDepth++;
    else if (pendingDepth && child.data === "/$") pendingDepth--;
    return false;
  });
}

function htmlBodyHasMeaningfulVisibleText(html) {
  const root = parse(html).childNodes.find(node => node.tagName === "html");
  const body = root?.childNodes.find(node => node.tagName === "body");
  if (!body) return false;
  const head = root.childNodes.find(node => node.tagName === "head");
  const titleNode = head?.childNodes.find(node => node.tagName === "title");
  const title = normalize(titleNode?.childNodes.map(node => node.value || "").join("") || "");
  const headings = [];
  const pending = [{ node: body, inMain: false, heading: null }];
  let visibleChars = 0;

  while (pending.length) {
    const { node, inMain, heading } = pending.pop();
    if (node.nodeName === "#text") {
      visibleChars += normalize(node.value).length;
      if (visibleChars >= MIN_BODY_TEXT) return true;
      heading?.push(node.value);
      continue;
    }
    if (!node.tagName || NON_CONTENT.has(node.tagName)) continue;
    const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
    if (
      Object.hasOwn(attrs, "hidden") || attrs["aria-hidden"]?.toLowerCase() === "true" ||
      attrs["aria-busy"]?.toLowerCase() === "true" || attrs.role === "status" || attrs.role === "progressbar" ||
      (node.tagName === "dialog" && !Object.hasOwn(attrs, "open")) ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style || "")
    ) continue;

    const main = inMain || node.tagName === "main" || attrs.role === "main";
    let activeHeading = heading;
    if (main && (node.tagName === "h1" || (attrs.role === "heading" && attrs["aria-level"] === "1"))) {
      activeHeading = [];
      headings.push(activeHeading);
    }
    let children = renderedChildren(node);
    if (node.tagName === "details" && !Object.hasOwn(attrs, "open")) {
      const summary = children.find(child => child.tagName === "summary");
      children = summary ? [summary] : [];
    }
    for (let i = children.length - 1; i >= 0; i--) pending.push({ node: children[i], inMain: main, heading: activeHeading });
  }

  // A deliberately tiny page can expose just its name. For short bodies,
  // require a visible primary heading that independently matches the document
  // title, so a generic loading heading alone cannot release the preview.
  return Boolean(title) && headings.some(parts => normalize(parts.join("")) === title);
}

module.exports = { htmlBodyHasMeaningfulVisibleText };
