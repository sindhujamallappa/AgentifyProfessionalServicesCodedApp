/**
 * Code Gen handoff bundle. Packages ADD.docx + ASDD.docx + TestCases.xlsx +
 * briefing.md + project.json into a single .zip the developer drops into
 * UiPath Studio. Everything is generated client-side from the approved
 * stage outputs already in the bucket — no server roundtrip.
 */
import JSZip from 'jszip';
import { buildStageDocx } from './docx';
import { safeFileLabel } from './stageDocxInput';
import { buildTestCasesXlsx } from './xlsx';
import { getJob, getStage } from '../uipath/dataAdapter';
import { ADD_SECTIONS } from '../prompts/add';
import { ASDD_SECTIONS } from '../prompts/asdd';

export async function buildCodeGenBundle(
  projectName: string,
  jobId: string,
): Promise<Blob> {
  const zip = new JSZip();
  const job = await getJob(jobId);

  const addStage = job.stages.find((s) => s.kind === 'add' || s.kind === 'pdd');
  const asddStage = job.stages.find((s) => s.kind === 'asdd' || s.kind === 'sdd');
  const testsStage = job.stages.find((s) => s.kind === 'test_cases');
  const codeGenStage = job.stages.find((s) => s.kind === 'code_gen');

  const manifest: Record<string, unknown> = {
    project: {
      id: jobId,
      name: job.project_name,
      source_filename: job.source_filename,
      created_at: job.created_at,
    },
    stages: job.stages.map((s) => ({
      kind: s.kind,
      status: s.status,
      completed_at: s.completed_at,
    })),
    generated_at: new Date().toISOString(),
  };

  if (addStage) {
    const add = await getStage(addStage.id);
    if (add.output?.content_json) {
      const docx = await buildStageDocx({
        documentTitle: 'Agent Design Document (ADD)',
        processName: projectName,
        templateKind: 'add',
        sections: Object.entries(add.output.content_json)
          .filter(([, v]) => typeof v === 'string' && (v as string).trim().length > 0)
          .map(([key, v]) => ({
            key,
            label: ADD_SECTIONS.find((s) => s.key === key)?.label ?? key,
            body: v as string,
          })),
      });
      zip.file('ADD.docx', docx);
    }
  }

  if (asddStage) {
    const asdd = await getStage(asddStage.id);
    if (asdd.output?.content_json) {
      const docx = await buildStageDocx({
        documentTitle: 'Agentic Solution Design Document (ASDD)',
        processName: projectName,
        templateKind: 'asdd',
        sections: Object.entries(asdd.output.content_json)
          .filter(([, v]) => typeof v === 'string' && (v as string).trim().length > 0)
          .map(([key, v]) => ({
            key,
            label: ASDD_SECTIONS.find((s) => s.key === key)?.label ?? key,
            body: v as string,
          })),
      });
      zip.file('ASDD.docx', docx);
    }
  }

  if (testsStage) {
    const tests = await getStage(testsStage.id);
    const payload = tests.output?.content_json as
      | { test_cases?: unknown[]; uat_plan?: unknown }
      | undefined;
    if (payload?.test_cases) {
      const xlsx = await buildTestCasesXlsx({
        processName: projectName,
        testCases: payload.test_cases as never,
        uatPlan: (payload.uat_plan ?? {}) as never,
      });
      zip.file('TestCases.xlsx', xlsx);
    }
  }

  if (codeGenStage) {
    const cg = await getStage(codeGenStage.id);
    if (cg.output?.content_md) {
      zip.file('briefing.md', cg.output.content_md);
    }
  }

  zip.file('project.json', JSON.stringify(manifest, null, 2));

  return await zip.generateAsync({ type: 'blob' });
}

export async function downloadCodeGenBundle(
  projectName: string,
  jobId: string,
): Promise<void> {
  const blob = await buildCodeGenBundle(projectName, jobId);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFileLabel(projectName)}-bundle.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}
