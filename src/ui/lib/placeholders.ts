// Detects the two classes of "this section still needs SME input" text
// the ADD / ASDD / UAT prompts emit, so the editor can show a badge
// next to each section that still has unresolved content.
//
//   gap        — `Gap:` tokens (hard signal: a specific value is missing)
//   placeholder — "To be completed by SME / by BA / by Process Owner",
//                 "To be confirmed (with SME)", "To be agreed with SME",
//                 "TBD", "TBC", "N/A" (soft signal: not yet reviewed)
//
// Kept deliberately permissive — over-reporting a couple of extra matches
// is better than missing a real gap that then ships to Word.

const GAP_RE = /(?<![A-Za-z0-9_])Gap:/gi;

const PLACEHOLDER_RE = new RegExp(
  [
    // "To be completed / confirmed / agreed [by|with <Role>]"
    String.raw`To\s+be\s+(?:completed|confirmed|agreed)(?:\s+(?:by|with)\s+[A-Za-z][A-Za-z\s/]{0,30})?`,
    // Standalone TBD / TBC / N/A
    String.raw`(?<![A-Za-z0-9_])(?:TBD|TBC|N/A)(?![A-Za-z0-9_])`,
  ].join("|"),
  "gi",
);

export type IssueCount = {
  gaps: number;
  placeholders: number;
  total: number;
};

export function countSectionIssues(text: string | null | undefined): IssueCount {
  if (!text) return { gaps: 0, placeholders: 0, total: 0 };
  const gaps = (text.match(GAP_RE) || []).length;
  const placeholders = (text.match(PLACEHOLDER_RE) || []).length;
  return { gaps, placeholders, total: gaps + placeholders };
}
