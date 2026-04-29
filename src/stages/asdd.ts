import {
  buildSystemPromptFromDefinition,
  enumerateDynamicBlocks,
  type DynamicBlockHandle,
} from '../prompts/builder';
import {
  buildUiPathSkillCatalogPrompt,
  loadUiPathSkillCatalog,
} from '../prompts/uipathSkillCatalog';
import { chatComplete } from '../uipath/llmGateway';
import type { LlmCompletionResult } from '../uipath/llmGateway';
import { stageContentJsonPath, stageContentMdPath, uploadText } from '../uipath/buckets';
import { getEntityRepo } from '../uipath/entities';
import { loadActiveTemplate } from '../uipath/dataAdapter';
import { safeParseJson } from '../uipath/jsonParsing';
import { isDeletedSectionValue } from '../shared/sectionDeletion';
import { sanitizeMermaidMarkdown } from '../shared/mermaid';
import { guardDynamicTableMarkdown } from '../templates/dynamicTableGuard';
import type { TemplateDefinition } from '../templates/types';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

const MAX_ADD_CONTEXT_CHARS = 60_000;

const ASDD_TECHNICAL_RULES = `
ASDD TECHNICAL DESIGN RULES:

- Treat the approved ADD content as the source of truth. Do not contradict it.
- The downstream code-generation handoff reads the ASDD, so preserve design-critical details from the ADD.
- Map ADD keystrokes / UI steps into technical tools, workflows, or integration rows where the ASDD template asks for them.
- Map ADD applications into tool/integration design. Every named application should appear in the technical design unless it is explicitly out of scope.
- Map ADD business exceptions into HITL, escalation, or exception-handling design where the ASDD template asks for those topics.
- Map ADD technical exceptions into retry, self-healing, monitoring, or operations design where applicable.
- Map ADD functional and non-functional requirements into implementation, architecture, evaluation, deployment, or NFR sections.
- If a design detail is not present in the ADD, make a reasonable solution-architect assumption only when needed and mark it as "Assumption:" or "Gap:".

Solution pattern selection:

- Default to a deterministic core RPA design unless the approved ADD explicitly requires agent reasoning, dynamic tool selection, conversational interaction, multi-agent orchestration, or human decision tasks.
- If the ADD describes a deterministic/core RPA automation, design the technical solution as a UiPath REFramework project using \`uipath-rpa\`. Include Main.xaml, Init, Get Transaction Data, Process Transaction, End Process, queues/assets/config, exception handling, retry, logging, and deployment via \`uipath-platform\`.
- For simple deterministic RPA, use only \`uipath-rpa\` + \`uipath-platform\` unless the ADD gives specific evidence for another skill.
- If the ADD explicitly describes an agentic solution with reasoning, tool selection, conversational interaction, or multi-step orchestration, design the solution using \`uipath-agents\` for the agent layer and \`uipath-maestro-flow\` for orchestration. Use \`uipath-platform\` for deployment/Orchestrator assets and add \`uipath-rpa\` only for deterministic workflow tools invoked by the agent.
- If the process needs screen interaction, add \`uipath-interact\` for desktop/browser UI operations.
- Add \`uipath-human-in-the-loop\`, \`uipath-tasks\`, or \`uipath-coded-apps\` only when the ADD explicitly requires runtime human decisions, Action Center tasks, approval queues, data enrichment tasks, or a reviewer/admin/action app.
- Do NOT add \`uipath-agents\`, \`uipath-maestro-flow\`, \`uipath-human-in-the-loop\`, \`uipath-tasks\`, or \`uipath-coded-apps\` just because the document mentions SME review, document sign-off, exception logging, manual fallback, or approvals of the design document.
- When evidence is ambiguous, choose the simpler REFramework RPA design and mark the advanced skill as a "Gap: confirm with SME" rather than including it in the target design.

ASDD writing rules:

- Use explicit UiPath platform terminology where relevant: UiPath Agents, Studio Web, Orchestrator, Maestro, Coded Apps, Document Understanding, Action Center, Integration Service, Queues, Assets, Storage Buckets, Robots, Packages, Evaluation Sets, Monitoring, and Governance.
- For tool/workflow sections, prefer concrete names, invocation purpose, input arguments, output arguments, and selected UiPath skill IDs.
- For workflow sections, mention REFramework modules where applicable: Main.xaml, Init, Get Transaction Data, Process Transaction, End Process, and process-specific workflows.
- For schema sections, use concrete field names. Avoid placeholders unless the ADD itself is incomplete.
- For model sections, use exact model/provider wording only when the ADD or project context provides it; otherwise mark as a gap for SME/architect confirmation.
- For diagram sections, return a single fenced mermaid flowchart and keep labels short, clean, and URL-free.
`.trim();

export const asddStageDefinition: StageDefinition = {
  kind: 'asdd',
  label: 'ASDD',
  requiresApproval: true,
  outputFormat: 'docx',
  promptRef: { module: 'asdd', version: 'template-driven' },
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();

    const addOutput = input.previousOutputs.add ?? input.previousOutputs.pdd;
    if (!addOutput?.contentJson) {
      throw new Error('ASDD stage requires an approved ADD on the same project.');
    }

    yield { type: 'section_started', name: 'template', index: 0, total: 2 };

    const active = await loadActiveTemplate('asdd');
    if (!active) {
      throw new Error(
        'No active ASDD template configured. Ask an admin to upload + activate one in Templates.',
      );
    }

    const skillCatalog = await loadUiPathSkillCatalog();
    console.log(
      `[asdd] skills catalog: source=${skillCatalog.source} count=${skillCatalog.entries.length} fetchedAt=${skillCatalog.fetchedAt}`,
    );
    const definition = withAsddTechnicalRules(
      active.definition,
      buildUiPathSkillCatalogPrompt(skillCatalog),
    );
    const promptVersion = definition.promptVersion;
    const dynamicBlocks = enumerateDynamicBlocks(definition);
    const allKeys = dynamicBlocks.map((h) => h.block.outputKey);
    if (allKeys.length === 0) {
      throw new Error(
        `Active ASDD template "${definition.name}" has no dynamic blocks. ` +
          'Mark at least one block as Dynamic before activating it.',
      );
    }

    yield { type: 'section_completed', name: 'template', index: 0, total: 2 };
    yield { type: 'section_started', name: 'llm', index: 1, total: 2 };

    const project = await repo.projects.byId(input.projectId);
    const addLabelByKey = await loadAddLabels();
    const userPrompt = buildApprovedAddUserPrompt(addOutput.contentJson, addLabelByKey);
    const chunks = chunkOutputKeys(allKeys);

    const completions: LlmCompletionResult[] = await Promise.all(
      chunks.map(async (chunk, i) => {
        const systemPrompt = buildSystemPromptFromDefinition(definition, {
          ...(project?.name ? { projectName: project.name } : {}),
          blockSubset: { outputKeys: chunk.outputKeys },
          chunkLabel: chunk.label,
        });
        console.log(
          `[asdd] chunk ${i + 1}/${chunks.length} (${chunk.label}): systemLen=${systemPrompt.length}  userLen=${userPrompt.length}`,
        );

        const completion = await chatComplete(
          {
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: 0.3,
            folderId: ctx.folderId,
            ...(ctx.model ? { model: ctx.model } : {}),
          },
          {
            attempts: 3,
            baseBackoffMs: 2_000,
            onRetry: ({ attempt, total, reason }) =>
              console.warn(`[asdd] chunk ${i + 1} retry ${attempt}/${total}: ${reason}`),
          },
        );

        await repo.llmRuns.insert({
          stageId: input.stageId,
          model: completion.model,
          promptVersion: `${promptVersion}-chunk${i + 1}`,
          inputTokens: completion.usage.inputTokens,
          outputTokens: completion.usage.outputTokens,
          latencyMs: completion.latencyMs,
          status: 'success',
        });

        return completion;
      }),
    );

    const merged: Record<string, string> = {};
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const completion = completions[i]!;
      const chunkKeys = chunk.outputKeys;
      const chunkJson = safeParseJson(completion.text, {
        keys: chunkKeys,
        fallbackFirstKey: chunkKeys[0] ?? 'unknown',
      });
      for (const [k, v] of Object.entries(chunkJson)) {
        const trimmed = (v ?? '').trim();
        if (!trimmed || trimmed === 'To be completed by SME.') {
          if (!(k in merged)) merged[k] = v ?? '';
          continue;
        }
        merged[k] = v;
      }
    }

    const sections: Record<string, string> = {};
    for (const key of allKeys) {
      sections[key] = merged[key] ?? '';
    }
    sanitizeGeneratedDiagramBlocks(sections, dynamicBlocks);
    const guardedTables = guardGeneratedDynamicTables(sections, dynamicBlocks);
    if (guardedTables > 0) {
      console.log(`[asdd] table guard normalized ${guardedTables} dynamic table(s)`);
    }

    const filledKeys = Object.values(sections).filter((v) => v.trim().length > 0).length;
    const contentMd = stitchSectionsMarkdownDynamic(sections, definition);
    const contentJsonStr = JSON.stringify(sections);
    const totalIn = completions.reduce((n, c) => n + c.usage.inputTokens, 0);
    const totalOut = completions.reduce((n, c) => n + c.usage.outputTokens, 0);
    const totalMs = completions.reduce((n, c) => n + c.latencyMs, 0);
    console.log(
      `[asdd] merged: filledKeys=${filledKeys}/${allKeys.length}  mdLen=${contentMd.length}  jsonLen=${contentJsonStr.length}  chunks=${completions.length}  tokens=in${totalIn}/out${totalOut}  ${totalMs}ms`,
    );

    const mdPath = stageContentMdPath(input.projectId, 'asdd');
    const jsonPath = stageContentJsonPath(input.projectId, 'asdd');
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
      ...({ contentMd: contentMd.slice(0, 9_500) } as Partial<Record<string, unknown>>),
    } as { Id: string });
    console.log(`[asdd] stage update persisted; json=${jsonPath} md=${mdPath}`);

    yield { type: 'section_completed', name: 'llm', index: 1, total: 2 };
    yield {
      type: 'done',
      output: {
        artifact: {
          id: input.stageId,
          kind: 'asdd_docx',
          bucketPath: jsonPath,
          mimeType: 'application/json',
        },
        summary: `Generated ${filledKeys}/${allKeys.length} ASDD sections.`,
      },
    };
  },
};

function withAsddTechnicalRules(
  definition: TemplateDefinition,
  skillCatalogPrompt: string,
): TemplateDefinition {
  const globalRules = [
    definition.globalRules?.trim(),
    ASDD_TECHNICAL_RULES,
    skillCatalogPrompt,
  ]
    .filter((value): value is string => Boolean(value && value.trim().length > 0))
    .join('\n\n');
  return {
    ...definition,
    globalRules,
  };
}

function chunkOutputKeys(allKeys: string[]): { outputKeys: string[]; label: string }[] {
  if (allKeys.length === 1) return [{ outputKeys: allKeys, label: 'all blocks (1 block)' }];
  const splitAt = Math.ceil(allKeys.length / 2);
  return [
    {
      outputKeys: allKeys.slice(0, splitAt),
      label: `first half (blocks 1-${splitAt})`,
    },
    {
      outputKeys: allKeys.slice(splitAt),
      label: `second half (blocks ${splitAt + 1}-${allKeys.length})`,
    },
  ];
}

async function loadAddLabels(): Promise<Map<string, string>> {
  try {
    const activeAdd = await loadActiveTemplate('add');
    return activeAdd ? labelsByOutputKey(activeAdd.definition) : new Map();
  } catch (err) {
    console.warn('[asdd] failed to load active ADD labels; using output keys', err);
    return new Map();
  }
}

function labelsByOutputKey(definition: TemplateDefinition): Map<string, string> {
  const labels = new Map<string, string>();
  for (const section of definition.sections) {
    if (section.removed) continue;
    for (const block of section.blocks) {
      if (block.kind === 'static' || block.removed) continue;
      labels.set(block.outputKey, section.heading.text);
    }
  }
  return labels;
}

function buildApprovedAddUserPrompt(
  addSections: Record<string, string>,
  labelByKey: Map<string, string>,
  maxChars = MAX_ADD_CONTEXT_CHARS,
): string {
  const lines: string[] = ['Approved ADD content (your source of truth):', ''];
  for (const [key, rawBody] of Object.entries(addSections)) {
    if (typeof rawBody !== 'string') continue;
    if (isDeletedSectionValue(rawBody)) continue;
    const body = stripImageReferences(rawBody).trim();
    if (!body) continue;
    lines.push(`## ${labelByKey.get(key) ?? humanizeKey(key)}`);
    lines.push(`Source key: ${key}`);
    lines.push(body);
    lines.push('');
  }

  let joined = lines.join('\n');
  if (joined.length > maxChars) {
    joined = joined.slice(0, maxChars) + '\n\n[...approved ADD truncated for length...]';
  }
  return (
    joined +
    '\n\nGenerate the ASDD JSON now. Respond with one JSON object keyed only by the block keys listed in the system prompt.'
  );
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

function sanitizeGeneratedDiagramBlocks(
  content: Record<string, string>,
  blocks: DynamicBlockHandle[],
): void {
  for (const { block } of blocks) {
    if (block.kind !== 'dynamic_diagram') continue;
    const body = content[block.outputKey];
    if (!body) continue;
    content[block.outputKey] = sanitizeMermaidMarkdown(body);
  }
}

function guardGeneratedDynamicTables(
  content: Record<string, string>,
  blocks: DynamicBlockHandle[],
): number {
  let changed = 0;
  for (const { block } of blocks) {
    if (block.kind !== 'dynamic_table') continue;
    const current = content[block.outputKey];
    if (current === undefined) continue;
    const guarded = guardDynamicTableMarkdown(current, block);
    if (guarded.reason && !guarded.changed) {
      console.warn(`[asdd] table guard skipped ${block.outputKey}: ${guarded.reason}`);
    }
    if (!guarded.changed) continue;
    content[block.outputKey] = guarded.markdown;
    changed++;
  }
  return changed;
}

function stitchSectionsMarkdownDynamic(
  sections: Record<string, string>,
  definition: TemplateDefinition,
): string {
  const parts: string[] = [];
  for (const section of definition.sections) {
    if (section.removed) continue;
    for (const block of section.blocks) {
      if (block.kind === 'static') continue;
      if (block.removed) continue;
      const key = block.outputKey;
      const body = (sections[key] ?? '').trim();
      parts.push(`<!-- section:${key} -->`);
      parts.push(`# ${section.heading.text}`);
      parts.push('');
      parts.push(body.length > 0 ? body : '_Not yet drafted._');
      parts.push('');
    }
  }
  return parts.join('\n').trimEnd() + '\n';
}
