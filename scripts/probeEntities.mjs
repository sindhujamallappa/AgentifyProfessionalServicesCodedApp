/**
 * Read-only sanity probe for the five Agentify entities.
 * Calls getAllRecords on each populated VITE_UIPATH_ENTITY_*_ID and prints the row count.
 *
 * Run:
 *   npm run probe:entities
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Entities } from '@uipath/uipath-typescript/entities';

const ENV_PATH = resolve(process.cwd(), '.env');

const TARGETS = [
  { label: 'AgentifyProject',  envKey: 'VITE_UIPATH_ENTITY_PROJECT_ID' },
  { label: 'AgentifyStage',    envKey: 'VITE_UIPATH_ENTITY_STAGE_ID' },
  { label: 'AgentifyArtifact', envKey: 'VITE_UIPATH_ENTITY_ARTIFACT_ID' },
  { label: 'AgentifyApproval', envKey: 'VITE_UIPATH_ENTITY_APPROVAL_ID' },
  { label: 'AgentifyLLMRun',   envKey: 'VITE_UIPATH_ENTITY_LLMRUN_ID' },
];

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

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const baseUrl = env.VITE_UIPATH_BASE_URL;
  const orgName = env.VITE_UIPATH_ORG_NAME;
  const tenantName = env.VITE_UIPATH_TENANT_NAME;
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;
  if (!baseUrl || !orgName || !tenantName || !secret) {
    throw new Error('Missing base/org/tenant/secret in .env');
  }

  const sdk = new UiPath({
    baseUrl: baseUrl.replace(/\/$/, ''),
    orgName,
    tenantName,
    secret,
  });
  await sdk.initialize();
  const entities = new Entities(sdk);

  console.log(`Tenant: ${orgName}/${tenantName} @ ${baseUrl}\n`);

  for (const t of TARGETS) {
    const id = env[t.envKey];
    if (!id) {
      console.log(`[skip]  ${t.label} — ${t.envKey} not set`);
      continue;
    }
    process.stdout.write(`[read]  ${t.label} (${id}) … `);
    try {
      const res = await entities.getAllRecords(id);
      const items = res.items ?? [];
      const total = res.totalCount ?? items.length;
      console.log(`ok — ${total} row(s)`);
      if (items.length > 0) {
        for (const row of items.slice(0, 3)) {
          console.log(`        ${JSON.stringify(row)}`);
        }
        if (items.length > 3) console.log(`        … and ${items.length - 3} more`);
      }
    } catch (err) {
      console.log('failed');
      console.log(`        ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
      continue;
    }
    try {
      const meta = await entities.getById(id);
      const fieldNames = (meta?.fields ?? []).map((f) => f.name).filter(Boolean);
      console.log(`        schema: [${fieldNames.join(', ')}]`);
    } catch {
      // schema read is best-effort; some PATs lack DataFabric.Schema.Read
    }
  }
}

main().catch((err) => {
  console.error('\nProbe failed:');
  console.error(err?.message ?? err);
  process.exit(1);
});
