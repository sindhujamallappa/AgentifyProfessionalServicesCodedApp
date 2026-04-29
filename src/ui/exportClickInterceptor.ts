/**
 * Hash-URL export interceptor. The ported components emit
 * `<a href="#/export/{format}/{stageId}" download>Download …</a>` via
 * stageDocxUrl / stageXlsxUrl / stageZipUrl. This listener catches those
 * clicks at document level and triggers the client-side generator so the
 * components can stay unmodified.
 */
import { getStage } from '../uipath/dataAdapter';
import { downloadStageDocx } from '../export/docx';
import { downloadTestCasesXlsx } from '../export/xlsx';
import { downloadCodeGenBundle } from '../export/bundle';

const EXPORT_PREFIX = '#/export/';

export function installExportClickInterceptor(): () => void {
  const handler = async (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest?.('a') as HTMLAnchorElement | null;
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!href.startsWith(EXPORT_PREFIX)) return;
    event.preventDefault();

    const [, , format, stageId] = href.split('/');
    if (!format || !stageId) return;

    try {
      const stage = await getStage(stageId);
      const kind = stage.kind;
      const projectLabel = await friendlyProjectLabel(stage.job_id);
      if (format === 'docx') {
        const sections = toDocxSections(stage);
        const templateKind =
          kind === 'add' || kind === 'pdd'
            ? 'add'
            : kind === 'asdd' || kind === 'sdd'
              ? 'asdd'
              : 'generic';
        await downloadStageDocx(`${projectLabel}-${docFilename(kind)}.docx`, {
          documentTitle: documentTitleFor(kind),
          sections,
          processName: projectLabel,
          templateKind,
        });
      } else if (format === 'xlsx') {
        const payload = stage.output?.content_json as
          | { test_cases?: unknown[]; uat_plan?: unknown }
          | undefined;
        if (!payload?.test_cases) {
          alert('No test cases content found for this stage.');
          return;
        }
        await downloadTestCasesXlsx(`${projectLabel}-TestCases.xlsx`, {
          processName: projectLabel,
          testCases: payload.test_cases as never,
          uatPlan: (payload.uat_plan ?? {}) as never,
        });
      } else if (format === 'zip') {
        await downloadCodeGenBundle(projectLabel, stage.job_id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      alert(`Export failed: ${msg}`);
    }
  };

  document.addEventListener('click', handler);
  return () => document.removeEventListener('click', handler);
}

function documentTitleFor(kind: string): string {
  if (kind === 'add' || kind === 'pdd') return 'Agent Design Document (ADD)';
  if (kind === 'asdd' || kind === 'sdd') return 'Agentic Solution Design Document (ASDD)';
  if (kind === 'test_cases') return 'Test Cases & UAT Plan';
  if (kind === 'code_gen') return 'Build Automation Briefing';
  return 'Agentify Deliverable';
}

function docFilename(kind: string): string {
  if (kind === 'add' || kind === 'pdd') return 'ADD';
  if (kind === 'asdd' || kind === 'sdd') return 'ASDD';
  if (kind === 'test_cases') return 'TestCases';
  if (kind === 'code_gen') return 'Briefing';
  return 'Deliverable';
}

async function friendlyProjectLabel(jobId: string): Promise<string> {
  try {
    const { getJob } = await import('../uipath/dataAdapter');
    const job = await getJob(jobId);
    return (job.project_name ?? 'Project').replace(/[^\w\-]+/g, '_').slice(0, 40) || 'Project';
  } catch {
    return 'Project';
  }
}

function toDocxSections(stage: {
  output?: { content_json?: Record<string, unknown>; content_md?: string } | null;
}): { key: string; label: string; body: string }[] {
  const json = stage.output?.content_json ?? {};
  const entries = Object.entries(json).filter(
    ([, v]) => typeof v === 'string' && v.trim().length > 0,
  );
  if (entries.length > 0) {
    return entries.map(([key, v]) => ({
      key,
      label: humanize(key),
      body: v as string,
    }));
  }
  // Fallback: slice markdown into sections by our <!-- section:key --> markers.
  const md = stage.output?.content_md ?? '';
  const re = /<!--\s*section:([\w_]+)\s*-->\s*\n#\s+([^\n]+)\n([\s\S]*?)(?=<!--\s*section:|$)/g;
  const out: { key: string; label: string; body: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    out.push({ key: m[1]!, label: m[2]!.trim(), body: m[3]!.trim() });
  }
  return out;
}

function humanize(key: string): string {
  return key
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bAdd\b/g, 'ADD')
    .replace(/\bAsdd\b/g, 'ASDD')
    .replace(/\bUat\b/g, 'UAT');
}
