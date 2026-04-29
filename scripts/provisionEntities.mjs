/**
 * Data Service entity provisioning for Agentify Professional Services.
 *
 * Creates or migrates five entities in the UiPath tenant configured in `.env`.
 * If an entity ID is empty, the entity is created and the generated ID is
 * written back into `.env`; if an ID is already set, missing fields are added.
 *
 * Prereqs:
 *   - `.env` populated with VITE_UIPATH_BASE_URL / ORG_NAME / TENANT_NAME.
 *   - `UIPATH_SECRET` (a Personal Access Token, NOT prefixed with VITE_)
 *     in `.env` so Node can authenticate without a browser redirect. Generate
 *     one in Automation Cloud → Admin → Personal Access Tokens with scopes:
 *     DataFabric.Schema.Read, DataFabric.Schema.Write, OR.Folders.
 *
 * Run:
 *   npm run provision:entities
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Entities, EntityFieldDataType } from '@uipath/uipath-typescript/entities';

const ENV_PATH = resolve(process.cwd(), '.env');

const STR = EntityFieldDataType.STRING;
const INT = EntityFieldDataType.INTEGER;
const BIGINT = EntityFieldDataType.BIG_INTEGER;
const DT = EntityFieldDataType.DATETIME_WITH_TZ;
const MLT = EntityFieldDataType.MULTILINE_TEXT;
const BOOL = EntityFieldDataType.BOOLEAN;

/**
 * Entity schemas. Names use an Agentify prefix to avoid collisions with any
 * existing tenant entities. Field names follow the StageDefinition contract
 * in src/stages/types.ts and the EntityRecord interfaces in src/uipath/entities.ts.
 */
const SCHEMAS = [
  {
    envKey: 'VITE_UIPATH_ENTITY_PROJECT_ID',
    name: 'AgentifyProject',
    displayName: 'Agentify Project',
    description: 'Top-level engagement tracked through the ADD/ASDD/Test/CodeGen pipeline.',
    fields: [
      { fieldName: 'name', type: STR, isRequired: true },
      { fieldName: 'ownerEmail', type: STR, isRequired: true },
      { fieldName: 'status', type: STR, isRequired: true, defaultValue: 'active' },
      { fieldName: 'currentStageKind', type: STR, isRequired: true, defaultValue: 'add' },
      { fieldName: 'createdAt', type: DT, isRequired: true },
      { fieldName: 'inputType', type: STR },
      { fieldName: 'sourceFilename', type: STR },
      { fieldName: 'updatedAt', type: DT },
      { fieldName: 'errorDesc', type: MLT },
    ],
  },
  {
    envKey: 'VITE_UIPATH_ENTITY_STAGE_ID',
    name: 'AgentifyStage',
    displayName: 'Agentify Stage',
    description: 'A single stage instance within a project (add | asdd | test_cases | code_gen).',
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
    envKey: 'VITE_UIPATH_ENTITY_ARTIFACT_ID',
    name: 'AgentifyArtifact',
    displayName: 'Agentify Artifact',
    description: 'Blob reference into the Agentify bucket — raw uploads and generated outputs.',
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
    envKey: 'VITE_UIPATH_ENTITY_LLMRUN_ID',
    name: 'AgentifyLLMRun',
    displayName: 'Agentify LLM Run',
    description: 'Audit + cost tracking for each LLM Gateway call made by a stage handler.',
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
  {
    envKey: 'VITE_UIPATH_ENTITY_TEMPLATE_ID',
    name: 'AgentifyTemplate',
    displayName: 'Agentify Template',
    description:
      'Custom Word/Excel template uploaded by COE admins. One row per uploaded ' +
      'template; only one per kind (add | asdd | test_cases) may have isActive=true ' +
      'at a time. Definition JSON + binary live in the project bucket; this row ' +
      'holds metadata + the bucket pointers.',
    fields: [
      { fieldName: 'name', type: STR, isRequired: true },
      { fieldName: 'kind', type: STR, isRequired: true },
      { fieldName: 'status', type: STR, isRequired: true, defaultValue: 'active' },
      { fieldName: 'isActive', type: BOOL, isRequired: true, defaultValue: 'false' },
      { fieldName: 'bucketTemplatePath', type: STR, isRequired: true },
      { fieldName: 'bucketDefinitionPath', type: STR, isRequired: true },
      { fieldName: 'promptVersion', type: STR, isRequired: true },
      { fieldName: 'createdAt', type: DT, isRequired: true },
      { fieldName: 'updatedAt', type: DT, isRequired: true },
    ],
  },
];

function parseEnvFile(path) {
  const raw = readFileSync(path, 'utf8');
  const out = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m) continue;
    const [, k, v] = m;
    out[k] = v.replace(/^["']|["']$/g, '');
  }
  return out;
}

function writeBackEnv(path, updates) {
  const raw = readFileSync(path, 'utf8');
  const lines = raw.split(/\r?\n/);
  const seen = new Set();

  const patched = lines.map((line) => {
    const m = line.match(/^(\s*)([A-Z0-9_]+)(\s*=\s*)(.*)$/i);
    if (!m) return line;
    const [, pad, key, eq] = m;
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      seen.add(key);
      return `${pad}${key}${eq}${updates[key]}`;
    }
    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) patched.push(`${key}=${value}`);
  }
  writeFileSync(path, patched.join('\n'));
}

async function readExistingFieldNames(entities, entityId) {
  const got = await entities.getById(entityId);
  const fields = got.fields ?? [];
  return new Set(fields.map((f) => f.name ?? f.fieldName).filter(Boolean));
}

async function addMissingFields(entities, schema, entityId) {
  const existingNames = await readExistingFieldNames(entities, entityId);
  const missing = schema.fields.filter((f) => !existingNames.has(f.fieldName));
  if (missing.length === 0) {
    console.log(`[ok]     ${schema.name} — all fields already present (${entityId})`);
    return true;
  }

  console.log(`[migrate] ${schema.name} — adding ${missing.length} missing field(s) (${entityId})`);
  let ok = true;
  for (const field of missing) {
    process.stdout.write(`         + ${field.fieldName} (${field.type}) … `);
    try {
      await entities.updateById(entityId, { addFields: [field] });
      console.log('ok');
    } catch (err) {
      ok = false;
      console.log('failed');
      console.log(`           ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
    }
  }
  return ok;
}

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const baseUrl = env.VITE_UIPATH_BASE_URL;
  const orgName = env.VITE_UIPATH_ORG_NAME;
  const tenantName = env.VITE_UIPATH_TENANT_NAME;
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;
  const folderKey = env.VITE_UIPATH_FOLDER_KEY;

  if (!baseUrl || !orgName || !tenantName) {
    throw new Error('Missing VITE_UIPATH_BASE_URL / ORG_NAME / TENANT_NAME in .env');
  }
  if (!secret) {
    throw new Error(
      [
        'Missing UIPATH_SECRET in .env.',
        'Generate a Personal Access Token in Automation Cloud:',
        '  Admin → Personal Access Tokens → Generate.',
        'Scopes required: DataFabric.Schema.Read, DataFabric.Schema.Write, OR.Folders.',
        'Add to .env as:  UIPATH_SECRET=<your-token>',
      ].join('\n'),
    );
  }

  const sdk = new UiPath({
    baseUrl: baseUrl.replace(/\/$/, ''),
    orgName,
    tenantName,
    secret,
  });
  await sdk.initialize();
  if (!sdk.isAuthenticated()) {
    throw new Error('SDK failed to authenticate with the provided secret');
  }
  const entities = new Entities(sdk);

  console.log(`Tenant: ${orgName}/${tenantName} @ ${baseUrl}`);

  const updates = {};
  let failedAny = false;
  for (const schema of SCHEMAS) {
    const existing = env[schema.envKey];
    if (existing && existing.length > 0) {
      try {
        const ok = await addMissingFields(entities, schema, existing);
        failedAny ||= !ok;
      } catch (err) {
        failedAny = true;
        console.log(`[failed] ${schema.name} — could not read or migrate schema (${existing})`);
        console.log(`         ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
      }
      continue;
    }
    process.stdout.write(`[create] ${schema.name} … `);
    try {
      const id = await entities.create(schema.name, schema.fields, {
        displayName: schema.displayName,
        description: schema.description,
        ...(folderKey ? { folderKey } : {}),
      });
      console.log(`ok → ${id}`);
      updates[schema.envKey] = id;
    } catch (err) {
      console.log('failed');
      console.error(err);
      throw err;
    }
  }

  if (Object.keys(updates).length > 0) {
    writeBackEnv(ENV_PATH, updates);
    console.log(`\nWrote ${Object.keys(updates).length} entity ID(s) back to .env`);
  } else {
    console.log('\nNo new entities created — all IDs were already present in .env');
  }

  if (failedAny) {
    console.log(
      '\nSome schema migrations failed. Check PAT scopes and rerun `npm run provision:entities`.',
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\nProvisioning failed:');
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
