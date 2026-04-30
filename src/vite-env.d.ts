declare module '*.css';
declare module '*.svg' {
  const src: string;
  export default src;
}
declare module '*?url' {
  const src: string;
  export default src;
}
declare module '*?raw' {
  const content: string;
  export default content;
}
declare module 'mammoth/mammoth.browser.js' {
  export function extractRawText(
    input: { arrayBuffer: ArrayBuffer } | { buffer: Buffer },
  ): Promise<{ value: string; messages: unknown[] }>;
}

interface ImportMetaEnv {
  readonly VITE_UIPATH_BASE_URL?: string;
  readonly VITE_UIPATH_ORG_NAME?: string;
  readonly VITE_UIPATH_TENANT_NAME?: string;
  readonly VITE_UIPATH_SECRET?: string;
  readonly VITE_UIPATH_CLIENT_ID?: string;
  readonly VITE_UIPATH_REDIRECT_URI?: string;
  readonly VITE_UIPATH_SCOPE?: string;
  readonly VITE_UIPATH_FOLDER_ID?: string;
  readonly VITE_UIPATH_BUCKET_ID?: string;
  readonly VITE_UIPATH_ENTITY_PROJECT_ID?: string;
  readonly VITE_UIPATH_ENTITY_STAGE_ID?: string;
  readonly VITE_UIPATH_ENTITY_ARTIFACT_ID?: string;
  readonly VITE_UIPATH_ENTITY_LLMRUN_ID?: string;
  readonly VITE_UIPATH_LLM_BASE_URL?: string;
  readonly VITE_UIPATH_LLM_ORG_NAME?: string;
  readonly VITE_UIPATH_LLM_TENANT_NAME?: string;
  readonly VITE_UIPATH_LLM_GATEWAY_PATH?: string;
  readonly VITE_UIPATH_LLM_MODEL?: string;
  readonly [key: string]: string | undefined;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Injected by vite.config.ts at build time. Useful for verifying which
// bundle the deployed app is actually serving.
declare const __BUILD_ID__: string;
declare const __BUILD_TIME__: string;
