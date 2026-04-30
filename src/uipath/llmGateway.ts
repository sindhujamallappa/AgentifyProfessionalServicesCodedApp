/**
 * UiPath AgentHub LLM Gateway client.
 *
 * Endpoint shape (mirrors the UiPath Python SDK's normalized path):
 *   POST {baseUrl}/{org}/{tenant}/agenthub_/llm/api/chat/completions
 *        ?api-version=2024-08-01-preview
 *
 * The model is carried in the `X-UiPath-LlmGateway-NormalizedApi-ModelName`
 * header (not the URL or body). The body is the Anthropic-native shape when
 * the model starts with `anthropic.`, otherwise OpenAI-style.
 *
 * Temperature: Claude Opus 4.7+ rejects the param, so we drop it for models
 * matched by OPUS_NO_TEMPERATURE_RE.
 */
import { loadConfig } from '../config';
import { getAuthToken, getBaseUrl, getOrgTenantPath } from './client';

type LlmRole = 'system' | 'user' | 'assistant';

interface LlmTextBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

interface LlmMessage {
  role: LlmRole;
  content: string | LlmTextBlock[];
}

interface LlmCompletionRequest {
  model?: string;
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  folderId?: number;
  signal?: AbortSignal;
}

interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

export interface LlmCompletionResult {
  model: string;
  text: string;
  usage: LlmUsage;
  latencyMs: number;
}

const NORMALIZED_API_VERSION = '2024-08-01-preview';
const NORMALIZED_PATH = '/agenthub_/llm/api/chat/completions';
const OPUS_NO_TEMPERATURE_RE = /opus-4-[789]/i;
const REQUESTING_PRODUCT = 'agentify-coded-app';
const REQUESTING_FEATURE = 'stage-generation';
// Per UiPath product team: gateway accepts up to 300s. At Opus 4.7's
// observed ~100 tok/sec generation rate this admits chunks up to ~27k
// output tokens; we cap MAX_PER_CALL_OUTPUT_TOKENS lower for margin.
const GATEWAY_TIMEOUT_SECONDS = 300;

async function buildHeaders(model: string, folderId?: number): Promise<Record<string, string>> {
  const token = await getAuthToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-UIPATH-STREAMING-ENABLED': 'false',
    'X-UIPATH-LLMGateway-TimeoutSeconds': String(GATEWAY_TIMEOUT_SECONDS),
    'X-UiPath-LlmGateway-RequestingProduct': REQUESTING_PRODUCT,
    'X-UiPath-LlmGateway-RequestingFeature': REQUESTING_FEATURE,
    'X-UiPath-LlmGateway-NormalizedApi-ModelName': model,
  };
  if (folderId !== undefined) {
    headers['X-UIPATH-OrganizationUnitId'] = String(folderId);
  }
  return headers;
}

async function buildUrl(): Promise<string> {
  const { llm } = loadConfig();
  const [sdkBase, sdkOrgTenant] = await Promise.all([getBaseUrl(), getOrgTenantPath()]);
  const configuredOrgTenant =
    llm.baseUrl && llm.orgName && llm.tenantName
      ? {
          base: llm.baseUrl,
          orgTenant: `${llm.orgName}/${llm.tenantName}`,
        }
      : null;
  const route = configuredOrgTenant ?? { base: sdkBase, orgTenant: sdkOrgTenant };

  // If the env path already points at the normalized endpoint (or is absolute),
  // use it verbatim. Otherwise construct from the normalized template.
  const p = llm.gatewayPath;
  if (/^https?:\/\//.test(p)) {
    const sep = p.includes('?') ? '&' : '?';
    return p.includes('api-version=') ? p : `${p}${sep}api-version=${NORMALIZED_API_VERSION}`;
  }
  if (p.startsWith('/agenthub_/') || p.startsWith('/orchestrator_/')) {
    const sep = p.includes('?') ? '&' : '?';
    return `${route.base}/${route.orgTenant}${p}${p.includes('api-version=') ? '' : `${sep}api-version=${NORMALIZED_API_VERSION}`}`;
  }
  return `${route.base}/${route.orgTenant}${NORMALIZED_PATH}?api-version=${NORMALIZED_API_VERSION}`;
}

function toOpenAIMessages(messages: LlmMessage[]): unknown[] {
  return messages.map((m) => ({
    role: m.role,
    content:
      typeof m.content === 'string'
        ? m.content
        : m.content.map((block) => ({
            type: 'text',
            text: block.text,
            ...(block.cache_control ? { cache_control: block.cache_control } : {}),
          })),
  }));
}

function readUsage(raw: unknown): LlmUsage {
  const u = (raw ?? {}) as Record<string, number | undefined>;
  return {
    inputTokens: u.prompt_tokens ?? u.input_tokens ?? 0,
    outputTokens: u.completion_tokens ?? u.output_tokens ?? 0,
    ...(u.cached_tokens !== undefined ? { cachedInputTokens: u.cached_tokens } : {}),
  };
}

function extractText(json: unknown): string {
  const j = json as {
    content?: { type?: string; text?: string }[];
    choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[];
  };
  if (Array.isArray(j.content)) {
    // Anthropic-native response shape
    for (const block of j.content) {
      if (block?.type === 'text' && typeof block.text === 'string') return block.text;
    }
  }
  const content = j.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const block = content.find((b) => b?.type === 'text');
    if (block && typeof block.text === 'string') return block.text;
  }
  return '';
}

function buildBody(req: LlmCompletionRequest, model: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    messages: toOpenAIMessages(req.messages),
    max_tokens: req.maxTokens ?? loadConfig().llm.maxOutputTokens,
  };
  if (!OPUS_NO_TEMPERATURE_RE.test(model)) {
    body.temperature = req.temperature ?? 0.2;
  }
  return body;
}

interface RetryOptions {
  attempts?: number;
  baseBackoffMs?: number;
  onRetry?: (info: { attempt: number; total: number; reason: string }) => void;
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const m = err.message;
  return (
    m.includes('Failed to fetch') ||
    m.includes('Load failed') ||
    m.includes('NetworkError') ||
    m.includes('network') ||
    m.includes('ECONN') ||
    m.includes('ETIMEDOUT') ||
    (err.name === 'AbortError' && !m.includes('The user'))
  );
}

function isUpstreamTimeout(status: number, body: string): boolean {
  return status === 500 && (body.includes('HttpClient.Timeout') || body.includes('Timeout'));
}

async function singleChatComplete(req: LlmCompletionRequest): Promise<LlmCompletionResult> {
  const { llm } = loadConfig();
  const model = req.model ?? llm.defaultModel;
  const url = await buildUrl();
  const headers = await buildHeaders(model, req.folderId);
  const body = buildBody(req, model);

  console.debug(
    `[llmGateway] POST ${url}  model=${model}  msgs=${req.messages.length}  maxTokens=${body.max_tokens}`,
  );
  const started = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    ...(req.signal ? { signal: req.signal } : {}),
  });
  const ms = Math.round(performance.now() - started);
  if (!res.ok) {
    const bodyText = await res.text();
    console.error(`[llmGateway] ${res.status} ${res.statusText} after ${ms}ms`, bodyText.slice(0, 400));
    const err = new Error(`LLM Gateway ${res.status}: ${bodyText.slice(0, 400)}`);
    (err as Error & { statusCode?: number; body?: string }).statusCode = res.status;
    (err as Error & { statusCode?: number; body?: string }).body = bodyText;
    throw err;
  }
  const json = (await res.json()) as unknown;
  const text = extractText(json);
  const usage = readUsage((json as { usage?: unknown }).usage);
  console.debug(
    `[llmGateway] ${res.status} ${ms}ms  in=${usage.inputTokens} out=${usage.outputTokens}  textLen=${text.length}`,
  );
  return { model, text, usage, latencyMs: ms };
}

/**
 * Performs a chat completion with up to N retries on transient transport
 * errors or upstream-timeout (HTTP 500 "HttpClient.Timeout"). Non-transient
 * 4xx/5xx errors are raised immediately.
 */
export async function chatComplete(
  req: LlmCompletionRequest,
  retry: RetryOptions = {},
): Promise<LlmCompletionResult> {
  const total = retry.attempts ?? 3;
  const base = retry.baseBackoffMs ?? 2_000;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= total; attempt++) {
    try {
      return await singleChatComplete(req);
    } catch (err) {
      lastErr = err;
      const e = err as Error & { statusCode?: number; body?: string };
      const networky = isTransientNetworkError(err);
      const upstream =
        typeof e.statusCode === 'number' &&
        isUpstreamTimeout(e.statusCode, e.body ?? '');
      const retriable = networky || upstream;
      if (!retriable || attempt >= total) {
        throw err;
      }
      const waitMs = base * attempt;
      const reason = networky
        ? `network (${e.name || 'error'}: ${e.message?.slice(0, 80)})`
        : 'upstream timeout (HTTP 500)';
      console.warn(
        `[llmGateway] attempt ${attempt}/${total} failed (${reason}); retrying in ${waitMs}ms`,
      );
      if (retry.onRetry) {
        retry.onRetry({ attempt, total, reason });
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw lastErr;
}
