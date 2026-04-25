import { useEffect, useState } from "react";
import {
  IMAGE_MARKER_HOST,
  lookupImageBlobUrl,
  resolveJobImageUrl,
} from "@/lib/api";

// Self-resolving <img> for `image://{job}/{file}` URLs the LLM emits.
// Used as the `components.img` override on Streamdown so every rendered
// image owns its own resolution lifecycle:
//
//   1. Initial render: try the synchronous cache. If warm, render <img>
//      with the blob: URL straight away (no flicker).
//   2. Cache miss: kick off resolveJobImageUrl (which warms the cache as
//      a side effect), render a small "Loading…" placeholder until done.
//   3. Resolved: re-render with the blob: URL.
//   4. Failed: keep the placeholder; the error is logged to the console.
//
// The src can arrive in two forms:
//   - `image://JOB/FILE` (raw, in markdown the LLM produced)
//   - `https://{IMAGE_MARKER_HOST}/JOB/FILE` (rewritten by
//     rewriteImageUrlsForRender to bypass Streamdown's rehype-sanitize,
//     which strips `image://` schemes from `src` attributes).
// Both decode to the same {jobId, filename}.
// Constrain jobId to a UUID and filename to a safe charset so an LLM
// can't smuggle path traversal or cross-project lookups through markdown.
const UUID_FRAGMENT = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const FILE_FRAGMENT = "[A-Za-z0-9._-]+";
const MARKER_PATTERN = new RegExp(
  `^https?://${IMAGE_MARKER_HOST.replace(/\./g, "\\.")}/(${UUID_FRAGMENT})/(${FILE_FRAGMENT})$`,
);
const IMAGE_PATTERN = new RegExp(`^image://(${UUID_FRAGMENT})/(${FILE_FRAGMENT})$`);

function parseSrc(
  src: string,
): { jobId: string; file: string } | null {
  const marker = MARKER_PATTERN.exec(src);
  if (marker) return { jobId: marker[1], file: marker[2] };
  const raw = IMAGE_PATTERN.exec(src);
  if (raw) return { jobId: raw[1], file: raw[2] };
  return null;
}

export function JobImage({
  src,
  alt,
  ...rest
}: {
  src?: string;
  alt?: string;
} & Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src" | "alt">) {
  const srcStr = String(src ?? "");
  const [resolved, setResolved] = useState<string | null>(() =>
    initialResolve(srcStr),
  );

  useEffect(() => {
    const parsed = parseSrc(srcStr);
    if (!parsed) {
      // Plain http(s)/data:/blob: URL — render as-is.
      setResolved(srcStr || null);
      return;
    }
    const cached = lookupImageBlobUrl(parsed.jobId, parsed.file);
    if (cached) {
      setResolved(cached);
      return;
    }
    let cancelled = false;
    resolveJobImageUrl(parsed.jobId, parsed.file)
      .then((url) => {
        if (!cancelled) setResolved(url);
      })
      .catch((err) => {
        console.error("[JobImage] failed to resolve", srcStr, err);
      });
    return () => {
      cancelled = true;
    };
  }, [srcStr]);

  if (!resolved) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded border border-uipath-line bg-uipath-cloud px-1.5 py-0.5 text-[10px] italic text-uipath-muted"
        title={srcStr}
      >
        <span className="h-2 w-2 animate-pulse rounded-full bg-uipath-orange/60" />
        {alt || "Loading image…"}
      </span>
    );
  }
  return <img src={resolved} alt={alt} {...rest} />;
}

function initialResolve(src: string): string | null {
  if (!src) return null;
  const parsed = parseSrc(src);
  if (!parsed) return src;
  return lookupImageBlobUrl(parsed.jobId, parsed.file);
}
