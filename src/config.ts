import type { EntityIds } from './uipath/entities';

interface UiPathAuthEnv {
  baseUrl?: string;
  orgName?: string;
  tenantName?: string;
  secret?: string;
  clientId?: string;
  redirectUri?: string;
  scope?: string;
}

export interface UiPathRuntimeConfig {
  auth: UiPathAuthEnv;
  folderId: number;
  bucketId: number;
  entityIds: EntityIds;
  llm: {
    baseUrl?: string;
    orgName?: string;
    tenantName?: string;
    gatewayPath: string;
    defaultModel: string;
    maxOutputTokens: number;
  };
}

const env = {
  // Explicit auth config is for local dev. Managed UiPath deployment should use
  // platform-injected meta tags, not baked-in tenant URLs or browser credentials.
  baseUrl: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_BASE_URL : undefined,
  orgName: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_ORG_NAME : undefined,
  tenantName: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_TENANT_NAME : undefined,
  secret: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_SECRET : undefined,
  clientId: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_CLIENT_ID : undefined,
  redirectUri: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_REDIRECT_URI : undefined,
  scope: import.meta.env.DEV ? import.meta.env.VITE_UIPATH_SCOPE : undefined,
  folderId: import.meta.env.VITE_UIPATH_FOLDER_ID,
  bucketId: import.meta.env.VITE_UIPATH_BUCKET_ID,
  entityProjectId: import.meta.env.VITE_UIPATH_ENTITY_PROJECT_ID,
  entityStageId: import.meta.env.VITE_UIPATH_ENTITY_STAGE_ID,
  entityArtifactId: import.meta.env.VITE_UIPATH_ENTITY_ARTIFACT_ID,
  entityApprovalId: import.meta.env.VITE_UIPATH_ENTITY_APPROVAL_ID,
  entityLlmRunId: import.meta.env.VITE_UIPATH_ENTITY_LLMRUN_ID,
  entityTemplateId: import.meta.env.VITE_UIPATH_ENTITY_TEMPLATE_ID,
  llmBaseUrl: import.meta.env.VITE_UIPATH_LLM_BASE_URL ?? import.meta.env.VITE_UIPATH_BASE_URL,
  llmOrgName: import.meta.env.VITE_UIPATH_LLM_ORG_NAME ?? import.meta.env.VITE_UIPATH_ORG_NAME,
  llmTenantName: import.meta.env.VITE_UIPATH_LLM_TENANT_NAME ?? import.meta.env.VITE_UIPATH_TENANT_NAME,
  llmGatewayPath: import.meta.env.VITE_UIPATH_LLM_GATEWAY_PATH,
  llmModel: import.meta.env.VITE_UIPATH_LLM_MODEL,
  llmMaxOutputTokens: import.meta.env.VITE_UIPATH_LLM_MAX_OUTPUT_TOKENS,
};

function readEnv(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function requireInt(key: string, value: unknown): number {
  const raw = readEnv(value);
  if (!raw) throw new Error(`Missing required env var ${key}`);
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env var ${key} must be a number, got ${raw}`);
  return n;
}

function requireStr(key: string, value: unknown): string {
  const v = readEnv(value);
  if (!v) throw new Error(`Missing required env var ${key}`);
  return v;
}

let cached: UiPathRuntimeConfig | null = null;

/**
 * Loads runtime config from import.meta.env.
 *
 * Auth resolution order:
 * 1. In dev only, if VITE_UIPATH_SECRET is set → secret-based auth.
 * 2. In dev only, if VITE_UIPATH_CLIENT_ID is set → OAuth with explicit fields.
 * 3. Else → managed mode; leave auth fields unset and let the SDK load from meta tags
 *    injected by the UiPath Apps platform.
 */
export function loadConfig(): UiPathRuntimeConfig {
  if (cached) return cached;

  const baseUrl = readEnv(env.baseUrl);
  const orgName = readEnv(env.orgName);
  const tenantName = readEnv(env.tenantName);
  const secret = readEnv(env.secret);
  const clientId = readEnv(env.clientId);
  const redirectUri = readEnv(env.redirectUri);
  const scope = readEnv(env.scope);

  const auth: UiPathAuthEnv = {};
  if (baseUrl) auth.baseUrl = baseUrl;
  if (orgName) auth.orgName = orgName;
  if (tenantName) auth.tenantName = tenantName;
  if (secret) auth.secret = secret;
  if (clientId) auth.clientId = clientId;
  if (redirectUri) auth.redirectUri = redirectUri;
  if (scope) auth.scope = scope;

  cached = {
    auth,
    folderId: requireInt('VITE_UIPATH_FOLDER_ID', env.folderId),
    bucketId: requireInt('VITE_UIPATH_BUCKET_ID', env.bucketId),
    entityIds: {
      project: requireStr('VITE_UIPATH_ENTITY_PROJECT_ID', env.entityProjectId),
      stage: requireStr('VITE_UIPATH_ENTITY_STAGE_ID', env.entityStageId),
      artifact: requireStr('VITE_UIPATH_ENTITY_ARTIFACT_ID', env.entityArtifactId),
      approval: requireStr('VITE_UIPATH_ENTITY_APPROVAL_ID', env.entityApprovalId),
      llmRun: requireStr('VITE_UIPATH_ENTITY_LLMRUN_ID', env.entityLlmRunId),
      template: requireStr('VITE_UIPATH_ENTITY_TEMPLATE_ID', env.entityTemplateId),
    },
    llm: {
      // Managed Coded Apps inject API-base + GUID org/tenant meta tags for the
      // SDK. LLM Gateway still requires the logical cloud route, so keep this
      // route configurable separately from SDK authentication.
      baseUrl: readEnv(env.llmBaseUrl)?.replace(/\/$/, ''),
      orgName: readEnv(env.llmOrgName),
      tenantName: readEnv(env.llmTenantName),
      gatewayPath:
        readEnv(env.llmGatewayPath) ??
        '/agenthub_/llm/api/chat/completions?api-version=2024-08-01-preview',
      defaultModel: readEnv(env.llmModel) ?? 'anthropic.claude-opus-4-7',
      // Per-call max output tokens. Stages can still override per request,
      // but unspecified callers (and all current stages) inherit this.
      maxOutputTokens: (() => {
        const raw = readEnv(env.llmMaxOutputTokens);
        if (!raw) return 128_000;
        const n = Number(raw);
        return Number.isFinite(n) && n > 0 ? n : 128_000;
      })(),
    },
  };
  return cached;
}
