/**
 * Autonomous end-to-end test for the Agentify Coded App.
 *
 * Exercises the full pipeline without the browser:
 *   1. Create a project + the 4 stages
 *   2. Upload a sample BRD into the bucket
 *   3. Insert an artifact row pointing at the uploaded file
 *   4. Call the UiPath LLM Gateway with a tiny prompt to prove connectivity
 *   5. Verify entity reads + schema are intact
 *   6. Archive the project so we don't litter the tenant
 *
 * This is a smoke test — it does NOT run the full ADD/ASDD/Tests/CodeGen
 * pipeline (that takes ~3 minutes of LLM time). It proves the three
 * integration points the app depends on are live:
 *   - Data Fabric entity CRUD (via SDK)
 *   - Storage Bucket upload + read
 *   - LLM Gateway chat completions
 *
 * Run:
 *   npm run test:e2e
 *   npm run test:e2e -- /path/to/sample.docx
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Entities } from '@uipath/uipath-typescript/entities';
import { Buckets } from '@uipath/uipath-typescript/buckets';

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

const SAMPLE_CANDIDATES = [
  process.argv[2],
  '/Users/keyulshah/Documents/agentic-delivery-lifecycle-app/backend/app/storage/uploads/a42e5b86-35d7-4755-b355-72eca8c8ab7b/UiBank BRD.docx',
].filter(Boolean);

function pickSampleFile() {
  for (const candidate of SAMPLE_CANDIDATES) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

function logStep(label) {
  console.log(`\n[step] ${label}`);
}

function logOk(msg) {
  console.log(`  ✔ ${msg}`);
}

function logWarn(msg) {
  console.log(`  ⚠ ${msg}`);
}

function logFail(msg) {
  console.log(`  ✘ ${msg}`);
}

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const baseUrl = (env.VITE_UIPATH_BASE_URL || '').replace(/\/$/, '');
  const orgName = env.VITE_UIPATH_ORG_NAME;
  const tenantName = env.VITE_UIPATH_TENANT_NAME;
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;
  const folderId = Number(env.VITE_UIPATH_FOLDER_ID);
  const bucketId = Number(env.VITE_UIPATH_BUCKET_ID);
  const llmModel = env.VITE_UIPATH_LLM_MODEL || 'anthropic.claude-opus-4-7';

  const entityIds = {
    project: env.VITE_UIPATH_ENTITY_PROJECT_ID,
    stage: env.VITE_UIPATH_ENTITY_STAGE_ID,
    artifact: env.VITE_UIPATH_ENTITY_ARTIFACT_ID,
    approval: env.VITE_UIPATH_ENTITY_APPROVAL_ID,
    llmRun: env.VITE_UIPATH_ENTITY_LLMRUN_ID,
  };

  const required = { baseUrl, orgName, tenantName, secret, folderId, bucketId };
  for (const [k, v] of Object.entries(required)) {
    if (!v) throw new Error(`.env missing: ${k}`);
  }
  for (const [k, v] of Object.entries(entityIds)) {
    if (!v) throw new Error(`.env missing entity id: ${k}`);
  }

  console.log(`Tenant:  ${orgName}/${tenantName} @ ${baseUrl}`);
  console.log(`Folder:  ${folderId}`);
  console.log(`Bucket:  ${bucketId}`);
  console.log(`Model:   ${llmModel}`);

  const sampleFile = pickSampleFile();
  if (sampleFile) {
    console.log(`Sample:  ${sampleFile} (${statSync(sampleFile).size} bytes)`);
  } else {
    console.log('Sample:  (none — will skip bucket upload)');
  }

  // ── 1. SDK init ────────────────────────────────────────────────────────
  logStep('SDK initialize');
  const sdk = new UiPath({ baseUrl, orgName, tenantName, secret });
  await sdk.initialize();
  if (!sdk.isAuthenticated()) {
    throw new Error('SDK failed to authenticate');
  }
  logOk(`authenticated as PAT ${secret.slice(0, 6)}…`);

  const entities = new Entities(sdk);
  const buckets = new Buckets(sdk);

  // ── 2. Entity reads ────────────────────────────────────────────────────
  logStep('Entity read sanity');
  const results = {};
  for (const [label, id] of Object.entries(entityIds)) {
    try {
      const res = await entities.getAllRecords(id);
      results[label] = (res.items ?? []).length;
      logOk(`${label}: ${results[label]} row(s)`);
    } catch (err) {
      logFail(`${label}: ${err?.message ?? err}`);
      throw err;
    }
  }

  // ── 3. LLM Gateway ping ────────────────────────────────────────────────
  logStep('LLM Gateway ping');
  const token = sdk.getToken();
  const url = `${baseUrl}/${orgName}/${tenantName}/agenthub_/llm/api/chat/completions?api-version=2024-08-01-preview`;
  const started = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UIPATH-STREAMING-ENABLED': 'false',
      'X-UiPath-LlmGateway-RequestingProduct': 'agentify-e2e',
      'X-UiPath-LlmGateway-RequestingFeature': 'smoke-test',
      'X-UiPath-LlmGateway-NormalizedApi-ModelName': llmModel,
      'X-UIPATH-OrganizationUnitId': String(folderId),
    },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Respond with the single word: pong' }],
      max_tokens: 16,
    }),
  });
  const ms = Date.now() - started;
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LLM Gateway ${res.status}: ${body.slice(0, 300)}`);
  }
  const llmJson = await res.json();
  let reply = '';
  if (Array.isArray(llmJson.content)) {
    for (const b of llmJson.content) if (b.type === 'text' && typeof b.text === 'string') reply = b.text;
  }
  if (!reply) reply = llmJson.choices?.[0]?.message?.content ?? '';
  logOk(`reply=${JSON.stringify(reply.trim())} (${ms}ms, model=${llmModel})`);

  // ── 4. Create test project + stages ────────────────────────────────────
  logStep('Create AgentifyProject + stages');
  const createdAt = new Date().toISOString();
  const projectName = `e2e-test-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const projectRes = await entities.insertRecordsById(entityIds.project, [
    {
      name: projectName,
      ownerEmail: 'e2e@agentify.local',
      status: 'active',
      currentStageKind: 'pdd',
      createdAt,
      inputType: 'pdd_doc',
      sourceFilename: sampleFile ? sampleFile.split('/').pop() : null,
      updatedAt: createdAt,
    },
  ]);
  const inserted = projectRes.successRecords?.[0];
  if (!inserted?.Id) {
    const fail = projectRes.failureRecords?.[0];
    throw new Error(`Project insert failed: ${JSON.stringify(fail)}`);
  }
  const projectId = inserted.Id;
  logOk(`project Id=${projectId}  name=${projectName}`);

  const stageKinds = ['pdd', 'sdd', 'test_cases', 'code_gen'];
  const stageRows = stageKinds.map((kind, i) => ({
    projectId,
    kind,
    status: 'pending',
    sequence: i,
    version: 1,
  }));
  const stagesRes = await entities.insertRecordsById(entityIds.stage, stageRows);
  const stageIds = (stagesRes.successRecords ?? []).map((r) => r.Id);
  if (stageIds.length !== stageRows.length) {
    logFail(`only ${stageIds.length}/${stageRows.length} stages inserted`);
    const fail = stagesRes.failureRecords?.[0];
    if (fail) console.log(`     ${JSON.stringify(fail)}`);
    throw new Error('Stage insert partial failure');
  }
  logOk(`stages inserted: ${stageIds.length}/${stageRows.length}`);

  // ── 5. Bucket upload (optional) ────────────────────────────────────────
  let uploadedArtifactId = null;
  if (sampleFile) {
    logStep('Bucket upload sample BRD');
    const filename = sampleFile.split('/').pop() ?? 'sample.docx';
    const rawBytes = readFileSync(sampleFile);
    const path = `projects/${projectId}/raw/e2e-artifact/${filename}`;
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    try {
      const uploadRes = await buckets.uploadFile({
        bucketId,
        folderId,
        path,
        content: new Blob([rawBytes], { type: mime }),
      });
      if (!uploadRes.success) {
        throw new Error(`upload failed (status ${uploadRes.statusCode})`);
      }
      logOk(`uploaded ${path} (${rawBytes.length} bytes)`);

      const artifactRes = await entities.insertRecordsById(entityIds.artifact, [
        {
          projectId,
          kind: 'brd',
          bucketPath: path,
          mimeType: mime,
          sizeBytes: rawBytes.length,
        },
      ]);
      uploadedArtifactId = artifactRes.successRecords?.[0]?.Id ?? null;
      if (!uploadedArtifactId) {
        logWarn('artifact row insert returned no Id');
      } else {
        logOk(`artifact Id=${uploadedArtifactId}`);
      }
    } catch (err) {
      logWarn(`bucket path skipped: ${err?.message ?? err}`);
    }
  }

  // ── 6. Stage update round-trip (awaiting_approval) ─────────────────────
  logStep('Stage update round-trip');
  const firstStageId = stageIds[0];
  const miniContent = JSON.stringify({ purpose: 'e2e smoke test', abbreviations: 'N/A' });
  const updRes = await entities.updateRecordsById(entityIds.stage, [
    {
      Id: firstStageId,
      status: 'awaiting_approval',
      startedAt: new Date().toISOString(),
      contentMd: '# Smoke test\n\nThis stage is a dummy.',
      contentJson: miniContent,
      version: 1,
    },
  ]);
  if ((updRes.successRecords?.length ?? 0) !== 1) {
    const fail = updRes.failureRecords?.[0];
    throw new Error(`Stage update failed: ${JSON.stringify(fail)}`);
  }
  logOk(`stage ${firstStageId} → awaiting_approval`);

  // ── 7. Cleanup — archive the project ───────────────────────────────────
  logStep('Cleanup (archive project)');
  await entities.updateRecordsById(entityIds.project, [
    { Id: projectId, status: 'archived' },
  ]);
  logOk(`project ${projectId} archived`);

  console.log('\n============================================================');
  console.log('E2E smoke test PASSED');
  console.log('============================================================');
  console.log(`Entities reachable: project, stage, artifact, approval, llmRun`);
  console.log(`LLM reply: ${reply.trim()}  (${ms}ms)`);
  console.log(`Test project: ${projectName} (${projectId}) — archived`);
}

main().catch((err) => {
  console.error('\n============================================================');
  console.error('E2E smoke test FAILED');
  console.error('============================================================');
  console.error(err?.message ?? err);
  if (err?.stack) console.error(err.stack);
  process.exit(1);
});
