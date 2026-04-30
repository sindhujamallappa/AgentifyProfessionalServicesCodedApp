/**
 * Token-budget utilities for the ADD stage. Drives the runtime decision
 * between a single-call generation (small BRDs) and a multi-chunk
 * generation (large BRDs), without baking in any fixed character cap.
 *
 * Heuristic: chars / 4 ≈ tokens (Anthropic's documented rule of thumb).
 * Cheap, no tokenizer dep, deliberately conservative — overestimates
 * with English prose, which is fine because we want to stay under the
 * model's hard ceiling.
 */
import type {
  BlockSpec,
  DynamicDiagramBlockSpec,
  DynamicProseBlockSpec,
  DynamicTableBlockSpec,
} from '../templates/types';

/** Opus 4.7 working ceiling per call. Mirrors src/config.ts maxOutputTokens default. */
export const MODEL_CONTEXT_TOKENS = 128_000;
/** Headroom for tokenizer over-estimate, gateway overhead, and JSON noise. */
export const SAFETY_BUFFER_TOKENS = 4_000;
/** Practical budget for any single chatComplete call (input + output). */
export const MAX_PER_CALL_TOKENS = MODEL_CONTEXT_TOKENS - SAFETY_BUFFER_TOKENS;

/**
 * Per-call OUTPUT cap. With the X-UIPATH-LLMGateway-TimeoutSeconds: 300
 * header sent by `llmGateway.ts`, the gateway gives us up to 300s of
 * generation time. At Opus 4.7's observed ~100 tok/sec, 24,000 tokens
 * worst-case ≈ 240s — leaves ~60s of margin under the 300s ceiling.
 *
 * Tuning knob — push toward 27_000 for fewer chunks once the 300s
 * ceiling is confirmed reliable in production; drop back if any chunk's
 * actual wall clock starts approaching the timeout.
 */
export const MAX_PER_CALL_OUTPUT_TOKENS = 24_000;

/** Per-block schema/rules overhead the system prompt carries. */
const PER_BLOCK_OVERHEAD_TOKENS = 150;

/** Floor for empty source: the system prompt itself is non-trivial. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

type DynamicBlock =
  | DynamicProseBlockSpec
  | DynamicTableBlockSpec
  | DynamicDiagramBlockSpec;

/**
 * Estimate output tokens a single dynamic block will consume. Conservative
 * — the planner uses this to decide when to split, so over-counting just
 * means we chunk slightly earlier than strictly necessary.
 */
export function estimateBlockOutputTokens(block: BlockSpec): number {
  if (block.kind === 'static') return 0;
  if (block.kind === 'dynamic_prose') return proseTokens(block);
  if (block.kind === 'dynamic_table') return tableTokens(block);
  return diagramTokens(block);
}

function proseTokens(block: DynamicProseBlockSpec): number {
  const chars = block.maxChars ?? 1_500;
  return Math.ceil(chars / 4) + PER_BLOCK_OVERHEAD_TOKENS;
}

function tableTokens(block: DynamicTableBlockSpec): number {
  const cols = Math.max(block.columns.length, 1);
  const fixedRows = block.fixedFirstColumn?.length ?? 0;
  const refRows =
    block.referenceContent?.kind === 'table' ? block.referenceContent.rows.length : 0;
  // Default 10 rows when no reference exists. Cap at a sane upper bound to
  // avoid pathological estimates from huge reference tables.
  const rows = Math.min(Math.max(fixedRows, refRows, 10), 60);
  return rows * cols * 30 + PER_BLOCK_OVERHEAD_TOKENS;
}

function diagramTokens(_block: DynamicDiagramBlockSpec): number {
  return 500 + PER_BLOCK_OVERHEAD_TOKENS;
}

export interface PlannerBlockHandle {
  outputKey: string;
  estOutputTokens: number;
  /** True for the keystroke block — it can never be split across chunks
   *  because it's the only block allowed to receive screenshot markdown. */
  isKeystroke: boolean;
}

export interface AddCallChunk {
  outputKeys: string[];
  label: string;
  /** Estimated total tokens for this call (source + overhead + output). */
  estTokens: number;
  /** Estimated OUTPUT tokens only — used to size max_tokens at request time. */
  estOutputTokens: number;
}

export type AddCallPlan =
  | { kind: 'single'; chunk: AddCallChunk }
  | { kind: 'multi'; chunks: AddCallChunk[] };

export interface PlanAddCallsArgs {
  sourceTokens: number;
  systemOverheadTokens: number;
  blocks: PlannerBlockHandle[];
  /** Per-call ceiling. Production callers should pass MAX_PER_CALL_TOKENS;
   *  tests can lower it to force the multi-chunk branch. */
  perCallBudget?: number;
}

/**
 * Decide between a single-call and a multi-chunk generation, and when
 * multi-chunk distribute blocks across the minimum number of chunks
 * needed using BALANCED packing — each chunk lands at roughly the same
 * size so wall-clock latency (max chunk time, since chunks run in
 * Promise.all) is minimized for the same number of LLM calls.
 *
 * Each chunk must fit both ceilings:
 *   1. Output ≤ MAX_PER_CALL_OUTPUT_TOKENS (Cloudflare timeout window).
 *   2. Total tokens ≤ MAX_PER_CALL_TOKENS (model context window).
 *
 * Algorithm: compute the minimum chunk count `N = ceil(totalOutput / cap)`,
 * sort blocks descending by output estimate, and use greedy
 * "least-loaded-bin-first" — each block goes to the bin with the lowest
 * current load. This yields balanced sizes (the "longest processing
 * time first" heuristic — within a constant factor of optimal makespan).
 */
export function planAddCalls(args: PlanAddCallsArgs): AddCallPlan {
  const { sourceTokens, systemOverheadTokens, blocks } = args;
  const totalBudget = args.perCallBudget ?? MAX_PER_CALL_TOKENS;
  const outputBudget = MAX_PER_CALL_OUTPUT_TOKENS;

  const totalOutput = blocks.reduce((sum, b) => sum + b.estOutputTokens, 0);
  const singleTotal = sourceTokens + systemOverheadTokens + totalOutput;
  if (totalOutput <= outputBudget && singleTotal <= totalBudget) {
    return {
      kind: 'single',
      chunk: {
        outputKeys: blocks.map((b) => b.outputKey),
        label: 'all blocks',
        estTokens: singleTotal,
        estOutputTokens: totalOutput,
      },
    };
  }

  // Multi-chunk: balanced distribution.
  const perChunkInputCost = sourceTokens + systemOverheadTokens;
  const perChunkOutputBudget = Math.min(
    outputBudget,
    Math.max(0, totalBudget - perChunkInputCost),
  );
  if (perChunkOutputBudget <= 0) {
    // Source alone exceeds total budget; degrade gracefully — return one
    // chunk with all keys and let the caller log a warning.
    return {
      kind: 'multi',
      chunks: [
        {
          outputKeys: blocks.map((b) => b.outputKey),
          label: 'all blocks (source exceeds per-call budget)',
          estTokens: singleTotal,
          estOutputTokens: totalOutput,
        },
      ],
    };
  }

  // Minimum number of chunks needed to fit the output cap.
  let chunkCount = Math.max(1, Math.ceil(totalOutput / perChunkOutputBudget));
  const sorted = [...blocks].sort((a, b) => b.estOutputTokens - a.estOutputTokens);
  let bins = packBalanced(sorted, chunkCount, perChunkOutputBudget);

  // Defensive: if the balanced pack overflows any bin (single block
  // larger than the cap, or pathological distribution), fall back to
  // best-fit which is guaranteed to keep adding chunks until everything
  // fits. Real-world templates almost never trigger this.
  if (bins == null) {
    bins = packBestFit(sorted, perChunkOutputBudget);
    chunkCount = bins.length;
  }

  // Restore document-order keys within each chunk so the merged JSON
  // stitches in a sensible order, then label.
  const docOrder = new Map<string, number>();
  blocks.forEach((b, i) => docOrder.set(b.outputKey, i));
  const total = bins.length;
  const chunks: AddCallChunk[] = bins.map((bin, i) => {
    const ordered = bin.keys.slice().sort(
      (a, b) => (docOrder.get(a) ?? 0) - (docOrder.get(b) ?? 0),
    );
    return {
      outputKeys: ordered,
      label: `chunk ${i + 1}/${total} (${ordered.length} block${ordered.length === 1 ? '' : 's'})`,
      estTokens: sourceTokens + systemOverheadTokens + bin.outTokens,
      estOutputTokens: bin.outTokens,
    };
  });

  return { kind: 'multi', chunks };
}

interface PackBin {
  keys: string[];
  outTokens: number;
  hasKeystroke: boolean;
}

/**
 * Balanced packing — "longest processing time first" heuristic. Opens N
 * empty bins, then for each block (already sorted descending by size)
 * drops it into the LEAST-loaded bin that still has room. Produces
 * roughly equal-weight bins, which minimizes max-chunk wall-clock when
 * chunks run in parallel.
 *
 * Returns null if any block can't fit (caller falls back to best-fit).
 */
function packBalanced(
  sorted: PlannerBlockHandle[],
  binCount: number,
  outputBudget: number,
): PackBin[] | null {
  const bins: PackBin[] = Array.from({ length: binCount }, () => ({
    keys: [],
    outTokens: 0,
    hasKeystroke: false,
  }));
  for (const block of sorted) {
    let target: PackBin | undefined;
    for (const bin of bins) {
      if (bin.outTokens + block.estOutputTokens > outputBudget) continue;
      if (!target || bin.outTokens < target.outTokens) target = bin;
    }
    if (!target) return null;
    target.keys.push(block.outputKey);
    target.outTokens += block.estOutputTokens;
    if (block.isKeystroke) target.hasKeystroke = true;
  }
  return bins;
}

/**
 * Best-fit decreasing — fallback path. Adds new bins as needed; never
 * returns null. Less balanced wall-clock than `packBalanced` but more
 * resilient to pathological inputs.
 */
function packBestFit(
  sorted: PlannerBlockHandle[],
  outputBudget: number,
): PackBin[] {
  const bins: PackBin[] = [];
  for (const block of sorted) {
    let target: PackBin | undefined;
    for (const bin of bins) {
      if (bin.outTokens + block.estOutputTokens > outputBudget) continue;
      if (!target || bin.outTokens > target.outTokens) target = bin;
    }
    if (!target) {
      target = { keys: [], outTokens: 0, hasKeystroke: false };
      bins.push(target);
    }
    target.keys.push(block.outputKey);
    target.outTokens += block.estOutputTokens;
    if (block.isKeystroke) target.hasKeystroke = true;
  }
  return bins;
}
