/**
 * Code Generation stage — no LLM call. Composes a static "Build Automation
 * Briefing" from the approved ADD + ASDD that the developer pastes into
 * UiPath Studio Autopilot. Mirrors the reference backend's code_gen output
 * shape but deliberately skips the LLM-driven generation step — the
 * artifact here is the briefing + the two DOCX exports, not generated code.
 */
import { ADD_SECTIONS } from '../prompts/add';
import { ASDD_SECTIONS } from '../prompts/asdd';
import { stageContentJsonPath, stageContentMdPath, uploadText } from '../uipath/buckets';
import { getEntityRepo } from '../uipath/entities';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

export const codeGenStageDefinition: StageDefinition = {
  kind: 'code_gen',
  label: 'Code Generation',
  requiresApproval: false,
  outputFormat: 'bundle',
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();

    const add = (input.previousOutputs.add ?? input.previousOutputs.pdd)?.contentJson ?? {};
    const asdd = (input.previousOutputs.asdd ?? input.previousOutputs.sdd)?.contentJson ?? {};

    yield { type: 'section_started', name: 'briefing', index: 0, total: 1 };

    const project = await repo.projects.byId(input.projectId);
    const projectName = project?.name ?? 'Project';
    const briefing = buildBriefing(projectName, add, asdd);
    const payload = { briefing, add, asdd };
    const payloadStr = JSON.stringify(payload);

    const mdPath = stageContentMdPath(input.projectId, 'code_gen');
    const jsonPath = stageContentJsonPath(input.projectId, 'code_gen');
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      mdPath,
      briefing,
      'text/markdown',
    );
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      jsonPath,
      payloadStr,
      'application/json',
    );

    await repo.stages.update({
      Id: input.stageId,
      status: 'approved',
      completedAt: new Date().toISOString(),
      outputBucketPath: jsonPath,
      ...({
        contentMd: briefing.slice(0, 9_500),
        approvedAt: new Date().toISOString(),
      } as Partial<Record<string, unknown>>),
    } as { Id: string });
    await repo.projects.update({
      Id: input.projectId,
      currentStageKind: 'code_gen',
    });

    yield { type: 'section_completed', name: 'briefing', index: 0, total: 1 };
    yield {
      type: 'done',
      output: {
        artifact: {
          id: input.stageId,
          kind: 'briefing',
          bucketPath: jsonPath,
          mimeType: 'application/json',
        },
        summary: 'Code Generation briefing ready — paste into UiPath Studio Autopilot.',
      },
    };
  },
};

function sectionBody(map: Record<string, string>, key: string): string {
  return (map[key] ?? '').trim();
}

function stripImageReferences(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*]\(image:\/\/[^)\s]+(?:\s+"[^"]*")?\)/g, '')
    .replace(/image:\/\/[^\s|)<>"']+/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function humanizeKey(key: string): string {
  return key
    .replace(/^block_/, 'Block ')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bAdd\b/g, 'ADD')
    .replace(/\bAsdd\b/g, 'ASDD')
    .replace(/\bUat\b/g, 'UAT');
}

function appendSelectedSections(
  lines: string[],
  content: Record<string, string>,
  keys: string[],
  labelFor: (key: string) => string,
): number {
  let included = 0;
  for (const k of keys) {
    const body = sectionBody(content, k);
    if (!body) continue;
    lines.push(`### ${labelFor(k)}`);
    lines.push(stripImageReferences(body));
    lines.push('');
    included++;
  }
  return included;
}

function appendAllSections(
  lines: string[],
  content: Record<string, string>,
): number {
  let included = 0;
  for (const [key, raw] of Object.entries(content)) {
    const body = stripImageReferences(raw);
    if (!body) continue;
    lines.push(`### ${humanizeKey(key)}`);
    lines.push(`Source key: ${key}`);
    lines.push(body);
    lines.push('');
    included++;
  }
  return included;
}

function buildBriefing(
  projectName: string,
  add: Record<string, string>,
  asdd: Record<string, string>,
): string {
  const addLabelFor = (k: string): string =>
    ADD_SECTIONS.find((s) => s.key === k)?.label ?? k;
  const asddLabelFor = (k: string): string =>
    ASDD_SECTIONS.find((s) => s.key === k)?.label ?? k;

  const addKeysToInclude: string[] = [
    'purpose',
    'process_overview_business_case',
    'applications_used',
    'keystrokes_as_is',
    'functional_requirements',
    'non_functional_requirements',
    'known_business_exceptions',
    'known_technical_exceptions',
  ];
  const asddKeysToInclude: string[] = [
    'purpose_scope',
    'agent_role_goals_capabilities',
    'io_schema',
    'tools_integrations',
    'workflow_specifications',
    'hitl_escalations',
    'llm_or_custom_models',
    'environments_orchestrator',
    'integration_maestro',
  ];

  const lines: string[] = [];
  lines.push(`# Build Automation Briefing — ${projectName}`);
  lines.push('');
  lines.push(
    'This briefing is the single source of truth for the UiPath Studio',
    'Autopilot. Paste the whole document into Autopilot, then ask it to',
    'scaffold the project. The attached ADD.docx and ASDD.docx are for',
    'reviewer reference — Autopilot needs the briefing only.',
  );
  lines.push('');
  lines.push('## 1. Agent Design Document (key sections)');
  lines.push('');
  if (appendSelectedSections(lines, add, addKeysToInclude, addLabelFor) === 0) {
    appendAllSections(lines, add);
  }
  lines.push('## 2. Agentic Solution Design Document (key sections)');
  lines.push('');
  if (appendSelectedSections(lines, asdd, asddKeysToInclude, asddLabelFor) === 0) {
    appendAllSections(lines, asdd);
  }
  lines.push('## 3. Autopilot instructions');
  lines.push('');
  lines.push(
    '  1. Open UiPath Studio → File → New Project → Blank Process.',
    '  2. Name it `' + projectName.replace(/[^\w\-]+/g, '') + '`.',
    '  3. Open Autopilot, paste this entire briefing into the chat.',
    '  4. Ask Autopilot to scaffold the REFramework workflows listed in',
    '     the ASDD `workflow_specifications` section.',
    '  5. After scaffolding, open `project.json` and confirm the `.flow`,',
    "    `agent.json` and workflow files match the ASDD skill mapping.",
    '  6. Run the first workflow in debug mode against the test data',
    '     described in `applications_used`.',
  );
  lines.push('');
  return lines.join('\n');
}
