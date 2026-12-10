/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DIST_CHANNEL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __APP_VERSION__: string;
