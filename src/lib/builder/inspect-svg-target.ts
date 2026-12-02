export type InspectSvgTarget = {
  selector: string;
  name: string | null;
  text: string | null;
  sourcePath: string | null;
};

/** Self-contained browser function shared by the injected bridge and Playwright. */
export function describeInspectSvgTarget(hit: Element | { selector: string; x: number; y: number }): InspectSvgTarget | null {
  let leaf: Element | null;
  if ("nodeType" in hit) {
    leaf = hit;
  } else {
    try {
      const selected = document.querySelectorAll(hit.selector);
      if (selected.length !== 1) return null;
      leaf = document.elementFromPoint(hit.x, hit.y);
      if (!leaf || (!selected[0].contains(leaf) && !leaf.contains(selected[0]))) return null;
    } catch {
      return null;
    }
  }
  const svg = leaf.closest("svg");
  if (!svg || !svg.getClientRects().length) return null;

  function clean(value: string | null | undefined, max: number) {
    return value?.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) || null;
  }
  const visibility = new Map<Element, boolean>();
  function shown(element: Element): boolean {
    const cached = visibility.get(element);
    if (cached !== undefined) return cached;
    const style = getComputedStyle(element);
    const visible = style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse" &&
      style.opacity !== "0" && (!element.parentElement || shown(element.parentElement));
    visibility.set(element, visible);
    return visible;
  }
  if (!shown(svg)) return null;
  function uniqueSelector(svg: SVGSVGElement) {
    const parts: string[] = [];
    for (let node: Element | null = svg; node && node.localName !== "html"; node = node.parentElement) {
      if (node.id) {
        const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(node.id)
          : /^[a-z_][\w-]*$/i.test(node.id) ? node.id : null;
        if (escaped && node !== svg && document.querySelectorAll("#" + escaped).length === 1) {
          // A named card can own one illustration and several decorative icons.
          // A selector that already identifies the artwork without an index also survives a wrapper change.
          const candidates = svg.getAttribute("role") === "img" ? ['svg[role="img"]', "svg"] : ["svg"];
          for (const candidate of candidates) {
            const matches = node.querySelectorAll(candidate);
            const selector = "#" + escaped + " " + candidate;
            if (matches.length === 1 && matches[0] === svg && selector.length <= 400) return selector;
          }
        }
        const selector = escaped && ["#" + escaped, ...parts].join(" > ");
        if (selector && selector.length <= 400) {
          const matches = document.querySelectorAll(selector);
          if (matches.length === 1 && matches[0] === svg) return selector;
        }
      }
      const siblings = Array.from(node.parentElement?.children ?? []).filter((item) => item.localName === node!.localName);
      parts.unshift(node.localName + ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")");
    }
    const selector = parts.join(" > ");
    if (!selector || selector.length > 400) return null;
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === svg ? selector : null;
  }
  const selector = uniqueSelector(svg);
  if (!selector) return null;

  function readVisibleText(container: Element): string | null {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    for (let count = 0, node = walker.nextNode(); node && count < 60; count += 1, node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest("svg") !== svg || parent.closest("defs,clipPath,mask,pattern,symbol") || !shown(parent) ||
          !parent.getClientRects().length) continue;
      const bounds = parent.getBoundingClientRect();
      if (bounds.width > 0 && bounds.height > 0 && node.nodeValue) parts.push(node.nodeValue.slice(0, 240));
    }
    return clean(parts.join(""), 240);
  }
  const labelIds = (svg.getAttribute("aria-labelledby") || "").split(/\s+/).slice(0, 8);
  const labels = labelIds.flatMap((id) => {
    const element = id && document.getElementById(id);
    if (!element || !svg.contains(element)) return [];
    return [element.localName === "title" ? element.textContent : readVisibleText(element)];
  });
  const name = clean(labels.join(" "), 160) || clean(svg.getAttribute("aria-label"), 160) ||
    clean(Array.from(svg.children).find((element) => element.localName === "title")?.textContent, 160);
  const visibleText = Array.from(svg.querySelectorAll("text")).slice(0, 40).map(readVisibleText).filter(Boolean);
  let sourcePath: string | null = null;
  for (let node: Element | null = svg; node; node = node.parentElement) {
    const path = node.getAttribute("data-sajtmaskin-source")?.trim();
    if (path && path.length <= 240 && /^(?:[\w@()[\].-]+\/)*[\w.-]+\.[jt]sx?(?::\d+)?$/i.test(path) && !path.split("/").some((segment) => segment === "..")) {
      sourcePath = path;
      break;
    }
  }
  return { selector, name, text: clean(visibleText.join(" "), 240), sourcePath };
}

/** Bridge and capture responses are untrusted; keep only the four bounded data fields. */
export function readInspectSvgTarget(value: unknown): InspectSvgTarget | undefined {
  if (!value || typeof value !== "object") return;
  const candidate = value as Partial<InspectSvgTarget>;
  if (typeof candidate.selector !== "string" || !candidate.selector.trim() || candidate.selector.length > 400 || /[\r\n]/.test(candidate.selector)) return;
  const clean = (text: unknown, max: number) => typeof text === "string"
    ? text.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) || null : null;
  const sourcePath = typeof candidate.sourcePath === "string" && candidate.sourcePath.length <= 240 &&
    /^(?:[\w@()[\].-]+\/)*[\w.-]+\.[jt]sx?(?::\d+)?$/i.test(candidate.sourcePath) &&
    !candidate.sourcePath.split("/").some((segment) => segment === "..") ? candidate.sourcePath : null;
  return { selector: candidate.selector.trim(), name: clean(candidate.name, 160), text: clean(candidate.text, 240), sourcePath };
}
