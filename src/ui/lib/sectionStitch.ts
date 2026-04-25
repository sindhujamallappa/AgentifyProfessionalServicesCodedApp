// Stitches a stage's per-section `content_json` dict into one big markdown
// document for the unified editor, and splits the edited markdown back
// into the dict on save. Each section is wrapped with an invisible HTML
// comment marker — `<!-- section:{key} -->` — so the round-trip survives
// heading edits by reviewers. Streamdown renders HTML comments as nothing,
// so the preview pane stays clean.

export type SectionSchema = {
  groups: { title: string; keys: string[] }[];
  labels: Record<string, string>;
};

const MARKER_RE = /<!--\s*section:([a-zA-Z0-9_]+)\s*-->/g;

export function stitchSections(
  content: Record<string, string>,
  schema: SectionSchema,
): string {
  const parts: string[] = [];
  for (const group of schema.groups) {
    parts.push(`<!-- group:${group.title} -->`);
    for (const key of group.keys) {
      const label = schema.labels[key] ?? key;
      const body = (content[key] ?? "").trim();
      parts.push(`<!-- section:${key} -->`);
      parts.push(`# ${label}`);
      parts.push("");
      parts.push(body.length > 0 ? body : "_Not yet drafted._");
      parts.push("");
    }
  }
  return parts.join("\n").trimEnd() + "\n";
}

export type SplitResult = {
  content: Record<string, string>;
  missingKeys: string[];
  unknownKeys: string[];
};

export function splitSections(
  markdown: string,
  schema: SectionSchema,
): SplitResult {
  const expectedKeys = new Set<string>();
  for (const group of schema.groups) {
    for (const key of group.keys) expectedKeys.add(key);
  }

  const positions: { key: string; start: number; end: number }[] = [];
  MARKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKER_RE.exec(markdown)) !== null) {
    positions.push({ key: match[1], start: match.index, end: match.index + match[0].length });
  }

  const content: Record<string, string> = {};
  const unknownKeys: string[] = [];

  for (let i = 0; i < positions.length; i++) {
    const cur = positions[i];
    const nextStart = i + 1 < positions.length ? positions[i + 1].start : markdown.length;
    let body = markdown.slice(cur.end, nextStart);

    // Drop the immediate `# Heading` line that follows the marker, if present.
    // Keeps split symmetric with stitchSections which emits the heading.
    body = body.replace(/^\s*\n/, "").replace(/^#\s[^\n]*\n?/, "");

    // Drop trailing "group:" comment that may appear between sections.
    body = body.replace(/<!--\s*group:[^>]*-->\s*$/, "");

    body = body.trim();

    if (!expectedKeys.has(cur.key)) {
      unknownKeys.push(cur.key);
      continue;
    }
    content[cur.key] = body;
  }

  const missingKeys: string[] = [];
  for (const key of expectedKeys) {
    if (!(key in content)) missingKeys.push(key);
  }

  return { content, missingKeys, unknownKeys };
}
