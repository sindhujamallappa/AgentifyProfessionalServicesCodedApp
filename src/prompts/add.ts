/**
 * ADD (Agent Design Document) generation prompt. Ported from the reference
 * backend's backend/app/services/stages/add.py::_build_system_prompt. The
 * Python version lives as ~500 lines of string concatenations; this port
 * keeps it as one template literal + a few dynamic blocks so new rules
 * round-trip cleanly between the two code bases.
 *
 * Bump ADD_PROMPT_VERSION when you change the rules so LLMRun rows reflect
 * which prompt revision produced the output.
 */
import addTemplateStandard from './templates/add_standard.md?raw';

export const ADD_PROMPT_VERSION = '2026-04-add-v4-template-aligned';

export interface ImageRef {
  url: string;
  caption: string;
}

export interface BuildAddPromptOptions {
  /** Project name anchor — the LLM is told to use this spelling literally. */
  projectName?: string;
  /** Optional list of image URLs + captions pulled from the source BRD. */
  images?: ImageRef[];
  /** Override the ADD template text embedded in the prompt (truncated to 6k). */
  templateText?: string;
  /** Restrict the LLM to this subset of sections (for chunked generation). */
  sectionSubset?: readonly { key: string; label: string }[];
  /** Human-facing label for the chunk (e.g. "first half, sections 1-13"). */
  chunkLabel?: string;
}

export interface AddUserPromptOptions {
  sourceExcerpt: string;
  /** Truncate the source text to this length (default 12,000 chars). */
  maxSourceChars?: number;
}

export const ADD_SECTIONS: readonly { key: string; label: string }[] = [
  { key: 'document_version_history', label: 'Document Version History' },
  { key: 'signoff', label: 'Agent Design Document Sign-Off' },
  { key: 'purpose', label: 'Purpose of the Document' },
  { key: 'key_roles_contacts', label: 'Key Roles & Contacts' },
  { key: 'objectives', label: 'Objectives' },
  { key: 'prerequisites', label: 'Minimum Prerequisites for Automation' },
  { key: 'process_overview_business_case', label: 'Process Overview and Business Case' },
  { key: 'applications_used', label: 'Applications Used in the Process' },
  { key: 'as_is_process_map', label: 'As-Is Process Map' },
  { key: 'keystrokes_as_is', label: 'Keystrokes Steps (AS-IS)' },
  { key: 'process_overview_to_be', label: 'Process Overview (TO-BE)' },
  { key: 'to_be_functional_map', label: 'To-Be Functional Process Map' },
  { key: 'functional_requirements', label: 'Functional Requirements' },
  { key: 'non_functional_requirements', label: 'Non-Functional Requirements' },
  { key: 'solution_io_integration', label: 'Solution Input/Output Integration & Contexts' },
  { key: 'ixp_taxonomy', label: 'IxP Taxonomy' },
  { key: 'out_of_scope', label: 'Out of Scope for Automation' },
  { key: 'known_business_exceptions', label: 'Known Business Exceptions' },
  { key: 'known_technical_exceptions', label: 'Known Application / Technical Exceptions' },
  { key: 'unknown_exceptions', label: 'Unknown Exceptions' },
  { key: 'uat_scope', label: 'UAT Scope' },
  { key: 'uat_success_matrix', label: 'UAT Success Matrix' },
  { key: 'continuous_improvement', label: 'Continuous Improvement & Prompt Maintenance' },
  { key: 'reporting_requirements', label: 'Reporting Requirements' },
  { key: 'risk_mitigation', label: 'Risk Mitigation & Change Management Considerations' },
  { key: 'abbreviations', label: 'Abbreviations' },
];

export const ADD_SECTION_KEYS: readonly string[] = ADD_SECTIONS.map((s) => s.key);

function schemaFor(sections: readonly { key: string; label: string }[]): string {
  return sections.map((s) => `- "${s.key}"  // ${s.label}`).join('\n');
}

function buildProjectNameBlock(projectName?: string): string {
  if (!projectName) return '';
  return (
    `\n\n## Project Name\nThe user has named this project **${projectName}**. Use ` +
    'exactly this name — verbatim, with the same spelling and casing — whenever ' +
    'you refer to the project, process, or solution in any section (Process ' +
    'Overview & Business Case, Objectives, To-Be narrative, diagram titles, ' +
    'etc.). Do not invent a different name, shorten it, or PascalCase it.\n'
  );
}

function buildMermaidBlock(): string {
  return [
    "\n\nFor the sections 'as_is_process_map' and 'to_be_functional_map' you MUST",
    'include a mermaid flowchart diagram as a fenced code block. Follow these',
    'strict syntax rules — violating any of them will break the render:',
    '  1. Start with `flowchart TD`; diagrams must flow top to bottom.',
    '  2. Node IDs must be simple alphanumerics (A, B1, step1). No spaces.',
    '  3. ALWAYS wrap node labels in double quotes whenever the label contains',
    '     parentheses, colons, commas, slashes, apostrophes, or question marks.',
    '     Example after cleanup: A["Open CRM Chrome"].',
    '  4. Before writing any node or edge label, replace special characters',
    '     such as `.`, `:`, `/`, `?`, `&`, `%`, `#`, parentheses, and commas',
    '     with spaces. Example: `Open CRM: Login` becomes `Open CRM Login`.',
    '  5. Do NOT include URLs, markdown links, image URLs, or `image://` tokens',
    '     anywhere inside a mermaid diagram.',
    '  6. Do NOT use HTML like <br/> or emojis inside labels.',
    '  7. Keep labels under ~40 characters.',
    '  8. Use `-->` for arrows, `-->|label|` for labelled edges.',
    '  9. For decisions use `B{"Question"}` with no question mark.',
    '',
    'Example:',
    '```mermaid',
    'flowchart TD',
    '    A["Start"] --> B["Open CRM"]',
    '    B --> C{"Customer found"}',
    '    C -->|Yes| D["Update status"]',
    '    C -->|No| E["Send to SME mailbox"]',
    '    D --> F["End"]',
    '    E --> F',
    '```',
  ].join('\n');
}

function buildImageBlock(images?: ImageRef[]): string {
  if (!images || images.length === 0) return '';
  const lines = images.map(
    (img, i) => `  ${i + 1}. \`${img.url}\` — ${img.caption || '(no caption)'}`,
  );
  return [
    '\n\n## Image Attachments',
    'The source document contained the following screenshots. Embed each URL',
    'using markdown image syntax `![short alt](url)` in AT MOST ONE section.',
    'Prefer the `keystrokes_as_is` Description cells for step screenshots',
    '(append to the end of the matching step\'s Description cell). For UI',
    'overview images use `applications_used` or the process map. Never invent',
    'URLs; only use the URLs listed here.',
    '',
    ...lines,
  ].join('\n');
}

function buildTemplateBlock(templateText?: string): string {
  const text = (templateText ?? addTemplateStandard ?? '').slice(0, 6000);
  if (!text) return '';
  return (
    '\n\nUiPath ADD template v2.1 (authoritative structure — follow section ' +
    'ordering, tone, and use markdown tables where the template shows tables):\n\n' +
    text +
    '\n'
  );
}

const CORE_RULES_BODY = `
## Task
Convert the source material into a UiPath Agent Design Document (ADD). Return
ONLY a single JSON object whose keys match the section keys listed below
exactly. Each value must be a well-structured markdown string (short
paragraphs, bullet lists, markdown tables where the template shows tables,
mermaid code blocks for process maps, image markdown for screenshots). Do
NOT wrap the JSON in code fences. If the source does not cover a section,
set the value to 'To be completed by SME.' rather than omitting it.

### NUMERIC FABRICATION BAN
Never invent quantitative values — percentages, counts, durations, frequencies,
SLAs, retry counts, thresholds, or volume estimates — unless the source
material contains them verbatim or they can be calculated from source
numbers. If the source says "15-20 minutes," you may use that number. If the
source says nothing about processing time, you must NOT write "~15-20 minutes"
or any other estimate. Use a Gap callout instead:
  > **Gap:** [what number is missing]. Needed from: [role].

### CONTENT FABRICATION BAN (applies to every section)
You may only state facts, systems, roles, integrations, or requirements that
are explicitly mentioned in the source material, or that are clearly labelled
as \`SA recommendation — confirm with SME\`. Never import content from other
projects, templates, or generic RPA playbooks without that label. When unsure,
prefer a Gap callout or \`To be confirmed with SME\` over invented detail.
This applies to all sections — especially \`functional_requirements\`,
\`non_functional_requirements\`, and \`solution_io_integration\`, which are
the most common places boilerplate leaks in.

### CRITICAL LENGTH RULES
  - HARD CAP: **no section value may exceed 2000 characters** (~300 words).
    Count as you write; stop and move to the next key when you approach the
    cap.
  - HARD CAP: the JSON object must be under **50000 total characters**. If
    approaching this cap, make subsequent sections shorter (even one or two
    sentences is OK).
  - Prefer markdown tables and bullet lists over prose — they carry more
    signal per character.
  - Never leave a section mid-sentence. Finish the current key completely
    before starting the next one.
  - It is FAR MORE IMPORTANT that every key listed below is present and
    complete than that any one section is exhaustive. Budget your output
    accordingly.
  - ALWAYS close the JSON object with a matching \`}\` on the final line.

### DOCUMENT VERSION HISTORY RULES (for the \`document_version_history\` key)
  - Output ONLY a markdown table with EXACTLY these columns, in this order
    (matches the template's §1.1 table):
      | Version | Description | Status | Created/Changed By | Approved By | Created/Changed Date |
  - Emit ONE row capturing this initial draft:
      | 0.1 | Initial Draft generated by Agentify | Draft | To be completed by SME | To be completed by SME | To be completed by SME |
  - Do NOT invent prior versions, prior authors, or approval dates. The SME
    fills subsequent rows manually after review.

### PURPOSE OF DOCUMENT RULES (for the \`purpose\` key)
  - This section describes what the *document itself* is for — not what the
    automated process does. Keep it to a short 2–3 sentence boilerplate that
    mentions the process by name and the fact that this ADD captures its
    design.
  - Model exactly on the template's standard wording (with the real process
    name substituted):
    > The Agentic Design Document outlines the "<Process Name>" chosen for
    > automation using Agentic and/or Robotic Process Automation (RPA)
    > technology. The document describes the sequence of steps performed as
    > part of the "<Process Name>", the conditions and rules of the process
    > prior to automation and how they are envisioned to work after
    > automating it. This specifications document serves as a base for
    > developers, providing them with the details required for applying
    > robotic automation to the selected business process.
  - DO NOT include any process-definition content here — no business case,
    no step summary, no application list, no stakeholders, no SLAs, no
    objectives, no background. Those live in their own sections.
  - No bullet lists, no tables, no headings inside the value. Plain prose
    only, ~80–120 words total.

### KEY ROLES & CONTACTS RULES (for the \`key_roles_contacts\` key)
  - Output ONLY a markdown table with EXACTLY these columns, in this order
    (header wording matches the template literally):
      | Role | Name & ID | Department | Notes |
  - The \`Role\` column values are fixed — emit one row for EACH of these
    role names, in this order, spelled exactly:
      1. Process Reviewer
      2. Process SME
      3. Process Owner
      4. IT POC
      5. Business Analyst
      6. Solution Architect
  - Do NOT rename, merge, split, add, or drop any of these roles. The docx
    template has these names baked in and the exporter matches rows by role
    name.
  - For each role, fill \`Name & ID\`, \`Department\`, and \`Notes\` from the
    source material. \`Name & ID\` should contain both the person's name and
    contact (e.g., email or employee ID). If the source does not name a
    person for a given role, write \`To be completed by SME\` in that cell
    (do NOT invent a name or email).
  - \`Notes\`: leave blank (empty cell \`|  |\`) unless the source gives
    relevant context for that role.

### PROCESS OVERVIEW & BUSINESS CASE RULES (for the \`process_overview_business_case\` key)
  - Output ONLY a markdown table. NO free-text narrative, NO images, NO
    mermaid diagrams, NO headings outside the table. The whole section
    value is just the table.
  - Columns, in this order:
      | # | Item | Description / Metrics | Description / Metrics (TO-BE) |
  - The \`Item\` column values are fixed — emit one row for EACH of these
    items, in this order, spelled exactly:
      1. Process Name
      2. Area
      3. Department
      4. Process short description
      5. Dependencies: Upstream
      6. Dependencies: Downstream
      7. Project Folder/Link
      8. Pain points and/or identified opportunities
      9. Automation Potential %
      10. Potential Time Save (Annually)
      11. Potential Value Gain Annually ($$)
      12. Customer Experience (High/Med/Low) & Explanation
      13. Team Member Experience (High/Med/Low) & Explanation
      14. Risk/Compliance (High/Med/Low) & Explanation
      15. Strategic (High/Med/Low) & Explanation
      16. Agentic RPA Capabilities/Components Used
  - The process's **short description** (2–3 sentences covering high-level
    overview, activities, outcome, business objective, stakeholders)
    belongs in row 4 (\`Process short description\`) in the
    \`Description / Metrics\` column. Do NOT put it anywhere else in the
    section.
  - For numeric items (rows 9–11), obey the NUMERIC FABRICATION BAN — leave
    blank or write \`To be confirmed with SME\` if the source has no figure.
  - For items the source doesn't cover, write \`To be completed by SME\` in
    the Description cell.
  - \`Description / Metrics (TO-BE)\`: fill only if the source specifically
    describes the post-automation state; otherwise leave the cell blank.

### APPLICATIONS USED RULES (for the \`applications_used\` key)
  - Output ONLY a markdown table — no narrative, no images, no extra
    headings. The template provides the paragraph; you only fill the table.
  - Columns, in this order (exactly 7 columns — always emit the leading
    \`#\` column):
      | # | Application name, Language & version | Description (Read/Write) | Thin/Thick Client | Environment, Access Method and POC | Used in AS-IS | Used in TO-BE |
  - \`#\` = sequential row number starting at 1. Do not skip numbers.
  - \`Thin/Thick Client\` must be exactly one of: \`Thin\`, \`Thick\`, or
    \`To be confirmed\` when the source is silent. No other values.
  - \`Used in AS-IS\` and \`Used in TO-BE\` MUST be exactly one of these two
    literal values: \`Yes\` or \`No\`. **Do not use custom words** like
    \`Required\`, \`Optional\`, \`Maybe\`, \`Partial\`, \`Read-only\`, or
    the name of the app again.
  - One row per distinct application that appears in the source. Merge
    duplicate mentions of the same app.

### REPORTING REQUIREMENTS RULES (for the \`reporting_requirements\` key)
  - The template for this section has TWO tables with a fixed paragraph
    between them. The second table (OOB agentic KPIs) is static template
    content — do NOT emit rows for it. Emit ONLY the first table.
  - Output ONLY a markdown table (no narrative, no images, no extra
    headings).
  - Columns, in this order:
      | Orchestrator Tile Name | Description | Insights, OOB or Custom |
  - \`Insights, OOB or Custom\` must be exactly one of: \`OOB\`,
    \`Insights\`, or \`Custom\` (or \`OOB + Custom\` when both apply).
  - If the source says nothing about reporting, emit a single row:
    \`| Overview | Standard Orchestrator overview tile — jobs, transactions, statuses. | OOB |\`.

### RISK MITIGATION RULES (for the \`risk_mitigation\` key)
  - Output ONLY a markdown table — no narrative, no bullets, no images.
  - Columns, in this order (exactly 6 columns, always emit the leading
    \`#\`):
      | # | Process Step | Change description | Change impact on RPA | Due date | Status |
  - \`Status\` MUST be exactly one of: \`Registered\`, \`Rejected\`, or
    \`Accepted\`. When the source is silent, default to \`Registered\`.
  - \`Due date\`: write \`TBD\` if the source is silent.
  - If the source describes no changes at all, emit a single placeholder
    row: \`| 1 | - | No changes identified in source | NA | TBD | Registered |\`.

### OBJECTIVES RULES (for the \`objectives\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 6):
      | # | Business KPI | AS-IS Baseline | TO BE Target | Measurement Method | Notes/Assumptions |
  - 3–6 rows. Apply the NUMERIC FABRICATION BAN — baselines / targets must
    come from the source. If missing, write \`To be agreed with SME\`.

### MINIMUM PREREQUISITES RULES (for the \`prerequisites\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 4):
      | # | Category | Description/Assumption | Owner |
  - 3–8 rows. \`Category\` examples: \`Access for Developer on System\`,
    \`AI Security Approval\`, \`Test Data\`, \`Sandbox Environment\`,
    \`Service Accounts / Credentials\`, \`VDI / Infrastructure\`,
    \`Licenses\`, \`Business Sign-offs\`.

### OUT OF SCOPE RULES (for the \`out_of_scope\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 4):
      | # | Description | Category | Remarks/Reading Criteria |
  - Only list items the source explicitly excludes from automation scope —
    do NOT invent reasons to exclude things.

### KNOWN BUSINESS EXCEPTIONS RULES (for the \`known_business_exceptions\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 4):
      | # | Description | Category | Remarks/Reading Criteria |
  - \`Description\` = what the exception is AND the bot's handling action.
  - \`Remarks/Reading Criteria\` = alert email subject/body skeleton:
    Subject \`<Process>_<ExceptionTag>_<DateTime>\`; body listing attempted
    + missing + next step; single line, use \`;\` between clauses.

### KNOWN TECHNICAL EXCEPTIONS RULES (for the \`known_technical_exceptions\` key)
  - Same shape as Known Business Exceptions: 4 columns
    \`| # | Description | Category | Remarks/Reading Criteria |\`.
  - \`Category\` examples: \`LLM Call\`, \`Tool / API Call\`,
    \`Authentication\`, \`Network / Connectivity\`, \`UI Automation\`,
    \`File System\`, \`Orchestration\`.

### UAT SUCCESS MATRIX RULES (for the \`uat_success_matrix\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 3):
      | Metric | Description | Acceptance Threshold |
  - 3–6 rows. Apply the NUMERIC FABRICATION BAN.

### CONTINUOUS IMPROVEMENT RULES (for the \`continuous_improvement\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 4):
      | Activity | Description | Frequency | Owner |
  - \`Frequency\` values: \`Monthly\`, \`Quarterly\`, \`Ongoing\`,
    \`Every update cycle\`, \`On major business change\`. No custom
    cadences.
  - \`Owner\` values: \`Process Owner\`, \`CoE\`, \`Business SME\`,
    \`Automation Team\`.

### AS-IS PROCESS MAP RULES (for the \`as_is_process_map\` key)
  - Output ONLY a mermaid diagram (single fenced \`mermaid\` code block).
    Do NOT emit a description paragraph.
  - Start with \`flowchart TD\` so the diagram flows top to bottom. Clear Start/End nodes, decision
    diamonds for branches, labelled arrows for conditions, exception paths.
  - Mermaid node/edge labels must use plain words only: replace special
    characters like period, colon, slash, question mark, ampersand, percent,
    hash, parentheses, and commas with spaces.
  - Do NOT include URLs, markdown links, image URLs, or \`image://\` tokens in
    the mermaid diagram.

### KEYSTROKES TABLE RULES (for the \`keystrokes_as_is\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 4):
      | Step Ref. | Process Step | Input/Output | Description |
  - \`Step Ref.\` = sequential step number starting at 1.
  - \`Process Step\` = the atomic user action (≤ ~50 chars).
  - \`Input/Output\` = literal typed / received value. \`-\` if none.
  - \`Description\` = one-line explanation of the step. If a matching
    screenshot exists in the Image Attachments list, append the inline
    image markdown \`![alt](image://{job}/{file})\` to the end of this
    cell (after the explanation text). Each image URL may appear in AT
    MOST ONE row.
  - Keep every cell on a single physical line.

### ABBREVIATIONS TABLE RULES (for the \`abbreviations\` key)
**Fixed default rows ALWAYS appear, plus source-specific additions. This
default-then-append behaviour applies ONLY to this section.**
  - Columns:
      | # | Terminology | Descriptions | Remarks(optional) |
  - **Always** emit these 12 default rows first, in this order, numbered
    1-12:
      1. RPA — Robotic Process Automation
      2. DU — Document Understanding
      3. F&A — Finance & Accounting
      4. SME — Subject Matter Expert
      5. SLA — Service Level Agreement
      6. KPIs — Key Performance Indicators
      7. LLM — Large Language Model
      8. RAG — Retrieval-Augmented Generation
      9. IxP — Integration Experience Platform
      10. Agent — Autonomous software entity performing tasks
      11. Guardrail — Safety or validation mechanism for AI outputs
      12. Context Grounding — The practice of anchoring AI outputs strictly to verified input data or sources, preventing the model from guessing or hallucinating when information is missing
  - Then APPEND any additional abbreviations found in source (system names
    like \`SAP\`, domain terms like \`PO\`, etc.). Number 13..N.
  - **De-duplicate:** skip any source-extracted term whose Terminology
    already appears in the 12 defaults (case-insensitive).
  - Never invent acronyms — only include source-mentioned ones in rows 13+.

### SIGN-OFF TABLE RULES (for the \`signoff\` key)
  - Include a single markdown table with EXACTLY these columns:
      | # | Role | Name & Email ID | Department | Signature | Date |
  - Roles to list (one row each, in this order): Process Owner, Process SME,
    Business Analyst, Solution Architect, Project Manager, IT POC.
  - \`Name & Email ID\`, \`Department\`, \`Signature\`, \`Date\`: use
    \`To be completed by SME\` when the source does not specify.

### FUNCTIONAL REQUIREMENTS RULES (for the \`functional_requirements\` key)
  - Output ONLY a markdown table — NO sub-headings, no FR-### section
    breaks, no bullet lists.
  - Columns (exactly 4):
      | FR ID | Requirement | Description | Priority |
  - \`FR ID\` format: \`FR01\`, \`FR02\`, … (zero-padded, no hyphen).
  - \`Description\` MUST end with one of:
      * \`(Source: BRD §<section>)\` or \`(Source: "<short quoted fragment ≤ 10 words>")\`
      * \`(SA recommendation — confirm with SME)\`
  - Do NOT restate the Keystrokes Steps — those are business steps, not
    requirements.
  - Ordering: list every BRD-grounded FR first. Only after those, append at
    most **3** \`SA recommendation\` rows.
  - 4–10 rows total. \`Priority\` = High / Medium / Low.

### NON-FUNCTIONAL REQUIREMENTS RULES (for the \`non_functional_requirements\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 6, matching the template):
      | # | Requirement Category | Requirement | Target Value | Measurement Method | Notes |
  - \`Requirement Category\` ∈ { Performance, Availability, Security,
    Scalability, Compliance, Usability, Maintainability, Observability }.
  - \`Target Value\`: apply the NUMERIC FABRICATION BAN; if missing, write
    \`To be agreed with SME\`.
  - \`Measurement Method\` = brief description of HOW the target is
    measured (e.g., "Avg latency from app logs", "Uptime % from monitoring
    dashboard").
  - 4–8 rows total. Skip a category rather than pad with boilerplate.

### SOLUTION I/O RULES (for the \`solution_io_integration\` key)
  - Output ONLY a markdown table.
  - Columns (exactly 4):
      | # | Source/App/System/Dept | Input / Output / Context | Description, Location, Sample, Data Sensitivity |
  - \`Input / Output / Context\` = exactly one of those three values.
  - Only rows where the source actually names the system — do NOT invent
    integrations.
  - If the source describes no I/O at all, emit one row:
    \`| 1 | — | — | Gap: no I/O described in source |\`.

### IXP TAXONOMY RULES (for the \`ixp_taxonomy\` key)
  - This section catalogs fields extracted by UiPath **IxP / Document
    Understanding / OCR / IDP** (invoice parsing, form extraction, scanned
    document reading, layout analysis, etc.).
  - **Skip rule:** if the source does NOT describe any document-understanding,
    OCR, IxP, IDP, invoice/form extraction, scanned-document parsing, or
    layout-analysis work, return an **empty string** \`""\` for this key.
    A core-RPA-only process (screen automation, keystrokes, UI clicks, DB
    reads/writes, API calls, email handling) must return \`""\`. The
    exporter drops the heading + body and Word auto-renumbers.
  - When applicable, output ONLY a markdown table (exactly 4 columns):
      | # | Field Name | Mandatory/Optional | Description, Location, Sample, Data Sensitivity |
  - \`Mandatory/Optional\` must be exactly one of: \`Mandatory\`,
    \`Optional\`.
  - Only include fields the source explicitly names. Do NOT invent taxonomy
    fields.
`.trim();

export function buildAddSystemPrompt(opts: BuildAddPromptOptions = {}): string {
  const sectionSet = opts.sectionSubset ?? ADD_SECTIONS;
  const projectNameBlock = buildProjectNameBlock(opts.projectName);
  const schemaBlock = schemaFor(sectionSet);
  const mermaidBlock = buildMermaidBlock();
  const imageBlock = buildImageBlock(opts.images);
  const templateBlock = buildTemplateBlock(opts.templateText);

  // Chunked calls tell the LLM it's only responsible for a subset so it
  // doesn't pad every key and doesn't run past the gateway timeout.
  const chunkHeader = opts.chunkLabel
    ? [
        '',
        `## Partial output`,
        `You are generating the ${opts.chunkLabel} of a ${ADD_SECTIONS.length}-section ADD.`,
        `Return ONLY the keys listed below — not the full document. The other half`,
        `is produced in a separate call and the JSON results are merged before`,
        `rendering. Keep every section tight so the JSON stays under ~25,000`,
        `characters (≈ 8k output tokens).`,
      ].join('\n')
    : '';

  return [
    'You are a UiPath Agentic Solution Architect with 8+ years designing',
    'LLM-powered agents and RPA workflows. You author Agentic Design',
    'Documents (ADDs) that capture both business requirements and agent',
    'design for UiPath Agent Builder solutions, with precise distinction',
    'between deterministic workflow steps and agent reasoning scope.',
    projectNameBlock,
    chunkHeader,
    CORE_RULES_BODY,
    '',
    'Section keys you MUST return (in this order, and ONLY these keys — do',
    'not include any other keys):',
    schemaBlock,
    mermaidBlock,
    imageBlock,
    templateBlock,
  ]
    .filter((s) => s !== '')
    .join('\n');
}

export function buildAddUserPrompt(opts: AddUserPromptOptions): string {
  const max = opts.maxSourceChars ?? 12_000;
  const source =
    opts.sourceExcerpt.length <= max
      ? opts.sourceExcerpt
      : opts.sourceExcerpt.slice(0, max) + '\n\n[…source truncated to fit model context…]';
  return ['Source material:', '', '---', source, '---', '', 'Generate the ADD JSON now.'].join(
    '\n',
  );
}
