/**
 * Tolerant JSON parsing for LLM output. The LLM Gateway occasionally returns:
 *   - JSON wrapped in ```json … ``` fences
 *   - Truncated JSON (max_tokens exhausted mid-string)
 *   - Unescaped newlines / mid-string noise
 *
 * This parser tries strict JSON.parse first, then falls back to a regex-based
 * key/value extractor that pulls every well-formed `"key": "value"` pair it
 * can see — so even a truncated response lights up most of the editor.
 */

interface SafeParseOptions {
  /** Canonical list of section keys expected for this stage. Any missing
   *  keys are filled with ''. */
  keys: readonly string[];
  /** If parsing fails completely, stuff the entire raw text into this key
   *  so the user at least sees what came back. Defaults to keys[0]. */
  fallbackFirstKey?: string;
}

export function safeParseJson(
  raw: string,
  options: SafeParseOptions,
): Record<string, string> {
  const keyList = [...options.keys];
  const validKeys = new Set(keyList);
  const fallbackFirstKey = options.fallbackFirstKey ?? keyList[0];

  let s = (raw ?? '').trim();

  // Strip markdown code fences if present.
  if (s.startsWith('```')) {
    const firstNl = s.indexOf('\n');
    if (firstNl !== -1) s = s.slice(firstNl + 1);
    if (s.trimEnd().endsWith('```')) {
      s = s.trimEnd().slice(0, -3);
    }
    s = s.trim();
  }

  // Strict parse first.
  try {
    const data = JSON.parse(s);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const out: Record<string, string> = {};
      for (const key of keyList) {
        const v = (data as Record<string, unknown>)[key];
        out[key] = v == null ? '' : typeof v === 'string' ? v : String(v);
      }
      return out;
    }
  } catch {
    // fall through
  }

  // Best-effort recovery: pull every complete "key": "value" pair.
  // Key charset includes digits so generated keys like `block_1`, `block_47`
  // (default template) round-trip cleanly when strict parse fails.
  const extracted: Record<string, string> = {};
  const pattern = /"([a-z0-9_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/gs;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(s)) !== null) {
    const key = m[1]!;
    if (!validKeys.has(key) || key in extracted) continue;
    const rawVal = m[2]!;
    try {
      extracted[key] = JSON.parse(`"${rawVal}"`) as string;
    } catch {
      extracted[key] = rawVal;
    }
  }

  if (Object.keys(extracted).length > 0) {
    const out: Record<string, string> = {};
    for (const key of keyList) out[key] = extracted[key] ?? '';
    return out;
  }

  // Last resort: stuff the entire raw text into the fallback key.
  const out: Record<string, string> = {};
  for (const key of keyList) out[key] = key === fallbackFirstKey ? raw : '';
  return out;
}
