import { h } from "./dom";

// Lucide "wallet" icon (ISC license, https://lucide.dev), drawn with currentColor.
const WALLET_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/>' +
  '<path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>';

/** Inline wallet icon that follows the surrounding text color. */
export function walletIcon(): HTMLElement {
  return h("span", { class: "icon", html: WALLET_SVG });
}
