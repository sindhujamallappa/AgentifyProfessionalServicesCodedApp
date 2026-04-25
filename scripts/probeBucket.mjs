/**
 * Probe bucket access using the PAT from .env.
 * Prints metadata if reachable, or the full error object if not.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UiPath } from '@uipath/uipath-typescript/core';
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

async function main() {
  const env = parseEnvFile(ENV_PATH);
  const baseUrl = env.VITE_UIPATH_BASE_URL;
  const orgName = env.VITE_UIPATH_ORG_NAME;
  const tenantName = env.VITE_UIPATH_TENANT_NAME;
  const secret = env.UIPATH_SECRET || env.VITE_UIPATH_SECRET;
  const bucketId = Number(env.VITE_UIPATH_BUCKET_ID);
  const folderId = Number(env.VITE_UIPATH_FOLDER_ID);

  if (!bucketId || !folderId) {
    throw new Error('Missing VITE_UIPATH_BUCKET_ID or VITE_UIPATH_FOLDER_ID in .env');
  }

  const sdk = new UiPath({
    baseUrl: baseUrl.replace(/\/$/, ''),
    orgName,
    tenantName,
    secret,
  });
  await sdk.initialize();
  const buckets = new Buckets(sdk);

  console.log(`Tenant: ${orgName}/${tenantName} @ ${baseUrl}`);
  console.log(`Bucket: ${bucketId}  Folder: ${folderId}\n`);

  console.log('[getAll buckets across folders]');
  try {
    const all = await buckets.getAll();
    const items = all.items ?? [];
    console.log(`  ok — ${items.length} bucket(s) total`);
    for (const b of items) {
      console.log(`   - id=${b.id}  name=${b.name}  foldersCount=${b.foldersCount}`);
    }
  } catch (err) {
    console.log(`  failed — ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
    if (err?.statusCode) console.log(`  status: ${err.statusCode}`);
  }

  console.log(`\n[getById(${bucketId}, ${folderId})]`);
  try {
    const b = await buckets.getById(bucketId, folderId);
    console.log(`  ok — ${JSON.stringify(b, null, 2)}`);
  } catch (err) {
    console.log(`  failed — ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
    if (err?.statusCode) console.log(`  status: ${err.statusCode}`);
    if (err?.requestId) console.log(`  requestId: ${err.requestId}`);
  }

  console.log(`\n[getFileMetaData(${bucketId}, ${folderId})]`);
  try {
    const files = await buckets.getFileMetaData(bucketId, folderId);
    const items = files.items ?? [];
    console.log(`  ok — ${items.length} file(s)`);
    for (const f of items.slice(0, 5)) {
      console.log(`   - ${f.path} (${f.size} bytes)`);
    }
  } catch (err) {
    console.log(`  failed — ${err?.type ?? 'Error'}: ${err?.message ?? err}`);
    if (err?.statusCode) console.log(`  status: ${err.statusCode}`);
  }
}

main().catch((err) => {
  console.error('\nBucket probe failed:');
  console.error(err?.message ?? err);
  process.exit(1);
});
