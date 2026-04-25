/**
 * Probe the UiPath AgentHub LLM Gateway with the PAT from .env.
 *
 * Run:
 *   npm run probe:llm
 *   npm run probe:llm -- anthropic.claude-opus-4-7
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ENV_PATH = resolve(process.cwd(), '.env');

function parseEnvFile(path) {
  const raw = readFileSync(path, 'utf8');
  const out = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const OPUS_NO_TEMP = /opus-4-[789]/i;

async function probe(url, token, folderId, model) {
  const body = { messages: [{ role: 'user', content: 'Say exactly: pong' }], max_tokens: 16 };
  if (!OPUS_NO_TEMP.test(model)) body.temperature = 0;

  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-UIPATH-STREAMING-ENABLED': 'false',
    'X-UiPath-LlmGateway-RequestingProduct': 'agentify-probe',
    'X-UiPath-LlmGateway-RequestingFeature': 'probe',
    'X-UiPath-LlmGateway-NormalizedApi-ModelName': model,
  };
  if (folderId) headers['X-UIPATH-OrganizationUnitId'] = String(folderId);

  const started = Date.now();
  try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await res.text();
    const ms = Date.now() - started;
    console.log(`  ${res.status} ${res.statusText}  (${ms}ms)`);
    if (!res.ok) {
      console.log('  ' + text.slice(0, 800));
      return false;
    }
    try {
      const json = JSON.parse(text);
      let reply = '';
      if (Array.isArray(json.content)) {
        for (const b of json.content) if (b.type === 'text' && typeof b.text === 'string') reply = b.text;
      }
      if (!reply) reply = json.choices?.[0]?.message?.content ?? '';
      const usage = json.usage ? `  tokens=${JSON.stringify(json.usage)}` : '';
      console.log(`  reply=${JSON.stringify(reply)}${usage}`);
    } catch {
      console.log('  ' + text.slice(0, 400));
    }
    return true;
  } catch (err) {
    console.log('  threw:', err?.message ?? err);
    return false;
  }
}

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const base = (env.VITE_UIPATH_BASE_URL || '').replace(/\/$/, '');
  const org = env.VITE_UIPATH_ORG_NAME || '';
  const tenant = env.VITE_UIPATH_TENANT_NAME || '';
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;
  const folderId = env.VITE_UIPATH_FOLDER_ID;
  const overrideModel = process.argv[2];

  if (!base || !org || !tenant || !secret) {
    throw new Error('Missing base/org/tenant/secret in .env');
  }

  const models = overrideModel
    ? [overrideModel]
    : [
        'anthropic.claude-opus-4-7',
        env.VITE_UIPATH_LLM_MODEL || 'anthropic.claude-sonnet-4-20250514-v1:0',
        'anthropic.claude-3-opus-20240229-v1:0',
        'gpt-4o-2024-08-06',
      ];

  const apiVersion = '2024-08-01-preview';
  const url = `${base}/${org}/${tenant}/agenthub_/llm/api/chat/completions?api-version=${apiVersion}`;

  console.log(`Tenant: ${org}/${tenant} @ ${base}`);
  console.log(`URL:    ${url}`);
  console.log(`Folder: ${folderId}\n`);

  for (const model of models) {
    console.log(`[model=${model}]`);
    const ok = await probe(url, secret, folderId, model);
    if (ok) {
      console.log(`\n✔ Working model: ${model}`);
      return;
    }
    console.log('');
  }
  console.log('\nNo model responded successfully. See error bodies above.');
}

main().catch((err) => {
  console.error('Probe failed:');
  console.error(err?.message ?? err);
  process.exit(1);
});
