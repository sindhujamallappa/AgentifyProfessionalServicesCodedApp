
import { CodeGenEditor } from "./CodeGenEditor";
import { type StageDetail } from "@/lib/api";

// =======================================================================
//  CodeGenDraftView — read-only inline view of an approved code_gen
//  stage. Reuses CodeGenEditor with `readOnly={true}` so the file tree,
//  shiki viewer, download and open-in-studio actions all come for free
//  without duplicating the shell.
// =======================================================================

export function CodeGenDraftView({ stage }: { stage: StageDetail }) {
  return (
    <section className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur shadow-card overflow-hidden">
      <CodeGenEditor stage={stage} readOnly />
    </section>
  );
}
