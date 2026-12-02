type Child = Node | string | false | null | undefined;

/** Minimal element factory: `h("div", { class: "x", onclick }, child...)`. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false || value === null) {
      continue;
    }
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2), value as EventListener);
    } else if (key === "style" && typeof value === "object") {
      for (const [prop, v] of Object.entries(value as Record<string, string>)) {
        if (prop.startsWith("--")) {
          el.style.setProperty(prop, v);
        } else {
          (el.style as unknown as Record<string, string>)[prop] = v;
        }
      }
    } else if (key === "html") {
      el.innerHTML = String(value);
    } else {
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child === false || child === null || child === undefined) {
      continue;
    }
    el.append(child);
  }
  return el;
}

/** CSS hex string for a numeric color. */
export function cssColor(color: number): string {
  return `#${color.toString(16).padStart(6, "0")}`;
}
