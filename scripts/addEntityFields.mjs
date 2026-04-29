/**
 * Adds the required fields to the five Agentify Data Fabric entities that
 * were created manually in the UiPath UI. Idempotent — uses getById to read
 * the current schema and only adds fields that don't already exist.
 *
 * Prereqs:
 *   - `.env` has VITE_UIPATH_ENTITY_*_ID filled in with the five GUIDs.
 *   - `UIPATH_SECRET` is a PAT with DataFabric.Schema.Write + Read + OR.Folders.
 *
 * Run:
 *   npm run provision:fields
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Entities, EntityFieldDataType } from '@uipath/uipath-typescript/entities';

const ENV_PATH = resolve(process.cwd(), '.env');

const STR = EntityFieldDataType.STRING;
const INT = EntityFieldDataType.INTEGER;
const BIGINT = EntityFieldDataType.BIG_INTEGER;
const DT = EntityFieldDataType.DATETIME_WITH_TZ;
const MLT = EntityFieldDataType.MULTILINE_TEXT;

const ENTITY_SPECS = [
  {
    label: 'AgentifyProject',
    envKey: 'VITE_UIPATH_ENTITY_PROJECT_ID',
    fields: [
      { fieldName: 'name', type: STR, isRequired: true },
      { fieldName: 'ownerEmail', type: STR, isRequired: true },
      { fieldName: 'status', type: STR, isRequired: true, defaultValue: 'active' },
      { fieldName: 'currentStageKind', type: STR, isRequired: true, defaultValue: 'add' },
      { fieldName: 'createdAt', type: DT, isRequired: true },
      { fieldName: 'inputType', type: STR },
      { fieldName: 'sourceFilename', type: STR },
      { fieldName: 'sourceUrl', type: STR },
      { fieldName: 'updatedAt', type: DT },
      { fieldName: 'errorDesc', type: MLT },
    ],
  },
  {
    label: 'AgentifyStage',
    envKey: 'VITE_UIPATH_ENTITY_STAGE_ID',
    fields: [
      { fieldName: 'projectId', type: STR, isRequired: true },
      { fieldName: 'kind', type: STR, isRequired: true },
      { fieldName: 'status', type: STR, isRequired: true, defaultValue: 'pending' },
      { fieldName: 'sequence', type: INT, isRequired: true },
      { fieldName: 'outputBucketPath', type: STR },
      { fieldName: 'startedAt', type: DT },
      { fieldName: 'completedAt', type: DT },
      { fieldName: 'contentMd', type: MLT },
      { fieldName: 'contentJson', type: MLT },
      { fieldName: 'version', type: INT, isRequired: true, defaultValue: '1' },
      { fieldName: 'approvedAt', type: DT },
      { fieldName: 'errorDesc', type: MLT },
    ],
  },
  {
    label: 'AgentifyArtifact',
    envKey: 'VITE_UIPATH_ENTITY_ARTIFACT_ID',
    fields: [
      { fieldName: 'projectId', type: STR, isRequired: true },
      { fieldName: 'stageId', type: STR },
      { fieldName: 'kind', type: STR, isRequired: true },
      { fieldName: 'bucketPath', type: STR, isRequired: true },
      { fieldName: 'mimeType', type: STR, isRequired: true },
      { fieldName: 'sizeBytes', type: BIGINT, isRequired: true, defaultValue: '0' },
    ],
  },
  {
    label: 'AgentifyApproval',
    envKey: 'VITE_UIPATH_ENTITY_APPROVAL_ID',
    fields: [
      { fieldName: 'stageId', type: STR, isRequired: true },
      { fieldName: 'taskId', type: BIGINT, isRequired: true },
      { fieldName: 'decision', type: STR, isRequired: true, defaultValue: 'pending' },
      { fieldName: 'reviewerEmail', type: STR },
      { fieldName: 'comments', type: MLT },
      { fieldName: 'decidedAt', type: DT },
    ],
  },
  {
    label: 'AgentifyLLMRun',
    envKey: 'VITE_UIPATH_ENTITY_LLMRUN_ID',
    fields: [
      { fieldName: 'stageId', type: STR, isRequired: true },
      { fieldName: 'model', type: STR, isRequired: true },
      { fieldName: 'promptVersion', type: STR, isRequired: true },
      { fieldName: 'inputTokens', type: INT, isRequired: true, defaultValue: '0' },
      { fieldName: 'outputTokens', type: INT, isRequired: true, defaultValue: '0' },
      { fieldName: 'latencyMs', type: INT, isRequired: true, defaultValue: '0' },
      { fieldName: 'status', type: STR, isRequired: true, defaultValue: 'success' },
      { fieldName: 'errorMessage', type: MLT },
    ],
  },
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

async function readExistingFieldNames(entities, entityId) {
  const got = await entities.getById(entityId);
  const fields = got.fields ?? [];
  return new Set(fields.map((f) => f.name).filter(Boolean));
}

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const baseUrl = env.VITE_UIPATH_BASE_URL;
  const orgName = env.VITE_UIPATH_ORG_NAME;
  const tenantName = env.VITE_UIPATH_TENANT_NAME;
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;

  if (!baseUrl || !orgName || !tenantName) {
    throw new Error('Missing VITE_UIPATH_BASE_URL / ORG_NAME / TENANT_NAME in .env');
  }
  if (!secret) {
    throw new Error('Missing UIPATH_SECRET in .env (PAT with DataFabric.Schema.Write)');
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

  let failedAny = false;

  for (const spec of ENTITY_SPECS) {
    const entityId = env[spec.envKey];
    if (!entityId) {
      console.log(`[skip]   ${spec.label} — ${spec.envKey} is empty in .env`);
      continue;
    }
    console.log(`[entity] ${spec.label} (${entityId})`);

    let existingNames;
    try {
      existingNames = await readExistingFieldNames(entities, entityId);
    } catch (err) {
      console.log(`   failed to read schema: ${err?.message ?? err}`);
      failedAny = true;
      continue;
    }

    const toAdd = spec.fields.filter((f) => !existingNames.has(f.fieldName));
    if (toAdd.length === 0) {
      console.log('   all fields already present');
      continue;
    }

    for (const f of toAdd) {
      process.stdout.write(`   + ${f.fieldName} (${f.type}) … `);
      try {
        await entities.updateById(entityId, { addFields: [f] });
        console.log('ok');
      } catch (err) {
        console.log('failed');
        console.log(`     ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
        failedAny = true;
      }
    }
  }

  if (failedAny) {
    console.log(
      '\nSome fields failed. If the cause is insufficient_scope, add them manually in the UI using the specs above.',
    );
    process.exit(1);
  }
  console.log('\nAll fields provisioned.');
}

main().catch((err) => {
  console.error('\nField provisioning failed:');
  console.error(err?.message ?? err);
  process.exit(1);
});
