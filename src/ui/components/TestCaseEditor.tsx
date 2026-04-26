
import { useEffect, useMemo, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import "streamdown/styles.css";
import {
  resolveImageUrlsInMarkdownAsync,
  rewriteImageUrlsForRender,
  saveStageOutput,
  stageXlsxUrl,
  type StageDetail,
} from "@/lib/api";
import { MermaidCode, MermaidPre } from "./MermaidCode";
import { SectionEditor } from "./SectionEditor";
import { IssueBadge } from "./IssueBadge";
import { JobImage } from "./JobImage";

const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));

// Pass-through: the markdown value itself has image:// URLs pre-swapped
// to blob: URLs via ResolvedUat below, so Streamdown just needs to let
// the (already-http) src through its default sanitiser.
function previewUrlTransform(url: string): string {
  return url;
}

/** Hook that mirrors resolveImageUrlsInMarkdownAsync into state so the
 *  preview re-renders with blob: URLs once the bucket fetch settles. */
function useResolvedMarkdown(raw: string): string {
  const [resolved, setResolved] = useState(raw);
  useEffect(() => {
    let cancelled = false;
    if (!raw.includes('image://')) {
      setResolved(raw);
      return;
    }
    resolveImageUrlsInMarkdownAsync(raw)
      .then((r) => {
        if (!cancelled) setResolved(r);
      })
      .catch((err) => {
        console.error("[TestCaseEditor] image resolve failed:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [raw]);
  return resolved;
}

// =======================================================================
//  Phase III HITL editor — Test Cases & UAT Plan
//
//  Stage shape (mirrors backend/app/services/stages/test_cases.py):
//
//    {
//      test_cases: [
//        { case_id, category, source_section, requirement,
//          additional_details, type, expected_result }
//      ],
//      uat_plan: {
//        purpose, in_scope, out_of_scope, entry_criteria, exit_criteria,
//        test_environment, schedule, risks_mitigations,
//        execution_team: [{role, responsibilities, name, contact}],
//        support_team:   [{role, responsibilities, name, contact}]
//      }
//    }
//
//  Two top-level tabs: "Test Cases" (a list of card-per-case rows) and
//  "UAT Plan" (8 markdown textareas + 2 team grids). Autosave is the
//  same 800 ms debounce pattern as DocumentEditor.
// =======================================================================

type TestCase = {
  case_id: string;
  category: string;
  source_section: string;
  requirement: string;
  additional_details: string;
  type: string;
  expected_result: string;
};

type TeamRow = {
  role: string;
  responsibilities: string;
  name: string;
  contact: string;
};

type UatPlan = {
  purpose: string;
  in_scope: string;
  out_of_scope: string;
  entry_criteria: string;
  exit_criteria: string;
  test_environment: string;
  schedule: string;
  risks_mitigations: string;
  execution_team: TeamRow[];
  support_team: TeamRow[];
};

type TestPayload = {
  test_cases: TestCase[];
  uat_plan: UatPlan;
};

const EMPTY_UAT: UatPlan = {
  purpose: "",
  in_scope: "",
  out_of_scope: "",
  entry_criteria: "",
  exit_criteria: "",
  test_environment: "",
  schedule: "",
  risks_mitigations: "",
  execution_team: [],
  support_team: [],
};

const UAT_TEXT_FIELDS: Array<{ key: keyof UatPlan; label: string; rows: number }> = [
  { key: "purpose", label: "Purpose", rows: 4 },
  { key: "in_scope", label: "In Scope", rows: 6 },
  { key: "out_of_scope", label: "Out of Scope", rows: 4 },
  { key: "entry_criteria", label: "Entry Criteria", rows: 4 },
  { key: "exit_criteria", label: "Exit Criteria", rows: 4 },
  { key: "test_environment", label: "Test Environment", rows: 3 },
  { key: "schedule", label: "Schedule", rows: 6 },
  { key: "risks_mitigations", label: "Risks & Mitigations", rows: 6 },
];

/** Streamdown preview with async image:// → blob: resolution. */
function ResolvedMarkdownPreview({ raw }: { raw: string }) {
  const resolved = useResolvedMarkdown(raw);
  return (
    <Streamdown
      parseIncompleteMarkdown
      urlTransform={previewUrlTransform}
      components={{
        img: JobImage as any,
        pre: MermaidPre as any,
        code: MermaidCode as any,
      }}
    >
      {rewriteImageUrlsForRender(resolved)}
    </Streamdown>
  );
}

function normalize(input: unknown): TestPayload {
  const obj = (input ?? {}) as Record<string, unknown>;
  const rawCases = Array.isArray(obj.test_cases)
    ? (obj.test_cases as Array<Record<string, unknown>>)
    : [];
  const rawUat = (obj.uat_plan ?? {}) as Record<string, unknown>;

  const cases: TestCase[] = rawCases.map((c, i) => ({
    case_id: typeof c.case_id === "string" && c.case_id.length > 0
      ? c.case_id
      : `TC-${String(i + 1).padStart(3, "0")}`,
    category: typeof c.category === "string" ? c.category : "Functional",
    source_section: typeof c.source_section === "string" ? c.source_section : "",
    requirement: typeof c.requirement === "string" ? c.requirement : "",
    additional_details: typeof c.additional_details === "string" ? c.additional_details : "",
    type: typeof c.type === "string" ? c.type : "Positive",
    expected_result: typeof c.expected_result === "string" ? c.expected_result : "",
  }));

  const teamFromAny = (raw: unknown): TeamRow[] => {
    if (!Array.isArray(raw)) return [];
    return raw.map((r) => {
      const row = (r ?? {}) as Record<string, unknown>;
      return {
        role: typeof row.role === "string" ? row.role : "",
        responsibilities: typeof row.responsibilities === "string" ? row.responsibilities : "",
        name: typeof row.name === "string" ? row.name : "TBD",
        contact: typeof row.contact === "string" ? row.contact : "TBD",
      };
    });
  };

  const uat: UatPlan = {
    ...EMPTY_UAT,
    purpose: typeof rawUat.purpose === "string" ? rawUat.purpose : "",
    in_scope: typeof rawUat.in_scope === "string" ? rawUat.in_scope : "",
    out_of_scope: typeof rawUat.out_of_scope === "string" ? rawUat.out_of_scope : "",
    entry_criteria: typeof rawUat.entry_criteria === "string" ? rawUat.entry_criteria : "",
    exit_criteria: typeof rawUat.exit_criteria === "string" ? rawUat.exit_criteria : "",
    test_environment: typeof rawUat.test_environment === "string" ? rawUat.test_environment : "",
    schedule: typeof rawUat.schedule === "string" ? rawUat.schedule : "",
    risks_mitigations: typeof rawUat.risks_mitigations === "string" ? rawUat.risks_mitigations : "",
    execution_team: teamFromAny(rawUat.execution_team),
    support_team: teamFromAny(rawUat.support_team),
  };

  return { test_cases: cases, uat_plan: uat };
}

function renumberCases(cases: TestCase[]): TestCase[] {
  return cases.map((c, i) => ({ ...c, case_id: `TC-${String(i + 1).padStart(3, "0")}` }));
}

type Props = {
  stage: StageDetail;
  readOnly?: boolean;
};

type CaseCategoryFilter = "All" | "Functional" | "NFR";
type CaseTypeFilter = "All" | "Positive" | "Negative";

export function TestCaseEditor({ stage, readOnly = false }: Props) {
  const [payload, setPayload] = useState<TestPayload>(() =>
    normalize(stage.output?.content_json),
  );
  const [activeTab, setActiveTab] = useState<"cases" | "uat">("cases");
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedCase, setExpandedCase] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] =
    useState<CaseCategoryFilter>("All");
  const [typeFilter, setTypeFilter] = useState<CaseTypeFilter>("All");
  const [caseQuery, setCaseQuery] = useState("");

  // Per-UAT-field edit state — mirrors the per-section flow in DocumentEditor.
  // Only one field is in edit mode at a time; everything else stays as
  // a rendered Streamdown preview.
  const [editingUatKey, setEditingUatKey] = useState<
    (keyof UatPlan) | null
  >(null);
  const [editingUatDraft, setEditingUatDraft] = useState("");
  const [uatCollapsed, setUatCollapsed] = useState<Set<string>>(() => new Set());
  const [uatSaving, setUatSaving] = useState<Set<string>>(() => new Set());
  const [uatSavedAt, setUatSavedAt] = useState<Record<string, Date>>({});

  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<TestPayload | null>(null);
  const uatSectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-sync from props whenever a fresh stage output arrives, unless the
  // user has unsaved local edits.
  useEffect(() => {
    if (!dirtyRef.current) {
      setPayload(normalize(stage.output?.content_json));
    }
  }, [stage.output?.id, stage.output?.version]);

  function scheduleSave(next: TestPayload) {
    if (readOnly) return;
    dirtyRef.current = true;
    pendingSaveRef.current = next;
    setPayload(next);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void doSave(next);
    }, 800);
  }

  async function doSave(next: TestPayload) {
    setSaving(true);
    setError(null);
    try {
      // Cast through unknown — backend accepts any JSON dict; the API
      // helper signature is `Record<string, unknown>`.
      await saveStageOutput(
        stage.id,
        next as unknown as Record<string, unknown>,
      );
      dirtyRef.current = false;
      if (pendingSaveRef.current === next) {
        pendingSaveRef.current = null;
      }
      setSavedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveCasesNow() {
    if (readOnly) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    await doSave(pendingSaveRef.current ?? payload);
  }

  function updateCase(idx: number, patch: Partial<TestCase>) {
    const cases = payload.test_cases.map((c, i) =>
      i === idx ? { ...c, ...patch } : c,
    );
    scheduleSave({ ...payload, test_cases: cases });
  }

  function addCase() {
    const newCase: TestCase = {
      case_id: `TC-${String(payload.test_cases.length + 1).padStart(3, "0")}`,
      category: "Functional",
      source_section: "",
      requirement: "",
      additional_details: "",
      type: "Positive",
      expected_result: "",
    };
    scheduleSave({ ...payload, test_cases: [...payload.test_cases, newCase] });
  }

  function removeCase(idx: number) {
    const cases = renumberCases(
      payload.test_cases.filter((_, i) => i !== idx),
    );
    scheduleSave({ ...payload, test_cases: cases });
  }

  function updateUatField(key: keyof UatPlan, value: string) {
    scheduleSave({ ...payload, uat_plan: { ...payload.uat_plan, [key]: value } });
  }

  // --- Per-UAT-field edit flow ----------------------------------------

  async function saveUatFieldImmediate(
    key: keyof UatPlan,
    value: string,
  ) {
    if (readOnly) return;
    setUatSaving((prev) => new Set(prev).add(String(key)));
    setError(null);
    const next: TestPayload = {
      ...payload,
      uat_plan: { ...payload.uat_plan, [key]: value },
    };
    setPayload(next);
    try {
      await saveStageOutput(
        stage.id,
        next as unknown as Record<string, unknown>,
      );
      dirtyRef.current = false;
      setUatSavedAt((prev) => ({ ...prev, [String(key)]: new Date() }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUatSaving((prev) => {
        const n = new Set(prev);
        n.delete(String(key));
        return n;
      });
    }
  }

  function onUatFieldEditChange(key: keyof UatPlan, next: string) {
    if (readOnly) return;
    dirtyRef.current = true;
    setEditingUatDraft(next);
    if (uatSectionTimerRef.current) clearTimeout(uatSectionTimerRef.current);
    uatSectionTimerRef.current = setTimeout(() => {
      void saveUatFieldImmediate(key, next);
    }, 1500);
  }

  function startEditingUat(key: keyof UatPlan) {
    if (uatSectionTimerRef.current) clearTimeout(uatSectionTimerRef.current);
    setEditingUatKey(key);
    setEditingUatDraft(String(payload.uat_plan[key] ?? ""));
    setUatCollapsed((prev) => {
      if (!prev.has(String(key))) return prev;
      const n = new Set(prev);
      n.delete(String(key));
      return n;
    });
  }

  function cancelEditingUat() {
    if (uatSectionTimerRef.current) clearTimeout(uatSectionTimerRef.current);
    setEditingUatKey(null);
    setEditingUatDraft("");
  }

  async function saveEditingUat() {
    if (editingUatKey == null) return;
    if (uatSectionTimerRef.current) clearTimeout(uatSectionTimerRef.current);
    const key = editingUatKey;
    const draft = editingUatDraft;
    setEditingUatKey(null);
    await saveUatFieldImmediate(key, draft);
  }

  function toggleUatCollapsed(key: string) {
    setUatCollapsed((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  function updateTeamRow(
    teamKey: "execution_team" | "support_team",
    idx: number,
    patch: Partial<TeamRow>,
  ) {
    const team = payload.uat_plan[teamKey].map((r, i) =>
      i === idx ? { ...r, ...patch } : r,
    );
    scheduleSave({
      ...payload,
      uat_plan: { ...payload.uat_plan, [teamKey]: team },
    });
  }

  const filteredCases = useMemo(() => {
    const q = caseQuery.trim().toLowerCase();
    return payload.test_cases.filter((c) => {
      const isFunctional = c.category.toLowerCase().startsWith("func");
      if (categoryFilter === "Functional" && !isFunctional) return false;
      if (categoryFilter === "NFR" && isFunctional) return false;
      if (typeFilter !== "All" && c.type !== typeFilter) return false;
      if (!q) return true;
      return [
        c.case_id,
        c.type,
        c.category,
        c.source_section,
        c.requirement,
        c.additional_details,
        c.expected_result,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [payload.test_cases, categoryFilter, typeFilter, caseQuery]);

  const counts = useMemo(() => {
    let pos = 0, neg = 0, fn = 0, nfr = 0;
    for (const c of payload.test_cases) {
      if (c.type === "Negative") neg++; else pos++;
      if (c.category.toLowerCase().startsWith("func")) fn++; else nfr++;
    }
    return { pos, neg, fn, nfr };
  }, [payload.test_cases]);

  return (
    <div className="card p-6">
      {/* Header row */}
      <div className="flex items-center justify-between mb-2 gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-uipath-muted">
            Test Cases & UAT Plan
          </h3>
          <span className="text-[11px] text-uipath-muted tabular-nums">
            {payload.test_cases.length} cases · {counts.pos} positive · {counts.neg} negative ·{" "}
            {counts.fn} functional · {counts.nfr} NFR
          </span>
        </div>
        <div className="flex items-center gap-3">
          <a
            href={stageXlsxUrl(stage.id)}
            className="btn-ghost text-xs"
            download
          >
            Download Test Case
          </a>
          <div className="text-xs text-uipath-muted">
            {readOnly
              ? "Read-only (approved)"
              : saving
                ? "Saving…"
                : savedAt
                  ? `Saved ${savedAt.toLocaleTimeString()}`
                  : "Autosave enabled"}
          </div>
        </div>
      </div>

      {error && (
        <div className="mb-3 rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-3 py-2 text-sm text-uipath-danger">
          {error}
        </div>
      )}

      {/* Tab strip */}
      <div className="mb-4 flex items-center gap-2 border-b border-uipath-line">
        <button
          type="button"
          onClick={() => setActiveTab("cases")}
          className={`px-3 py-2 text-xs font-bold uppercase tracking-wider transition border-b-2 -mb-px ${
            activeTab === "cases"
              ? "text-uipath-orange border-uipath-orange"
              : "text-uipath-muted border-transparent hover:text-uipath-ink"
          }`}
        >
          Test Cases ({payload.test_cases.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("uat")}
          className={`px-3 py-2 text-xs font-bold uppercase tracking-wider transition border-b-2 -mb-px ${
            activeTab === "uat"
              ? "text-uipath-orange border-uipath-orange"
              : "text-uipath-muted border-transparent hover:text-uipath-ink"
          }`}
        >
          UAT Plan
        </button>
      </div>

      {activeTab === "cases" ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-line2 bg-canvas p-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-[240px] flex-1">
                <SearchIcon />
                <input
                  value={caseQuery}
                  onChange={(e) => setCaseQuery(e.target.value)}
                  placeholder="Search cases, requirements, source..."
                  className="w-full rounded-md border border-line2 bg-surface px-9 py-2 text-sm text-uipath-ink placeholder:text-uipath-muted focus:border-uipath-orange focus:outline-none"
                />
                {caseQuery && (
                  <button
                    type="button"
                    onClick={() => setCaseQuery("")}
                    className="absolute right-2 top-2 rounded px-1.5 py-0.5 text-[10px] font-semibold text-uipath-muted hover:bg-uipath-line/60 hover:text-uipath-ink"
                  >
                    Clear
                  </button>
                )}
              </div>

              <SegmentedFilter
                label="Category"
                value={categoryFilter}
                options={["All", "Functional", "NFR"]}
                onChange={setCategoryFilter}
              />
              <SegmentedFilter
                label="Type"
                value={typeFilter}
                options={["All", "Positive", "Negative"]}
                onChange={setTypeFilter}
              />

              <div className="ml-auto text-[11px] text-uipath-muted tabular-nums">
                {filteredCases.length} of {payload.test_cases.length}
              </div>

            {!readOnly && (
              <button
                type="button"
                onClick={addCase}
                className="rounded-md border border-uipath-line bg-white px-3 py-2 text-xs font-semibold text-uipath-ink transition hover:border-uipath-orange hover:text-uipath-orange"
              >
                + Add test case
              </button>
            )}
            </div>
          </div>

          {filteredCases.length === 0 ? (
            <div className="rounded-md border border-dashed border-uipath-line p-6 text-center text-sm text-uipath-muted">
              No test cases match this view.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line2 bg-surface shadow-sm">
              <div className="min-w-[1120px]">
                <div className="grid grid-cols-[92px_114px_126px_132px_minmax(300px,1fr)_minmax(240px,0.85fr)_96px] border-b border-line2 bg-canvas px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-uipath-muted">
                  <div>ID</div>
                  <div>Type</div>
                  <div>Category</div>
                  <div>Source</div>
                  <div>Requirement</div>
                  <div>Expected Result</div>
                  <div className="text-right">Actions</div>
                </div>

              {filteredCases.map((c) => {
                // Find the index in the *unfiltered* list so updates
                // and deletes target the canonical position.
                const idx = payload.test_cases.indexOf(c);
                const isExpanded = expandedCase === c.case_id;
                const source = caseSourceLabel(c);
                const rowAccent =
                  c.type === "Negative"
                    ? "border-l-uipath-danger"
                    : "border-l-uipath-success";
                return (
                  <div
                    key={c.case_id}
                    className={`border-b border-line2 border-l-4 ${rowAccent} last:border-b-0`}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        setExpandedCase(isExpanded ? null : c.case_id)
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedCase(isExpanded ? null : c.case_id);
                        }
                      }}
                      className={`grid cursor-pointer grid-cols-[92px_114px_126px_132px_minmax(300px,1fr)_minmax(240px,0.85fr)_96px] items-center px-3 py-2.5 text-sm transition ${
                        isExpanded
                          ? "bg-uipath-orangeSoft/40"
                          : "bg-surface hover:bg-canvas"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <ChevronIcon open={isExpanded} />
                        <span className="font-bold tabular-nums text-uipath-ink">
                          {c.case_id}
                        </span>
                      </div>
                      <div>
                        <CaseTypeBadge type={c.type} />
                      </div>
                      <div>
                        <CaseCategoryBadge category={c.category} />
                      </div>
                      <div>
                        <SourceChip value={source} />
                      </div>
                      <div className="truncate pr-4 text-uipath-ink">
                        {c.requirement || "(no requirement)"}
                      </div>
                      <div className="truncate pr-4 text-xs text-uipath-slate">
                        {c.expected_result || "Not specified"}
                      </div>
                      <div className="flex justify-end gap-1">
                        <IconButton
                          label={isExpanded ? "Collapse" : "Edit case"}
                          title={isExpanded ? "Collapse" : "Edit case"}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedCase(isExpanded ? null : c.case_id);
                          }}
                        >
                          <EditIcon />
                        </IconButton>
                        {!readOnly && (
                          <IconButton
                            danger
                            label="Delete case"
                            title="Delete case"
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeCase(idx);
                            }}
                          >
                            <TrashIcon />
                          </IconButton>
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="border-t border-line2 bg-canvas/70 px-4 py-4">
                        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
                          <aside className="rounded-lg border border-line2 bg-surface p-3">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-uipath-muted">
                              Case summary
                            </div>
                            <div className="mt-2 text-lg font-bold text-uipath-ink">
                              {c.case_id}
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <CaseTypeBadge type={c.type} />
                              <CaseCategoryBadge category={c.category} />
                              <SourceChip value={source} />
                            </div>
                            <div className="mt-3 border-t border-line2 pt-3 text-[11px] leading-relaxed text-uipath-muted">
                              <div className="font-semibold uppercase tracking-wider">
                                Requirement
                              </div>
                              <div className="mt-1 line-clamp-4">
                                {c.requirement || "Not specified"}
                              </div>
                            </div>
                          </aside>

                          <div className="space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                              <Field label="Type">
                                <select
                                  value={c.type}
                                  onChange={(e) => updateCase(idx, { type: e.target.value })}
                                  disabled={readOnly}
                                  className="input"
                                >
                                  <option value="Positive">Positive</option>
                                  <option value="Negative">Negative</option>
                                </select>
                              </Field>
                              <Field label="Category">
                                <select
                                  value={c.category}
                                  onChange={(e) => updateCase(idx, { category: e.target.value })}
                                  disabled={readOnly}
                                  className="input"
                                >
                                  <option value="Functional">Functional</option>
                                  <option value="NFR">NFR</option>
                                </select>
                              </Field>
                            </div>
                            <Field label="Source Section">
                              <input
                                type="text"
                                value={c.source_section}
                                onChange={(e) => updateCase(idx, { source_section: e.target.value })}
                                readOnly={readOnly}
                                className="input"
                                placeholder="functional_requirements or FR01"
                              />
                            </Field>
                            <Field label="Requirement">
                              <textarea
                                value={c.requirement}
                                onChange={(e) => updateCase(idx, { requirement: e.target.value })}
                                readOnly={readOnly}
                                rows={2}
                                className="input"
                              />
                            </Field>
                            <Field label="Additional Testing Details">
                              <textarea
                                value={c.additional_details}
                                onChange={(e) => updateCase(idx, { additional_details: e.target.value })}
                                readOnly={readOnly}
                                rows={2}
                                className="input"
                              />
                            </Field>
                            <Field label="Expected Result">
                              <textarea
                                value={c.expected_result}
                                onChange={(e) => updateCase(idx, { expected_result: e.target.value })}
                                readOnly={readOnly}
                                rows={3}
                                className="input"
                              />
                            </Field>
                            <div className="flex items-center justify-between gap-3 border-t border-line2 pt-3">
                              <span className="text-[11px] text-uipath-muted">
                                {saving
                                  ? "Saving..."
                                  : savedAt
                                    ? `Saved ${savedAt.toLocaleTimeString()}`
                                    : "Autosave enabled"}
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setExpandedCase(null)}
                                  className="btn-ghost text-xs"
                                >
                                  Done
                                </button>
                                {!readOnly && (
                                  <button
                                    type="button"
                                    onClick={() => void saveCasesNow()}
                                    disabled={saving}
                                    className="btn-primary text-xs"
                                  >
                                    {saving ? "Saving..." : "Save"}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-4">
            {UAT_TEXT_FIELDS.map(({ key, label, rows }) => {
              const keyStr = String(key);
              const isEditing = editingUatKey === key;
              const isCollapsed = uatCollapsed.has(keyStr);
              const saving = uatSaving.has(keyStr);
              const savedAt = uatSavedAt[keyStr];
              const body = String(payload.uat_plan[key] ?? "");
              const rawBody =
                body.trim().length > 0 ? body : `_Enter ${label.toLowerCase()}…_`;
              return (
                <div
                  key={keyStr}
                  className="rounded-md border border-uipath-line bg-surface"
                >
                  <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-uipath-line">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => toggleUatCollapsed(keyStr)}
                        className="flex items-center gap-2 text-left min-w-0"
                      >
                        <span className="text-uipath-muted text-xs">
                          {isCollapsed ? "▸" : "▾"}
                        </span>
                        <span className="text-xs font-semibold uppercase tracking-wider text-uipath-muted truncate">
                          {label}
                        </span>
                      </button>
                      {!readOnly && (
                        <IssueBadge
                          text={body}
                          onClick={() => startEditingUat(key)}
                        />
                      )}
                      {readOnly && <IssueBadge text={body} />}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-uipath-muted">
                        {saving
                          ? "Saving…"
                          : savedAt
                            ? `Saved ${savedAt.toLocaleTimeString()}`
                            : ""}
                      </span>
                      {!readOnly && !isEditing && (
                        <button
                          type="button"
                          onClick={() => startEditingUat(key)}
                          aria-label={`Edit ${label}`}
                          title="Edit section"
                          className="inline-flex items-center justify-center w-7 h-7 rounded-md text-uipath-muted hover:text-uipath-orange hover:bg-uipath-orangeSoft/40 transition-colors"
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 20 20"
                            fill="currentColor"
                            className="w-4 h-4"
                            aria-hidden
                          >
                            <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
                          </svg>
                        </button>
                      )}
                      {isEditing && (
                        <>
                          <button
                            type="button"
                            onClick={() => void saveEditingUat()}
                            className="btn-primary text-[11px]"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={cancelEditingUat}
                            className="btn-ghost text-[11px]"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {!isCollapsed && (
                    <div className="p-4">
                      {isEditing ? (
                        <SectionEditor
                          value={editingUatDraft}
                          onChange={(v) => onUatFieldEditChange(key, v)}
                          height={Math.max(280, rows * 48 + 80)}
                        />
                      ) : (
                        <div className="prose prose-sm dark:prose-invert max-w-none streamdown-live">
                          <ResolvedMarkdownPreview raw={rawBody} />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <TeamGrid
            label="Test Execution Team"
            rows={payload.uat_plan.execution_team}
            readOnly={readOnly}
            onChange={(idx, patch) => updateTeamRow("execution_team", idx, patch)}
          />
          <TeamGrid
            label="Test Support Team"
            rows={payload.uat_plan.support_team}
            readOnly={readOnly}
            onChange={(idx, patch) => updateTeamRow("support_team", idx, patch)}
          />
        </div>
      )}
    </div>
  );
}

function SegmentedFilter<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex items-center gap-1 rounded-md border border-line2 bg-surface p-1">
      <span className="px-1.5 text-[10px] font-bold uppercase tracking-wider text-uipath-muted">
        {label}
      </span>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          className={`rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition ${
            value === option
              ? "bg-uipath-orange text-white"
              : "text-uipath-muted hover:bg-canvas hover:text-uipath-ink"
          }`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

function CaseTypeBadge({ type }: { type: string }) {
  const negative = type === "Negative";
  return (
    <span
      className={`inline-flex max-w-full items-center rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
        negative
          ? "bg-uipath-danger/10 text-uipath-danger"
          : "bg-uipath-success/10 text-uipath-success"
      }`}
    >
      {type || "Positive"}
    </span>
  );
}

function CaseCategoryBadge({ category }: { category: string }) {
  return (
    <span className="inline-flex max-w-full items-center rounded-md border border-uipath-line bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
      <span className="truncate">{category || "Functional"}</span>
    </span>
  );
}

function SourceChip({ value }: { value: string }) {
  return (
    <span className="inline-flex max-w-[118px] items-center rounded-md border border-uipath-link/25 bg-uipath-cloud px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-uipath-link">
      <span className="truncate">{value}</span>
    </span>
  );
}

function caseSourceLabel(c: TestCase): string {
  const token =
    c.requirement.match(/\b(?:NFR|FR|BR|REQ)[-\s]?\d+\b/i)?.[0] ??
    c.source_section.match(/\b(?:NFR|FR|BR|REQ)[-\s]?\d+\b/i)?.[0];
  if (token) return token.replace(/\s+/g, "").toUpperCase();
  const source = c.source_section.trim();
  if (!source) return "Unmapped";
  return source.replace(/_/g, " ");
}

function IconButton({
  label,
  danger,
  className = "",
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  danger?: boolean;
}) {
  return (
    <button
      {...props}
      aria-label={label}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
        danger
          ? "text-uipath-muted hover:bg-uipath-danger/10 hover:text-uipath-danger"
          : "text-uipath-muted hover:bg-uipath-orangeSoft hover:text-uipath-orange"
      } ${className}`}
    >
      {children}
    </button>
  );
}

function SearchIcon() {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute left-3 top-2.5 text-uipath-muted"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      className={`h-3.5 w-3.5 shrink-0 text-uipath-muted transition ${
        open ? "rotate-90" : ""
      }`}
      viewBox="0 0 20 20"
      fill="currentColor"
    >
      <path d="M7 4l6 6-6 6V4z" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg
      aria-hidden
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      aria-hidden
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-uipath-muted">
        {label}
      </label>
      {children}
    </div>
  );
}

function TeamGrid({
  label,
  rows,
  readOnly,
  onChange,
}: {
  label: string;
  rows: TeamRow[];
  readOnly: boolean;
  onChange: (idx: number, patch: Partial<TeamRow>) => void;
}) {
  return (
    <div>
      <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-uipath-orange border-b border-uipath-line pb-1">
        {label}
      </h4>
      {rows.length === 0 ? (
        <div className="text-xs italic text-uipath-muted">No team members listed.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((r, idx) => (
            <div
              key={`${r.role}-${idx}`}
              className="grid grid-cols-1 md:grid-cols-4 gap-2 rounded-md border border-uipath-line bg-white p-3"
            >
              <Field label="Role">
                <input
                  type="text"
                  value={r.role}
                  onChange={(e) => onChange(idx, { role: e.target.value })}
                  readOnly={readOnly}
                  className="input"
                />
              </Field>
              <Field label="Responsibilities">
                <input
                  type="text"
                  value={r.responsibilities}
                  onChange={(e) => onChange(idx, { responsibilities: e.target.value })}
                  readOnly={readOnly}
                  className="input"
                />
              </Field>
              <Field label="Name">
                <input
                  type="text"
                  value={r.name}
                  onChange={(e) => onChange(idx, { name: e.target.value })}
                  readOnly={readOnly}
                  className="input"
                />
              </Field>
              <Field label="Contact">
                <input
                  type="text"
                  value={r.contact}
                  onChange={(e) => onChange(idx, { contact: e.target.value })}
                  readOnly={readOnly}
                  className="input"
                />
              </Field>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
