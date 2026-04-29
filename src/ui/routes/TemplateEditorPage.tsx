import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { downloadArtifact, loadTemplate, updateTemplateDefinition } from '@/lib/api';
import { defaultBucketContext } from '../../uipath/buckets';
import { isAdminUser } from '../../auth/role';
import {
  parseDocxBlocks,
  type ParsedDocxBlock,
  type ParsedDocxSection,
} from '../../templates/parseDocxBlocks';
import type {
  BlockSpec,
  SectionSpec,
  TemplateDefinition,
  TemplateReferenceContent,
} from '../../templates/types';
import { BlockEditor } from '../components/templates/BlockEditor';

export default function TemplateEditorPage() {
  const { id } = useParams<{ id: string }>();
  const [admin, setAdmin] = useState(false);
  const [definition, setDefinition] = useState<TemplateDefinition | null>(null);
  const [parsedSections, setParsedSections] = useState<ParsedDocxSection[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [recordName, setRecordName] = useState<string>('');
  const [recordKind, setRecordKind] = useState<'add' | 'asdd' | 'test_cases' | null>(null);

  // Manual-save model: track `dirty` so we can warn about unsaved changes
  // and disable the Save button when there's nothing to write. Auto-save
  // is intentionally disabled — bucket writes are explicit, triggered
  // only by the "Save now" button. (Earlier iteration debounced auto-save
  // but it stole focus mid-typing and risked overwriting concurrent edits.)
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const initialLoadDoneRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void isAdminUser().then((v) => {
      if (!cancelled) setAdmin(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const tpl = await loadTemplate(id);
        if (!tpl) throw new Error(`Template ${id} not found`);
        if (cancelled) return;
        setDefinition(tpl.definition);
        setRecordName(tpl.record.name);
        setRecordKind(tpl.record.kind);

        if (tpl.record.kind === 'test_cases') {
          // xlsx authoring is Phase D — surface a friendly note.
          setParsedSections([]);
          return;
        }

        const blob = await downloadArtifact(
          defaultBucketContext(),
          tpl.record.bucketTemplatePath,
        );
        if (cancelled) return;
        const parsed = await parseDocxBlocks(blob);
        if (!cancelled) setParsedSections(parsed);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Merge parsed sections with the definition's sections. Each parsed block
  // gets paired with its existing spec (or a default static spec for blocks
  // the parsed docx introduced after the definition was last saved). After
  // those, we APPEND any user-added blocks that exist only in the
  // definition (added via the "+ Add content" buttons on empty sections).
  // Those need a synthesised parsed view since they don't exist in the
  // template body.
  const mergedSections = useMemo(() => {
    if (!parsedSections || !definition) return [];
    return parsedSections.map((parsedSection) => {
      const defSection = definition.sections.find(
        (s) =>
          s.heading.text === parsedSection.heading.text &&
          s.heading.level === parsedSection.heading.level,
      );
      const parsedIndices = new Set(parsedSection.blocks.map((b) => b.index));
      const fromTemplate = parsedSection.blocks.map((parsedBlock) => {
        const existing = defSection?.blocks.find((b) => b.index === parsedBlock.index);
        const spec: BlockSpec = existing ?? {
          kind: 'static',
          id: `block_${parsedBlock.index}`,
          index: parsedBlock.index,
        };
        return { parsed: parsedBlock, spec };
      });
      const userAdded = (defSection?.blocks ?? [])
        .filter((b) => !parsedIndices.has(b.index))
        .map((spec) => ({ parsed: synthesiseParsedBlock(spec), spec }));
      return {
        heading: parsedSection.heading,
        synthetic: parsedSection.synthetic,
        removed: defSection?.removed === true,
        blocks: [...fromTemplate, ...userAdded],
      };
    });
  }, [parsedSections, definition]);

  useEffect(() => {
    if (!definition || !parsedSections || recordKind === 'test_cases') return;
    const next = withReferenceContent(definition, parsedSections);
    if (!next.changed) return;
    setDefinition(next.definition);
  }, [definition, parsedSections, recordKind]);

  const toggleSectionRemoved = useCallback(
    (sectionIdx: number) => {
      setDefinition((prev) => {
        if (!prev || !mergedSections[sectionIdx]) return prev;
        const sectionHeading = mergedSections[sectionIdx].heading;
        const sections = [...prev.sections];
        const existingIdx = sections.findIndex(
          (s) =>
            s.heading.text === sectionHeading.text &&
            s.heading.level === sectionHeading.level,
        );
        if (existingIdx >= 0) {
          sections[existingIdx] = {
            ...sections[existingIdx]!,
            removed: !sections[existingIdx]!.removed,
          };
        } else {
          sections.push({
            heading: sectionHeading,
            blocks: [],
            removed: true,
          });
        }
        return { ...prev, sections };
      });
    },
    [mergedSections],
  );

  const addBlockToSection = useCallback(
    (sectionIdx: number, kind: 'paragraph' | 'table') => {
      setDefinition((prev) => {
        if (!prev || !mergedSections[sectionIdx]) return prev;
        const sectionHeading = mergedSections[sectionIdx].heading;
        const existingBlocks = mergedSections[sectionIdx].blocks.map((b) => b.spec);
        const usedIndices = new Set(existingBlocks.map((b) => b.index));
        let nextIdx = 0;
        while (usedIndices.has(nextIdx)) nextIdx++;
        const newSpec: BlockSpec =
          kind === 'paragraph'
            ? {
                kind: 'static',
                id: `user_${Date.now()}`,
                index: nextIdx,
                overrideContent: { kind: 'paragraph', text: '' },
              }
            : {
                kind: 'static',
                id: `user_${Date.now()}`,
                index: nextIdx,
                overrideContent: {
                  kind: 'table',
                  rows: [
                    ['Column 1', 'Column 2', 'Column 3'],
                    ['', '', ''],
                  ],
                },
              };
        const sections = [...prev.sections];
        const existingIdx = sections.findIndex(
          (s) =>
            s.heading.text === sectionHeading.text &&
            s.heading.level === sectionHeading.level,
        );
        if (existingIdx >= 0) {
          sections[existingIdx] = {
            ...sections[existingIdx]!,
            blocks: [...sections[existingIdx]!.blocks, newSpec],
          };
        } else {
          sections.push({ heading: sectionHeading, blocks: [newSpec] });
        }
        return { ...prev, sections };
      });
    },
    [mergedSections],
  );

  const updateBlock = useCallback(
    (sectionIdx: number, blockIdx: number, next: BlockSpec) => {
      setDefinition((prev) => {
        if (!prev) return prev;
        const merged = mergedSections;
        if (!merged[sectionIdx]) return prev;
        const sectionHeading = merged[sectionIdx].heading;

        const allBlocks = merged[sectionIdx].blocks.map((b, i) =>
          i === blockIdx ? next : b.spec,
        );
        const newSection: SectionSpec = {
          heading: sectionHeading,
          blocks: allBlocks,
        };

        const sections = [...prev.sections];
        const existingIdx = sections.findIndex(
          (s) => s.heading.text === sectionHeading.text && s.heading.level === sectionHeading.level,
        );
        if (existingIdx >= 0) sections[existingIdx] = newSection;
        else sections.push(newSection);
        return { ...prev, sections };
      });
    },
    [mergedSections],
  );

  const handleSave = useCallback(async () => {
    if (!definition || !id) return;
    setSaving(true);
    setSaveStatus('saving');
    setSaveMessage(null);
    try {
      const enriched =
        parsedSections && recordKind !== 'test_cases'
          ? withReferenceContent(definition, parsedSections).definition
          : definition;
      const toSave: TemplateDefinition = {
        ...enriched,
        promptVersion: bumpVersion(enriched.promptVersion),
      };
      await updateTemplateDefinition(id, toSave);
      // Intentionally NOT calling setDefinition() after a save — that would
      // re-render every BlockEditor and steal focus from a textarea/cell
      // the user might still be typing in. The bumped promptVersion lives
      // only in what we wrote to the bucket; bumpVersion strips any prior
      // `-edited-YYYY-MM-DD` suffix so the next save's bump is idempotent.
      setDirty(false);
      setSaveStatus('saved');
    } catch (err) {
      setSaveStatus('error');
      setSaveMessage(`Save failed: ${err instanceof Error ? err.message : err}`);
    } finally {
      setSaving(false);
    }
  }, [definition, id, parsedSections, recordKind]);

  // Mark dirty whenever the definition changes after the initial load. This
  // drives the "Unsaved changes" indicator + enables/disables the Save
  // button. No timer fires — saving is purely manual.
  useEffect(() => {
    if (!definition) return;
    if (!initialLoadDoneRef.current) {
      initialLoadDoneRef.current = true;
      return;
    }
    setDirty(true);
    setSaveStatus('idle');
  }, [definition]);

  // Browser-level guard: warn before closing/reloading the tab when there
  // are unsaved changes so the user doesn't lose them by accident.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  if (loading) return <div className="page-shell py-8 text-sm text-uipath-muted">Loading template…</div>;
  if (error)
    return (
      <div className="page-shell py-8">
        <div className="rounded-md border border-uipath-danger/30 bg-uipath-danger/5 px-4 py-3 text-sm text-uipath-danger">
          {error}
        </div>
        <Link to="/templates" className="mt-3 inline-block text-sm text-uipath-orange">
          ← back to templates
        </Link>
      </div>
    );
  if (!definition) return null;
  const isSpreadsheetTemplate = recordKind === 'test_cases';

  // Derive a quick stats summary so the COE can see at a glance how many
  // blocks are dynamic vs static across the whole template.
  const stats = (() => {
    let total = 0;
    let dynamic = 0;
    let removed = 0;
    let liveSections = 0;
    for (const section of mergedSections) {
      if (section.synthetic) continue;
      if (!section.removed) liveSections++;
      for (const b of section.blocks) {
        total++;
        if (b.spec.removed) removed++;
        else if (b.spec.kind !== 'static') dynamic++;
      }
    }
    return { total, dynamic, removed, liveSections };
  })();

  return (
    <div className="bg-gradient-to-b from-uipath-cloud/30 via-white to-white min-h-screen">
      <div className="page-shell py-8">
        <div className="mb-2 flex items-center gap-2 text-xs text-uipath-muted">
          <Link to="/templates" className="hover:text-uipath-orange">
            Templates
          </Link>
          <span>/</span>
          <span className="truncate">{recordName}</span>
        </div>

        {/* Sticky page header — title, description, save controls, stats bar */}
        <div className="sticky top-0 z-20 -mx-4 border-b border-uipath-line bg-white/95 px-4 pb-4 pt-2 backdrop-blur supports-[backdrop-filter]:bg-white/80 mb-6">
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-uipath-ink truncate">{recordName}</h1>
              <p className="mt-1 text-sm text-uipath-slate">
                {isSpreadsheetTemplate
                  ? 'Excel workbook template for Test Case export. Upload and activation are managed from the Templates page.'
                  : admin
                  ? 'Mark each block static (template content survives verbatim) or dynamic (LLM emits content). For dynamic blocks, set the type and rules so the prompt generates well-shaped output.'
                  : 'Read-only view. Contact an administrator to make changes.'}
              </p>
            </div>
            {admin && !isSpreadsheetTemplate && (
              <div className="flex items-center gap-3 shrink-0">
                <SaveIndicator status={saveStatus} dirty={dirty} />
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || (!dirty && saveStatus !== 'error')}
                  className="rounded-md bg-uipath-orange px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-uipath-orangeDark disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
            {isSpreadsheetTemplate ? (
              <>
                <InfoChip label="Format" value="XLSX" />
                <InfoChip label="Required sheet" value="UAT Test Cases" />
                <InfoChip label="Optional sheet" value="Test Plan" />
              </>
            ) : (
              <>
                <Stat label="Sections" value={stats.liveSections} />
                <Stat label="Blocks" value={stats.total} />
                <Stat label="Dynamic" value={stats.dynamic} accent="orange" />
                <Stat label="Static" value={stats.total - stats.dynamic - stats.removed} accent="slate" />
                {stats.removed > 0 && (
                  <Stat label="Removed" value={stats.removed} accent="muted" />
                )}
              </>
            )}
          </div>
        </div>

      {saveMessage && (
        <div className="mb-4 rounded-md border border-uipath-line bg-uipath-cloud/40 px-3 py-2 text-xs text-uipath-slate">
          {saveMessage}
        </div>
      )}
      {/* Closes the sticky header wrapper — sections render below in the same page-shell. */}

      {isSpreadsheetTemplate ? (
        <div className="rounded-xl border border-uipath-line bg-white p-6 shadow-sm">
          <div className="flex items-start gap-4">
            <span
              aria-hidden
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-uipath-success/10 text-uipath-success"
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="8" y1="13" x2="16" y2="13" />
                <line x1="8" y1="17" x2="16" y2="17" />
                <line x1="12" y1="13" x2="12" y2="17" />
              </svg>
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-uipath-ink">
                Excel template is ready for Test Case export
              </h2>
              <p className="mt-1 max-w-2xl text-sm text-uipath-slate">
                This uploaded workbook is stored as the Test Cases template. When it is
                marked active, the exporter writes generated test cases into the
                <span className="font-semibold text-uipath-ink"> UAT Test Cases</span>
                {' '}sheet and writes UAT plan content into
                <span className="font-semibold text-uipath-ink"> Test Plan</span>
                {' '}when that sheet exists.
              </p>
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <Link
                  to="/templates"
                  className="inline-flex items-center rounded-md bg-uipath-orange px-3 py-1.5 font-semibold text-white transition hover:bg-uipath-orangeDark"
                >
                  Back to templates
                </Link>
                <span className="inline-flex items-center rounded-md border border-uipath-line bg-uipath-cloud px-3 py-1.5 text-uipath-slate">
                  To change layout, upload a revised .xlsx template.
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : mergedSections.length === 0 ? (
        <div className="rounded-xl border border-dashed border-uipath-line bg-uipath-cloud/30 py-12 text-center text-sm text-uipath-slate">
          The uploaded document had no recognizable Heading 1/2/3 paragraphs to walk.
        </div>
      ) : (
        <div className="space-y-6">
          {(() => {
            // Outline counters for §1, §1.1, §3.2.1 … numbering. Mirrors the
            // numbering Word renders in the live template, so the COE can
            // cross-reference cards 1:1 with the source document while
            // editing. Reset at the start of every render pass; H_n bumping
            // resets all deeper levels.
            const counters = [0, 0, 0];
            const numberFor = (level: 1 | 2 | 3) => {
              // Promote empty parent counters to 1 so an H2 that appears
              // before any H1 renders as "1.1" instead of "0.1".
              for (let i = 0; i < level - 1; i++) {
                if (counters[i]! === 0) counters[i] = 1;
              }
              counters[level - 1]!++;
              for (let i = level; i < counters.length; i++) counters[i] = 0;
              return counters.slice(0, level).join('.');
            };
            // Global block counter — bumps once per rendered block across the
            // entire document, regardless of which section it sits in. This
            // gives every block a unique default `block_<N>` outputKey so
            // toggling Static → Dynamic on (say) the second paragraph of §1
            // and the table in §1.1 never collide on the same key.
            let globalBlockNum = 0;
            return mergedSections.map((section, sIdx) => {
              // Synthetic (Cover, TOC) AND removed sections both sit outside
              // the outline numbering. Synthetic shows an "Auto" chip;
              // removed shows nothing in the chip slot. Counter only bumps
              // for live, real sections so subsequent §s renumber when one
              // is deleted.
              const num =
                section.synthetic || section.removed
                  ? null
                  : numberFor(section.heading.level);
              const canDelete = admin && !section.synthetic;
              return (
            <section
              key={`${section.heading.level}|${section.heading.text}|${sIdx}`}
              className={section.removed ? 'opacity-50' : ''}
            >
              <h2 className="mb-2 flex items-center gap-2 text-base font-semibold text-uipath-ink">
                {num !== null ? (
                  <span className="rounded bg-uipath-orange/10 px-2 py-0.5 text-[11px] font-bold text-uipath-orange">
                    {num}
                  </span>
                ) : section.synthetic ? (
                  <span className="rounded bg-uipath-cloud px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-uipath-slate">
                    Auto
                  </span>
                ) : (
                  <span className="rounded bg-uipath-cloud px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-uipath-slate">
                    Removed
                  </span>
                )}
                <span className={section.removed ? 'line-through' : ''}>
                  {section.heading.text}
                </span>
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => toggleSectionRemoved(sIdx)}
                    aria-label={section.removed ? 'Restore this section' : 'Delete this section'}
                    title={
                      section.removed
                        ? 'Restore this section (re-enables it on export and renumbering)'
                        : 'Delete this section (entire heading + content skipped on export)'
                    }
                    className={`ml-auto flex h-7 w-7 items-center justify-center rounded-md border transition ${
                      section.removed
                        ? 'border-uipath-orange bg-white text-uipath-orange hover:bg-uipath-orange/5'
                        : 'border-uipath-line bg-white text-uipath-slate hover:border-uipath-danger/40 hover:text-uipath-danger'
                    }`}
                  >
                    {section.removed ? <SectionRestoreIcon /> : <SectionTrashIcon />}
                  </button>
                )}
              </h2>
              {section.removed ? (
                <div className="rounded-md border border-dashed border-uipath-line bg-uipath-cloud/20 px-3 py-3 text-xs italic text-uipath-muted">
                  Section deleted — heading and {section.blocks.length} block
                  {section.blocks.length === 1 ? '' : 's'} will be skipped on
                  export. Click the restore icon to bring it back.
                </div>
              ) : section.blocks.length === 0 ? (
                <EmptySectionAdd
                  admin={admin}
                  onAddParagraph={() => addBlockToSection(sIdx, 'paragraph')}
                  onAddTable={() => addBlockToSection(sIdx, 'table')}
                />
              ) : (
                <div className="space-y-2">
                  {section.blocks.map((b, bIdx) => {
                    // Each block bumps the document-wide counter. The user
                    // sees a single, predictable `block_1, block_2, block_3
                    // …` sequence in document order, with no per-section
                    // collisions. Static blocks count too — that way if the
                    // user later toggles one to Dynamic, its position in
                    // the global ordering is reflected in the suggested
                    // key (no renumbering of existing dynamic blocks).
                    globalBlockNum++;
                    const suggestedOutputKey = `block_${globalBlockNum}`;
                    return (
                      <BlockEditor
                        key={b.spec.id}
                        parsed={b.parsed}
                        spec={b.spec}
                        onChange={(next) => updateBlock(sIdx, bIdx, next)}
                        readOnly={!admin}
                        suggestedOutputKey={suggestedOutputKey}
                      />
                    );
                  })}
                </div>
              )}
            </section>
              );
            });
          })()}
        </div>
      )}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent?: 'orange' | 'slate' | 'muted';
}) {
  const tone =
    accent === 'orange'
      ? 'border-uipath-orange/40 bg-uipath-orange/5 text-uipath-orange'
      : accent === 'muted'
        ? 'border-uipath-line2 bg-uipath-cloud/30 text-uipath-muted'
        : 'border-uipath-line bg-white text-uipath-slate';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${tone}`}
    >
      <span className="font-bold">{value}</span>
      <span className="text-uipath-muted">{label.toLowerCase()}</span>
    </span>
  );
}

function InfoChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-uipath-line bg-white px-2.5 py-1 font-medium text-uipath-slate">
      <span className="text-uipath-muted">{label}</span>
      <span className="font-bold text-uipath-ink">{value}</span>
    </span>
  );
}

function EmptySectionAdd({
  admin,
  onAddParagraph,
  onAddTable,
}: {
  admin: boolean;
  onAddParagraph: () => void;
  onAddTable: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  // Non-admins always see the simple notice — they can't add content.
  if (!admin) {
    return (
      <div className="rounded-md border border-dashed border-uipath-line bg-uipath-cloud/30 px-3 py-4 text-xs text-uipath-muted">
        No content blocks under this heading.
      </div>
    );
  }

  // Admin, default state: same notice, plus a small `+` to opt in. The
  // section stays "as old" (no add options visible) unless the admin
  // explicitly chooses to add content.
  if (!expanded) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-uipath-line bg-uipath-cloud/30 px-3 py-3 text-xs text-uipath-muted">
        <span>No content blocks under this heading.</span>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label="Add content block"
          title="Add content block"
          className="flex h-6 w-6 items-center justify-center rounded-md border border-uipath-line bg-white text-uipath-slate transition hover:border-uipath-orange hover:text-uipath-orange"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
      </div>
    );
  }

  // Admin opted in — show paragraph/table picker.
  return (
    <div className="rounded-md border border-dashed border-uipath-orange/60 bg-uipath-orange/5 px-3 py-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-uipath-ink">
          Add a block to this section
        </span>
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="text-[11px] font-semibold text-uipath-muted hover:text-uipath-slate"
        >
          Cancel
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            onAddParagraph();
            setExpanded(false);
          }}
          className="rounded-md border border-uipath-line bg-white px-3 py-1.5 text-xs font-semibold text-uipath-slate transition hover:border-uipath-orange hover:text-uipath-orange"
        >
          + Paragraph
        </button>
        <button
          type="button"
          onClick={() => {
            onAddTable();
            setExpanded(false);
          }}
          className="rounded-md border border-uipath-line bg-white px-3 py-1.5 text-xs font-semibold text-uipath-slate transition hover:border-uipath-orange hover:text-uipath-orange"
        >
          + Table
        </button>
      </div>
    </div>
  );
}

/**
 * For user-added blocks (those in the definition but not in the parsed
 * docx), build a synthetic ParsedDocxBlock that mirrors the spec's
 * overrideContent. The BlockEditor uses this for its left-pane preview.
 */
function synthesiseParsedBlock(spec: BlockSpec): ParsedDocxBlock {
  if (spec.kind === 'static' && spec.overrideContent?.kind === 'table') {
    const rows = spec.overrideContent.rows;
    const cols = rows[0]?.length ?? 0;
    return {
      index: spec.index,
      kind: 'table',
      preview: `Table — ${rows.length} row${rows.length === 1 ? '' : 's'} × ${cols} col${cols === 1 ? '' : 's'} (added)`,
      text: '',
      tableHeaders: rows[0],
      tableRows: rows,
    };
  }
  if (spec.kind === 'static' && spec.overrideContent?.kind === 'paragraph') {
    const text = spec.overrideContent.text;
    return {
      index: spec.index,
      kind: 'paragraph',
      preview: text.slice(0, 140) + (text.length > 140 ? '…' : ''),
      text,
    };
  }
  return {
    index: spec.index,
    kind: 'paragraph',
    preview: '(user-added block — fill in content on the left)',
    text: '',
  };
}

function withReferenceContent(
  definition: TemplateDefinition,
  parsedSections: ParsedDocxSection[],
): { definition: TemplateDefinition; changed: boolean } {
  const parsedByHeading = new Map(
    parsedSections.map((section) => [
      `${section.heading.level}|${section.heading.text}`,
      section,
    ]),
  );

  let changed = false;
  const sections = definition.sections.map((section) => {
    const parsed = parsedByHeading.get(`${section.heading.level}|${section.heading.text}`);
    if (!parsed) return section;

    let sectionChanged = false;
    const blocks = section.blocks.map((block) => {
      if (block.kind === 'static') return block;

      const parsedBlock = parsed.blocks.find((candidate) => candidate.index === block.index);
      const referenceContent = parsedBlock
        ? referenceContentFromParsedBlock(parsedBlock)
        : undefined;
      if (!referenceContent || referenceContentEquals(block.referenceContent, referenceContent)) {
        return block;
      }

      sectionChanged = true;
      return { ...block, referenceContent };
    });

    if (!sectionChanged) return section;
    changed = true;
    return { ...section, blocks };
  });

  return changed ? { definition: { ...definition, sections }, changed } : { definition, changed };
}

function referenceContentFromParsedBlock(
  parsed: ParsedDocxBlock,
): TemplateReferenceContent | undefined {
  if (parsed.kind === 'paragraph') {
    const text = parsed.text ?? '';
    return text.trim().length > 0 ? { kind: 'paragraph', text } : undefined;
  }

  const headers = parsed.tableHeaders ?? [];
  const rows = parsed.tableRows ?? [];
  const allRows = rows.length > 0 ? rows : headers.length > 0 ? [headers] : [];
  if (allRows.length === 0) return undefined;
  return {
    kind: 'table',
    rows: allRows.map((row) => row.map((cell) => cell ?? '')),
    ...(parsed.tableRowsTruncated ? { truncated: true } : {}),
  };
}

function referenceContentEquals(
  left: TemplateReferenceContent | undefined,
  right: TemplateReferenceContent,
): boolean {
  if (!left || left.kind !== right.kind) return false;
  if (left.kind === 'paragraph') {
    return right.kind === 'paragraph' && left.text === right.text;
  }
  if (right.kind !== 'table') return false;
  if ((left.truncated ?? false) !== (right.truncated ?? false)) return false;
  if (left.rows.length !== right.rows.length) return false;
  for (let r = 0; r < left.rows.length; r++) {
    const leftRow = left.rows[r] ?? [];
    const rightRow = right.rows[r] ?? [];
    if (leftRow.length !== rightRow.length) return false;
    for (let c = 0; c < leftRow.length; c++) {
      if ((leftRow[c] ?? '') !== (rightRow[c] ?? '')) return false;
    }
  }
  return true;
}

function SectionTrashIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function SectionRestoreIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <polyline points="3 4 3 10 9 10" />
    </svg>
  );
}

function SaveIndicator({
  status,
  dirty,
}: {
  status: 'idle' | 'saving' | 'saved' | 'error';
  dirty: boolean;
}) {
  if (status === 'saving') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-uipath-muted">
        <span className="h-2 w-2 animate-pulse rounded-full bg-uipath-orange" />
        Saving…
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="text-xs font-medium text-uipath-danger">
        Save failed — try again
      </span>
    );
  }
  if (dirty) {
    return (
      <span className="text-xs font-medium text-uipath-orange">
        Unsaved changes
      </span>
    );
  }
  if (status === 'saved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-uipath-success">
        <svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
          <path
            fillRule="evenodd"
            d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
            clipRule="evenodd"
          />
        </svg>
        All changes saved
      </span>
    );
  }
  return null;
}

function bumpVersion(current: string): string {
  // Append/refresh a date suffix so audits can tell when the rules were last
  // edited even when the COE doesn't manually adjust the version string.
  const today = new Date().toISOString().slice(0, 10);
  const stripped = current.replace(/-edited-\d{4}-\d{2}-\d{2}$/, '');
  return `${stripped}-edited-${today}`;
}
