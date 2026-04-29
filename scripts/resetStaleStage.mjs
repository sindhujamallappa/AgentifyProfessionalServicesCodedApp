/**
 * Reset a stage that's stuck in "running" to "pending" so it can be
 * re-run from the UI. Use when the browser tab was closed/refreshed
 * mid-run and Data Service was left with an orphaned row.
 *
 * Usage: node scripts/resetStaleStage.mjs <stageId>
 *        node scripts/resetStaleStage.mjs --all          (resets every running stage)
 */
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

const arg = process.argv[2];
if (!arg) {
  console.error('usage: node scripts/resetStaleStage.mjs <stageId>');
  console.error('       node scripts/resetStaleStage.mjs --all');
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
const entityId = env.VITE_UIPATH_ENTITY_STAGE_ID;

const targetIds = [];
if (arg === '--all') {
  const res = await entities.queryRecordsById(entityId, {
    filterGroup: {
      queryFilters: [
        { fieldName: 'status', operator: QueryFilterOperator.Equals, value: 'running' },
      ],
    },
  });
  for (const s of res.items ?? []) targetIds.push(s.Id);
  console.log(`Found ${targetIds.length} running stage(s)`);
} else {
  targetIds.push(arg);
}

for (const id of targetIds) {
  const res = await entities.updateRecordsById(entityId, [
    {
      Id: id,
      status: 'pending',
      startedAt: null,
      errorDesc: '',
      contentMd: '',
      outputBucketPath: '',
    },
  ]);
  const ok = (res.successRecords?.length ?? 0) === 1;
  console.log(`  ${id}: ${ok ? 'reset → pending' : 'FAILED ' + JSON.stringify(res.failureRecords?.[0])}`);
}
