
import { useEffect, useMemo, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import "streamdown/styles.css";
import {
  loadActiveTemplateWithParsed,
  resolveImageUrlsInMarkdownAsync,
  rewriteImageUrlsForRender,
  saveStageOutput,
  stageDocxUrl,
  type StageDetail,
} from "@/lib/api";
import type { TemplateDefinition } from "../../templates/types";
import type { ParsedDocxSection } from "../../templates/parseDocxBlocks";
import { countSectionIssues } from "@/lib/placeholders";
import { prepareMarkdownForPreview } from "@/lib/markdownPreview";
import { MermaidCode, MermaidPre } from "./MermaidCode";
import { SectionEditor, preloadSectionEditorAssets } from "./SectionEditor";
import { IssueBadge } from "./IssueBadge";
import { JobImage } from "./JobImage";
import { DocxPreviewModal } from "./DocxPreviewModal";
import { ReviewPlaceholderLink } from "./ReviewPlaceholderLink";
import { buildStageDocx } from "../../export/docx";
import {
  buildStageDocxInputFromContent,
  processNameFromDocumentTitle,
} from "../../export/stageDocxInput";
import { DELETED_SECTION_MARKER, isDeletedSectionValue } from "../../shared/sectionDeletion";

const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));
const markdownPreviewComponents = {
  img: JobImage as any,
  pre: MermaidPre as any,
  code: MermaidCode as any,
  a: ReviewPlaceholderLink as any,
};

const EDITOR_FOCUS_DELAY_MS = 180;

// Pass `image://` URLs through unchanged so the JobImage component
// override resolves them per-image. Without overriding urlTransform,
// Streamdown's default sanitizer would blank the URL before our
// component sees it.
function previewUrlTransform(url: string): string {
  if (url.startsWith("image://")) return url;
  if (url.startsWith("/api/")) return ""; // dead reference-app endpoint
  return url;
}

// A stage schema describes the section groups + per-key labels the editor
// should render for a given `stage.kind`. Today there are two: `pdd` (the
// 26-section UiPath ADD template) and `sdd` (the Phase II Solution Design
// Document). Future stages with string-valued section dicts can add more
// schemas here and the editor picks the right one off `stage.kind`.
type StageSchema = {
  documentTitle: string;
  groups: { title: string; num?: string; keys: string[]; introKey?: string }[];
  labels: Record<string, string>;
  // Maps each key to its exact template section number string ("3.2", "6.3.1", …).
  // Keys absent from this map show no number (used for preamble intro cards that
  // share the same section as the key below them).
  sectionNums?: Record<string, string>;
  // Markdown for template-sourced blocks — keyed by `__static__<blockId>`.
  // Reviewers can edit or delete these cards; saved values override the
  // template seed on reload while the TEMPLATE tag remains visible.
  staticContent?: Record<string, string>;
};

const STATIC_KEY_PREFIX = "__static__";

function isStaticKey(key: string): boolean {
  return key.startsWith(STATIC_KEY_PREFIX);
}

function groupRenderKey(group: StageSchema['groups'][number]): string {
  return `${group.num ?? ""}|${group.title}`;
}

// Keys must match backend/app/services/stages/add.py ADD_SECTIONS exactly.
// Sections are grouped so the editor renders the UiPath ADD template
// structure (Introduction → As-Is → To-Be → Exceptions → UAT → …).

// Section keys the editor hides entirely when the stored value is empty.
// Mirrors backend _DROP_WHEN_EMPTY / _DROP_WHEN_EMPTY_CONTENT — e.g. the
// ADD prompt asks the LLM to return "" for ixp_taxonomy when the process
// is core-RPA-only (no Document Understanding / OCR), and in that case
// we also skip the card here. Whole-doc edit mode still shows the key so
// reviewers can reinstate content if the LLM skipped incorrectly.
const DROP_WHEN_EMPTY: ReadonlySet<string> = new Set(["ixp_taxonomy"]);

// Maps each main section key to the preamble intro key that belongs INSIDE
// its card as an "Introduction" sub-section.
//
// Only H2-level sections are included here. For these, the LLM generates
// only the table rows; the preamble is genuinely separate intro text that
// precedes the table, so showing both is correct and non-redundant.
//
// H1-only sections (signoff, process_overview_business_case, out_of_scope,
// reporting_requirements, risk_mitigation) are intentionally EXCLUDED:
// the LLM generates their full content (intro paragraph + table) in the
// main key, so displaying the preamble again creates duplicates. Their
// _preamble keys are still stored in content_json and used by the Word
// export to override the static template paragraphs.
const PREAMBLE_FOR: Record<string, string> = {
  key_roles_contacts:             "key_roles_contacts_preamble",
  objectives:                     "objectives_preamble",
  prerequisites:                  "prerequisites_preamble",
  applications_used:              "applications_used_preamble",
  as_is_process_map:              "as_is_process_map_preamble",
  keystrokes_as_is:               "keystrokes_as_is_preamble",
  solution_io_integration:        "solution_io_integration_preamble",
  known_business_exceptions:      "known_business_exceptions_preamble",
  known_technical_exceptions:     "known_technical_exceptions_preamble",
};

// Visual sub-group dividers rendered BEFORE a specific key. Used for
// H2-level structural headings in the template that group H3 sub-sections
// but don't have their own content key (e.g. "Business requirements" 6.3).
const SECTION_DIVIDERS: Record<string, { num: string; title: string }> = {
  business_requirements_intro: { num: "6.3", title: "Business Requirements" },
};

const ADD_GROUPS: { title: string; num: string; keys: string[]; introKey?: string }[] = [
  { num: "1",  title: "ADD Version Control",                          keys: ["document_version_history"] },
  { num: "2",  title: "Sign-Off",                                     keys: ["signoff_preamble", "signoff"],                                                                                                                                introKey: "signoff_preamble" },
  { num: "3",  title: "Introduction",                                 keys: ["purpose", "key_roles_contacts_preamble", "key_roles_contacts", "objectives_preamble", "objectives", "prerequisites_preamble", "prerequisites"],         introKey: "introduction_group_intro" },
  { num: "4",  title: "Process Overview and Business Case",           keys: ["process_overview_business_case_preamble", "process_overview_business_case"],                                                                                        introKey: "process_overview_business_case_preamble" },
  { num: "5",  title: "As-Is Process Description",                    keys: ["applications_used_preamble", "applications_used", "as_is_process_map_preamble", "as_is_process_map", "keystrokes_as_is_preamble", "keystrokes_as_is"],  introKey: "as_is_group_intro" },
  { num: "6",  title: "To-Be Process Description",                    keys: ["process_overview_to_be", "to_be_functional_map", "business_requirements_intro", "functional_requirements", "non_functional_requirements", "solution_io_integration_preamble", "solution_io_integration"], introKey: "to_be_group_intro" },
  { num: "7",  title: "IxP Taxonomy",                                 keys: ["ixp_taxonomy"] },
  { num: "8",  title: "Out of Scope",                                 keys: ["out_of_scope_preamble", "out_of_scope"],                                                                                                                      introKey: "out_of_scope_preamble" },
  { num: "9",  title: "Exception Handling and Escalation Procedures", keys: ["known_business_exceptions_preamble", "known_business_exceptions", "known_technical_exceptions_preamble", "known_technical_exceptions", "unknown_exceptions"], introKey: "exception_group_intro" },
  { num: "10", title: "UAT Acceptance Criteria",                      keys: ["uat_scope", "uat_success_matrix", "continuous_improvement"],                                                                                               introKey: "uat_group_intro" },
  { num: "11", title: "Reporting Requirements",                       keys: ["reporting_requirements_preamble", "reporting_requirements"],                                                                                 introKey: "reporting_requirements_preamble" },
  { num: "12", title: "Risk Mitigation & Change Management",          keys: ["risk_mitigation_preamble", "risk_mitigation"],                                                                                                                       introKey: "risk_mitigation_preamble" },
  { num: "13", title: "Abbreviations",                                keys: ["abbreviations"] },
];

// Exact section numbers from the ADD template heading hierarchy.
// Preamble keys (_preamble suffix) are intentionally absent — they are intro
// text for the section below them and display no independent section number.
// H1-only sections (no H2 in template) also have no sub-number.
const ADD_SECTION_NUMS: Record<string, string> = {
  document_version_history:       "1.1",
  // Section 2: H1 only — no H2 children, so no sub-number for signoff either
  purpose:                        "3.1",
  key_roles_contacts:             "3.2",
  objectives:                     "3.3",
  prerequisites:                  "3.4",
  // Section 4: H1 only — no H2 children
  applications_used:              "5.1",
  as_is_process_map:              "5.2",
  keystrokes_as_is:               "5.3",
  process_overview_to_be:         "6.1",
  to_be_functional_map:           "6.2",
  functional_requirements:        "6.3.1",
  non_functional_requirements:    "6.3.2",
  solution_io_integration:        "6.3.3",
  // Section 7: H1 only
  // Section 8: H1 only
  known_business_exceptions:      "9.1",
  known_technical_exceptions:     "9.2",
  unknown_exceptions:             "9.3",
  uat_scope:                      "10.1",
  uat_success_matrix:             "10.2",
  continuous_improvement:         "10.3",
  // Section 11: H1 only
  // Section 12: H1 only
  // Section 13: H1 only (Abbreviations has no sub-section)
};

const ADD_LABELS: Record<string, string> = {
  document_version_history: "Document Version History",
  signoff_preamble: "Sign-Off Introduction",
  signoff: "Process / Agentic Design Document Sign-Off",
  purpose: "Purpose of the Document",
  key_roles_contacts_preamble: "Key Roles Introduction",
  key_roles_contacts: "Key Roles & Contacts",
  objectives_preamble: "Objectives Introduction",
  objectives: "Objectives",
  prerequisites_preamble: "Prerequisites Introduction",
  prerequisites: "Minimum Prerequisites for Automation",
  process_overview_business_case_preamble: "Process Overview Introduction",
  process_overview_business_case: "Process Overview and Business Case",
  applications_used_preamble: "Applications Introduction",
  applications_used: "Applications Used in the Process",
  as_is_process_map_preamble: "As-Is Process Map Introduction",
  as_is_process_map: "As-Is Process Map",
  keystrokes_as_is_preamble: "Keystrokes Introduction",
  keystrokes_as_is: "Keystrokes Steps (AS-IS)",
  process_overview_to_be: "Process Overview (TO-BE)",
  to_be_functional_map: "To-Be Functional Process Map",
  business_requirements_intro: "Business Requirements Overview",
  functional_requirements: "Functional Requirements",
  non_functional_requirements: "Non-Functional Requirements",
  solution_io_integration_preamble: "Solution I/O Introduction",
  solution_io_integration: "Solution Input/Output Integration & Contexts",
  ixp_taxonomy: "IxP Taxonomy",
  out_of_scope_preamble: "Out of Scope Introduction",
  out_of_scope: "Out of Scope for Automation",
  known_business_exceptions_preamble: "Business Exceptions Introduction",
  known_business_exceptions: "Known Business Exceptions",
  known_technical_exceptions_preamble: "Technical Exceptions Introduction",
  known_technical_exceptions: "Known Application / Technical Exceptions",
  unknown_exceptions: "Unknown Exceptions",
  uat_scope: "UAT Scope",
  uat_success_matrix: "UAT Success Matrix",
  continuous_improvement: "Continuous Improvement & Prompt Maintenance",
  reporting_requirements_preamble: "Reporting Requirements Introduction",
  reporting_requirements: "Reporting Requirements",
  risk_mitigation_preamble: "Risk Mitigation Introduction",
  risk_mitigation: "Risk Mitigation & Change Management Considerations",
  abbreviations: "Abbreviations",
  // Group-level intro keys (H1 paragraph before first H2 child)
  introduction_group_intro: "Introduction Overview",
  as_is_group_intro: "As-Is Overview",
  to_be_group_intro: "To-Be Overview",
  exception_group_intro: "Exception Handling Overview",
  uat_group_intro: "UAT Overview",
};

// Keys must match backend/app/services/stages/asdd.py ASDD_SECTIONS exactly.
// Group titles mirror the 11 Heading-1 groups in the UiPath agentic SDD
// template (asdd_template.dotx). "References", "Appendix", and "Glossary"
// are H1 leaves in the template and get their own back-matter group.
const ASDD_GROUPS: { title: string; num: string; keys: string[] }[] = [
  { num: "1",  title: "Introduction",                       keys: ["purpose_scope", "objectives", "constraints_assumptions"] },
  { num: "2",  title: "Architecture Overview",              keys: ["agentic_ecosystem", "high_level_flow_diagram"] },
  { num: "3",  title: "Agent Design Specification",         keys: ["agent_role_goals_capabilities", "io_schema", "tools_integrations", "workflow_specifications", "context_knowledge_sources", "hitl_escalations"] },
  { num: "4",  title: "Model Selection & Configuration",    keys: ["llm_or_custom_models", "guardrails_trust_settings", "evaluation_settings"] },
  { num: "5",  title: "Development & Build Process",        keys: ["studio_web_overview", "workspace_panels_inspector", "testing_playground_iterations"] },
  { num: "6",  title: "Evaluation & Optimization",          keys: ["evaluation_sets_metrics", "agent_scoring_optimizer", "autopilot_suggestions_refinement", "monitoring_tracing"] },
  { num: "7",  title: "Deployment Strategy",                keys: ["environments_orchestrator", "integration_maestro", "security_governance"] },
  { num: "8",  title: "Operational Management",             keys: ["monitoring_health", "self_healing_maintenance", "versioning_updates"] },
  { num: "9",  title: "Compliance, Risk & Security",        keys: ["data_residency_governance", "trust_layer_policies", "escalation_human_safety_controls"] },
  { num: "10", title: "Non-functional Requirements (NFRs)", keys: ["nfr_performance", "nfr_scalability", "nfr_reliability", "nfr_maintainability", "nfr_usability"] },
  { num: "11", title: "Back Matter",                        keys: ["references", "appendix", "glossary"] },
];

// Exact section numbers matching the ASDD template H1/H2 heading hierarchy.
// Will be updated when the new asdd_template.dotx is provided; for now the
// numbering is sequential within each group and matches the existing ASDD_GROUPS.
const ASDD_SECTION_NUMS: Record<string, string> = {
  // 1. Introduction
  purpose_scope:                    "1.1",
  objectives:                       "1.2",
  constraints_assumptions:          "1.3",
  // 2. Architecture Overview
  agentic_ecosystem:                "2.1",
  high_level_flow_diagram:          "2.2",
  // 3. Agent Design Specification
  agent_role_goals_capabilities:    "3.1",
  io_schema:                        "3.2",
  tools_integrations:               "3.3",
  workflow_specifications:          "3.4",
  context_knowledge_sources:        "3.5",
  hitl_escalations:                 "3.6",
  // 4. Model Selection & Configuration
  llm_or_custom_models:             "4.1",
  guardrails_trust_settings:        "4.2",
  evaluation_settings:              "4.3",
  // 5. Development & Build Process
  studio_web_overview:              "5.1",
  workspace_panels_inspector:       "5.2",
  testing_playground_iterations:    "5.3",
  // 6. Evaluation & Optimization
  evaluation_sets_metrics:          "6.1",
  agent_scoring_optimizer:          "6.2",
  autopilot_suggestions_refinement: "6.3",
  monitoring_tracing:               "6.4",
  // 7. Deployment Strategy
  environments_orchestrator:        "7.1",
  integration_maestro:              "7.2",
  security_governance:              "7.3",
  // 8. Operational Management
  monitoring_health:                "8.1",
  self_healing_maintenance:         "8.2",
  versioning_updates:               "8.3",
  // 9. Compliance, Risk & Security
  data_residency_governance:        "9.1",
  trust_layer_policies:             "9.2",
  escalation_human_safety_controls: "9.3",
  // 10. Non-functional Requirements (NFRs)
  nfr_performance:                  "10.1",
  nfr_scalability:                  "10.2",
  nfr_reliability:                  "10.3",
  nfr_maintainability:              "10.4",
  nfr_usability:                    "10.5",
  // 11. Back Matter
  references:                       "11.1",
  appendix:                         "11.2",
  glossary:                         "11.3",
};

const ASDD_LABELS: Record<string, string> = {
  purpose_scope: "Purpose & Scope",
  objectives: "Objectives",
  constraints_assumptions: "Constraints & Assumptions",
  agentic_ecosystem: "Agentic Ecosystem",
  high_level_flow_diagram: "High-Level Flow Diagram",
  agent_role_goals_capabilities: "Agent Role, Goals & Capabilities",
  io_schema: "Input/Output Schema",
  tools_integrations: "Tools & Integrations",
  workflow_specifications: "Workflow Specifications",
  context_knowledge_sources: "Context & Knowledge Sources",
  hitl_escalations: "Human-in-the-Loop & Escalations",
  llm_or_custom_models: "LLM or Custom Models",
  guardrails_trust_settings: "Guardrails & Trust Settings",
  evaluation_settings: "Evaluation Settings",
  studio_web_overview: "Studio Web / Agent Builder Overview",
  workspace_panels_inspector: "Workspace, Panels & Inspector",
  testing_playground_iterations: "Testing & Playground Iterations",
  evaluation_sets_metrics: "Evaluation Sets & Metrics",
  agent_scoring_optimizer: "Agent Scoring & Optimizer",
  autopilot_suggestions_refinement: "Autopilot Suggestions & Refinement",
  monitoring_tracing: "Monitoring & Tracing",
  environments_orchestrator: "Environments & Orchestrator",
  integration_maestro: "Integration with Maestro",
  security_governance: "Security & Governance",
  monitoring_health: "Monitoring & Health",
  self_healing_maintenance: "Self-healing & Maintenance",
  versioning_updates: "Versioning & Updates",
  data_residency_governance: "Data Residency & Governance",
  trust_layer_policies: "Trust Layer Policies",
  escalation_human_safety_controls: "Escalation and Human Safety Controls",
  nfr_performance: "Performance",
  nfr_scalability: "Scalability",
  nfr_reliability: "Reliability",
  nfr_maintainability: "Maintainability",
  nfr_usability: "Usability",
  references: "References",
  appendix: "Appendix",
  glossary: "Glossary",
};

const STAGE_SCHEMAS: Record<string, StageSchema> = {
  add: {
    documentTitle: "Agent Design Document (ADD)",
    groups: ADD_GROUPS,
    labels: ADD_LABELS,
    sectionNums: ADD_SECTION_NUMS,
  },
  asdd: {
    documentTitle: "Agentic Solution Design Document (ASDD)",
    groups: ASDD_GROUPS,
    labels: ASDD_LABELS,
    sectionNums: ASDD_SECTION_NUMS,
  },
  pdd: {
    documentTitle: "Agent Design Document (ADD)",
    groups: ADD_GROUPS,
    labels: ADD_LABELS,
    sectionNums: ADD_SECTION_NUMS,
  },
  sdd: {
    documentTitle: "Agentic Solution Design Document (ASDD)",
    groups: ASDD_GROUPS,
    labels: ASDD_LABELS,
    sectionNums: ASDD_SECTION_NUMS,
  },
};

function schemaFor(kind: string | undefined): StageSchema {
  return (kind && STAGE_SCHEMAS[kind]) || STAGE_SCHEMAS.pdd;
}

/**
 * Build a StageSchema dynamically from an active TemplateDefinition. One
 * group per non-removed section, one key per dynamic block. Outline numbers
 * are computed fresh from the section list so they always match the editor
 * card numbering (`1.1`, `1.2`, `2`, `3.1.1`, …).
 */
function rowsToMarkdownTable(rows: string[][]): string {
  if (rows.length === 0) return '';
  const header = rows[0]!;
  const body = rows.slice(1);
  const headerLine = `| ${header.map((c) => (c ?? '').replace(/\|/g, '\\|')).join(' | ')} |`;
  const sep = `| ${header.map(() => '---').join(' | ')} |`;
  const bodyLines = body.map(
    (r) => `| ${r.map((c) => (c ?? '').replace(/\|/g, '\\|')).join(' | ')} |`,
  );
  return [headerLine, sep, ...bodyLines].join('\n');
}

function parsedBlockToMarkdown(block: import("../../templates/parseDocxBlocks").ParsedDocxBlock): string {
  if (block.kind === 'paragraph') return block.text ?? '';
  return rowsToMarkdownTable(block.tableRows ?? []);
}

function staticOverrideToMarkdown(
  override: import("../../templates/types").StaticOverrideContent | undefined,
): string {
  if (!override) return '';
  if (override.kind === 'paragraph') return override.text;
  return rowsToMarkdownTable(override.rows);
}

function schemaFromDefinition(
  definition: TemplateDefinition,
  parsedSections: import("../../templates/parseDocxBlocks").ParsedDocxSection[],
  fallbackTitle: string,
): StageSchema {
  const groups: StageSchema['groups'] = [];
  const labels: Record<string, string> = {};
  const sectionNums: Record<string, string> = {};
  const staticContent: Record<string, string> = {};
  const counters = [0, 0, 0];

  // Iterate the parsed docx as the source of section ORDER and PRESENCE —
  // definitions today drop heading-only chapters (those with no direct
  // paragraphs), and we still want them surfaced as chapter dividers in
  // review so H2 sub-sections aren't visually orphaned.
  //
  // Definition lookups by (level, headingText) carry per-block dynamic
  // bindings (outputKey) and `removed` flags. Sections marked removed by
  // the COE are skipped here.
  const defByHeading = new Map<string, import("../../templates/types").SectionSpec>();
  for (const s of definition.sections) {
    defByHeading.set(`${s.heading.level}|${s.heading.text}`, s);
  }

  // When parsedSections is empty (template binary unavailable), fall back
  // to definition order so something still renders.
  type WalkSection = {
    heading: { text: string; level: 1 | 2 | 3 };
    parsedBlocks: import("../../templates/parseDocxBlocks").ParsedDocxBlock[];
    defBlocks: import("../../templates/types").BlockSpec[];
  };
  const walk: WalkSection[] = [];
  if (parsedSections.length > 0) {
    for (const ps of parsedSections) {
      if (ps.synthetic) continue;
      const k = `${ps.heading.level}|${ps.heading.text}`;
      const def = defByHeading.get(k);
      if (def?.removed) continue;
      walk.push({
        heading: ps.heading,
        parsedBlocks: ps.blocks,
        defBlocks: def?.blocks ?? [],
      });
    }
  } else {
    for (const def of definition.sections) {
      if (def.removed) continue;
      walk.push({ heading: def.heading, parsedBlocks: [], defBlocks: def.blocks });
    }
  }

  for (const section of walk) {
    const lvl = section.heading.level;
    // If a deeper heading appears before any shallower parent (e.g. an H2
    // first thing in the doc), promote each empty parent counter to 1 so
    // we render "1.1" instead of "0.1".
    for (let i = 0; i < lvl - 1; i++) {
      if (counters[i]! === 0) counters[i] = 1;
    }
    counters[lvl - 1]!++;
    for (let i = lvl; i < counters.length; i++) counters[i] = 0;
    const num = counters.slice(0, lvl).join('.');

    // Bind dynamic blocks to parsed blocks by KIND, not by index. The
    // default-definition builder always sets dynamic block.index = 0, but
    // the actual table or first-paragraph might sit at a later position
    // in the docx. Walking parsed in order and matching dynamic blocks
    // against same-kind queues lets the table dynamic claim the parsed
    // table, leaving any preceding paragraphs to render as static.
    const dynamicProseQueue: import("../../templates/types").BlockSpec[] = [];
    const dynamicTableQueue: import("../../templates/types").BlockSpec[] = [];
    const explicitStaticByIndex = new Map<number, import("../../templates/types").BlockSpec>();
    for (const block of section.defBlocks) {
      if (block.removed) continue;
      if (block.kind === 'dynamic_table') dynamicTableQueue.push(block);
      else if (block.kind === 'dynamic_prose' || block.kind === 'dynamic_diagram')
        dynamicProseQueue.push(block);
      else if (block.kind === 'static') explicitStaticByIndex.set(block.index, block);
    }

    const keys: string[] = [];
    for (let i = 0; i < section.parsedBlocks.length; i++) {
      const parsedBlock = section.parsedBlocks[i]!;

      // 1. Definition explicitly marks this slot static — prefer the
      //    baked overrideContent (definition.json is authoritative);
      //    fall back to parsed docx content if the COE never set one.
      const explicitStatic = explicitStaticByIndex.get(parsedBlock.index);
      if (explicitStatic && explicitStatic.kind === 'static') {
        const fromOverride = staticOverrideToMarkdown(explicitStatic.overrideContent);
        const fromParsed = parsedBlockToMarkdown(parsedBlock);
        const md = fromOverride.trim().length > 0 ? fromOverride : fromParsed;
        if (md.trim().length === 0) {
          explicitStaticByIndex.delete(parsedBlock.index);
          continue;
        }
        const skey = `${STATIC_KEY_PREFIX}${explicitStatic.id}`;
        keys.push(skey);
        labels[skey] = section.heading.text;
        sectionNums[skey] = num;
        staticContent[skey] = md;
        explicitStaticByIndex.delete(parsedBlock.index);
        continue;
      }

      // 2. Try to match a same-kind dynamic block.
      const queue = parsedBlock.kind === 'table' ? dynamicTableQueue : dynamicProseQueue;
      const matched = queue.shift();
      if (matched && matched.kind !== 'static') {
        keys.push(matched.outputKey);
        labels[matched.outputKey] = section.heading.text;
        sectionNums[matched.outputKey] = num;
        continue;
      }

      // 3. No dynamic claim — render the parsed block as static. This
      //    keeps OLD definitions (which only persisted the dynamic
      //    anchor) usable: every other parsed block falls in here.
      const md = parsedBlockToMarkdown(parsedBlock);
      if (md.trim().length === 0) continue;
      const skey = `${STATIC_KEY_PREFIX}auto_${section.heading.level}_${section.heading.text}_${parsedBlock.index}`;
      keys.push(skey);
      labels[skey] = section.heading.text;
      sectionNums[skey] = num;
      staticContent[skey] = md;
    }

    // Any explicit static blocks beyond the parsed range — render from
    // overrideContent only (no parsed source available).
    for (const sBlock of explicitStaticByIndex.values()) {
      if (sBlock.kind !== 'static') continue;
      const md = staticOverrideToMarkdown(sBlock.overrideContent);
      if (md.trim().length === 0) continue;
      const skey = `${STATIC_KEY_PREFIX}${sBlock.id}`;
      keys.push(skey);
      labels[skey] = section.heading.text;
      sectionNums[skey] = num;
      staticContent[skey] = md;
    }

    // Any dynamic block whose kind didn't match a parsed block — surface
    // it anyway so LLM output isn't silently dropped (e.g. the docx
    // didn't have a table but the definition expects one).
    for (const remaining of [...dynamicTableQueue, ...dynamicProseQueue]) {
      if (remaining.kind === 'static') continue;
      keys.push(remaining.outputKey);
      labels[remaining.outputKey] = section.heading.text;
      sectionNums[remaining.outputKey] = num;
    }
    // Push every section, even heading-only ones (no blocks). The renderer
    // shows them as chapter dividers so the H1 above its H2 children
    // doesn't disappear from the body.
    groups.push({ title: section.heading.text, num, keys });
  }

  return {
    documentTitle: fallbackTitle,
    groups,
    labels,
    sectionNums,
    staticContent,
  };
}

/**
 * Pick the right schema:
 *   1. ADD/ASDD stages must wait for the active template — the legacy
 *      hardcoded ADD_GROUPS would otherwise flash on first paint with
 *      sections that don't match the COE's template.
 *   2. Other stage kinds use the legacy fallback synchronously.
 *
 * For ADD/ASDD we return an empty dynamic-schema sentinel while the load
 * is in flight. The editor renders a process-aware placeholder
 * (handled at the body) instead of generic legacy content.
 */
type EditorTemplateKind = "add" | "asdd";

function templateKindForEditorStage(stageKind: string | undefined): EditorTemplateKind | null {
  if (stageKind === "add" || stageKind === "pdd") return "add";
  if (stageKind === "asdd" || stageKind === "sdd") return "asdd";
  return null;
}

function emptyDynamicSchema(documentTitle: string): StageSchema {
  return {
    documentTitle,
    groups: [],
    labels: {},
    sectionNums: {},
    // Non-undefined `staticContent` flags this as a dynamic-schema shape so
    // the body's `isDynamicSchema` check is true while we're loading and
    // doesn't briefly fall into legacy renumbering branches.
    staticContent: {},
  };
}

type DynamicSchemaState = {
  tplKind: EditorTemplateKind;
  schema: StageSchema;
} | null;

export async function preloadDocumentEditorSchema(stageKind: string | undefined): Promise<void> {
  const tplKind = templateKindForEditorStage(stageKind);
  if (!tplKind) return;
  try {
    await loadActiveTemplateWithParsed(tplKind);
  } catch {
    // Preload is opportunistic. The mounted editor still handles the fallback path.
  }
}

function useEffectiveSchema(stage: StageDetail): StageSchema {
  const fallback = schemaFor(stage.kind);
  const tplKind = templateKindForEditorStage(stage.kind);
  const emptyDynamic = useMemo(
    () => emptyDynamicSchema(fallback.documentTitle),
    [fallback.documentTitle],
  );
  const [dynamic, setDynamic] = useState<DynamicSchemaState>(null);
  useEffect(() => {
    if (!tplKind) {
      setDynamic(null);
      return;
    }
    let cancelled = false;
    setDynamic(null);
    loadActiveTemplateWithParsed(tplKind)
      .then((result) => {
        if (cancelled) return;
        if (!result) {
          setDynamic(null);
          return;
        }
        // One-shot diagnostic: surface what the parser sees so we can
        // tell whether missing static cards are a parse problem or a
        // render problem. Visible only in browser dev tools.
        try {
          // eslint-disable-next-line no-console
          console.info(
            '[DocumentEditor] parsed template sections',
            result.parsedSections.map((s) => ({
              level: s.heading.level,
              text: s.heading.text,
              synthetic: s.synthetic ?? false,
              blocks: s.blocks.map((b) => ({
                index: b.index,
                kind: b.kind,
                preview: b.preview,
                textLen: b.text?.length ?? 0,
              })),
            })),
          );
        } catch {}
        const schema = schemaFromDefinition(
          result.active.definition,
          result.parsedSections,
          fallback.documentTitle,
        );
        if (schema.groups.length === 0) {
          setDynamic(null);
          return;
        }
        setDynamic({ tplKind, schema });
      })
      .catch(() => {
        // Template fetch failed — fall back to the empty dynamic schema
        // so the user sees a process-aware placeholder rather than wrong legacy
        // sections. A later remount or stage refresh will retry the fetch.
      });
    return () => {
      cancelled = true;
    };
  }, [tplKind, fallback.documentTitle]);
  if (tplKind) return dynamic?.tplKind === tplKind ? dynamic.schema : emptyDynamic;
  return fallback;
}

type Props = {
  stage: StageDetail;
  readOnly?: boolean;
  documentTitle?: string;
};

export function DocumentEditor({ stage, readOnly = false, documentTitle }: Props) {
  const schema = useEffectiveSchema(stage);
  const displayDocumentTitle = documentTitle?.trim() || schema.documentTitle;

  // Source of truth = per-section dict. Both the section-by-section flow
  // and the whole-doc editor derive from (and write back to) this map.
  // Static keys are seeded from the template definition so reviewers can
  // see the boilerplate inline; they're stripped on save.
  const [content, setContent] = useState<Record<string, string>>(() => ({
    ...(schema.staticContent ?? {}),
    ...normalize(stage.output?.content_json ?? {}, schema),
  }));

  // Per-section UI state.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [pendingEditKey, setPendingEditKey] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [sectionIndexHidden, setSectionIndexHidden] = useState(false);
  const [sectionSavedAt, setSectionSavedAt] = useState<
    Record<string, Date>
  >({});
  const [sectionSaving, setSectionSaving] = useState<Set<string>>(() => new Set());
  const [wordPreviewOpen, setWordPreviewOpen] = useState(false);
  const [wordPreviewBlob, setWordPreviewBlob] = useState<Blob | null>(null);
  const [wordPreviewLoading, setWordPreviewLoading] = useState(false);
  const [wordPreviewError, setWordPreviewError] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const dirtyRef = useRef(false);
  const sectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionSaveInFlightRef = useRef(false);
  const sectionSaveDrainRef = useRef<Promise<void> | null>(null);
  const persistedStaticKeysRef = useRef<Set<string>>(
    new Set(Object.keys(stage.output?.content_json ?? {}).filter(isStaticKey)),
  );
  const pendingSectionSaveRef = useRef<{
    nextDict: Record<string, string>;
    key: string;
  } | null>(null);

  // Drop pending autosave timers if the editor unmounts mid-debounce so a
  // lazy-loaded reload can't fire setState into a dead component tree.
  useEffect(() => {
    return () => {
      if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
      if (editStartTimerRef.current) clearTimeout(editStartTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (idleWindow.requestIdleCallback) {
      const id = idleWindow.requestIdleCallback(preloadSectionEditorAssets, { timeout: 1200 });
      return () => idleWindow.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(preloadSectionEditorAssets, 500);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    persistedStaticKeysRef.current = new Set(
      Object.keys(stage.output?.content_json ?? {}).filter(isStaticKey),
    );
  }, [stage.id, stage.output?.id, stage.output?.version]);

  // Pre-resolved content: image:// URLs replaced with signed bucket download URLs.
  const [resolvedContent, setResolvedContent] = useState(content);
  useEffect(() => {
    let cancelled = false;
    const combined = Object.values(content).join('\n');
    if (!combined.includes('image://')) {
      setResolvedContent(content);
      return;
    }
    Promise.all(
      Object.entries(content).map(async ([k, v]) => [k, await resolveImageUrlsInMarkdownAsync(v)] as const)
    )
      .then((entries) => {
        if (!cancelled) setResolvedContent(Object.fromEntries(entries));
      })
      .catch((err) => console.error('[DocumentEditor] image resolution failed', err));
    return () => {
      cancelled = true;
    };
  }, [content]);

  // Re-sync when the stage prop changes (e.g. new output arrives after stream).
  // Only resets state when the user hasn't typed anything local — otherwise
  // we'd stomp on in-flight edits.
  useEffect(() => {
    const staticSeed = schema.staticContent ?? {};
    if (!dirtyRef.current) {
      const dict = {
        ...staticSeed,
        ...normalize(stage.output?.content_json ?? {}, schema),
      };
      setContent(dict);
    } else if (Object.keys(staticSeed).length > 0) {
      setContent((prev) => ({ ...prev, ...staticSeed }));
    }
  }, [stage.output?.id, stage.output?.version, schema]);

  // Compute visible group numbers and cascade to H2/H3 section numbers.
  // When a group is entirely hidden (e.g. ixp_taxonomy empty → group 7 gone),
  // subsequent groups renumber sequentially so the document stays contiguous.
  //
  // Dynamic templates (schema built from definition.json) come with stable
  // outline numbers — every section is its own group, including H2/H3
  // sub-sections, so the legacy renumbering would wrongly squash a sub-
  // section like "1.1" into the second group's slot ("2"). When schema came
  // from a TemplateDefinition, we pass through schema.sectionNums verbatim.
  const isDynamicSchema = schema.staticContent != null;
  const { displayGroupNums, dynamicGroupNums, dynamicSectionNums, dynamicDividerNums } = useMemo(() => {
    const groupVisible = (g: typeof schema.groups[0]) =>
      g.keys.length === 0 ||
      g.keys.some((key) => {
        const value = content[key] ?? "";
        if (isDeletedSectionValue(value)) return false;
        if (isStaticKey(key) && value.trim().length === 0) return false;
        return !DROP_WHEN_EMPTY.has(key) || value.trim().length > 0;
      });

    // Sequential visible group number (only for groups that carry a static num)
    const gNums: Record<string, number> = {};
    let counter = 0;
    for (const g of schema.groups) {
      if (g.num == null || !groupVisible(g)) continue;
      // For dynamic schemas, only top-level (H1, no dot) groups get a
      // sequential header number — sub-section groups keep their
      // template-defined num like "1.1" verbatim.
      if (isDynamicSchema && g.num.includes(".")) continue;
      gNums[g.title] = ++counter;
    }

    // key → owning group lookup
    const keyToGroup: Record<string, typeof schema.groups[0]> = {};
    for (const g of schema.groups) {
      for (const key of g.keys) keyToGroup[key] = g;
    }

    const sectNums: Record<string, string> = {};
    const dynamicGroupNums: Record<string, string> = {};
    if (isDynamicSchema) {
      // Dynamic template: recompute outline numbers from the visible groups
      // so a reviewer-deleted section disappears and later sections close
      // the numbering gap (1, 2, 3... / 6.3.1, 6.3.2...).
      const counters = [0, 0, 0, 0, 0, 0];
      for (const g of schema.groups) {
        if (!groupVisible(g)) continue;
        const original = g.num ?? "1";
        const level = Math.min(Math.max(original.split(".").length, 1), counters.length);
        for (let i = 0; i < level - 1; i++) {
          if (counters[i]! === 0) counters[i] = 1;
        }
        counters[level - 1]!++;
        for (let i = level; i < counters.length; i++) counters[i] = 0;
        const nextNum = counters.slice(0, level).join(".");
        dynamicGroupNums[groupRenderKey(g)] = nextNum;
        for (const key of g.keys) sectNums[key] = nextNum;
      }
    } else {
      // Legacy ADD path: strip old leading group digit, attach new one.
      for (const [key, origNum] of Object.entries(schema.sectionNums ?? {})) {
        const g = keyToGroup[key];
        if (!g) continue;
        const gNum = gNums[g.title];
        if (gNum == null) continue;
        const dot = origNum.indexOf(".");
        sectNums[key] = dot >= 0 ? `${gNum}${origNum.slice(dot)}` : String(gNum);
      }
    }

    // Dynamic divider numbers (e.g. "6.3" → new group num + ".3")
    const divNums: Record<string, string> = {};
    for (const [key, div] of Object.entries(SECTION_DIVIDERS)) {
      const g = keyToGroup[key];
      if (!g) continue;
      const gNum = gNums[g.title];
      if (gNum == null) continue;
      const dot = div.num.indexOf(".");
      divNums[key] = dot >= 0 ? `${gNum}${div.num.slice(dot)}` : String(gNum);
    }

    return { displayGroupNums: gNums, dynamicGroupNums, dynamicSectionNums: sectNums, dynamicDividerNums: divNums };
  }, [schema, content]);

  // ------------------- Per-section save ---------------------------------

  function persistableContentDict(
    nextDict: Record<string, string>,
    keyForStatus: string,
  ): Record<string, string> {
    const staticKeysToKeep = new Set(persistedStaticKeysRef.current);
    if (isStaticKey(keyForStatus)) {
      staticKeysToKeep.add(keyForStatus);
      const owningGroup = schema.groups.find((group) => group.keys.includes(keyForStatus));
      for (const groupKey of owningGroup?.keys ?? []) {
        if (isStaticKey(groupKey)) staticKeysToKeep.add(groupKey);
      }
    }

    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(nextDict)) {
      if (!isStaticKey(key) || staticKeysToKeep.has(key)) {
        out[key] = value;
      }
    }
    return out;
  }

  async function saveSectionDict(
    nextDict: Record<string, string>,
    keyForStatus: string,
  ): Promise<boolean> {
    setSectionSaving((prev) => new Set(prev).add(keyForStatus));
    setError(null);
    try {
      const persistable = persistableContentDict(nextDict, keyForStatus);
      await saveStageOutput(stage.id, persistable);
      for (const key of Object.keys(persistable)) {
        if (isStaticKey(key)) persistedStaticKeysRef.current.add(key);
      }
      setSectionSavedAt((prev) => ({ ...prev, [keyForStatus]: new Date() }));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSectionSaving((prev) => {
        const n = new Set(prev);
        n.delete(keyForStatus);
        return n;
      });
    }
  }

  async function queueLatestSectionSave(
    nextDict: Record<string, string>,
    keyForStatus: string,
  ): Promise<void> {
    pendingSectionSaveRef.current = { nextDict, key: keyForStatus };
    if (!sectionSaveInFlightRef.current) {
      sectionSaveDrainRef.current = drainSectionSaveQueue();
    }
    return sectionSaveDrainRef.current ?? Promise.resolve();
  }

  async function drainSectionSaveQueue(): Promise<void> {
    sectionSaveInFlightRef.current = true;
    let lastSaveSucceeded = false;
    try {
      while (pendingSectionSaveRef.current) {
        const pending = pendingSectionSaveRef.current;
        pendingSectionSaveRef.current = null;
        lastSaveSucceeded = await saveSectionDict(pending.nextDict, pending.key);
      }
      if (lastSaveSucceeded) {
        dirtyRef.current = false;
        setIsDirty(false);
      }
    } finally {
      sectionSaveInFlightRef.current = false;
      sectionSaveDrainRef.current = null;
    }
  }

  function onSectionEditChange(key: string, next: string) {
    if (readOnly) return;
    dirtyRef.current = true;
    setIsDirty(true);
    setEditingDraft(next);
    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    sectionTimerRef.current = setTimeout(() => {
      const nextDict = { ...content, [key]: next };
      setContent(nextDict);
      void queueLatestSectionSave(nextDict, key);
    }, 1500);
  }

  function openEditingSection(key: string) {
    setEditingKey(key);
    setEditingDraft(content[key] ?? "");
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev;
      const n = new Set(prev);
      n.delete(key);
      return n;
    });
  }

  function startEditing(key: string) {
    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    if (editStartTimerRef.current) clearTimeout(editStartTimerRef.current);
    preloadSectionEditorAssets();

    const shouldStageEditorOpen = !sectionIndexHidden && editingKey == null && pendingEditKey == null;
    if (!shouldStageEditorOpen) {
      setPendingEditKey(null);
      openEditingSection(key);
      return;
    }

    setPendingEditKey(key);
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev;
      const n = new Set(prev);
      n.delete(key);
      return n;
    });
    editStartTimerRef.current = setTimeout(() => {
      setPendingEditKey(null);
      openEditingSection(key);
    }, EDITOR_FOCUS_DELAY_MS);
  }

  async function deleteSection(key: string, label: string) {
    if (readOnly) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        isStaticKey(key)
          ? `Delete template text "${label}" from this draft? It will be hidden in review and saved as a template-text override.`
          : `Delete "${label}" from this draft? It will be hidden in review and removed from the exported document.`,
      )
    ) {
      return;
    }

    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    if (editStartTimerRef.current) clearTimeout(editStartTimerRef.current);

    const nextDict = { ...content, [key]: DELETED_SECTION_MARKER };
    const preambleKey = PREAMBLE_FOR[key];
    if (preambleKey) nextDict[preambleKey] = DELETED_SECTION_MARKER;

    const owningGroup = schema.groups.find((g) => g.keys.includes(key));
    const nonPreambleKeys = owningGroup?.keys.filter((k) => !k.endsWith("_preamble")) ?? [];
    if (owningGroup?.introKey && nonPreambleKeys.length === 1) {
      nextDict[owningGroup.introKey] = DELETED_SECTION_MARKER;
    }

    setContent(nextDict);
    setCollapsed((prev) => {
      const n = new Set(prev);
      n.delete(key);
      return n;
    });
    setEditingKey(null);
    setPendingEditKey(null);
    setEditingDraft("");
    dirtyRef.current = true;
    setIsDirty(true);
    await queueLatestSectionSave(nextDict, key);
  }

  function cancelEditing() {
    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    if (editStartTimerRef.current) clearTimeout(editStartTimerRef.current);
    // Revert to the last persisted section text — `content[key]` is the
    // source of truth; the draft is a pending buffer only.
    setEditingKey(null);
    setPendingEditKey(null);
    setEditingDraft("");
  }

  async function saveEditingSection() {
    if (editingKey == null) return;
    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    const key = editingKey;
    const nextDict = { ...content, [key]: editingDraft };
    setContent(nextDict);
    setEditingKey(null);
    await queueLatestSectionSave(nextDict, key);
  }

  async function openWordPreview() {
    setWordPreviewOpen(true);
    setWordPreviewBlob(null);
    setWordPreviewError(null);
    setWordPreviewLoading(true);

    try {
      if (sectionTimerRef.current) {
        clearTimeout(sectionTimerRef.current);
        sectionTimerRef.current = null;
      }
      if (editStartTimerRef.current) {
        clearTimeout(editStartTimerRef.current);
        editStartTimerRef.current = null;
      }

      let previewContent = content;
      let keyForPreviewSave = "";
      if (editingKey != null) {
        const key = editingKey;
        keyForPreviewSave = key;
        previewContent = { ...content, [key]: editingDraft };
        setContent(previewContent);
        setEditingKey(null);
        setPendingEditKey(null);
        await queueLatestSectionSave(previewContent, key);
      } else if (sectionSaveDrainRef.current) {
        await sectionSaveDrainRef.current;
      }

      const orderedKeys = schema.groups.flatMap((group) => group.keys);
      const input = buildStageDocxInputFromContent({
        kind: stage.kind,
        content: persistableContentDict(previewContent, keyForPreviewSave),
        documentTitle: displayDocumentTitle,
        processName: processNameFromDocumentTitle(displayDocumentTitle),
        orderedKeys,
      });
      const blob = await buildStageDocx(input);
      setWordPreviewBlob(blob);
    } catch (e) {
      setWordPreviewError(e instanceof Error ? e.message : String(e));
    } finally {
      setWordPreviewLoading(false);
    }
  }

  function toggleCollapsed(key: string) {
    setCollapsed((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  const headerStatus = readOnly
    ? stage.status === "approved" ? "Read-only (approved)" : "Preview"
    : error
      ? "Save failed"
    : pendingEditKey
      ? "Opening editor"
    : editingKey
      ? "Editing section"
      : isDirty
        ? "Autosaving…"
        : "View mode";

  // Aggregate gaps + placeholders across every section for the header
  // health summary. Re-runs only when the saved stage output changes;
  // edits in flight don't update it (intentional — the badge reflects
  // what's persisted, not the dirty in-memory state).
  const docHealth = useMemo(() => {
    const json = stage.output?.content_json ?? {};
    let gaps = 0;
    let placeholders = 0;
    for (const val of Object.values(json)) {
      if (typeof val !== "string") continue;
      if (isDeletedSectionValue(val)) continue;
      const c = countSectionIssues(val);
      gaps += c.gaps;
      placeholders += c.placeholders;
    }
    return { gaps, placeholders };
  }, [stage.output?.id, stage.output?.version]);
  const allClear = docHealth.gaps === 0 && docHealth.placeholders === 0;
  const visibleGroups = useMemo(() => {
    return schema.groups
      .map((group) => {
        const visibleKeys = group.keys.filter(
          (key) => {
            const value = content[key] ?? "";
            if (isDeletedSectionValue(value)) return false;
            // Hide static cards whose source-of-truth content is empty
            // (e.g. blank paragraphs in the template). Better to omit
            // them than to render a card with a "no content" placeholder.
            if (isStaticKey(key) && value.trim().length === 0) {
              return false;
            }
            return !DROP_WHEN_EMPTY.has(key) || value.trim().length > 0;
          },
        );
        // Template-sourced static blocks don't contribute to completion / gap
        // counts that measure LLM-authored work, even though reviewers may edit
        // or delete them.
        const sectionKeys = visibleKeys.filter(
          (key) => !key.endsWith("_preamble") && !isStaticKey(key),
        );
        let gaps = 0;
        let placeholders = 0;
        let completed = 0;
        for (const key of sectionKeys) {
          const value = content[key] ?? "";
          const issues = countSectionIssues(value);
          gaps += issues.gaps;
          placeholders += issues.placeholders;
          if (value.trim().length > 0 && issues.gaps === 0 && issues.placeholders === 0) {
            completed += 1;
          }
        }
        return { group, visibleKeys, sectionKeys, gaps, placeholders, completed };
      })
      // Dynamic schemas keep heading-only groups (chapters with no direct
      // blocks, only sub-sections beneath them) so the H1 stays visible
      // above its H2 children. A section whose own cards were deleted is
      // dropped so numbering can close the gap.
      .filter((item) =>
        isDynamicSchema
          ? item.visibleKeys.length > 0 || item.group.keys.length === 0
          : item.visibleKeys.length > 0,
      );
  }, [schema, content, isDynamicSchema]);
  const totalSections = visibleGroups.reduce(
    (sum, item) => sum + item.sectionKeys.length,
    0,
  );
  const completedSections = visibleGroups.reduce(
    (sum, item) => sum + item.completed,
    0,
  );
  const completionPct =
    totalSections > 0 ? Math.round((completedSections / totalSections) * 100) : 0;
  const attentionTotal = docHealth.gaps + docHealth.placeholders;
  const sectionIndexAutoHidden = editingKey != null || pendingEditKey != null;
  const showSectionIndex = !sectionIndexHidden && !sectionIndexAutoHidden;

  return (
    <>
    <div className="rounded-lg border border-line2 bg-gradient-to-br from-uipath-cloud/90 via-surface to-uipath-cloud/50 p-4 shadow-card sm:p-5">
      <div className="mb-4 overflow-hidden rounded-lg border border-line2 bg-surface/95 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line2 bg-gradient-to-r from-uipath-ink via-uipath-ink to-uipath-navyLight px-5 py-4 text-white">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3
                className="truncate text-sm font-semibold uppercase tracking-[0.18em] text-white/90"
                title={displayDocumentTitle}
              >
                {displayDocumentTitle}
              </h3>
              {allClear ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-uipath-success/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-uipath-success" />
                  All clear
                </span>
              ) : (
                <>
                  {docHealth.gaps > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-uipath-danger/20 px-2 py-0.5 text-[10px] font-semibold text-red-100">
                      <span className="h-1.5 w-1.5 rounded-full bg-uipath-danger" />
                      {docHealth.gaps} gap{docHealth.gaps !== 1 ? "s" : ""}
                    </span>
                  )}
                  {docHealth.placeholders > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-uipath-warning/20 px-2 py-0.5 text-[10px] font-semibold text-amber-100">
                      <span className="h-1.5 w-1.5 rounded-full bg-uipath-warning" />
                      {docHealth.placeholders} TBD
                    </span>
                  )}
                </>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-white/60">
              <span>{completedSections}/{totalSections} sections complete</span>
              <span className="hidden h-1 w-1 rounded-full bg-white/30 sm:inline-block" />
              <span>{attentionTotal} item{attentionTotal !== 1 ? "s" : ""} need attention</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => void openWordPreview()}
              disabled={wordPreviewLoading}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:border-uipath-orange hover:text-uipath-orange disabled:cursor-not-allowed disabled:opacity-55"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="h-3.5 w-3.5"
                aria-hidden
              >
                <path d="M4.5 2.75A1.75 1.75 0 0 1 6.25 1h5.69c.464 0 .909.184 1.237.513l2.31 2.31c.329.328.513.773.513 1.237v3.69a.75.75 0 0 1-1.5 0V5.5h-2.25A1.75 1.75 0 0 1 10.5 3.75V2.5H6.25a.25.25 0 0 0-.25.25v14.5c0 .138.112.25.25.25h3.5a.75.75 0 0 1 0 1.5h-3.5a1.75 1.75 0 0 1-1.75-1.75V2.75Z" />
                <path d="M12.25 2.81v.94c0 .138.112.25.25.25h.94l-1.19-1.19ZM14 10.5a3.5 3.5 0 1 0 2.17 6.25l1.54 1.54a.75.75 0 0 0 1.06-1.06l-1.54-1.54A3.5 3.5 0 0 0 14 10.5Zm-2 3.5a2 2 0 1 1 4 0 2 2 0 0 1-4 0Z" />
              </svg>
              {wordPreviewLoading ? "Preparing..." : "Preview Word"}
            </button>
            {sectionIndexAutoHidden ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-white/55">
                <IndexPanelIcon className="h-3.5 w-3.5" />
                Index hidden
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setSectionIndexHidden((hidden) => !hidden)}
                aria-pressed={!sectionIndexHidden}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:border-uipath-orange hover:text-uipath-orange"
              >
                <IndexPanelIcon className="h-3.5 w-3.5" />
                {sectionIndexHidden ? "Show index" : "Hide index"}
              </button>
            )}
            <a
              href={stageDocxUrl(stage.id)}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold text-white transition hover:border-uipath-orange hover:text-uipath-orange"
              download
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5" aria-hidden>
                <path d="M10.75 2.75a.75.75 0 00-1.5 0v8.614L6.295 8.235a.75.75 0 10-1.09 1.03l4.25 4.5a.75.75 0 001.09 0l4.25-4.5a.75.75 0 00-1.09-1.03l-2.955 3.129V2.75z" />
                <path d="M3.5 12.75a.75.75 0 00-1.5 0v2.5A2.75 2.75 0 004.75 18h10.5A2.75 2.75 0 0018 15.25v-2.5a.75.75 0 00-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5z" />
              </svg>
              {stage.kind === "asdd" || stage.kind === "sdd" ? "Download ASDD" : "Download ADD"}
            </a>
            <div className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded ${
              headerStatus === "View mode" || headerStatus === "Preview" || headerStatus === "Read-only (approved)"
                ? "text-white/65"
              : headerStatus.startsWith("Saved")
                  ? "text-emerald-100 bg-emerald-400/15"
                  : headerStatus === "Autosaving…"
                    ? "text-uipath-orange animate-pulse"
                    : "text-white/65"
            }`}>
              {isDirty && !readOnly && (
                <span className="h-1.5 w-1.5 rounded-full bg-uipath-orange animate-pulse shrink-0" title="Unsaved changes" />
              )}
              {headerStatus}
            </div>
          </div>
        </div>
        <div className="h-1 bg-line2">
          <div
            className="h-full bg-uipath-orange transition-all duration-500"
            style={{ width: `${completionPct}%` }}
          />
        </div>
      </div>

      {error && (
        <div className="mb-3 rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
          {error}
        </div>
      )}

      <div
        className={`document-editor-layout ${
          showSectionIndex
            ? "document-editor-layout--with-index"
            : "document-editor-layout--without-index"
        }`}
      >
        <aside
          className={`document-editor-index ${
            showSectionIndex
              ? "document-editor-index--visible"
              : "document-editor-index--hidden"
          }`}
          aria-hidden={!showSectionIndex}
        >
          <div className="document-editor-index-inner rounded-lg border border-line2 bg-surface/95 p-3 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-uipath-muted">
                Section Index
              </span>
              <span className="rounded-full bg-uipath-cloud px-2 py-0.5 text-[10px] font-semibold text-uipath-muted">
                {visibleGroups.length}
              </span>
            </div>
            <nav className="space-y-1">
              {visibleGroups
                // The index is a chapter list — show only top-level (H1)
                // entries. Sub-sections still render in the body but
                // crowd the index with 1.1, 1.2, 3.1 noise.
                .filter(({ group }) =>
                  isDynamicSchema ? !(group.num ?? "").includes(".") : true,
                )
                .map(({ group, gaps, placeholders }) => {
                const groupNum = isDynamicSchema
                  ? dynamicGroupNums[groupRenderKey(group)] ?? group.num
                  : displayGroupNums[group.title]?.toString();
                const issueCount = gaps + placeholders;
                const groupId = documentGroupId(group.title);
                return (
                  <a
                    key={`${group.num ?? ""}|${group.title}`}
                    href={documentGroupHref(groupId)}
                    tabIndex={showSectionIndex ? undefined : -1}
                    className="group flex items-center gap-2 rounded-md px-2 py-2 text-xs text-uipath-muted transition hover:bg-uipath-orangeSoft/40 hover:text-uipath-ink"
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-uipath-cloud text-[10px] font-bold text-uipath-orange group-hover:bg-uipath-orange group-hover:text-white">
                      {groupNum ?? "-"}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-semibold">{group.title}</span>
                    {issueCount > 0 && (
                      <span className="rounded-full bg-uipath-warning/15 px-1.5 py-0.5 text-[9px] font-bold text-uipath-warning">
                        {issueCount}
                      </span>
                    )}
                  </a>
                );
              })}
            </nav>
          </div>
        </aside>

        <div className="min-w-0 space-y-6">
          {isDynamicSchema && schema.groups.length === 0 && (
            <div className="flex items-center justify-center rounded-lg border border-dashed border-uipath-line bg-surface px-4 py-12 text-sm text-uipath-muted">
              Preparing review for {displayDocumentTitle}…
            </div>
          )}
          {visibleGroups.map(({ group, visibleKeys, gaps, placeholders, completed, sectionKeys }) => {
            // Chapter dividers — H1s with no direct blocks (only H2/H3
            // children below them) show as a slim header band so the
            // outline stays visible without an empty progress card.
            const isChapterOnly = isDynamicSchema && visibleKeys.length === 0;
            return (
            <section
              key={`${group.num ?? ""}|${group.title}`}
              id={documentGroupId(group.title)}
              className="scroll-mt-28"
            >
              <div className={`mb-3 overflow-hidden rounded-lg border border-line2 bg-surface shadow-sm ${isChapterOnly ? "" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-uipath-orange px-4 py-3">
                  <div className="min-w-0">
                    <h4 className="truncate text-xs font-bold uppercase tracking-[0.18em] text-uipath-muted">
                      {isDynamicSchema ? (
                        (dynamicGroupNums[groupRenderKey(group)] ?? group.num) && (
                          <span className="mr-1.5 text-uipath-orange">
                            {dynamicGroupNums[groupRenderKey(group)] ?? group.num}
                          </span>
                        )
                      ) : (
                        displayGroupNums[group.title] != null && (
                          <span className="mr-1.5 text-uipath-orange">{displayGroupNums[group.title]}.</span>
                        )
                      )}
                      {group.title}
                    </h4>
                    {!isChapterOnly && (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-uipath-muted/80">
                        <span>{completed}/{sectionKeys.length} complete</span>
                        {(gaps > 0 || placeholders > 0) && (
                          <>
                            {gaps > 0 && <span>{gaps} gap{gaps !== 1 ? "s" : ""}</span>}
                            {placeholders > 0 && <span>{placeholders} TBD</span>}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  {!isChapterOnly && (
                    <div className="h-2 w-28 overflow-hidden rounded-full bg-uipath-cloud">
                      <div
                        className="h-full rounded-full bg-uipath-orange"
                        style={{
                          width: sectionKeys.length
                            ? `${Math.round((completed / sectionKeys.length) * 100)}%`
                            : "0%",
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
              {/* Group-level intro paragraph (H1 text before first H2) */}
              {group.introKey &&
                (content[group.introKey] ?? "").trim().length > 0 &&
                !isDeletedSectionValue(content[group.introKey]) &&
                (() => {
                const introKey = group.introKey!;
                const resolvedIntro = prepareMarkdownForPreview(resolvedContent[introKey] ?? content[introKey] ?? "");
                const isIntroEditing = editingKey === introKey;
                const introSaving = sectionSaving.has(introKey);
                const introSavedAt = sectionSavedAt[introKey];
                return (
                  <div className="mb-4 overflow-hidden rounded-lg border border-line2 bg-surface shadow-sm">
                    <div className="flex items-center justify-between border-l-4 border-l-uipath-orange/40 border-b border-line2 bg-uipath-cloud/30 px-4 py-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted/70">
                        Section Overview
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-uipath-muted">
                          {introSaving ? "Saving…" : introSavedAt ? `Saved ${introSavedAt.toLocaleTimeString()}` : ""}
                        </span>
                        {!readOnly && !isIntroEditing && (
                          <button
                            type="button"
                            onClick={() => startEditing(introKey)}
                            title="Edit section overview"
                            className="inline-flex items-center justify-center w-6 h-6 rounded text-uipath-muted hover:text-uipath-orange hover:bg-uipath-orangeSoft/40 transition-colors"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5" aria-hidden>
                              <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
                            </svg>
                          </button>
                        )}
                        {isIntroEditing && (
                          <>
                            <button type="button" onClick={() => void saveEditingSection()} className="btn-primary text-[11px]">Save</button>
                            <button type="button" onClick={cancelEditing} className="btn-ghost text-[11px]">Cancel</button>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="px-5 py-4">
                      {isIntroEditing ? (
                        <div className="document-section-editor-shell">
                          <SectionEditor
                            value={editingDraft}
                            onChange={(v) => onSectionEditChange(introKey, v)}
                            height={140}
                          />
                        </div>
                      ) : (
                        <div className="prose prose-sm dark:prose-invert max-w-none streamdown-live">
                          <Streamdown parseIncompleteMarkdown urlTransform={previewUrlTransform} components={markdownPreviewComponents}>
                            {rewriteImageUrlsForRender(resolvedIntro)}
                          </Streamdown>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
              <div className="space-y-4">
                {visibleKeys
                  // Preamble keys are rendered inside their parent's card — skip as standalone
                  .filter((key) => !key.endsWith("_preamble"))
                  .map((key) => {
                  const isStatic = isStaticKey(key);
                  // Dynamic schemas put the section number on the group
                  // header — repeating it on every card would just be noise
                  // since each card belongs to exactly one section.
                  const secNum = isDynamicSchema
                    ? undefined
                    : (dynamicSectionNums[key] ?? schema.sectionNums?.[key]);
                  const label = schema.labels[key] ?? key;
                  const isCollapsed = collapsed.has(key);
                  const isEditing = editingKey === key;
                  const saving = sectionSaving.has(key);
                  const savedAt = sectionSavedAt[key];
                  const body = resolvedContent[key] ?? content[key] ?? "";
                  const resolvedBody = prepareMarkdownForPreview(
                    body.trim().length > 0 ? body : "_Not yet drafted._",
                  );

                  // Preamble intro sub-section (if this section has one)
                  const preambleKey = PREAMBLE_FOR[key];
                  const preambleBody = preambleKey ? (resolvedContent[preambleKey] ?? content[preambleKey] ?? "") : "";
                  const resolvedPreamble = preambleKey
                    ? prepareMarkdownForPreview(
                        preambleBody.trim().length > 0 ? preambleBody : "_No introduction text._",
                      )
                    : "";
                  const isPreambleEditing = editingKey === preambleKey;
                  const preambleSaving = preambleKey ? sectionSaving.has(preambleKey) : false;
                  const preambleSavedAt = preambleKey ? sectionSavedAt[preambleKey] : undefined;

                  const anyEditing = isEditing || isPreambleEditing;

                  // Sub-group divider (e.g. "6.3 Business Requirements")
                  const divider = SECTION_DIVIDERS[key];

                  return (
                    <div key={key}>
                      {/* Sub-group structural divider */}
                      {divider && (
                        <div className="flex items-center gap-2 pt-2 pb-1 px-1">
                          <span className="text-[11px] font-bold font-mono text-uipath-orange/70">{dynamicDividerNums[key] ?? divider.num}</span>
                          <span className="text-[11px] font-bold uppercase tracking-wider text-uipath-muted">{divider.title}</span>
                          <div className="flex-1 h-px bg-uipath-line" />
                        </div>
                      )}

                      <div className="overflow-hidden rounded-lg border border-line2 bg-surface shadow-sm">
                        {/* ── Card header ── */}
                        <div className="flex items-center justify-between gap-3 border-b border-line2 bg-gradient-to-r from-uipath-cloud/45 to-transparent px-4 py-3">
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => toggleCollapsed(key)}
                              className="flex items-center gap-2 text-left min-w-0"
                            >
                              {/* SVG chevron — cleaner than unicode ▸/▾ */}
                              <svg
                                xmlns="http://www.w3.org/2000/svg"
                                viewBox="0 0 20 20"
                                fill="currentColor"
                                className={`w-3.5 h-3.5 shrink-0 text-uipath-muted transition-transform duration-150 ${isCollapsed ? "" : "rotate-90"}`}
                                aria-hidden
                              >
                                <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                              </svg>
                              <span className="text-xs font-semibold uppercase tracking-[0.14em] text-uipath-muted truncate">
                                {secNum && (
                                  <span className="mr-1.5 text-[11px] font-bold text-uipath-orange not-uppercase font-mono">
                                    {secNum}
                                  </span>
                                )}
                                {label}
                              </span>
                            </button>
                            {!isStatic && !readOnly && <IssueBadge text={body} onClick={() => startEditing(key)} />}
                            {!isStatic && readOnly && <IssueBadge text={body} />}
                            {isStatic && (
                              <span className="rounded-full border border-uipath-navy/30 bg-uipath-navy/5 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-uipath-navy">
                                Template
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] text-uipath-muted">
                              {saving ? "Saving…" : savedAt ? `Saved ${savedAt.toLocaleTimeString()}` : ""}
                            </span>
                            {!readOnly && !anyEditing && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => startEditing(key)}
                                  aria-label={`Edit ${label}`}
                                  title="Edit section"
                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md text-uipath-muted hover:text-uipath-orange hover:bg-uipath-orangeSoft/40 transition-colors"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4" aria-hidden>
                                    <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void deleteSection(key, label)}
                                  aria-label={`Delete ${label}`}
                                  title="Delete section"
                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md text-uipath-muted hover:text-uipath-danger hover:bg-uipath-danger/10 transition-colors"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4" aria-hidden>
                                    <path fillRule="evenodd" d="M8.75 1A2.75 2.75 0 006 3.75V4H3.75a.75.75 0 000 1.5h.3l.8 10.403A3 3 0 007.842 18h4.316a3 3 0 002.991-2.097l.8-10.403h.301a.75.75 0 000-1.5H14v-.25A2.75 2.75 0 0011.25 1h-2.5zM7.5 4v-.25c0-.69.56-1.25 1.25-1.25h2.5c.69 0 1.25.56 1.25 1.25V4h-5zm1 4.25a.75.75 0 011.5 0v6a.75.75 0 01-1.5 0v-6zm3.5-.75a.75.75 0 00-.75.75v6a.75.75 0 001.5 0v-6A.75.75 0 0012 7.5z" clipRule="evenodd" />
                                  </svg>
                                </button>
                              </>
                            )}
                            {anyEditing && (
                              <>
                                <button type="button" onClick={() => void saveEditingSection()} className="btn-primary text-[11px]">Save</button>
                                <button type="button" onClick={cancelEditing} className="btn-ghost text-[11px]">Cancel</button>
                              </>
                            )}
                          </div>
                        </div>

                        {!isCollapsed && (
                          <>
                            {/* ── Preamble intro sub-section ── */}
                            {preambleKey && (
                              <div className="border-b border-line2 bg-uipath-cloud/20">
                                <div className="flex items-center justify-between px-5 py-2">
                                  <span className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted/70">
                                    Introduction
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <span className="text-[11px] text-uipath-muted">
                                      {preambleSaving ? "Saving…" : preambleSavedAt ? `Saved ${preambleSavedAt.toLocaleTimeString()}` : ""}
                                    </span>
                                    {!readOnly && !isPreambleEditing && (
                                      <button
                                        type="button"
                                        onClick={() => startEditing(preambleKey)}
                                        title="Edit introduction"
                                        className="inline-flex items-center justify-center w-6 h-6 rounded text-uipath-muted hover:text-uipath-orange hover:bg-uipath-orangeSoft/40 transition-colors"
                                      >
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5" aria-hidden>
                                          <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
                                        </svg>
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <div className="px-5 pb-4">
                                  {isPreambleEditing ? (
                                    <div className="document-section-editor-shell">
                                      <SectionEditor
                                        value={editingDraft}
                                        onChange={(v) => onSectionEditChange(preambleKey, v)}
                                        height={180}
                                      />
                                    </div>
                                  ) : (
                                    <div className="prose prose-sm dark:prose-invert max-w-none streamdown-live">
                                      <Streamdown parseIncompleteMarkdown urlTransform={previewUrlTransform} components={markdownPreviewComponents}>
                                        {rewriteImageUrlsForRender(resolvedPreamble)}
                                      </Streamdown>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* ── Main section content ── */}
                            <div className="px-5 py-6">
                              {isEditing ? (
                                <div className="document-section-editor-shell">
                                  <SectionEditor
                                    value={editingDraft}
                                    onChange={(v) => onSectionEditChange(key, v)}
                                    height={360}
                                  />
                                </div>
                              ) : (
                                <div className="prose prose-sm dark:prose-invert max-w-none prose-headings:text-uipath-ink prose-p:leading-7 prose-li:my-1 prose-ul:my-3 streamdown-live">
                                  <Streamdown parseIncompleteMarkdown urlTransform={previewUrlTransform} components={markdownPreviewComponents}>
                                    {rewriteImageUrlsForRender(resolvedBody)}
                                  </Streamdown>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            );
          })}
        </div>

      </div>
    </div>
    <DocxPreviewModal
      open={wordPreviewOpen}
      title={displayDocumentTitle}
      blob={wordPreviewBlob}
      loading={wordPreviewLoading}
      error={wordPreviewError}
      onClose={() => setWordPreviewOpen(false)}
    />
    </>
  );
}

function normalize(
  obj: Record<string, unknown>,
  schema: StageSchema,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(schema.labels)) {
    const hasStoredValue = Object.prototype.hasOwnProperty.call(obj, key);
    // Template-sourced blocks seed from schema.staticContent, but reviewer
    // edits/deletions are persisted in content_json and should override that
    // seed on refresh.
    if (isStaticKey(key) && !hasStoredValue) continue;
    const v = obj[key];
    out[key] = typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);
  }
  return out;
}

function documentGroupId(title: string): string {
  return `doc-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")}`;
}

function documentGroupHref(id: string): string {
  if (typeof window === "undefined") return `#${id}`;
  const { pathname, search } = window.location;
  return `${pathname}${search}#${id}`;
}

function IndexPanelIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 20"
      fill="currentColor"
      className={className}
      aria-hidden
    >
      <path
        fillRule="evenodd"
        d="M4 4.75A1.75 1.75 0 015.75 3h8.5A1.75 1.75 0 0116 4.75v10.5A1.75 1.75 0 0114.25 17h-8.5A1.75 1.75 0 014 15.25V4.75zM5.5 5v10h2.75V5H5.5zm4.25 0v10h4.75V5H9.75z"
        clipRule="evenodd"
      />
    </svg>
  );
}
