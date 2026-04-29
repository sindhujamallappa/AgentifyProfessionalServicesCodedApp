// Streamdown treats `$$` as math syntax. Business templates sometimes use it
// as a currency placeholder, so escape it before preview rendering.
function escapeDoubleDollarDelimiters(md: string): string {
  return md.replace(/(^|[^\\])\$\$/g, (_match, prefix: string) => `${prefix}\\$\\$`);
}

function normalizeLegacyCurrencyLabel(md: string): string {
  return md.replace(/Potential Value Gain Annually \(\$\$\)/g, "Potential Value Gain Annually (Currency)");
}

// GFM requires the separator row column count to match the header row.
// The LLM occasionally emits one fewer separator cell (e.g. 6 dashes for a
// 7-column header). remark-gfm is strict and falls back to plain text in that
// case, while the docx exporter handles it gracefully. This normalizer fixes
// the mismatch so Streamdown always renders a proper table.
function fixTableSeparators(md: string): string {
  const lines = md.split("\n");
  for (let i = 1; i < lines.length; i++) {
    const sep = lines[i].trim();
    if (!sep.startsWith("|") || !sep.endsWith("|")) continue;
    if (!/^[\|:\- ]+$/.test(sep)) continue;
    const prev = lines[i - 1].trim();
    if (!prev.startsWith("|") || !prev.endsWith("|")) continue;
    const headerCols = prev.split("|").filter((c) => c.trim() !== "").length;
    const sepCols = sep.split("|").filter((c) => c.trim() !== "").length;
    if (headerCols !== sepCols) {
      lines[i] = "|" + Array(headerCols).fill("---|").join("");
    }
  }
  return lines.join("\n");
}

function highlightSmePlaceholders(md: string): string {
  return md.replace(
    /To\s+be\s+completed\s+by\s+SME/gi,
    (match) => `[${match}](#sme-placeholder-review)`,
  );
}

export function prepareMarkdownForPreview(md: string): string {
  return highlightSmePlaceholders(
    escapeDoubleDollarDelimiters(fixTableSeparators(normalizeLegacyCurrencyLabel(md))),
  );
}
