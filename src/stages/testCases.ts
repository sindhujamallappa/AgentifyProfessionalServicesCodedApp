import {
  TEST_CASES_PROMPT_VERSION,
  buildTestCasesSystemPrompt,
  buildTestCasesUserPrompt,
  type TestCasesOutput,
} from '../prompts/testCases';
import { ADD_SECTIONS } from '../prompts/add';
import { ASDD_SECTIONS } from '../prompts/asdd';
import { chatComplete } from '../uipath/llmGateway';
import { MAX_PER_CALL_OUTPUT_TOKENS } from '../uipath/tokenBudget';
import { stageContentJsonPath, stageContentMdPath, uploadText } from '../uipath/buckets';
import { loadActiveTemplate } from '../uipath/dataAdapter';
import { getEntityRepo } from '../uipath/entities';
import { sanitizeMarkdownTableStructure } from '../templates/dynamicTableGuard';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

export const testCasesStageDefinition: StageDefinition = {
  kind: 'test_cases',
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();

    const addOutput = input.previousOutputs.add;
    const asddOutput = input.previousOutputs.asdd;
    if (!addOutput?.contentJson || !asddOutput?.contentJson) {
      throw new Error(
        'Test Cases stage requires approved ADD and ASDD on the same project.',
      );
    }

    yield { type: 'section_started', name: 'template', index: 0, total: 2 };

    const active = await loadActiveTemplate('test_cases');
    if (!active) {
      throw new Error(
        'No active Test Cases template configured. Ask an admin to upload + activate one in Templates.',
      );
    }
    const promptVersion = `${TEST_CASES_PROMPT_VERSION}+${active.definition.promptVersion}`;

    yield { type: 'section_completed', name: 'template', index: 0, total: 2 };
    yield { type: 'section_started', name: 'llm', index: 1, total: 2 };

    const project = await repo.projects.byId(input.projectId);
    const systemPrompt = buildTestCasesSystemPrompt(project?.name);
    const userPrompt = buildTestCasesUserPrompt(
      addOutput.contentJson,
      asddOutput.contentJson,
      [...ADD_SECTIONS],
      [...ASDD_SECTIONS],
    );

    console.log(
      `[testCases] prompting LLM: systemLen=${systemPrompt.length} userLen=${userPrompt.length}`,
    );

    const completion = await chatComplete(
      {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
        // Cap the model's generation budget so a runaway TC dump can't
        // exceed the gateway's 300s window. Same constant as ADD/ASDD.
        maxTokens: MAX_PER_CALL_OUTPUT_TOKENS,
        folderId: ctx.folderId,
        ...(ctx.model ? { model: ctx.model } : {}),
      },
      { attempts: 3, baseBackoffMs: 2_000 },
    );

    await repo.llmRuns.insert({
      stageId: input.stageId,
      model: completion.model,
      promptVersion,
      inputTokens: completion.usage.inputTokens,
      outputTokens: completion.usage.outputTokens,
      latencyMs: completion.latencyMs,
      status: 'success',
    });

    const parsed = safeParseTestCasesJson(completion.text);
    const contentJsonStr = JSON.stringify(parsed);
    // Run the structural sanitizer over the assembled markdown so any
    // malformed tables (LLM-emitted `additional_details` / `expected_result`
    // values that smuggled in busted tables, plus the header tables we
    // build by hand) end up valid GFM before reaching the editor.
    const contentMd = sanitizeMarkdownTableStructure(renderTestCasesMarkdown(parsed));

    const mdPath = stageContentMdPath(input.projectId, 'test_cases');
    const jsonPath = stageContentJsonPath(input.projectId, 'test_cases');
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      mdPath,
      contentMd,
      'text/markdown',
    );
    await uploadText(
      { bucketId: ctx.bucketId, folderId: ctx.folderId },
      jsonPath,
      contentJsonStr,
      'application/json',
    );

    await repo.stages.update({
      Id: input.stageId,
      status: 'awaiting_approval',
      outputBucketPath: jsonPath,
      contentMd: contentMd.slice(0, 9_500),
    });

    yield { type: 'section_completed', name: 'llm', index: 1, total: 2 };
    yield {
      type: 'done',
      output: {
        artifact: {
          id: input.stageId,
          kind: 'test_xlsx',
          bucketPath: jsonPath,
          mimeType: 'application/json',
        },
        summary: `Generated ${parsed.test_cases.length} test cases + UAT plan.`,
      },
    };
  },
};

function safeParseTestCasesJson(raw: string): TestCasesOutput {
  let s = (raw ?? '').trim();
  if (s.startsWith('```')) {
    const nl = s.indexOf('\n');
    if (nl !== -1) s = s.slice(nl + 1);
    if (s.trimEnd().endsWith('```')) s = s.trimEnd().slice(0, -3);
    s = s.trim();
  }
  try {
    const parsed = JSON.parse(s);
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { test_cases?: unknown }).test_cases)
    ) {
      return parsed as TestCasesOutput;
    }
  } catch {
    /* fall through */
  }
  return { test_cases: [], uat_plan: emptyUatPlan() };
}

function emptyUatPlan(): TestCasesOutput['uat_plan'] {
  return {
    purpose: '',
    in_scope: '',
    out_of_scope: '',
    entry_criteria: '',
    exit_criteria: '',
    test_environment: '',
    schedule: '',
    risks_mitigations: '',
    execution_team: [],
    support_team: [],
  };
}

function renderTestCasesMarkdown(output: TestCasesOutput): string {
  const lines: string[] = [];
  lines.push('<!-- section:test_cases -->');
  lines.push('# Test Cases');
  lines.push('');
  lines.push('| Case ID | Category | Source Section | Requirement | Type | Expected Result |');
  lines.push('|---------|----------|----------------|-------------|------|-----------------|');
  for (const c of output.test_cases) {
    lines.push(
      `| ${c.case_id} | ${c.category} | ${c.source_section} | ${escapeCell(c.requirement)} | ${c.type} | ${escapeCell(c.expected_result)} |`,
    );
  }
  lines.push('');
  lines.push('<!-- section:uat_plan -->');
  lines.push('# UAT Plan');
  lines.push('');
  const p = output.uat_plan;
  const facts: [string, string][] = [
    ['Purpose', p.purpose],
    ['In scope', p.in_scope],
    ['Out of scope', p.out_of_scope],
    ['Entry criteria', p.entry_criteria],
    ['Exit criteria', p.exit_criteria],
    ['Test environment', p.test_environment],
    ['Schedule', p.schedule],
    ['Risks & mitigations', p.risks_mitigations],
  ];
  for (const [k, v] of facts) {
    if (!v) continue;
    lines.push(`**${k}:** ${v}`);
    lines.push('');
  }
  lines.push('## Execution team');
  lines.push('');
  lines.push('| Role | Responsibilities | Name | Contact |');
  lines.push('|------|------------------|------|---------|');
  for (const m of p.execution_team) {
    lines.push(
      `| ${m.role} | ${escapeCell(m.responsibilities)} | ${m.name} | ${m.contact} |`,
    );
  }
  lines.push('');
  lines.push('## Support team');
  lines.push('');
  lines.push('| Role | Responsibilities | Name | Contact |');
  lines.push('|------|------------------|------|---------|');
  for (const m of p.support_team) {
    lines.push(
      `| ${m.role} | ${escapeCell(m.responsibilities)} | ${m.name} | ${m.contact} |`,
    );
  }
  return lines.join('\n') + '\n';
}

function escapeCell(s: string): string {
  return (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
