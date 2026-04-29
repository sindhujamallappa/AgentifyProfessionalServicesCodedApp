// Single source of truth for the delivery lifecycle stages shown in the UI.
// Consumed inline by Hero (step chips on JobDetailPage) and stage-label
// helpers throughout the app — add a new stage here and it shows up
// automatically.

export type LifecycleStage = {
  kind: string; // must match a stage `kind` in the backend
  label: string;
  description: string;
  available: boolean; // false → shown as "Coming soon"
};

export const LIFECYCLE_STAGES: LifecycleStage[] = [
  {
    kind: "add",
    label: "Agent Design Document (ADD)",
    description: "Upload a BRD/SOP, transcript, or video — we draft the ADD.",
    available: true,
  },
  {
    kind: "asdd",
    label: "Agentic Solution Design Document (ASDD)",
    description: "Generate the ASDD from the approved ADD.",
    available: true,
  },
  {
    kind: "test_cases",
    label: "Test Cases",
    description:
      "Generate positive/negative test cases and a UAT plan from the approved ADD + ASDD.",
    available: true,
  },
  {
    kind: "code_gen",
    label: "Code Generation",
    description:
      "Generate the UiPath project (XAML / agent / .flow) from the approved ADD + ASDD.",
    available: true,
  },
];

export function getStageLabel(kind: string): string {
  const normalized = kind === "pdd" ? "add" : kind === "sdd" ? "asdd" : kind;
  return LIFECYCLE_STAGES.find((s) => s.kind === normalized)?.label ?? kind;
}

export function nextStage(kind: string): LifecycleStage | null {
  const normalized = kind === "pdd" ? "add" : kind === "sdd" ? "asdd" : kind;
  const idx = LIFECYCLE_STAGES.findIndex((s) => s.kind === normalized);
  if (idx < 0 || idx + 1 >= LIFECYCLE_STAGES.length) return null;
  return LIFECYCLE_STAGES[idx + 1];
}
