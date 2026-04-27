
import { useEffect, useMemo, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import "streamdown/styles.css";
import {
  resolveImageUrlsInMarkdownAsync,
  rewriteImageUrlsForRender,
  saveStageOutput,
  stageDocxUrl,
  type StageDetail,
} from "@/lib/api";
import { countSectionIssues } from "@/lib/placeholders";
import { MermaidCode, MermaidPre } from "./MermaidCode";
import { SectionEditor } from "./SectionEditor";
import { IssueBadge } from "./IssueBadge";
import { JobImage } from "./JobImage";

const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));

// GFM requires the separator row column count to match the header row.
// The LLM occasionally emits one fewer separator cell (e.g. 6 dashes for a
// 7-column header). remark-gfm is strict and falls back to plain text in that
// case, while the docx exporter handles it gracefully. This normalizer fixes
// the mismatch so Streamdown always renders a proper table.
function fixTableSeparators(md: string): string {
  const lines = md.split("\n");
  for (let i = 1; i < lines.length; i++) {
    const sep = lines[i].trim();
    if (!sep.startsWith("|") || !sep.endsWith("|")) continue;
    if (!/^[\|:\- ]+$/.test(sep)) continue;
    const prev = lines[i - 1].trim();
    if (!prev.startsWith("|") || !prev.endsWith("|")) continue;
    const headerCols = prev.split("|").filter((c) => c.trim() !== "").length;
    const sepCols = sep.split("|").filter((c) => c.trim() !== "").length;
    if (headerCols !== sepCols) {
      lines[i] = "|" + Array(headerCols).fill("---|").join("");
    }
  }
  return lines.join("\n");
}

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
};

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

type Props = {
  stage: StageDetail;
  readOnly?: boolean;
};

export function DocumentEditor({ stage, readOnly = false }: Props) {
  const schema = schemaFor(stage.kind);

  // Source of truth = per-section dict. Both the section-by-section flow
  // and the whole-doc editor derive from (and write back to) this map.
  const [content, setContent] = useState<Record<string, string>>(() =>
    normalize(stage.output?.content_json ?? {}, schema),
  );

  // Per-section UI state.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [sectionSavedAt, setSectionSavedAt] = useState<
    Record<string, Date>
  >({});
  const [sectionSaving, setSectionSaving] = useState<Set<string>>(() => new Set());

  const [error, setError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const dirtyRef = useRef(false);
  const sectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sectionSaveInFlightRef = useRef(false);
  const sectionSaveDrainRef = useRef<Promise<void> | null>(null);
  const pendingSectionSaveRef = useRef<{
    nextDict: Record<string, string>;
    key: string;
  } | null>(null);

  // Drop pending autosave timers if the editor unmounts mid-debounce so a
  // lazy-loaded reload can't fire setState into a dead component tree.
  useEffect(() => {
    return () => {
      if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    };
  }, []);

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
    if (!dirtyRef.current) {
      const dict = normalize(stage.output?.content_json ?? {}, schema);
      setContent(dict);
    }
  }, [stage.output?.id, stage.output?.version, schema]);

  // Compute visible group numbers and cascade to H2/H3 section numbers.
  // When a group is entirely hidden (e.g. ixp_taxonomy empty → group 7 gone),
  // subsequent groups renumber sequentially so the document stays contiguous.
  const { displayGroupNums, dynamicSectionNums, dynamicDividerNums } = useMemo(() => {
    const groupVisible = (g: typeof schema.groups[0]) =>
      g.keys.some((key) => !DROP_WHEN_EMPTY.has(key) || (content[key] ?? "").trim().length > 0);

    // Sequential visible group number (only for groups that carry a static num)
    const gNums: Record<string, number> = {};
    let counter = 0;
    for (const g of schema.groups) {
      if (g.num == null || !groupVisible(g)) continue;
      gNums[g.title] = ++counter;
    }

    // key → owning group lookup
    const keyToGroup: Record<string, typeof schema.groups[0]> = {};
    for (const g of schema.groups) {
      for (const key of g.keys) keyToGroup[key] = g;
    }

    // Dynamic H2/H3 section numbers: strip old leading group digit, attach new one
    const sectNums: Record<string, string> = {};
    for (const [key, origNum] of Object.entries(schema.sectionNums ?? {})) {
      const g = keyToGroup[key];
      if (!g) continue;
      const gNum = gNums[g.title];
      if (gNum == null) continue;
      const dot = origNum.indexOf(".");
      sectNums[key] = dot >= 0 ? `${gNum}${origNum.slice(dot)}` : String(gNum);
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

    return { displayGroupNums: gNums, dynamicSectionNums: sectNums, dynamicDividerNums: divNums };
  }, [schema, content]);

  // ------------------- Per-section save ---------------------------------

  async function saveSectionDict(
    nextDict: Record<string, string>,
    keyForStatus: string,
  ): Promise<boolean> {
    setSectionSaving((prev) => new Set(prev).add(keyForStatus));
    setError(null);
    try {
      await saveStageOutput(stage.id, nextDict);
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

  function startEditing(key: string) {
    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    setEditingKey(key);
    setEditingDraft(content[key] ?? "");
    // Expand the section if it was collapsed so the editor is visible.
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev;
      const n = new Set(prev);
      n.delete(key);
      return n;
    });
  }

  function cancelEditing() {
    if (sectionTimerRef.current) clearTimeout(sectionTimerRef.current);
    // Revert to the last persisted section text — `content[key]` is the
    // source of truth; the draft is a pending buffer only.
    setEditingKey(null);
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
          (key) =>
            !DROP_WHEN_EMPTY.has(key) ||
            (content[key] ?? "").trim().length > 0,
        );
        const sectionKeys = visibleKeys.filter((key) => !key.endsWith("_preamble"));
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
      .filter((item) => item.visibleKeys.length > 0);
  }, [schema, content]);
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

  return (
    <div className="rounded-lg border border-line2 bg-gradient-to-br from-uipath-cloud/90 via-surface to-uipath-cloud/50 p-4 shadow-card sm:p-5">
      <div className="mb-4 overflow-hidden rounded-lg border border-line2 bg-surface/95 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line2 bg-gradient-to-r from-uipath-ink via-uipath-ink to-uipath-navyLight px-5 py-4 text-white">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-sm font-semibold uppercase tracking-[0.18em] text-white/90">
                {schema.documentTitle}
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
          <div className="flex items-center gap-3">
          <a
            href={stageDocxUrl(stage.id)}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-4 py-2 text-xs font-semibold text-white transition hover:border-uipath-orange hover:text-uipath-orange"
            download
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5" aria-hidden>
              <path d="M10.75 2.75a.75.75 0 00-1.5 0v8.614L6.295 8.235a.75.75 0 10-1.09 1.03l4.25 4.5a.75.75 0 001.09 0l4.25-4.5a.75.75 0 00-1.09-1.03l-2.955 3.129V2.75z" />
              <path d="M3.5 12.75a.75.75 0 00-1.5 0v2.5A2.75 2.75 0 004.75 18h10.5A2.75 2.75 0 0018 15.25v-2.5a.75.75 0 00-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5z" />
            </svg>
            {stage.kind === "sdd" ? "Download ASDD" : "Download ADD"}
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

      <div className="grid gap-4 xl:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="xl:sticky xl:top-24 xl:self-start">
          <div className="rounded-lg border border-line2 bg-surface/95 p-3 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-uipath-muted">
                Section Index
              </span>
              <span className="rounded-full bg-uipath-cloud px-2 py-0.5 text-[10px] font-semibold text-uipath-muted">
                {visibleGroups.length}
              </span>
            </div>
            <nav className="space-y-1">
              {visibleGroups.map(({ group, gaps, placeholders }) => {
                const groupNum = displayGroupNums[group.title];
                const issueCount = gaps + placeholders;
                const groupId = documentGroupId(group.title);
                return (
                  <a
                    key={group.title}
                    href={documentGroupHref(groupId)}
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
          {visibleGroups.map(({ group, visibleKeys, gaps, placeholders, completed, sectionKeys }) => {
            return (
            <section
              key={group.title}
              id={documentGroupId(group.title)}
              className="scroll-mt-28"
            >
              <div className="mb-3 overflow-hidden rounded-lg border border-line2 bg-surface shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-uipath-orange px-4 py-3">
                  <div className="min-w-0">
                    <h4 className="truncate text-xs font-bold uppercase tracking-[0.18em] text-uipath-muted">
                      {displayGroupNums[group.title] != null && (
                        <span className="mr-1.5 text-uipath-orange">{displayGroupNums[group.title]}.</span>
                      )}
                      {group.title}
                    </h4>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-uipath-muted/80">
                      <span>{completed}/{sectionKeys.length} complete</span>
                      {(gaps > 0 || placeholders > 0) && (
                        <>
                          {gaps > 0 && <span>{gaps} gap{gaps !== 1 ? "s" : ""}</span>}
                          {placeholders > 0 && <span>{placeholders} TBD</span>}
                        </>
                      )}
                    </div>
                  </div>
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
                </div>
              </div>
              {/* Group-level intro paragraph (H1 text before first H2) */}
              {group.introKey && (content[group.introKey] ?? "").trim().length > 0 && (() => {
                const introKey = group.introKey!;
                const resolvedIntro = fixTableSeparators(resolvedContent[introKey] ?? content[introKey] ?? "");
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
                        <SectionEditor
                          value={editingDraft}
                          onChange={(v) => onSectionEditChange(introKey, v)}
                          height={140}
                        />
                      ) : (
                        <div className="prose prose-sm dark:prose-invert max-w-none streamdown-live">
                          <Streamdown parseIncompleteMarkdown urlTransform={previewUrlTransform} components={{ img: JobImage as any, pre: MermaidPre as any, code: MermaidCode as any }}>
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
                  const secNum = dynamicSectionNums[key];
                  const label = schema.labels[key] ?? key;
                  const isCollapsed = collapsed.has(key);
                  const isEditing = editingKey === key;
                  const saving = sectionSaving.has(key);
                  const savedAt = sectionSavedAt[key];
                  const body = resolvedContent[key] ?? content[key] ?? "";
                  const resolvedBody = fixTableSeparators(
                    body.trim().length > 0 ? body : "_Not yet drafted._",
                  );

                  // Preamble intro sub-section (if this section has one)
                  const preambleKey = PREAMBLE_FOR[key];
                  const preambleBody = preambleKey ? (resolvedContent[preambleKey] ?? content[preambleKey] ?? "") : "";
                  const resolvedPreamble = preambleKey
                    ? fixTableSeparators(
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
                            {!readOnly && <IssueBadge text={body} onClick={() => startEditing(key)} />}
                            {readOnly && <IssueBadge text={body} />}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] text-uipath-muted">
                              {saving ? "Saving…" : savedAt ? `Saved ${savedAt.toLocaleTimeString()}` : ""}
                            </span>
                            {!readOnly && !anyEditing && (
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
                                    <SectionEditor
                                      value={editingDraft}
                                      onChange={(v) => onSectionEditChange(preambleKey, v)}
                                      height={180}
                                    />
                                  ) : (
                                    <div className="prose prose-sm dark:prose-invert max-w-none streamdown-live">
                                      <Streamdown parseIncompleteMarkdown urlTransform={previewUrlTransform} components={{ img: JobImage as any, pre: MermaidPre as any, code: MermaidCode as any }}>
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
                                <SectionEditor
                                  value={editingDraft}
                                  onChange={(v) => onSectionEditChange(key, v)}
                                  height={360}
                                />
                              ) : (
                                <div className="prose prose-sm dark:prose-invert max-w-none prose-headings:text-uipath-ink prose-p:leading-7 prose-li:my-1 prose-ul:my-3 streamdown-live">
                                  <Streamdown parseIncompleteMarkdown urlTransform={previewUrlTransform} components={{ img: JobImage as any, pre: MermaidPre as any, code: MermaidCode as any }}>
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
  );
}

function normalize(
  obj: Record<string, unknown>,
  schema: StageSchema,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(schema.labels)) {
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
