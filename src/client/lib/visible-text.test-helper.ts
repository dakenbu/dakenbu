function hasZeroScale(transform: string): boolean {
  for (const [, args] of transform.matchAll(/\bscale[xy]?\(([^()]*)\)/gi)) {
    if (args.split(",").some(arg => /^[+-]?(?:0+|0*\.0+)%?$/.test(arg.trim()))) return true;
  }
  return false;
}

export function visibleText(node: Node): string {
  if (node.nodeType !== Node.TEXT_NODE) return Array.from(node.childNodes, visibleText).join("");
  let colorResolved = false;
  let fontSizeResolved = false;
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (!fontSizeResolved) {
      const size = Number.parseFloat(el.style.fontSize);
      if (size === 0) return "";
      fontSizeResolved = size > 0;
    }
    const color = el.style.color;
    if (!colorResolved && color && !/^(inherit|unset|currentcolor|revert|revert-layer)$/i.test(color)) {
      // Inline CSSOM serializes zero-alpha RGB as rgba(r, g, b, 0).
      if (/^transparent$|^rgba\([^()]+,\s*0\)$/i.test(color)) return "";
      colorResolved = true;
    }
    const { display, visibility, opacity, filter, contentVisibility, transform } = el.style;
    if (el.matches("script, noscript, style, dialog:not([open]), [hidden], .hidden, .invisible, .sr-only, .opacity-0") ||
        el.matches("[popover]:not(:popover-open)") ||
        display === "none" || visibility === "hidden" || visibility === "collapse" ||
        opacity === "0" || contentVisibility === "hidden" ||
        hasZeroScale(transform) ||
        /\bopacity\(\s*(?:0+|0*\.0+)%?\s*\)/i.test(filter)) return "";
    if (el.matches("details:not([open])")) {
      const summary = Array.from(el.children).find(child => child.matches("summary"));
      if (!summary?.contains(node)) return "";
    }
  }
  return node.textContent!;
}
