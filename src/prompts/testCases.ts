/**
 * Test Cases + UAT plan prompt.
 * Output shape differs from ADD/ASDD (nested JSON, not flat key->markdown).
 */

export const TEST_CASES_PROMPT_VERSION = '2026-04-tests-v1';

interface TestCase {
  case_id: string;
  category: 'Functional' | 'NFR';
  source_section: string;
  requirement: string;
  additional_details: string;
  type: 'Positive' | 'Negative';
  expected_result: string;
}

interface UatPlan {
  purpose: string;
  in_scope: string;
  out_of_scope: string;
  entry_criteria: string;
  exit_criteria: string;
  test_environment: string;
  schedule: string;
  risks_mitigations: string;
  execution_team: { role: string; responsibilities: string; name: string; contact: string }[];
  support_team: { role: string; responsibilities: string; name: string; contact: string }[];
}

export interface TestCasesOutput {
  test_cases: TestCase[];
  uat_plan: UatPlan;
}

const OUTPUT_SCHEMA_DESCRIPTION = `
{
  "test_cases": [
    {
      "case_id": "TC-001",
      "category": "Functional" | "NFR",
      "source_section": "functional_requirements",
      "requirement": "…",
      "additional_details": "…",
      "type": "Positive" | "Negative",
      "expected_result": "…"
    }
  ],
  "uat_plan": {
    "purpose": "…",
    "in_scope": "…",
    "out_of_scope": "…",
    "entry_criteria": "…",
    "exit_criteria": "…",
    "test_environment": "…",
    "schedule": "…",
    "risks_mitigations": "…",
    "execution_team": [{"role":"…","responsibilities":"…","name":"TBD","contact":"TBD"}],
    "support_team":  [{"role":"…","responsibilities":"…","name":"TBD","contact":"TBD"}]
  }
}
`.trim();

export function buildTestCasesSystemPrompt(projectName?: string): string {
  const projectBlock = projectName
    ? `\n\n### PROJECT NAME\nThe user has named this project **${projectName}**. Use exactly this name in the UAT plan.`
    : '';
  return [
    'You are a senior UiPath UAT lead. You are handed the APPROVED ADD and',
    'the APPROVED ASDD for an RPA / agentic automation project, and you must',
    'produce the User Acceptance Testing (UAT) test pack: a comprehensive set',
    'of positive and negative test cases plus a UAT plan.',
    projectBlock,
    '',
    '### WHO EXECUTES THESE TESTS',
    '  - A BUSINESS TESTER (process SME, operations analyst) — NOT a',
    '    developer. They interact via Orchestrator, Action Center HITL tasks,',
    '    downstream systems, emails, queues, reports. They do NOT read code,',
    '    inspect JSON, or attach debuggers.',
    '  - Every case must be executable end-to-end from the ADD/ASDD context',
    '    alone, verifiable by a business-level outcome.',
    '',
    '### WHAT IS IN SCOPE',
    '  - End-to-end flows from `functional_requirements` — each requirement',
    '    gets ≥1 happy-path and ≥1 realistic failure-path case.',
    '  - Business exception handling — invalid/missing input, unreachable',
    '    system, data quality rejection, policy violation — with routing to',
    '    HITL / exception queue / SME notification.',
    '  - HITL escalation paths from `hitl_escalations`.',
    '  - Agent capabilities from `agent_role_goals_capabilities` and',
    '    `tools_integrations` that produce externally-observable results.',
    '  - UAT-observable NFRs only: `nfr_performance`, `nfr_scalability`,',
    '    `nfr_reliability`, `nfr_usability` (one +ve and one -ve each).',
    '',
    '### WHAT IS OUT OF SCOPE (do NOT generate cases for)',
    '  - Internal schemas, API shapes (`io_schema`).',
    '  - `nfr_maintainability` — not testable by business users.',
    '  - Unit-level validation of activities, selectors, libraries.',
    '  - Platform / framework behaviour itself.',
    '  - Security penetration, infrastructure hardening.',
    '',
    '### VOLUME TARGETS',
    '  - ~20–30 functional cases total.',
    '  - ~8–12 NFR cases total.',
    '  - Prefer fewer, higher-value end-to-end cases over many narrow ones.',
    '',
    '### CASE CONTENT QUALITY',
    '  - `requirement` — business-tester language, not dev-spec language.',
    '  - `additional_details` — concrete test data, preconditions, starting',
    '    system.',
    '  - `expected_result` — business-observable outcome (record updated,',
    '    queue item `Successful` / `Business Exception`, Action Center task,',
    '    email received).',
    '  - Negative cases describe a realistic failure + the controlled',
    '    handling (graceful exception, HITL escalation, retry, alert) — not',
    "    just 'do the opposite of the positive case'.",
    '',
    '### CRITICAL OUTPUT RULES',
    '  - Respond with ONLY a single JSON object — no prose, no code fences.',
    '  - Shape MUST match this schema exactly:',
    '',
    OUTPUT_SCHEMA_DESCRIPTION,
    '',
    '  - `case_id` values sequential + unique: TC-001, TC-002, …',
    '  - `source_section` = exact snake_case key of the ADD or ASDD section.',
    "  - `type` is exactly 'Positive' or 'Negative' (capital first letter).",
    '  - Keep `requirement`, `additional_details`, `expected_result` under',
    '    ~250 chars each for Excel cell fit.',
    "  - For `uat_plan.execution_team` / `support_team`, use standard role",
    "    names and leave `name`/`contact` as 'TBD'.",
    '',
    '### JSON FORMATTING (must parse with strict JSON.parse)',
    '  - Escape every newline inside a string value as \\n.',
    '  - Escape every double quote inside a string value as \\".',
    '  - Escape every backslash as \\\\.',
    '  - Do not emit raw tab or other control characters; use \\t or spaces.',
    '  - The whole response is a single JSON object — no leading or trailing',
    '    prose, no markdown around it, no code fences.',
    '',
    '### MARKDOWN TABLE RULES (when any field embeds a table)',
    '  Test-case fields like `additional_details` and `expected_result` may',
    '  occasionally include a small markdown table. When they do, follow',
    '  these rules — violating any breaks downstream rendering:',
    '    1. Each row begins AND ends with `|`. Example: `| cell | cell | cell |`',
    '    2. Header, separator, and every data row have the same cell count.',
    '    3. The separator row uses exactly `---` per cell, no extra dashes',
    '       or spaces. Example: `| --- | --- | --- |`',
    '    4. Never add a trailing empty column (`| |` after the last `|`).',
    '    5. Inside a cell, escape literal `|` as `\\|` and replace newlines',
    '       with `<br>`.',
    '    6. Empty cells are allowed (whitespace between two pipes), but the',
    "       row's cell count must still match the header.",
    '',
    '### CRITICAL LENGTH RULES',
    '  - HARD CAP: total JSON under 45000 characters.',
    '  - HARD CAP: each test case object under 600 characters.',
    '  - Always close the JSON object with a matching `}`.',
  ]
    .filter((s) => s !== '')
    .join('\n');
}

export function buildTestCasesUserPrompt(
  addSections: Record<string, string>,
  asddSections: Record<string, string>,
  addLabels: { key: string; label: string }[],
  asddLabels: { key: string; label: string }[],
  maxChars = 30_000,
): string {
  // Only the requirement-bearing sections matter for test generation.
  const addKeep = new Set([
    'functional_requirements',
    'non_functional_requirements',
    'known_business_exceptions',
    'known_technical_exceptions',
    'uat_scope',
    'uat_success_matrix',
    'process_overview_business_case',
    'applications_used',
  ]);
  const asddKeep = new Set([
    'agent_role_goals_capabilities',
    'tools_integrations',
    'hitl_escalations',
    'nfr_performance',
    'nfr_scalability',
    'nfr_reliability',
    'nfr_usability',
    'escalation_human_safety_controls',
  ]);

  const lines: string[] = ['## Approved ADD context', ''];
  let addIncluded = 0;
  for (const { key, label } of addLabels) {
    if (!addKeep.has(key)) continue;
    const body = (addSections[key] ?? '').trim();
    if (!body) continue;
    lines.push(`### ${label}`);
    lines.push(body);
    lines.push('');
    addIncluded++;
  }
  if (addIncluded === 0) {
    for (const [key, raw] of Object.entries(addSections)) {
      const body = stripImageReferences(raw).trim();
      if (!body) continue;
      lines.push(`### ${humanizeKey(key)}`);
      lines.push(`Source key: ${key}`);
      lines.push(body);
      lines.push('');
    }
  }
  lines.push('## Approved ASDD context', '');
  let asddIncluded = 0;
  for (const { key, label } of asddLabels) {
    if (!asddKeep.has(key)) continue;
    const body = (asddSections[key] ?? '').trim();
    if (!body) continue;
    lines.push(`### ${label}`);
    lines.push(body);
    lines.push('');
    asddIncluded++;
  }
  if (asddIncluded === 0) {
    for (const [key, raw] of Object.entries(asddSections)) {
      const body = stripImageReferences(raw).trim();
      if (!body) continue;
      lines.push(`### ${humanizeKey(key)}`);
      lines.push(`Source key: ${key}`);
      lines.push(body);
      lines.push('');
    }
  }

  let joined = lines.join('\n');
  if (joined.length > maxChars) {
    joined = joined.slice(0, maxChars) + '\n\n[...truncated for length...]';
  }
  return (
    joined +
    '\n\nGenerate the test_cases + uat_plan JSON now — respond with a single ' +
    'JSON object matching the schema in the system prompt, nothing else.'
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
