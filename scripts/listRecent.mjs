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

const sdk = new UiPath({
  baseUrl: env.VITE_UIPATH_BASE_URL.replace(/\/$/, ''),
  orgName: env.VITE_UIPATH_ORG_NAME,
  tenantName: env.VITE_UIPATH_TENANT_NAME,
  secret: env.UIPATH_SECRET,
});
await sdk.initialize();
const entities = new Entities(sdk);
const res = await entities.getAllRecords(env.VITE_UIPATH_ENTITY_PROJECT_ID);
const active = (res.items || []).filter((p) => p.status !== 'archived');
active.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
console.log(`Total active projects: ${active.length}\n`);
for (const p of active.slice(0, 5)) {
  console.log(`${p.createdAt}  ${p.Id}  ${p.name}  status=${p.status}`);
}
