/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of a hosted settlement agent; empty uses same-origin `/api`. */
  readonly VITE_API_BASE?: string;
}
