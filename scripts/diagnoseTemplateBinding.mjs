/**
 * Diagnose a "template content came back empty" problem.
 *
 * Cross-references three things and prints a per-block status:
 *   1. The active ADD template's `definition.json` (what outputKeys we EXPECT)
 *   2. The latest project's `content.json` from the bucket (what the LLM
 *      actually wrote)
 *   3. The LLMRun rows for that project's pdd stage (telemetry)
 *
 * Usage:
 *   node scripts/diagnoseTemplateBinding.mjs               # latest project
 *   node scripts/diagnoseTemplateBinding.mjs <projectId>   # specific project
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
import { Buckets } from '@uipath/uipath-typescript/buckets';
import { Entities, QueryFilterOperator } from '@uipath/uipath-typescript/entities';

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

function eq(fieldName, value) {
  return { fieldName, operator: QueryFilterOperator.Equals, value: String(value) };
}

async function downloadText(buckets, bucketId, folderId, path) {
  const uri = await buckets.getReadUri({
    bucketId,
    folderId,
    path,
    expiryInMinutes: 5,
  });
  const res = await fetch(uri.uri);
  if (!res.ok) throw new Error(`fetch ${path} → ${res.status}`);
  return res.text();
}

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const baseUrl = env.VITE_UIPATH_BASE_URL;
  const orgName = env.VITE_UIPATH_ORG_NAME;
  const tenantName = env.VITE_UIPATH_TENANT_NAME;
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;
  const bucketId = Number(env.VITE_UIPATH_BUCKET_ID);
  const folderId = Number(env.VITE_UIPATH_FOLDER_ID);
  const templateEntityId = env.VITE_UIPATH_ENTITY_TEMPLATE_ID;
  const projectEntityId = env.VITE_UIPATH_ENTITY_PROJECT_ID;
  const stageEntityId = env.VITE_UIPATH_ENTITY_STAGE_ID;
  const llmRunEntityId = env.VITE_UIPATH_ENTITY_LLMRUN_ID;

  if (!secret || !templateEntityId || !projectEntityId || !stageEntityId) {
    throw new Error('Missing required .env values — make sure provision:entities + UIPATH_SECRET are set.');
  }

  const sdk = new UiPath({ baseUrl: baseUrl.replace(/\/$/, ''), orgName, tenantName, secret });
  await sdk.initialize();
  const entities = new Entities(sdk);
  const buckets = new Buckets(sdk);

  /* 1. Active ADD template */
  const tplRes = await entities.queryRecordsById(templateEntityId, {
    filterGroup: { queryFilters: [eq('status', 'active'), eq('kind', 'add'), eq('isActive', 'true')] },
  });
  const tplRow = tplRes.items?.[0];
  if (!tplRow) throw new Error('No active ADD template found.');
  console.log(`\n=== Active ADD template ===`);
  console.log(`  Id:    ${tplRow.Id}`);
  console.log(`  Name:  ${tplRow.name}`);
  console.log(`  Path:  ${tplRow.bucketDefinitionPath}`);

  const defPath = tplRow.bucketDefinitionPath.replace(/^\//, '');
  const definition = JSON.parse(await downloadText(buckets, bucketId, folderId, defPath));

  // Expected outputKeys = first dynamic block per section.
  const expectedKeys = [];
  for (const section of definition.sections ?? []) {
    for (const block of section.blocks ?? []) {
      if (block.kind === 'static') continue;
      expectedKeys.push({
        outputKey: block.outputKey,
        section: section.heading.text,
        kind: block.kind,
        rulesLen: (block.rules || '').length,
      });
      break;
    }
  }
  console.log(`  Sections: ${definition.sections?.length ?? 0}`);
  console.log(`  Dynamic blocks (1 per section, the splice anchor): ${expectedKeys.length}`);
  const noRules = expectedKeys.filter((k) => k.rulesLen === 0).length;
  if (noRules > 0) {
    console.log(
      `  ⚠ ${noRules}/${expectedKeys.length} dynamic blocks have NO rules — LLM gets no guidance for those sections.`,
    );
  }

  /* 2. Pick a project (passed in OR latest) */
  const projectIdArg = process.argv[2];
  let projectRow;
  if (projectIdArg) {
    const r = await entities.queryRecordsById(projectEntityId, {
      filterGroup: { queryFilters: [eq('Id', projectIdArg)] },
    });
    projectRow = r.items?.[0];
    if (!projectRow) throw new Error(`Project ${projectIdArg} not found`);
  } else {
    const r = await entities.queryRecordsById(projectEntityId, {
      filterGroup: { queryFilters: [eq('status', 'active')] },
    });
    const items = r.items ?? [];
    items.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    projectRow = items[0];
    if (!projectRow) throw new Error('No active projects found.');
  }
  console.log(`\n=== Project ===`);
  console.log(`  Id:        ${projectRow.Id}`);
  console.log(`  Name:      ${projectRow.name}`);
  console.log(`  Created:   ${projectRow.createdAt}`);

  /* 3. The ADD stage's content.json */
  let stageRes = await entities.queryRecordsById(stageEntityId, {
    filterGroup: { queryFilters: [eq('projectId', projectRow.Id), eq('kind', 'add')] },
  });
  if ((stageRes.items?.length ?? 0) === 0) {
    stageRes = await entities.queryRecordsById(stageEntityId, {
      filterGroup: { queryFilters: [eq('projectId', projectRow.Id), eq('kind', 'pdd')] },
    });
  }
  const pddStage = stageRes.items?.[0];
  if (!pddStage) {
    console.log('  No ADD stage on this project — has the ADD run completed?');
    return;
  }
  console.log(`\n=== ADD stage ===`);
  console.log(`  Id:        ${pddStage.Id}`);
  console.log(`  Status:    ${pddStage.status}`);
  console.log(`  Output:    ${pddStage.outputBucketPath}`);

  if (!pddStage.outputBucketPath) {
    console.log('  No outputBucketPath — the LLM call probably failed before persisting.');
    return;
  }

  let contentJson;
  try {
    const raw = await downloadText(buckets, bucketId, folderId, pddStage.outputBucketPath);
    contentJson = JSON.parse(raw);
  } catch (err) {
    console.log(`  ✗ Failed to load content.json: ${err.message}`);
    return;
  }
  const actualKeys = Object.keys(contentJson);
  console.log(`  content.json has ${actualKeys.length} keys`);

  /* 4. Cross-reference */
  console.log(`\n=== Per-block diagnosis ===`);
  let filled = 0;
  let empty = 0;
  let missing = 0;
  let mismatchExtras = [...actualKeys];
  for (const exp of expectedKeys) {
    const idx = mismatchExtras.indexOf(exp.outputKey);
    if (idx === -1) {
      console.log(`  ✗ MISSING       ${exp.outputKey}    (${exp.section})`);
      missing++;
    } else {
      mismatchExtras.splice(idx, 1);
      const v = contentJson[exp.outputKey];
      const len = typeof v === 'string' ? v.trim().length : 0;
      if (len === 0) {
        console.log(`  ⚠ EMPTY         ${exp.outputKey}    (${exp.section}, ${exp.kind})`);
        empty++;
      } else {
        console.log(`  ✓ FILLED ${String(len).padStart(5)}b ${exp.outputKey}    (${exp.section})`);
        filled++;
      }
    }
  }
  if (mismatchExtras.length > 0) {
    console.log(`\n=== Keys present in content.json but not in active definition ===`);
    for (const k of mismatchExtras) {
      const v = contentJson[k];
      const len = typeof v === 'string' ? v.length : 0;
      console.log(`  ? UNEXPECTED   ${k}   (${len}b)   — exporter has nowhere to splice this`);
    }
  }

  /* 5. LLMRun summary */
  if (llmRunEntityId) {
    const runs = await entities.queryRecordsById(llmRunEntityId, {
      filterGroup: { queryFilters: [eq('stageId', pddStage.Id)] },
    });
    const runItems = runs.items ?? [];
    console.log(`\n=== LLM runs for this stage (${runItems.length}) ===`);
    for (const r of runItems) {
      console.log(
        `  ${r.promptVersion}  in=${r.inputTokens} out=${r.outputTokens} ${r.latencyMs}ms ${r.status}`,
      );
    }
  }

  /* 6. Verdict */
  console.log(`\n=== Summary ===`);
  console.log(`  Filled:     ${filled} / ${expectedKeys.length}`);
  console.log(`  Empty:      ${empty}`);
  console.log(`  Missing:    ${missing}`);
  console.log(`  Unexpected: ${mismatchExtras.length}`);
  console.log();
  if (missing === expectedKeys.length) {
    console.log(
      'Verdict: BINDING ISSUE. The LLM emitted keys that do not match the definition\'s outputKeys at all. The slugified default keys are likely too long/awkward for the LLM to round-trip exactly.',
    );
  } else if (missing > 0 || mismatchExtras.length > 0) {
    console.log(
      'Verdict: PARTIAL BINDING ISSUE. Some keys did not round-trip from the LLM. Check the "UNEXPECTED" list — those are the LLM\'s actual emissions; aligning the definition outputKeys with those would fix it.',
    );
  } else if (empty > filled) {
    console.log(
      'Verdict: PROMPT ISSUE. Keys all matched, but the LLM left most values empty. The definition has no per-block rules / globalRules / persona, so the LLM has no guidance about what content to produce.',
    );
  } else if (empty > 0) {
    console.log(
      'Verdict: PROMPT QUALITY ISSUE. Most keys filled; some empty. Add rules to the empty blocks in the editor.',
    );
  } else {
    console.log(
      'Verdict: GENERATION OK. content.json is fully populated. If the docx still looks empty, the issue is in the EXPORT-SIDE splice (heading→outputKey lookup or block index mismatch).',
    );
  }
}

main().catch((err) => {
  console.error('\nDiagnose failed:');
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
