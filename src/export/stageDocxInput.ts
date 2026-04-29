import type { BuildDocxInput, DocxSectionInput, DocxTemplateKind } from './docx';

type StageDocxSource = {
  kind: string;
  output?: {
    content_json?: Record<string, unknown>;
    content_md?: string;
  } | null;
};

export function documentTitleForKind(kind: string): string {
  if (kind === 'add' || kind === 'pdd') return 'Agent Design Document (ADD)';
  if (kind === 'asdd' || kind === 'sdd') return 'Agentic Solution Design Document (ASDD)';
  if (kind === 'test_cases') return 'Test Cases & UAT Plan';
  if (kind === 'code_gen') return 'Build Automation Briefing';
  return 'Agentify Deliverable';
}

export function docFilenameForKind(kind: string): string {
  if (kind === 'add' || kind === 'pdd') return 'ADD';
  if (kind === 'asdd' || kind === 'sdd') return 'ASDD';
  if (kind === 'test_cases') return 'TestCases';
  if (kind === 'code_gen') return 'Briefing';
  return 'Deliverable';
}

export function templateKindForStageKind(kind: string): DocxTemplateKind {
  if (kind === 'add' || kind === 'pdd') return 'add';
  if (kind === 'asdd' || kind === 'sdd') return 'asdd';
  return 'generic';
}

export function processNameFromDocumentTitle(title: string | undefined): string | undefined {
  const trimmed = title?.trim();
  if (!trimmed) return undefined;
  const marker = ' - ';
  const idx = trimmed.lastIndexOf(marker);
  if (idx <= 0) return trimmed;
  return trimmed.slice(0, idx).trim() || undefined;
}

export function safeDocxFilename(label: string, kind: string): string {
  return `${safeFileLabel(label)}-${docFilenameForKind(kind)}.docx`;
}

export function safeFileLabel(label: string): string {
  return label.replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'Project';
}

export function contentToDocxSections(
  content: Record<string, unknown>,
  orderedKeys?: readonly string[],
): DocxSectionInput[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const key of orderedKeys ?? []) {
    if (key in content && !seen.has(key)) {
      keys.push(key);
      seen.add(key);
    }
  }
  for (const key of Object.keys(content)) {
    if (!seen.has(key)) keys.push(key);
  }

  return keys
    .map((key) => [key, content[key]] as const)
    .filter(([, value]) => typeof value === 'string' && value.trim().length > 0)
    .map(([key, value]) => ({
      key,
      label: humanize(key),
      body: value as string,
    }));
}

export function stageToDocxSections(stage: StageDocxSource): DocxSectionInput[] {
  const json = stage.output?.content_json ?? {};
  const entries = contentToDocxSections(json);
  if (entries.length > 0) return entries;

  // Fallback: slice markdown into sections by our <!-- section:key --> markers.
  const md = stage.output?.content_md ?? '';
  const re = /<!--\s*section:([\w_]+)\s*-->\s*\n#\s+([^\n]+)\n([\s\S]*?)(?=<!--\s*section:|$)/g;
  const out: DocxSectionInput[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    out.push({ key: m[1]!, label: m[2]!.trim(), body: m[3]!.trim() });
  }
  return out;
}

export function buildStageDocxInputFromStage(
  stage: StageDocxSource,
  options: {
    documentTitle?: string;
    processName?: string;
  } = {},
): BuildDocxInput {
  return {
    documentTitle: options.documentTitle ?? documentTitleForKind(stage.kind),
    sections: stageToDocxSections(stage),
    processName: options.processName,
    templateKind: templateKindForStageKind(stage.kind),
  };
}

export function buildStageDocxInputFromContent(options: {
  kind: string;
  content: Record<string, unknown>;
  documentTitle?: string;
  processName?: string;
  orderedKeys?: readonly string[];
}): BuildDocxInput {
  return {
    documentTitle: options.documentTitle ?? documentTitleForKind(options.kind),
    sections: contentToDocxSections(options.content, options.orderedKeys),
    processName: options.processName,
    templateKind: templateKindForStageKind(options.kind),
  };
}

function humanize(key: string): string {
  return key
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bAdd\b/g, 'ADD')
    .replace(/\bAsdd\b/g, 'ASDD')
    .replace(/\bUat\b/g, 'UAT');
}
