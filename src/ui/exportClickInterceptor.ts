/**
 * Hash-URL export interceptor. The ported components emit
 * `<a href="#/export/{format}/{stageId}" download>Download …</a>` via
 * stageDocxUrl / stageXlsxUrl or direct zip links. This listener catches those
 * clicks at document level and triggers the client-side generator so the
 * components can stay unmodified.
 */
import { getJob, getStage } from '../uipath/dataAdapter';
import {
  buildStageDocxInputFromStage,
  docFilenameForKind,
  safeFileLabel,
} from '../export/stageDocxInput';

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
      const projectLabel = await projectLabels(stage.job_id);
      if (format === 'docx') {
        const { downloadStageDocx } = await import('../export/docx');
        await downloadStageDocx(`${projectLabel.file}-${docFilenameForKind(kind)}.docx`, {
          ...buildStageDocxInputFromStage(stage, {
            processName: projectLabel.display,
          }),
        });
      } else if (format === 'xlsx') {
        const payload = stage.output?.content_json as
          | { test_cases?: unknown[]; uat_plan?: unknown }
          | undefined;
        if (!payload?.test_cases) {
          alert('No test cases content found for this stage.');
          return;
        }
        const { downloadTestCasesXlsx } = await import('../export/xlsx');
        await downloadTestCasesXlsx(`${projectLabel.file}-TestCases.xlsx`, {
          processName: projectLabel.display,
          testCases: payload.test_cases as never,
          uatPlan: (payload.uat_plan ?? {}) as never,
        });
      } else if (format === 'zip') {
        const { downloadCodeGenBundle } = await import('../export/bundle');
        await downloadCodeGenBundle(projectLabel.display, stage.job_id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      alert(`Export failed: ${msg}`);
    }
  };

  document.addEventListener('click', handler);
  return () => document.removeEventListener('click', handler);
}

async function projectLabels(jobId: string): Promise<{ display: string; file: string }> {
  try {
    const job = await getJob(jobId);
    const display = job.project_name?.trim() || 'Project';
    return { display, file: safeFileLabel(display) };
  } catch {
    return { display: 'Project', file: 'Project' };
  }
}
