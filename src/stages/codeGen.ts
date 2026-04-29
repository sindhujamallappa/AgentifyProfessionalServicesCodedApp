/**
 * Code Generation stage — no LLM call. Composes a static Studio handoff
 * page with developer instructions + an Autopilot prompt. The ADD / ASDD
 * documents are packaged separately in the handoff bundle; this stage does
 * not duplicate their full content in the visible Code Gen panel.
 */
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

    const add = input.previousOutputs.add ?? input.previousOutputs.pdd;
    const asdd = input.previousOutputs.asdd ?? input.previousOutputs.sdd;
    if (!add?.contentJson || !asdd?.contentJson) {
      throw new Error('Code Generation stage requires approved ADD and ASDD on the same project.');
    }

    yield { type: 'section_started', name: 'briefing', index: 0, total: 1 };

    const project = await repo.projects.byId(input.projectId);
    const projectName = project?.name ?? 'Project';
    const handoff = buildHandoff(projectName);
    const payload = {
      process_name: projectName,
      instructions: handoff.instructions,
      prompt: handoff.prompt,
      briefing: handoff.markdown,
    };
    const payloadStr = JSON.stringify(payload);

    const mdPath = stageContentMdPath(input.projectId, 'code_gen');
    const jsonPath = stageContentJsonPath(input.projectId, 'code_gen');
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      mdPath,
      handoff.markdown,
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
        contentMd: handoff.markdown.slice(0, 9_500),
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

function buildHandoff(projectName: string): {
  instructions: string;
  prompt: string;
  markdown: string;
} {
  const projectId = projectName.replace(/[^\w\-]+/g, '') || 'UiPathProject';
  const instructions = [
    '1. Export or open the Studio handoff bundle for this project.',
    '2. Keep ADD.docx, ASDD.docx, TestCases.xlsx, briefing.md, and project.json together in the same project folder.',
    '3. Open UiPath Studio and create a Blank Process or open the generated project folder.',
    '4. Open Autopilot in Studio and paste only the prompt below.',
    '5. After Autopilot scaffolds the project, compare the generated workflows, assets, queues, and config against ASDD.docx before running.',
  ].join('\n');
  const prompt = [
    `You are UiPath Studio Autopilot. Build the automation project for "${projectName}".`,
    '',
    'Use the attached/project-folder documents as the source of truth:',
    '- ADD.docx: business process, scope, requirements, applications, exceptions, and test context.',
    '- ASDD.docx: technical solution design, workflow specifications, UiPath skills, integrations, schemas, deployment, and exception handling.',
    '- TestCases.xlsx: validation scenarios and UAT expectations.',
    '',
    'Implementation requirements:',
    `- Create or update the UiPath project named "${projectId}".`,
    '- Follow ASDD.docx for the target architecture. If the ASDD specifies deterministic RPA, scaffold an REFramework-style process with Main.xaml, Init, Get Transaction Data, Process Transaction, End Process, Config, queues/assets, retry, logging, and exception handling.',
    '- If ASDD.docx explicitly specifies an agentic/Maestro design, scaffold the agent, tools/workflows, Maestro flow, human-in-the-loop tasks, and Orchestrator assets described there.',
    '- Use ADD.docx only to validate business rules and process behavior. Do not invent applications, credentials, queues, schemas, or human steps that are not in ADD.docx or ASDD.docx.',
    '- Add clear TODO comments only where the documents identify a gap or SME confirmation item.',
    '- Keep generated names stable and readable: workflow names, argument names, asset names, queue names, and config keys should match the ASDD terminology.',
    '',
    'Return a concise implementation summary listing created/updated files, open gaps, and the first debug run steps.',
  ].join('\n');
  const markdown = [
    `# Studio Handoff — ${projectName}`,
    '',
    '## Instructions',
    '',
    instructions,
    '',
    '## Prompt',
    '',
    '```text',
    prompt,
    '```',
    '',
  ].join('\n');

  return { instructions, prompt, markdown };
}
