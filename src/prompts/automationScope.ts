/**
 * Automation archetype detection + per-archetype prompt framing for the
 * ADD stage. Two paths share this module:
 *
 *   - Single-call path (small BRDs): the LLM classifies inline as the
 *     first JSON key (`automation_scope`) and frames its own answers.
 *   - Multi-chunk path (large BRDs): a tiny pre-flight LLM call returns
 *     the archetype, and both chunks share that framing so they can't
 *     disagree.
 *
 * Out-of-scope sections render as exactly:
 *   "Not applicable for {Label} solutions."
 * which is a real, user-facing answer (NOT the "To be completed by SME."
 * placeholder reserved for in-scope sections the source doesn't cover).
 */
import { chatComplete } from '../uipath/llmGateway';
import { safeParseJson } from '../uipath/jsonParsing';

export type AutomationScope =
  | 'core_rpa'
  | 'rpa_plus_agent'
  | 'rpa_plus_ixp'
  | 'rpa_plus_ixp_agentic'
  | 'full_agentic';

const ALL_SCOPES: readonly AutomationScope[] = [
  'core_rpa',
  'rpa_plus_agent',
  'rpa_plus_ixp',
  'rpa_plus_ixp_agentic',
  'full_agentic',
];

export const AUTOMATION_SCOPE_LABELS: Record<AutomationScope, string> = {
  core_rpa: 'Core RPA',
  rpa_plus_agent: 'Core RPA + Agent',
  rpa_plus_ixp: 'Core RPA + IXP',
  rpa_plus_ixp_agentic: 'Core RPA + IXP + Agentic',
  full_agentic: 'Full Agentic',
};

/** Special JSON key used by the inline (single-call) path. Must NOT collide
 *  with any template's outputKey. Validated indirectly: regex in
 *  safeParseJson allows `[a-z_]+` so this key will round-trip cleanly. */
export const AUTOMATION_SCOPE_KEY = 'automation_scope';

export function isAutomationScopeKey(key: string): boolean {
  return key === AUTOMATION_SCOPE_KEY;
}

export function isAutomationScope(value: string): value is AutomationScope {
  return (ALL_SCOPES as readonly string[]).includes(value);
}

/* ─── single-call (inline) prompt block ──────────────────────────────── */

export function buildInlineAutomationScopeBlock(): string {
  return [
    '## Automation Scope (classify and self-frame)',
    'This BRD describes one of five automation archetypes. Identify which, then frame every block according to it.',
    '',
    'The five archetypes:',
    '  - "core_rpa"             — pure deterministic UiPath workflow. No LLM agents. No Document Understanding / IXP.',
    '  - "rpa_plus_agent"       — RPA delegates a decision/extraction step to an LLM agent. No IXP.',
    '  - "rpa_plus_ixp"         — RPA uses Document Understanding / IXP for document extraction. No LLM agents.',
    '  - "rpa_plus_ixp_agentic" — full stack: classical RPA + IXP + LLM agents.',
    '  - "full_agentic"         — primarily LLM agents orchestrating tools. Little or no deterministic RPA.',
    '',
    `You MUST emit "${AUTOMATION_SCOPE_KEY}" as the FIRST key of the output JSON, with one of those five enum values verbatim (no extra prose, no markdown).`,
    '',
    'Universal sections are ALWAYS in scope regardless of archetype — fill them from the source. These include: AS-IS process description, TO-BE process description, AS-IS / TO-BE process maps, application list, requirements (functional + non-functional), environment, exception handling, logging, sign-off, RACI, glossary, assumptions, and any overview / introduction prose. Adapt the framing of these sections to the archetype (deterministic clicks and keystrokes for RPA-flavoured archetypes; agent reasoning, tools, and decisions for Agentic-flavoured archetypes), but NEVER mark a universal section as "Not applicable".',
    '',
    "Use \"Not applicable for {label} solutions.\" ONLY when a block's ENTIRE subject is a capability family that is out of scope for the chosen archetype — e.g., a block titled \"Agent Capabilities\", \"Agent Tools\", or \"Prompt Design\" on a Core RPA BRD; a block titled \"IXP Taxonomy\", \"Document Classifier\", or \"Field Extractor\" on a BRD with no Document Understanding; a block whose entire subject is selector inventories or UI keystrokes on a Full Agentic BRD with no UI automation. Return EXACTLY one of these strings as the value (no markdown, no extra prose):",
    '      "Not applicable for Core RPA solutions."',
    '      "Not applicable for Core RPA + Agent solutions."',
    '      "Not applicable for Core RPA + IXP solutions."',
    '      "Not applicable for Full Agentic solutions."',
    '(For "Core RPA + IXP + Agentic" all blocks are in scope — no "Not applicable" sentences expected.)',
    '',
    'Reserve "To be completed by SME." for in-scope blocks the source genuinely doesn\'t cover. Do not use it for out-of-scope blocks.',
  ].join('\n');
}

/* ─── multi-chunk (explicit) prompt block ────────────────────────────── */

export function buildAutomationScopeBlock(scope: AutomationScope): string {
  const label = AUTOMATION_SCOPE_LABELS[scope];
  const inScope = IN_SCOPE_FAMILIES[scope];
  const outOfScope = OUT_OF_SCOPE_FAMILIES[scope];

  const lines: string[] = [
    '## Automation Scope',
    `This BRD describes a **${label}** solution: ${ARCHETYPE_ONE_LINER[scope]}`,
    '',
    'In-scope capability families for this document:',
    ...inScope.map((s) => `  - ${s}`),
  ];
  if (outOfScope.length === 0) {
    lines.push(
      '',
      '(All capability families above are in scope for this archetype — no "Not applicable" responses are expected.)',
    );
  } else {
    lines.push(
      '',
      'Out-of-scope capability families (do NOT fabricate content for these):',
      ...outOfScope.map((s) => `  - ${s}`),
      '',
      "Universal sections — AS-IS / TO-BE process descriptions and maps, application list, requirements, environment, exception handling, logging, sign-off, RACI, glossary, assumptions, and overview prose — are ALWAYS in scope regardless of archetype. Fill them from the source; never mark a universal section as \"Not applicable\". Adapt the framing of these sections to this archetype.",
      '',
      "Use \"Not applicable for " + label + " solutions.\" ONLY when a block's ENTIRE subject is one of the out-of-scope capability families above (e.g., a block titled \"Agent Capabilities\" on a Core RPA BRD). Return EXACTLY this string as the value (no markdown, no extra prose):",
      `"Not applicable for ${label} solutions."`,
      '',
      'Do NOT use "To be completed by SME." for out-of-scope blocks — that placeholder is reserved for in-scope blocks the source genuinely doesn\'t cover.',
    );
  }
  lines.push(
    '',
    'For in-scope blocks, expand with source-grounded detail. Quote concrete process steps, application names, and SME terminology from the source.',
  );
  return lines.join('\n');
}

const ARCHETYPE_ONE_LINER: Record<AutomationScope, string> = {
  core_rpa:
    'a deterministic UiPath workflow with no LLM agents and no Document Understanding / IXP.',
  rpa_plus_agent:
    'a deterministic UiPath workflow that delegates one or more decision/extraction steps to an LLM agent. No IXP.',
  rpa_plus_ixp:
    'a deterministic UiPath workflow that uses Document Understanding / IXP for document extraction. No LLM agents.',
  rpa_plus_ixp_agentic:
    'the full stack — a deterministic UiPath workflow plus Document Understanding / IXP plus LLM agents.',
  full_agentic:
    'primarily LLM agents orchestrating tools, with little or no deterministic RPA workflow.',
};

const IN_SCOPE_FAMILIES: Record<AutomationScope, string[]> = {
  core_rpa: [
    'Deterministic RPA workflow (selectors, activities, queues, dispatchers, performers)',
    'Application list, keystroke steps, process maps, exception handling',
    'Logging, environment, and infra requirements',
  ],
  rpa_plus_agent: [
    'Deterministic RPA workflow (selectors, activities, queues, dispatchers, performers)',
    'Application list, keystroke steps, process maps, exception handling',
    'LLM agent capabilities, tools, prompts, and guardrails',
    'Logging, environment, and infra requirements',
  ],
  rpa_plus_ixp: [
    'Deterministic RPA workflow (selectors, activities, queues, dispatchers, performers)',
    'Application list, keystroke steps, process maps, exception handling',
    'Document Understanding / IXP taxonomies, classifiers, and extractors',
    'Logging, environment, and infra requirements',
  ],
  rpa_plus_ixp_agentic: [
    'Deterministic RPA workflow (selectors, activities, queues, dispatchers, performers)',
    'Application list, keystroke steps, process maps, exception handling',
    'Document Understanding / IXP taxonomies, classifiers, and extractors',
    'LLM agent capabilities, tools, prompts, and guardrails',
    'Logging, environment, and infra requirements',
  ],
  full_agentic: [
    'LLM agent capabilities, tools, prompts, and guardrails',
    'Agent orchestration, memory, and evaluation strategy',
    'Logging, environment, and infra requirements',
  ],
};

const OUT_OF_SCOPE_FAMILIES: Record<AutomationScope, string[]> = {
  core_rpa: [
    'LLM agents, agent tools, agent guardrails, prompt design',
    'Document Understanding / IXP taxonomies, classifiers, extractors',
  ],
  rpa_plus_agent: [
    'Document Understanding / IXP taxonomies, classifiers, extractors',
  ],
  rpa_plus_ixp: ['LLM agents, agent tools, agent guardrails, prompt design'],
  rpa_plus_ixp_agentic: [],
  full_agentic: [
    'Deterministic UiPath keystroke steps and selector-driven UI automation',
    'Selector inventories and UI element locators',
  ],
};

/* ─── pre-flight classifier (multi-chunk path) ───────────────────────── */

export interface ClassifyAutomationScopeOpts {
  sourceExcerpt: string;
  folderId: number;
  model?: string;
}

export interface ClassifyAutomationScopeResult {
  scope: AutomationScope | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** Populated when scope is null. */
  reason?: string;
}

const CLASSIFIER_SYSTEM_PROMPT = [
  'You classify a UiPath automation BRD into exactly one of five "automation archetypes". Output JSON only.',
  '',
  'The five archetypes:',
  '  1. "core_rpa"             — pure deterministic UiPath workflow. No LLM agents. No Document Understanding / IXP.',
  '  2. "rpa_plus_agent"       — deterministic RPA that delegates a decision/extraction step to an LLM agent. No IXP.',
  '  3. "rpa_plus_ixp"         — deterministic RPA that uses Document Understanding / IXP for document extraction. No LLM agents.',
  '  4. "rpa_plus_ixp_agentic" — full stack: classical RPA workflow PLUS IXP PLUS LLM agents.',
  '  5. "full_agentic"         — primarily LLM agents orchestrating tools. Little or no deterministic RPA workflow.',
  '',
  'Decision signals:',
  '  - "agent", "LLM", "prompt", "tool calling", "reasoning step" → agentic component.',
  '  - "Document Understanding", "IXP", "classifier", "extractor", "taxonomy", "form extraction" → IXP component.',
  '  - "selector", "click", "type into", "queue", "dispatcher", "performer", "keystrokes" → deterministic RPA component.',
  '  - "Full Agentic" is reserved for cases where the deterministic RPA component is absent or trivial.',
  '',
  'Return ONLY a JSON object: {"archetype": "<one of the five enum values>"}',
  'No prose, no code fences, no extra keys.',
].join('\n');

function buildClassifierUserPrompt(sourceExcerpt: string): string {
  return [
    'Classify the following BRD source material.',
    '',
    '---',
    sourceExcerpt,
    '---',
    '',
    'Return the JSON now.',
  ].join('\n');
}

export async function classifyAutomationScope(
  opts: ClassifyAutomationScopeOpts,
): Promise<ClassifyAutomationScopeResult> {
  const completion = await chatComplete({
    messages: [
      { role: 'system', content: CLASSIFIER_SYSTEM_PROMPT },
      { role: 'user', content: buildClassifierUserPrompt(opts.sourceExcerpt) },
    ],
    temperature: 0,
    // Output is a single-key JSON object — cap aggressively so the call
    // returns in seconds, well inside Cloudflare's upstream timeout.
    maxTokens: 200,
    folderId: opts.folderId,
    ...(opts.model ? { model: opts.model } : {}),
  });

  const parsed = safeParseJson(completion.text, {
    keys: ['archetype'],
    fallbackFirstKey: 'archetype',
  });
  const raw = (parsed.archetype ?? '').trim();
  const scope = isAutomationScope(raw) ? raw : null;

  return {
    scope,
    model: completion.model,
    inputTokens: completion.usage.inputTokens,
    outputTokens: completion.usage.outputTokens,
    latencyMs: completion.latencyMs,
    ...(scope ? {} : { reason: `unrecognized archetype: ${JSON.stringify(raw)}` }),
  };
}
