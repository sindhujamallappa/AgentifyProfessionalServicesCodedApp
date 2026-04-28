/**
 * ASDD (Agentic Solution Design Document) prompt. Ported from backend's
 * stages/asdd.py::_build_system_prompt — condensed to the high-value rules
 * (schema + skills contract + carry-forward) since the full 1,000-line
 * original includes deep mappings we can layer on incrementally.
 */
import asddTemplateStandard from './templates/asdd_standard.md?raw';

export const ASDD_PROMPT_VERSION = '2026-04-asdd-v1';

export const ASDD_SECTIONS: readonly { key: string; label: string }[] = [
  { key: 'purpose_scope', label: 'Purpose & Scope' },
  { key: 'objectives', label: 'Objectives' },
  { key: 'constraints_assumptions', label: 'Constraints & Assumptions' },
  { key: 'agentic_ecosystem', label: 'Agentic Ecosystem' },
  { key: 'high_level_flow_diagram', label: 'High-Level Flow Diagram' },
  { key: 'agent_role_goals_capabilities', label: 'Agent Role, Goals & Capabilities' },
  { key: 'io_schema', label: 'Input/Output Schema' },
  { key: 'tools_integrations', label: 'Tools & Integrations' },
  { key: 'workflow_specifications', label: 'Workflow Specifications' },
  { key: 'context_knowledge_sources', label: 'Context & Knowledge Sources' },
  { key: 'hitl_escalations', label: 'Human-in-the-Loop & Escalations' },
  { key: 'llm_or_custom_models', label: 'LLM or Custom Models' },
  { key: 'guardrails_trust_settings', label: 'Guardrails & Trust Settings' },
  { key: 'evaluation_settings', label: 'Evaluation Settings' },
  { key: 'studio_web_overview', label: 'Studio Web / Agent Builder Overview' },
  { key: 'workspace_panels_inspector', label: 'Workspace, Panels & Inspector' },
  { key: 'testing_playground_iterations', label: 'Testing & Playground Iterations' },
  { key: 'evaluation_sets_metrics', label: 'Evaluation Sets & Metrics' },
  { key: 'agent_scoring_optimizer', label: 'Agent Scoring & Optimizer' },
  { key: 'autopilot_suggestions_refinement', label: 'Autopilot Suggestions & Refinement' },
  { key: 'monitoring_tracing', label: 'Monitoring & Tracing' },
  { key: 'environments_orchestrator', label: 'Environments & Orchestrator' },
  { key: 'integration_maestro', label: 'Integration with Maestro' },
  { key: 'security_governance', label: 'Security & Governance' },
  { key: 'monitoring_health', label: 'Monitoring & Health' },
  { key: 'self_healing_maintenance', label: 'Self-healing & Maintenance' },
  { key: 'versioning_updates', label: 'Versioning & Updates' },
  { key: 'data_residency_governance', label: 'Data Residency & Governance' },
  { key: 'trust_layer_policies', label: 'Trust Layer Policies' },
  { key: 'escalation_human_safety_controls', label: 'Escalation and Human Safety Controls' },
  { key: 'nfr_performance', label: 'Performance' },
  { key: 'nfr_scalability', label: 'Scalability' },
  { key: 'nfr_reliability', label: 'Reliability' },
  { key: 'nfr_maintainability', label: 'Maintainability' },
  { key: 'nfr_usability', label: 'Usability' },
  { key: 'references', label: 'References' },
  { key: 'appendix', label: 'Appendix' },
  { key: 'glossary', label: 'Glossary' },
];

export const ASDD_SECTION_KEYS: readonly string[] = ASDD_SECTIONS.map((s) => s.key);

function schemaFor(sections: readonly { key: string; label: string }[]): string {
  return sections.map((s) => `- "${s.key}"  // ${s.label}`).join('\n');
}

export interface BuildAsddPromptOptions {
  projectName?: string;
  templateText?: string;
  /** Restrict the LLM to this subset of sections (for chunked generation). */
  sectionSubset?: readonly { key: string; label: string }[];
  /** Human-facing label for the chunk (e.g. "first half, sections 1-19"). */
  chunkLabel?: string;
}

export function buildAsddSystemPrompt(opts: BuildAsddPromptOptions = {}): string {
  const sectionSet = opts.sectionSubset ?? ASDD_SECTIONS;
  const projectNameBlock = opts.projectName
    ? [
        '',
        '## Project Name',
        `The user has named this project **${opts.projectName}**. Use this`,
        'exact name — verbatim, with the same spelling and casing — whenever',
        'you refer to the project, process, or solution in any section.',
      ].join('\n')
    : '';
  const templateText = (opts.templateText ?? asddTemplateStandard ?? '').slice(0, 6000);
  const templateBlock = templateText
    ? '\n\nUiPath ASDD template (authoritative structure):\n\n' + templateText + '\n'
    : '';

  // Chunked call: narrow the LLM to its key subset so it doesn't pad every
  // section and doesn't run past the gateway read timeout.
  const chunkHeader = opts.chunkLabel
    ? [
        '',
        `## Partial output`,
        `You are generating the ${opts.chunkLabel} of a ${ASDD_SECTIONS.length}-section ASDD.`,
        `Return ONLY the keys listed below — not the full document. The other half`,
        `is produced in a separate call and the JSON results are merged before`,
        `rendering. Keep every section tight so this chunk's JSON stays under`,
        `~14,000 characters (≈ 5k output tokens).`,
      ].join('\n')
    : '';

  return [
    'You are a senior UiPath solution architect. You are handed the APPROVED',
    'Agent Design Document (ADD) for an automation project and must produce',
    'the Agentic Solution Design Document (ASDD) — the technical blueprint',
    'that engineering will implement.',
    projectNameBlock,
    chunkHeader,
    '',
    'Respond with ONLY a single JSON object whose keys match the section keys',
    'exactly. Each value must be a well-structured markdown string (short',
    'paragraphs, bullet lists, markdown tables, mermaid code blocks for',
    'architecture / deployment diagrams). Do NOT wrap the JSON in code',
    "fences. If the ADD does not cover something, make a reasonable solution-",
    "architect assumption and flag it in the 'constraints_assumptions'",
    'section rather than leaving the value empty.',
    '',
    '### CRITICAL LENGTH RULES',
    '  - HARD CAP: no section value may exceed 1500 characters (~220 words).',
    '  - HARD CAP: total JSON under 50000 characters.',
    '  - Prefer tables and bullet lists over prose.',
    '  - Never leave a section mid-sentence.',
    '  - ALWAYS close the JSON object with a matching `}` on the final line.',
    '',
    '### ADD CARRY-FORWARD RULES — code generation reads ONLY the ASDD.',
    '  - Keystrokes / UI steps (ADD `keystrokes_as_is`): reproduce in',
    "    `tools_integrations` as tool rows with `uipath-rpa` or `uipath-servo`",
    '    skill. Include application name, screen, element, action.',
    '  - Business exceptions (ADD `known_business_exceptions`): list in',
    '    `escalation_human_safety_controls` as a table with columns',
    '    `Exception | Trigger | Handling | Outcome`. Only route to',
    "    `hitl_escalations` when the ADD explicitly says 'escalate to human'.",
    '  - Technical exceptions (ADD `known_technical_exceptions`): retry /',
    '    backoff in `self_healing_maintenance`, escalation path in',
    '    `escalation_human_safety_controls`.',
    '  - Applications (ADD `applications_used`): every app must appear as at',
    '    least one tool row in `tools_integrations`.',
    '  - Functional requirements (ADD `functional_requirements`): map into',
    '    `objectives` or the relevant agent/tool section.',
    '',
    '### UiPath target-skills contract (REQUIRED)',
    'Every solution component MUST map to one of these skills, named',
    "explicitly via a `**UiPath skill:**` line at the top of the section:",
    '  - `uipath-agents` — core agent (prompts, tools, I/O schema,',
    '    evaluation sets, agent.json). Sections: `agent_role_goals_capabilities`,',
    '    `io_schema`, `context_knowledge_sources`, `studio_web_overview`,',
    '    `workspace_panels_inspector`, `testing_playground_iterations`.',
    '  - `uipath-rpa` — any XAML / C# workflow the agent invokes as a tool.',
    '  - `uipath-maestro-flow` — multi-agent orchestration, long-running',
    '    processes. Section: `integration_maestro`.',
    '  - `uipath-platform` — Orchestrator ops (folders, assets, queues,',
    '    buckets, robots, packages). Sections: `environments_orchestrator`,',
    '    `security_governance`, `versioning_updates`.',
    '  - `uipath-coded-apps` — any reviewer or admin UI (HITL dashboards).',
    '  - `uipath-servo` — live desktop/browser UI interaction.',
    '  - `uipath-human-in-the-loop` — human decision points (approvals,',
    '    escalations). Section: `hitl_escalations`.',
    '  - `uipath-case-management` — case definition files (stages, tasks,',
    '    SLAs) for long-running case-centric processes.',
    '  - `uipath-diagnostics` — platform issue investigation. Sections:',
    '    `monitoring_health`, `monitoring_tracing`.',
    '',
    '### Implementation rules for code-gen consumability',
    '  - In `io_schema`, wrap the input and output schemas in two separate',
    '    fenced ```json blocks (one labelled `inputs`, one `outputs`). Use',
    '    concrete field names, not placeholders.',
    '  - In `tools_integrations`, every tool row MUST have a unique',
    '    snake_case name, a real UiPath skill, and an invocation example.',
    '  - In `workflow_specifications`, emit ONE markdown table listing every',
    '    XAML workflow. Columns: `Workflow / Module | Summary | In Arguments',
    '    | Out Arguments`. List REFramework files first (Main.xaml,',
    '    Framework/InitAllSettings.xaml, etc.), then process-specific',
    '    workflows under `Workflows/`.',
    '  - In `llm_or_custom_models`, list EXACT model IDs UiPath LLM Gateway',
    '    exposes (e.g. `anthropic.claude-opus-4-7`,',
    '    `anthropic.claude-sonnet-4-6`, `openai.gpt-4o-2024-11-20`).',
    '',
    '### MERMAID RULES (for `high_level_flow_diagram`)',
    '  - Single fenced `mermaid` code block. Start with `flowchart TD` so',
    '    the diagram flows top to bottom.',
    '  - Node IDs alphanumeric; labels in double quotes when they contain',
    '    parens/colons/commas/slashes/apostrophes.',
    '  - Before writing any node or edge label, replace special characters',
    '    like `.`, `:`, `/`, `?`, `&`, `%`, `#`, parentheses, and commas with',
    '    spaces. Do NOT include URLs, markdown links, image URLs, or `image://`',
    '    tokens anywhere inside the mermaid diagram.',
    '  - Keep labels under ~40 chars. Use `-->` arrows, `-->|label|` for',
    '    labelled edges, `B{"Question"}` for decisions.',
    '  - Group nodes into four REFramework subgraphs:',
    '    `subgraph INIT["Initialization"]`, `subgraph GET["Get Transaction',
    '    Data"]`, `subgraph PROCESS["Process Transaction"]`, `subgraph',
    '    END["End Process"]`. Every workflow in `workflow_specifications`',
    '    MUST appear as a node inside one of these.',
    '',
    'Section keys you MUST return (in this order, and ONLY these keys):',
    schemaFor(sectionSet),
    templateBlock,
  ]
    .filter((s) => s !== '')
    .join('\n');
}

export function buildAsddUserPrompt(
  addSections: Record<string, string>,
  addLabels: { key: string; label: string }[],
  maxChars = 30_000,
): string {
  const lines: string[] = ['Approved ADD sections (your only source of truth):', ''];
  for (const { key, label } of addLabels) {
    const body = (addSections[key] ?? '').trim();
    if (!body) continue;
    lines.push(`## ${label}`);
    lines.push(body);
    lines.push('');
  }
  let joined = lines.join('\n');
  if (joined.length > maxChars) {
    joined = joined.slice(0, maxChars) + '\n\n[...truncated for length...]';
  }
  return (
    joined +
    '\n\nGenerate the Agentic Solution Design Document JSON now — respond with ' +
    'a single JSON object keyed by the section keys listed in the system ' +
    'prompt, nothing else.'
  );
}
