export const MERMAID_LIGHT = {
  primaryColor: '#FFE7DE',
  primaryTextColor: '#11213D',
  primaryBorderColor: '#FA4616',
  secondaryColor: '#F0F9FC',
  secondaryTextColor: '#11213D',
  secondaryBorderColor: '#D5E3E8',
  tertiaryColor: '#E8F4F8',
  tertiaryTextColor: '#3C4858',
  tertiaryBorderColor: '#D5E3E8',
  lineColor: '#3C4858',
  textColor: '#11213D',
  mainBkg: '#FFE7DE',
  nodeBorder: '#FA4616',
  nodeTextColor: '#11213D',
  edgeLabelBackground: '#FFFFFF',
  defaultLinkColor: '#3C4858',
  clusterBkg: '#F0F9FC',
  clusterBorder: '#D5E3E8',
  titleColor: '#11213D',
  actorBkg: '#FFE7DE',
  actorBorder: '#FA4616',
  actorTextColor: '#11213D',
  actorLineColor: '#3C4858',
  signalColor: '#3C4858',
  signalTextColor: '#11213D',
  noteBkgColor: '#F0F9FC',
  noteBorderColor: '#D5E3E8',
  noteTextColor: '#11213D',
  activationBkgColor: '#FFE7DE',
  activationBorderColor: '#FA4616',
  background: '#FFFFFF',
  fontFamily: 'system-ui, sans-serif',
  fontSize: '14px',
} as const;

export const MERMAID_DARK = {
  primaryColor: '#4A1A0A',
  primaryTextColor: '#F0F4F5',
  primaryBorderColor: '#FA4616',
  secondaryColor: '#1D2D34',
  secondaryTextColor: '#C8D8DF',
  secondaryBorderColor: '#425259',
  tertiaryColor: '#253840',
  tertiaryTextColor: '#A8B5B9',
  tertiaryBorderColor: '#425259',
  lineColor: '#7A9098',
  textColor: '#F0F4F5',
  mainBkg: '#4A1A0A',
  nodeBorder: '#FA4616',
  nodeTextColor: '#F0F4F5',
  edgeLabelBackground: '#253840',
  defaultLinkColor: '#7A9098',
  clusterBkg: '#1D2D34',
  clusterBorder: '#425259',
  titleColor: '#F0F4F5',
  actorBkg: '#4A1A0A',
  actorBorder: '#FA4616',
  actorTextColor: '#F0F4F5',
  actorLineColor: '#7A9098',
  signalColor: '#7A9098',
  signalTextColor: '#F0F4F5',
  noteBkgColor: '#1D2D34',
  noteBorderColor: '#425259',
  noteTextColor: '#C8D8DF',
  activationBkgColor: '#4A1A0A',
  activationBorderColor: '#FA4616',
  background: '#172125',
  fontFamily: 'system-ui, sans-serif',
  fontSize: '14px',
} as const;

export function sanitizeMermaid(raw: string): string {
  let s = raw
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2013|\u2014/g, '-')
    .replace(/<br\s*\/>/gi, '<br>')
    .trim();

  if (s.startsWith('```')) {
    s = s.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim();
  }

  s = normalizeFlowchartDirection(s);
  s = stripMermaidUrls(s);
  s = sanitizeMermaidShapeLabels(s);

  const needsQuoting = /[():,/?&%#]/;
  const shapeRe =
    /(\s|^)([A-Za-z_][\w-]*)\s*(\[\[|\[\(|\(\(|\(\[|\{\{|\{|\[|\(|>)([^\]\)\}>\n"]+?)(\]\]|\)\]|\)\)|\]\)|\}\}|\}|\]|\)|\])/g;
  s = s.replace(shapeRe, (_m, pre, id, open, label, close) => {
    const trimmed = sanitizeMermaidLabelText(label);
    if (trimmed.startsWith('"') || !needsQuoting.test(trimmed)) {
      return `${pre}${id}${open}${trimmed}${close}`;
    }
    return `${pre}${id}${open}"${trimmed}"${close}`;
  });

  s = s.replace(
    /\|([^|]+)\|/g,
    (_m, lbl: string) => `|${sanitizeMermaidLabelText(lbl) || 'Next'}|`,
  );

  s = s.replace(/\r\n?/g, '\n');
  return s;
}

function normalizeFlowchartDirection(source: string): string {
  return source.replace(/^\s*(flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/i, 'flowchart TD');
}

function stripMermaidUrls(source: string): string {
  return source
    .replace(
      /!?\[([^\]\n]*)\]\((?:https?:\/\/|image:\/\/|www\.)[^)\n]*\)/gi,
      '$1',
    )
    .replace(/\b(?:https?:\/\/|www\.|image:\/\/)[^\s\]\)\}|"'<>]+/gi, ' ');
}

function sanitizeMermaidShapeLabels(source: string): string {
  const shapeRe =
    /(\b[A-Za-z_][\w-]*)\s*(\[\[|\[\(|\(\(|\(\[|\{\{|\{|\[|\(|>)([^\n]*?)(\]\]|\)\]|\)\)|\]\)|\}\}|\}|\]|\)|\])/g;
  return source.replace(shapeRe, (_match, id, open, label, close) => {
    const normalizedOpen = open === '{{' ? '{' : open;
    const normalizedClose = mermaidShapeCloseFor(normalizedOpen, close);
    return `${id}${normalizedOpen}${sanitizeMermaidLabelText(label)}${normalizedClose}`;
  });
}

function mermaidShapeCloseFor(open: string, fallback: string): string {
  switch (open) {
    case '[[':
      return ']]';
    case '[(':
      return ')]';
    case '((':
      return '))';
    case '([':
      return '])';
    case '{':
      return '}';
    case '[':
      return ']';
    case '(':
      return ')';
    case '>':
      return ']';
    default:
      return fallback;
  }
}

function sanitizeMermaidLabelText(label: string): string {
  const leading = label.match(/^\s*/)?.[0] ?? '';
  const trailing = label.match(/\s*$/)?.[0] ?? '';
  let body = label.trim();
  const quote = /^(['"])([\s\S]*)\1$/.exec(body);
  if (quote) body = quote[2] ?? '';

  body = stripMermaidUrls(body)
    .replace(/[.,:;/?&%#@!$*+=\\]+/g, ' ')
    .replace(/[()[\]{}<>]+/g, ' ')
    .replace(/["']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const safe = body || 'Step';
  return quote
    ? `${leading}${quote[1]}${safe}${quote[1]}${trailing}`
    : `${leading}${safe}${trailing}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isMermaidFenceLang(lang: string): boolean {
  return /^(mermaid|mmd)\b/i.test(lang.trim());
}

export function sanitizeMermaidMarkdown(markdown: string): string {
  if (!markdown.trim()) return markdown;

  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let changed = false;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*(.*)$/.exec(line);
    if (!fence) {
      out.push(line);
      i++;
      continue;
    }

    const fenceMarker = fence[1]!;
    const fenceLang = fence[2]!.trim();
    i++;

    const codeLines: string[] = [];
    while (i < lines.length && !lines[i]!.trim().startsWith(fenceMarker)) {
      codeLines.push(lines[i]!);
      i++;
    }
    const hasClosingFence = i < lines.length;
    if (hasClosingFence) i++;

    const code = codeLines.join('\n');
    if (isRenderableMermaidBlock(code, fenceLang)) {
      out.push(`${fenceMarker}mermaid`);
      out.push(sanitizeMermaid(code));
      out.push(fenceMarker);
      changed = true;
      continue;
    }

    out.push(line);
    out.push(...codeLines);
    if (hasClosingFence) out.push(lines[i - 1]!);
  }

  if (changed) return out.join('\n');

  const whole = sanitizeMermaid(markdown);
  if (looksLikeCompleteMermaidDiagram(whole)) return whole;
  return markdown;
}

export function isRenderableMermaidBlock(source: string, fenceLang = ''): boolean {
  const code = sanitizeMermaid(source);
  if (!code.trim()) return false;
  return isMermaidFenceLang(fenceLang) || looksLikeCompleteMermaidDiagram(code);
}

export function looksLikeCompleteMermaidDiagram(code: string): boolean {
  const trimmed = code.trim();
  if (trimmed.length < 20) return false;
  const hasHeader =
    /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|mindmap|timeline|quadrantChart)/.test(
      trimmed,
    );
  if (!hasHeader) return false;
  return /-->|---|==>|-.->|:::|->/.test(trimmed);
}
