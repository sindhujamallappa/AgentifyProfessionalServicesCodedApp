/**
 * Exercises the exact Stage.update call the ADD handler makes, with a small
 * + large contentJson payload, to surface Data Fabric's silent failures.
 *
 * Usage: node scripts/testStageUpdate.mjs <stageId>
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Entities } from '@uipath/uipath-typescript/entities';

const env = Object.fromEntries(
  readFileSync(resolve(process.cwd(), '.env'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]),
);

const stageId = process.argv[2];
if (!stageId) { console.error('usage: node scripts/testStageUpdate.mjs <stageId>'); process.exit(1); }

const sdk = new UiPath({
  baseUrl: env.VITE_UIPATH_BASE_URL.replace(/\/$/, ''),
  orgName: env.VITE_UIPATH_ORG_NAME,
  tenantName: env.VITE_UIPATH_TENANT_NAME,
  secret: env.UIPATH_SECRET,
});
await sdk.initialize();
const entities = new Entities(sdk);
const entityId = env.VITE_UIPATH_ENTITY_STAGE_ID;

async function tryUpdate(label, patch) {
  console.log(`\n[${label}] sending patch with keys: ${Object.keys(patch).join(', ')}`);
  for (const [k, v] of Object.entries(patch)) {
    if (typeof v === 'string') console.log(`  ${k}.length=${v.length}`);
  }
  const res = await entities.updateRecordsById(entityId, [patch]);
  console.log(`  successRecords=${res.successRecords?.length ?? 0}  failureRecords=${res.failureRecords?.length ?? 0}`);
  if (res.failureRecords?.length) {
    console.log(`  failure: ${JSON.stringify(res.failureRecords[0])}`);
  }
  if (res.successRecords?.length) {
    const keys = Object.keys(res.successRecords[0] ?? {});
    console.log(`  success keys: ${keys.join(', ')}`);
  }
}

// 1) Tiny payload – sanity check that write works at all.
await tryUpdate('tiny', { Id: stageId, status: 'running', contentMd: 'hello', contentJson: '{"a":1}' });

// 2) Medium payload – 5k chars each.
const medMd = '# Purpose\n\n' + 'All sections go here. '.repeat(250);
const medJson = JSON.stringify(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`section_${i}`, 'Lorem ipsum '.repeat(20)])));
await tryUpdate('medium', { Id: stageId, contentMd: medMd, contentJson: medJson });

// 3) Large payload – 30k chars each (near typical ADD size).
const bigMd = '# Big\n\n' + 'x '.repeat(15_000);
const bigJson = JSON.stringify(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`section_${i}`, 'y '.repeat(400)])));
await tryUpdate('large', { Id: stageId, contentMd: bigMd, contentJson: bigJson });

// 4) Status back to running so we don't leave the stage in a junk state.
await tryUpdate('reset', { Id: stageId, status: 'running', contentMd: '', contentJson: '' });
