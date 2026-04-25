
import { useEffect, useMemo, useRef, useState } from "react";
import { lazy, Suspense } from "react";
import {
  lookupImageBlobUrl,
  resolveImageUrlsInHtmlAsync,
  resolveImageUrlsInMarkdownAsync,
  rewriteImageUrlsForRender,
  type StageDetail,
} from "@/lib/api";
import { StudioHandoffView } from "./StudioHandoffView";
import { MermaidPre, MermaidCode } from "./MermaidCode";
import { JobImage } from "./JobImage";
import "streamdown/styles.css";

// Streamdown is client-only (relies on `window`); lazy-load it.
const Streamdown: any = lazy(() => import("streamdown").then((m) => ({ default: m.Streamdown as any })));

// urlTransform passes `image://` through unchanged so the JobImage
// component override below can do its own per-image resolution. Without
// this, Streamdown's default sanitizer would blank the URL before it
// reaches the component. blob:/http: URLs pass through normally.
function previewUrlTransform(url: string): string {
  if (url.startsWith("image://")) return url;
  return url;
}

// =======================================================================
//  CompletedDraftView — inline read-only view of an approved stage.
//  Replaces the StreamingPreview + EventsConsole row in
//  jobs/[id]/page.tsx so the user can read the full draft on the page
//  itself, with a sticky section TOC for navigation.
//
//  PDD / SDD: renders the stage's `content_md` via Streamdown and
//             builds a TOC from H2 headings.
//  test_cases: renders the structured `content_json` directly as a
//              read-only table-of-cards (Functional / NFR groups) plus
//              a UAT plan block with team rosters as proper tables.
// =======================================================================

type Section = { id: string; title: string };

export function CompletedDraftView({ stage }: { stage: StageDetail }) {
  if (stage.kind === "code_gen") {
    // code_gen is now a Studio-handoff stage (no generated files) — reuse
    // the same static panel we show on the live stage page.
    return <StudioHandoffView stage={stage} />;
  }
  if (stage.kind === "test_cases") {
    return <TestCasesDraftView stage={stage} />;
  }
  return <MarkdownDraftView stage={stage} />;
}

// ----- Markdown view (PDD / SDD) ---------------------------------------

function MarkdownDraftView({ stage }: { stage: StageDetail }) {
  const rawMd = String(stage.output?.content_md ?? "").trim();
  const rawHtml = String(stage.output?.content_html ?? "").trim();
  const [md, setMd] = useState(rawMd);
  const [html, setHtml] = useState(rawHtml);

  useEffect(() => {
    resolveImageUrlsInMarkdownAsync(rawMd).then(setMd);
  }, [rawMd]);

  useEffect(() => {
    resolveImageUrlsInHtmlAsync(rawHtml).then(setHtml);
  }, [rawHtml]);

  const sections: Section[] = useMemo(() => {
    const out: Section[] = [];
    const seen = new Set<string>();
    for (const line of md.split("\n")) {
      const m = /^##\s+(.+?)\s*#*\s*$/.exec(line);
      if (!m) continue;
      const title = m[1].trim();
      let id = `sec-${slugify(title)}`;
      let suffix = 1;
      while (seen.has(id)) {
        id = `sec-${slugify(title)}-${++suffix}`;
      }
      seen.add(id);
      out.push({ id, title });
    }
    return out;
  }, [md]);

  const containerRef = useRef<HTMLDivElement>(null);

  // Attach TOC ids to each rendered H2 in source order. Works for both
  // the innerHTML path and the Streamdown fallback.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const h2s = root.querySelectorAll("h2");
    h2s.forEach((h, idx) => {
      const s = sections[idx];
      if (!s) return;
      h.id = s.id;
      (h as HTMLElement).style.scrollMarginTop = "5rem";
    });
  }, [md, html, sections]);

  const onTocClick = (id: string) => {
    const root = containerRef.current;
    if (!root) return;
    const idx = sections.findIndex((s) => s.id === id);
    const h2s = root.querySelectorAll("h2");
    const el = (h2s[idx] as HTMLElement | undefined) ?? null;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - 80;
    window.scrollTo({ top, behavior: "smooth" });
  };

  return (
    <Shell
      title="Approved Draft"
      meta={`${sections.length.toLocaleString()} sections · ${md.length.toLocaleString()} chars`}
    >
      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)]">
        <Toc sections={sections} onClick={onTocClick} />
        <div
          ref={containerRef}
          className="px-6 py-5 text-sm leading-relaxed text-uipath-slate streamdown-live prose prose-sm max-w-none"
          data-color-mode="light"
        >
          {html ? (
            // Fast path — HTML was rendered + sanitized server-side.
            <div dangerouslySetInnerHTML={{ __html: html }} />
          ) : md ? (
            // Legacy fallback for outputs without server-rendered HTML.
            <Streamdown
              urlTransform={previewUrlTransform}
              components={{
                img: JobImage as any,
                pre: MermaidPre as any,
                code: MermaidCode as any,
              }}
            >{rewriteImageUrlsForRender(md)}</Streamdown>
          ) : (
            <p className="italic text-uipath-muted">No draft content available.</p>
          )}
        </div>
      </div>
    </Shell>
  );
}

// ----- Test Cases view -------------------------------------------------

function TestCasesDraftView({ stage }: { stage: StageDetail }) {
  const cj = (stage.output?.content_json ?? {}) as Record<string, unknown>;
  const cases = (Array.isArray(cj.test_cases) ? cj.test_cases : []) as Array<
    Record<string, unknown>
  >;
  const uat = (cj.uat_plan ?? {}) as Record<string, unknown>;

  const functional = useMemo(
    () =>
      cases.filter((c) =>
        String(c.category ?? "").toLowerCase().startsWith("func"),
      ),
    [cases],
  );
  const nfr = useMemo(
    () =>
      cases.filter(
        (c) => !String(c.category ?? "").toLowerCase().startsWith("func"),
      ),
    [cases],
  );
  const stats = useMemo(() => {
    const pos = cases.filter(
      (c) => String(c.type ?? "Positive") !== "Negative",
    ).length;
    return { pos, neg: cases.length - pos };
  }, [cases]);

  const sections: Section[] = [
    { id: "sec-functional", title: `Functional Tests (${functional.length})` },
    { id: "sec-nfr", title: `Non-Functional Tests (${nfr.length})` },
    { id: "sec-uat", title: "UAT Plan" },
  ];

  const containerRef = useRef<HTMLDivElement>(null);
  const onTocClick = (id: string) => {
    const el = containerRef.current?.querySelector(
      `#${CSS.escape(id)}`,
    ) as HTMLElement | null;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - 80;
    window.scrollTo({ top, behavior: "smooth" });
  };

  return (
    <Shell
      title="Approved Test Pack"
      meta={`${cases.length} cases · ${stats.pos} positive · ${stats.neg} negative`}
    >
      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)]">
        <Toc sections={sections} onClick={onTocClick} />
        <div ref={containerRef} className="px-6 py-5 space-y-8">
          <CardsGroup
            id="sec-functional"
            title={`Functional Tests (${functional.length})`}
            cases={functional}
          />
          <CardsGroup
            id="sec-nfr"
            title={`Non-Functional Tests (${nfr.length})`}
            cases={nfr}
          />
          <UatBlock id="sec-uat" uat={uat} />
        </div>
      </div>
    </Shell>
  );
}

function CardsGroup({
  id,
  title,
  cases,
}: {
  id: string;
  title: string;
  cases: Array<Record<string, unknown>>;
}) {
  return (
    <section id={id} className="space-y-2" style={{ scrollMarginTop: "1rem" }}>
      <h2 className="text-xs font-bold uppercase tracking-wider text-uipath-orange border-b border-uipath-line pb-1">
        {title}
      </h2>
      {cases.length === 0 ? (
        <p className="text-xs italic text-uipath-muted">No cases.</p>
      ) : (
        <div className="space-y-2">
          {cases.map((c, i) => (
            <CaseCard key={String(c.case_id ?? i)} c={c} />
          ))}
        </div>
      )}
    </section>
  );
}

function CaseCard({ c }: { c: Record<string, unknown> }) {
  const id = String(c.case_id ?? "");
  const type = String(c.type ?? "Positive");
  const cat = String(c.category ?? "Functional");
  const req = String(c.requirement ?? "");
  const det = String(c.additional_details ?? "");
  const exp = String(c.expected_result ?? "");
  const src = String(c.source_section ?? "");
  return (
    <div className="rounded-lg border border-uipath-line bg-white shadow-sm overflow-hidden">
      <div className="flex items-center gap-3 px-4 py-2 border-b border-uipath-line bg-uipath-orangeSoft/30 flex-wrap">
        <span className="text-xs font-bold tabular-nums text-uipath-ink">
          {id}
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
            type === "Negative"
              ? "bg-uipath-danger/10 text-uipath-danger"
              : "bg-uipath-success/10 text-uipath-success"
          }`}
        >
          {type}
        </span>
        <span className="rounded-full border border-uipath-line bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
          {cat}
        </span>
        {src && (
          <code className="ml-auto text-[10px] text-uipath-muted truncate max-w-[40ch]">
            {src}
          </code>
        )}
      </div>
      <div className="px-4 py-3 space-y-2 text-xs">
        <Row label="Requirement" value={req} />
        {det && <Row label="Details" value={det} />}
        {exp && <Row label="Expected" value={exp} />}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted">
        {label}
      </div>
      <div className="text-uipath-slate whitespace-pre-wrap">{value}</div>
    </div>
  );
}

function UatBlock({
  id,
  uat,
}: {
  id: string;
  uat: Record<string, unknown>;
}) {
  const fields: Array<{ key: string; label: string }> = [
    { key: "purpose", label: "Purpose" },
    { key: "in_scope", label: "In Scope" },
    { key: "out_of_scope", label: "Out of Scope" },
    { key: "entry_criteria", label: "Entry Criteria" },
    { key: "exit_criteria", label: "Exit Criteria" },
    { key: "test_environment", label: "Test Environment" },
    { key: "schedule", label: "Schedule" },
    { key: "risks_mitigations", label: "Risks & Mitigations" },
  ];
  const exec = (
    Array.isArray(uat.execution_team) ? uat.execution_team : []
  ) as Array<Record<string, unknown>>;
  const sup = (
    Array.isArray(uat.support_team) ? uat.support_team : []
  ) as Array<Record<string, unknown>>;

  return (
    <section
      id={id}
      className="space-y-3"
      style={{ scrollMarginTop: "1rem" }}
    >
      <h2 className="text-xs font-bold uppercase tracking-wider text-uipath-orange border-b border-uipath-line pb-1">
        UAT Plan
      </h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {fields.map(({ key, label }) => {
          const value = String(uat[key] ?? "").trim();
          if (!value) return null;
          return (
            <div
              key={key}
              className="rounded-md border border-uipath-line bg-white p-3"
            >
              <div className="text-[10px] font-semibold uppercase tracking-wider text-uipath-muted mb-1">
                {label}
              </div>
              <div className="text-xs text-uipath-slate whitespace-pre-wrap font-mono">
                {value}
              </div>
            </div>
          );
        })}
      </div>
      {exec.length > 0 && <TeamTable label="Test Execution Team" rows={exec} />}
      {sup.length > 0 && <TeamTable label="Test Support Team" rows={sup} />}
    </section>
  );
}

function TeamTable({
  label,
  rows,
}: {
  label: string;
  rows: Array<Record<string, unknown>>;
}) {
  return (
    <div>
      <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-uipath-ink">
        {label}
      </h3>
      <div className="overflow-x-auto rounded-md border border-uipath-line bg-white">
        <table className="w-full text-xs">
          <thead className="bg-uipath-cloud/40">
            <tr>
              <th className="px-3 py-2 text-left font-semibold text-uipath-muted">
                Role
              </th>
              <th className="px-3 py-2 text-left font-semibold text-uipath-muted">
                Responsibilities
              </th>
              <th className="px-3 py-2 text-left font-semibold text-uipath-muted">
                Name
              </th>
              <th className="px-3 py-2 text-left font-semibold text-uipath-muted">
                Contact
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-uipath-line">
                <td className="px-3 py-2 text-uipath-slate">
                  {String(r.role ?? "")}
                </td>
                <td className="px-3 py-2 text-uipath-slate">
                  {String(r.responsibilities ?? "")}
                </td>
                <td className="px-3 py-2 text-uipath-slate">
                  {String(r.name ?? "TBD")}
                </td>
                <td className="px-3 py-2 text-uipath-slate">
                  {String(r.contact ?? "TBD")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ----- Shared shell + TOC ----------------------------------------------

function Shell({
  title,
  meta,
  children,
}: {
  title: string;
  meta: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur shadow-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-uipath-line bg-gradient-to-r from-uipath-cloud to-transparent px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-uipath-success" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-uipath-ink">
            {title}
          </span>
          <span className="text-[10px] text-uipath-muted tabular-nums">
            · {meta}
          </span>
        </div>
      </div>
      {children}
    </section>
  );
}

function Toc({
  sections,
  onClick,
}: {
  sections: Section[];
  onClick: (id: string) => void;
}) {
  return (
    <aside className="border-b lg:border-b-0 lg:border-r border-uipath-line bg-uipath-cloud/30 lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
      <div className="px-3 pt-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-uipath-muted">
        Sections
      </div>
      <nav className="p-2 space-y-0.5">
        {sections.length === 0 ? (
          <div className="px-2 py-1 text-[11px] italic text-uipath-muted">
            No sections.
          </div>
        ) : (
          sections.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onClick(s.id)}
              className="block w-full text-left text-[11px] text-uipath-slate hover:text-uipath-orange hover:bg-white truncate px-2 py-1 rounded transition"
              title={s.title}
            >
              {s.title}
            </button>
          ))
        )}
      </nav>
    </aside>
  );
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
