export interface UiPathSkillEntry {
  id: string;
  description: string;
}

export interface UiPathSkillCatalog {
  entries: UiPathSkillEntry[];
  source: 'github' | 'cache' | 'fallback';
  fetchedAt: string;
}

const REPO_URL = 'https://github.com/UiPath/skills';
const SKILLS_API_URL = 'https://api.github.com/repos/UiPath/skills/contents/skills?ref=main';
const RAW_SKILL_BASE = 'https://raw.githubusercontent.com/UiPath/skills/main/skills';
const CACHE_KEY = 'agentify:uipath-skills-catalog:v1';
const FETCH_TIMEOUT_MS = 3_500;

const FALLBACK_SKILLS: UiPathSkillEntry[] = [
  {
    id: 'uipath-agents',
    description:
      'UiPath agent lifecycle: coded Python agents and low-code agent.json from Agent Builder. Setup, auth, build, run, evaluate, deploy, sync, bindings.',
  },
  {
    id: 'uipath-coded-apps',
    description:
      'UiPath Coded Web Apps and Coded Action Apps. Scaffold, build, debug, package, publish, and deploy reviewer/admin/HITL web applications.',
  },
  {
    id: 'uipath-data-fabric',
    description:
      'Data Fabric entity and record CRUD, CSV import, file attachments, and data layer work.',
  },
  {
    id: 'uipath-diagnostics',
    description:
      'Diagnose UiPath platform and process issues: failed jobs, queue faults, publish errors, selector failures, permission problems, and automation errors.',
  },
  {
    id: 'uipath-feedback',
    description:
      'Send bug reports or improvement suggestions to UiPath through the UiPath feedback command.',
  },
  {
    id: 'uipath-gov-access-policy',
    description:
      'UiPath access policies for governing tool use when an Actor Process invokes a child Resource.',
  },
  {
    id: 'uipath-gov-aops-policy',
    description:
      'UiPath AOps governance policies: create, update, list, delete, and deploy product policy rules.',
  },
  {
    id: 'uipath-human-in-the-loop',
    description:
      'Human-in-the-loop nodes for Flow, Maestro, or Coded Agent designs: approval gates, escalations, validation, and enrichment.',
  },
  {
    id: 'uipath-interact',
    description:
      'Desktop and browser UI interaction/testing: click, type, read, verify, screenshot, inspect UI state, and extract UI/table data.',
  },
  {
    id: 'uipath-maestro-case',
    description:
      'Case Management authoring from solution design: task plans and caseplan.json for case-centric processes.',
  },
  {
    id: 'uipath-maestro-flow',
    description:
      'UiPath Maestro Flow projects using .flow JSON: read, edit, author, validate, debug, nodes, edges, subflows, scripts, variables, and triggers.',
  },
  {
    id: 'uipath-planner',
    description:
      'UiPath task planner for multi-skill execution planning, preference elicitation, and project-type detection.',
  },
  {
    id: 'uipath-platform',
    description:
      'UiPath platform operations: auth, Orchestrator folders/assets/queues/buckets/robots/packages/processes, solution lifecycle, Integration Service, and CLI.',
  },
  {
    id: 'uipath-rpa-legacy',
    description:
      'Legacy UiPath RPA for .NET Framework 4.6.1 XAML projects and legacy project.json targets.',
  },
  {
    id: 'uipath-rpa',
    description:
      'UiPath automations: coded workflows in C#, XAML workflows, hybrid projects, create/edit/build/run/debug automation projects.',
  },
  {
    id: 'uipath-solution-design',
    description:
      'PDD to SDD analysis and implementation-ready solution design across RPA, Flow, Case, Agents, Apps, and API workflows.',
  },
  {
    id: 'uipath-tasks',
    description:
      'UiPath Action Center task management: list, assign, and complete tasks.',
  },
  {
    id: 'uipath-test',
    description:
      'UiPath Test Manager: test projects, cases, sets, executions, and reports.',
  },
];

export async function loadUiPathSkillCatalog(): Promise<UiPathSkillCatalog> {
  try {
    const live = await fetchLiveCatalog();
    writeCachedCatalog(live);
    return live;
  } catch (err) {
    console.warn('[uipath-skills] live catalog fetch failed; using cache/fallback', err);
  }

  const cached = readCachedCatalog();
  if (cached) return cached;

  return {
    entries: FALLBACK_SKILLS,
    source: 'fallback',
    fetchedAt: new Date().toISOString(),
  };
}

export function buildUiPathSkillCatalogPrompt(catalog: UiPathSkillCatalog): string {
  const entries = catalog.entries
    .filter((entry) => /^uipath-[a-z0-9-]+$/.test(entry.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  const lines: string[] = [
    'UiPath Agent Skills catalog:',
    '',
    `Source: ${REPO_URL}`,
    `Runtime catalog source: ${catalog.source}; fetchedAt: ${catalog.fetchedAt}`,
    '',
    'Use this catalog as the implementation taxonomy. When an ASDD section describes a buildable implementation artifact, assign one or more exact skill IDs from this list. Do not invent skill names.',
    '',
    'Available skill IDs:',
  ];

  for (const entry of entries) {
    lines.push(`- \`${entry.id}\` - ${entry.description}`);
  }

  lines.push(
    '',
    'Skill selection rules:',
    '',
    '- In tools, workflow, architecture, deployment, testing, governance, and implementation sections, include a concise `UiPath skill(s)` field/line using only exact IDs from the catalog.',
    '- Select skills by matching the ASDD artifact to the catalog descriptions, not by defaulting every section to the same skill.',
    '- Use multiple skills only when the design genuinely needs multiple build surfaces.',
    '- For business prose or non-implementation overview sections, mention skill IDs only when they materially clarify the implementation.',
    '- If a needed capability is not clearly covered by the catalog, choose the closest listed skill and mark the uncertainty as `Gap:` or `Assumption:`.',
    '- Never invent or rename a skill ID.',
  );

  return lines.join('\n');
}

async function fetchLiveCatalog(): Promise<UiPathSkillCatalog> {
  const listing = await fetchJsonWithTimeout(SKILLS_API_URL);
  if (!Array.isArray(listing)) throw new Error('GitHub skills listing was not an array');

  const ids = listing
    .filter((item): item is { name: string; type: string } => isGitHubDirectoryItem(item))
    .map((item) => item.name)
    .filter((name) => /^uipath-[a-z0-9-]+$/.test(name))
    .sort();

  if (ids.length === 0) throw new Error('GitHub skills listing contained no uipath-* directories');

  const entries = await Promise.all(
    ids.map(async (id) => ({
      id,
      description: await fetchSkillDescription(id),
    })),
  );

  return {
    entries,
    source: 'github',
    fetchedAt: new Date().toISOString(),
  };
}

function isGitHubDirectoryItem(value: unknown): value is { name: string; type: string } {
  if (value === null || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.name === 'string' && item.type === 'dir';
}

async function fetchSkillDescription(id: string): Promise<string> {
  try {
    const markdown = await fetchTextWithTimeout(`${RAW_SKILL_BASE}/${id}/SKILL.md`);
    const name = extractFrontmatterField(markdown, 'name');
    const description = extractFrontmatterField(markdown, 'description');
    const resolvedId = name && /^uipath-[a-z0-9-]+$/.test(name) ? name : id;
    return truncateDescription(
      description || fallbackDescriptionFor(resolvedId) || `UiPath skill package ${resolvedId}.`,
    );
  } catch {
    return fallbackDescriptionFor(id) || `UiPath skill package ${id}.`;
  }
}

function extractFrontmatterField(markdown: string, field: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1];
  if (!frontmatter) return '';
  const re = new RegExp(`^${field}:\\s*(.*)$`, 'm');
  const raw = re.exec(frontmatter)?.[1]?.trim() ?? '';
  return raw
    .replace(/^['"]|['"]$/g, '')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .trim();
}

function fallbackDescriptionFor(id: string): string {
  return FALLBACK_SKILLS.find((entry) => entry.id === id)?.description ?? '';
}

function truncateDescription(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length <= 320 ? normalized : `${normalized.slice(0, 317)}...`;
}

async function fetchJsonWithTimeout(url: string): Promise<unknown> {
  const text = await fetchTextWithTimeout(url, {
    Accept: 'application/vnd.github+json',
  });
  return JSON.parse(text) as unknown;
}

async function fetchTextWithTimeout(
  url: string,
  headers?: Record<string, string>,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function readCachedCatalog(): UiPathSkillCatalog | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UiPathSkillCatalog>;
    if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) return null;
    const entries = parsed.entries.filter(
      (entry): entry is UiPathSkillEntry =>
        Boolean(
          entry &&
            typeof entry.id === 'string' &&
            typeof entry.description === 'string' &&
            /^uipath-[a-z0-9-]+$/.test(entry.id),
        ),
    );
    if (entries.length === 0) return null;
    return {
      entries,
      source: 'cache',
      fetchedAt: parsed.fetchedAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeCachedCatalog(catalog: UiPathSkillCatalog): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(catalog));
  } catch {
    // Cache is opportunistic; ASDD generation should never fail because of it.
  }
}
