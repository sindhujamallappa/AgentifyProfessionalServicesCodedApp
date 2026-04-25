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
    gatewayPath: string;
    defaultModel: string;
    maxOutputTokens: number;
  };
}

function readEnv(key: string): string | undefined {
  const v = import.meta.env[key];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function requireInt(key: string): number {
  const raw = readEnv(key);
  if (!raw) throw new Error(`Missing required env var ${key}`);
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env var ${key} must be a number, got ${raw}`);
  return n;
}

function requireStr(key: string): string {
  const v = readEnv(key);
  if (!v) throw new Error(`Missing required env var ${key}`);
  return v;
}

let cached: UiPathRuntimeConfig | null = null;

/**
 * Loads runtime config from import.meta.env.
 *
 * Auth resolution order:
 * 1. If VITE_UIPATH_SECRET is set → secret-based auth with explicit baseUrl/orgName/tenantName.
 * 2. Else if VITE_UIPATH_CLIENT_ID is set → OAuth with explicit fields.
 * 3. Else → managed mode; leave auth fields unset and let the SDK load from meta tags
 *    injected by the UiPath Apps platform.
 */
export function loadConfig(): UiPathRuntimeConfig {
  if (cached) return cached;

  const baseUrl = readEnv('VITE_UIPATH_BASE_URL');
  const orgName = readEnv('VITE_UIPATH_ORG_NAME');
  const tenantName = readEnv('VITE_UIPATH_TENANT_NAME');
  const secret = readEnv('VITE_UIPATH_SECRET');
  const clientId = readEnv('VITE_UIPATH_CLIENT_ID');
  const redirectUri = readEnv('VITE_UIPATH_REDIRECT_URI');
  const scope = readEnv('VITE_UIPATH_SCOPE');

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
    folderId: requireInt('VITE_UIPATH_FOLDER_ID'),
    bucketId: requireInt('VITE_UIPATH_BUCKET_ID'),
    entityIds: {
      project: requireStr('VITE_UIPATH_ENTITY_PROJECT_ID'),
      stage: requireStr('VITE_UIPATH_ENTITY_STAGE_ID'),
      artifact: requireStr('VITE_UIPATH_ENTITY_ARTIFACT_ID'),
      approval: requireStr('VITE_UIPATH_ENTITY_APPROVAL_ID'),
      llmRun: requireStr('VITE_UIPATH_ENTITY_LLMRUN_ID'),
    },
    llm: {
      gatewayPath:
        readEnv('VITE_UIPATH_LLM_GATEWAY_PATH') ??
        '/agenthub_/llm/api/chat/completions?api-version=2024-08-01-preview',
      defaultModel: readEnv('VITE_UIPATH_LLM_MODEL') ?? 'anthropic.claude-opus-4-7',
      // Per-call max output tokens. Stages can still override per request,
      // but unspecified callers (and all current stages) inherit this.
      maxOutputTokens: (() => {
        const raw = readEnv('VITE_UIPATH_LLM_MAX_OUTPUT_TOKENS');
        if (!raw) return 128_000;
        const n = Number(raw);
        return Number.isFinite(n) && n > 0 ? n : 128_000;
      })(),
    },
  };
  return cached;
}

export function resetConfigForTests(): void {
  cached = null;
}
