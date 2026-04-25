import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Entities, QueryFilterOperator } from '@uipath/uipath-typescript/entities';

const env = Object.fromEntries(
  readFileSync(resolve(process.cwd(), '.env'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]),
);

const stageId = process.argv[2];
if (!stageId) {
  console.error('usage: node scripts/checkRuns.mjs <stageId>');
  process.exit(1);
}

const sdk = new UiPath({
  baseUrl: env.VITE_UIPATH_BASE_URL.replace(/\/$/, ''),
  orgName: env.VITE_UIPATH_ORG_NAME,
  tenantName: env.VITE_UIPATH_TENANT_NAME,
  secret: env.UIPATH_SECRET,
});
await sdk.initialize();
const entities = new Entities(sdk);
const res = await entities.queryRecordsById(env.VITE_UIPATH_ENTITY_LLMRUN_ID, {
  filterGroup: {
    queryFilters: [
      { fieldName: 'stageId', operator: QueryFilterOperator.Equals, value: stageId },
    ],
  },
});
const runs = (res.items ?? []).sort((a, b) =>
  String(a.CreateTime).localeCompare(String(b.CreateTime)),
);
console.log(`LLM runs for stage ${stageId}: ${runs.length}\n`);
for (const r of runs) {
  console.log(
    `  ${r.CreateTime}  version=${r.promptVersion}  in=${r.inputTokens} out=${r.outputTokens}  ${r.latencyMs}ms  status=${r.status}`,
  );
}
