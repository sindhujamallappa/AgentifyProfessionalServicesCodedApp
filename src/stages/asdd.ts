import {
  ASDD_PROMPT_VERSION,
  ASDD_SECTION_KEYS,
  ASDD_SECTIONS,
  buildAsddSystemPrompt,
  buildAsddUserPrompt,
} from '../prompts/asdd';
import { ADD_SECTIONS } from '../prompts/add';
import { chatComplete } from '../uipath/llmGateway';
import type { LlmCompletionResult } from '../uipath/llmGateway';
import { stageContentJsonPath, stageContentMdPath, uploadText } from '../uipath/buckets';
import { getEntityRepo } from '../uipath/entities';
import { safeParseJson } from '../uipath/jsonParsing';
import { sanitizeMermaidMarkdown } from '../shared/mermaid';
import type { StageDefinition, StageInput, StageContext, StageProgressEvent } from './types';

export const asddStageDefinition: StageDefinition = {
  kind: 'asdd',
  label: 'ASDD',
  requiresApproval: true,
  outputFormat: 'docx',
  promptRef: { module: 'asdd', version: ASDD_PROMPT_VERSION },
  async *run(input: StageInput, ctx: StageContext): AsyncIterable<StageProgressEvent> {
    const repo = getEntityRepo();

    const addOutput = input.previousOutputs.add ?? input.previousOutputs.pdd;
    if (!addOutput?.contentJson) {
      throw new Error('ASDD stage requires an approved ADD on the same project.');
    }

    yield { type: 'section_started', name: 'llm', index: 0, total: 1 };

    const project = await repo.projects.byId(input.projectId);
    const userPrompt = buildAsddUserPrompt(addOutput.contentJson, [...ADD_SECTIONS]);

    // ── Chunked generation ─────────────────────────────────────────────
    // ASDD has 39 sections — a single call blows past the UiPath Gateway's
    // ~290s read timeout and truncates the JSON. Split in half and merge,
    // mirroring the reference backend's stages/asdd.py chunking.
    const splitAt = Math.floor(ASDD_SECTIONS.length / 2);
    const chunks = [
      {
        sections: ASDD_SECTIONS.slice(0, splitAt),
        label: `first half (sections 1-${splitAt})`,
      },
      {
        sections: ASDD_SECTIONS.slice(splitAt),
        label: `second half (sections ${splitAt + 1}-${ASDD_SECTIONS.length})`,
      },
    ];

    // Fire both chunk LLM calls in parallel — wall-clock cost becomes
    // max(latencies) instead of sum. Each chunk's llmRuns row is inserted
    // inline as soon as that chunk's completion resolves.
    const completions: LlmCompletionResult[] = await Promise.all(
      chunks.map(async (chunk, i) => {
        const systemPrompt = buildAsddSystemPrompt({
          ...(project?.name ? { projectName: project.name } : {}),
          sectionSubset: chunk.sections,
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
          { attempts: 3, baseBackoffMs: 2_000 },
        );

        await repo.llmRuns.insert({
          stageId: input.stageId,
          model: completion.model,
          promptVersion: `${ASDD_PROMPT_VERSION}-chunk${i + 1}`,
          inputTokens: completion.usage.inputTokens,
          outputTokens: completion.usage.outputTokens,
          latencyMs: completion.latencyMs,
          status: 'success',
        });

        return completion;
      }),
    );

    // Merge in deterministic chunk order — Promise.all preserves array
    // order, so completions[i] always pairs with chunks[i] regardless of
    // which network call resolved first. Earlier chunk's real value beats
    // later chunk's empty placeholder.
    const merged: Record<string, string> = {};
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const completion = completions[i]!;
      const chunkKeys = chunk.sections.map((s) => s.key);
      const chunkJson = safeParseJson(completion.text, {
        keys: chunkKeys,
        fallbackFirstKey: chunkKeys[0] ?? 'purpose_scope',
      });
      for (const [k, v] of Object.entries(chunkJson)) {
        const trimmed = (v ?? '').trim();
        if (!trimmed) {
          if (!(k in merged)) merged[k] = v ?? '';
          continue;
        }
        merged[k] = v;
      }
    }

    const sections: Record<string, string> = {};
    for (const key of ASDD_SECTION_KEYS) {
      sections[key] = merged[key] ?? '';
    }
    if (sections.high_level_flow_diagram) {
      sections.high_level_flow_diagram = sanitizeMermaidMarkdown(
        sections.high_level_flow_diagram,
      );
    }

    const filledKeys = Object.values(sections).filter((v) => v.trim().length > 0).length;
    const contentMd = stitchSectionsMarkdown(sections);
    const contentJsonStr = JSON.stringify(sections);
    const totalIn = completions.reduce((n, c) => n + c.usage.inputTokens, 0);
    const totalOut = completions.reduce((n, c) => n + c.usage.outputTokens, 0);
    const totalMs = completions.reduce((n, c) => n + c.latencyMs, 0);
    console.log(
      `[asdd] merged: filledKeys=${filledKeys}/${ASDD_SECTION_KEYS.length}  mdLen=${contentMd.length}  jsonLen=${contentJsonStr.length}  chunks=${completions.length}  tokens=in${totalIn}/out${totalOut}  ${totalMs}ms`,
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

    yield { type: 'section_completed', name: 'llm', index: 0, total: 1 };
    yield {
      type: 'done',
      output: {
        artifact: {
          id: input.stageId,
          kind: 'asdd_docx',
          bucketPath: jsonPath,
          mimeType: 'application/json',
        },
        summary: `Generated ${filledKeys}/${ASDD_SECTION_KEYS.length} ASDD sections.`,
      },
    };
  },
};

function stitchSectionsMarkdown(sections: Record<string, string>): string {
  const parts: string[] = [];
  for (const { key, label } of ASDD_SECTIONS) {
    const body = (sections[key] ?? '').trim();
    parts.push(`<!-- section:${key} -->`);
    parts.push(`# ${label}`);
    parts.push('');
    parts.push(body.length > 0 ? body : '_Not yet drafted._');
    parts.push('');
  }
  return parts.join('\n').trimEnd() + '\n';
}
