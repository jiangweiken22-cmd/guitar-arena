/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TINGXIAN_POSTER_BRIDGE_URL?: string
  readonly VITE_TINGXIAN_SCORE_DRAFT_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
