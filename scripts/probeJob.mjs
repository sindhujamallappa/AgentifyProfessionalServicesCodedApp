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

const jobId = process.argv[2];
if (!jobId) { console.error('usage: node probeJob.mjs <jobId>'); process.exit(1); }

const sdk = new UiPath({
  baseUrl: env.VITE_UIPATH_BASE_URL.replace(/\/$/, ''),
  orgName: env.VITE_UIPATH_ORG_NAME,
  tenantName: env.VITE_UIPATH_TENANT_NAME,
  secret: env.UIPATH_SECRET,
});
await sdk.initialize();
const entities = new Entities(sdk);

console.log(`Job ${jobId}\n`);
const projectRes = await entities.queryRecordsById(env.VITE_UIPATH_ENTITY_PROJECT_ID, {
  filterGroup: { queryFilters: [{ fieldName: 'Id', operator: QueryFilterOperator.Equals, value: jobId }] },
});
console.log('Project:', JSON.stringify(projectRes.items?.[0] ?? null, null, 2));

const stagesRes = await entities.queryRecordsById(env.VITE_UIPATH_ENTITY_STAGE_ID, {
  filterGroup: { queryFilters: [{ fieldName: 'projectId', operator: QueryFilterOperator.Equals, value: jobId }] },
});
console.log(`\nStages (${stagesRes.items?.length ?? 0}):`);
for (const s of stagesRes.items ?? []) {
  console.log(`  #${s.sequence} ${s.kind}  status=${s.status}  errorDesc=${s.errorDesc ?? ''}`);
  if (s.contentMd) console.log(`     contentMd (${s.contentMd.length} chars) head: ${s.contentMd.slice(0, 300).replace(/\n/g, '⏎')}`);
  if (s.contentJson) {
    try {
      const j = JSON.parse(s.contentJson);
      const keys = Object.keys(j);
      console.log(`     contentJson keys (${keys.length}): ${keys.slice(0, 30).join(', ')}${keys.length > 30 ? '…' : ''}`);
      if (keys[0] === '_raw') {
        console.log(`     ── _raw head (JSON parse failed) ──`);
        console.log(String(j._raw).slice(0, 600));
      } else {
        for (const k of keys.slice(0, 3)) {
          const v = typeof j[k] === 'string' ? j[k] : JSON.stringify(j[k]);
          console.log(`     ${k}: ${v.slice(0, 140).replace(/\n/g, ' ')}${v.length > 140 ? '…' : ''}`);
        }
      }
    } catch (e) {
      console.log(`     contentJson UNPARSEABLE (${s.contentJson.length} chars): ${s.contentJson.slice(0, 300)}`);
    }
  }
}

const artsRes = await entities.queryRecordsById(env.VITE_UIPATH_ENTITY_ARTIFACT_ID, {
  filterGroup: { queryFilters: [{ fieldName: 'projectId', operator: QueryFilterOperator.Equals, value: jobId }] },
});
console.log(`\nArtifacts (${artsRes.items?.length ?? 0}):`);
for (const a of artsRes.items ?? []) {
  console.log(`  ${a.kind}  ${a.bucketPath}  (${a.sizeBytes}b, ${a.mimeType})`);
}

const runsRes = await entities.queryRecordsById(env.VITE_UIPATH_ENTITY_LLMRUN_ID, {
  filterGroup: { queryFilters: [{ fieldName: 'stageId', operator: QueryFilterOperator.In, valueList: (stagesRes.items ?? []).map((s) => s.Id) }] },
});
console.log(`\nLLM runs (${runsRes.items?.length ?? 0}):`);
for (const r of runsRes.items ?? []) {
  console.log(`  stage=${r.stageId}  model=${r.model}  in=${r.inputTokens} out=${r.outputTokens}  status=${r.status}  err=${r.errorMessage ?? ''}`);
}
