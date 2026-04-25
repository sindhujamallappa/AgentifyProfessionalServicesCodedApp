
import { useEffect, useState } from "react";
import { jobImageUrl, listJobImages, resolveJobImageUrl } from "@/lib/api";

type ImageEntry = { name: string; src: string };

const IMAGE_FETCH_CONCURRENCY = 4;

// Resolve `names` through `worker` with at most `limit` requests in flight at
// once. The browser will queue beyond ~6 per-host anyway, so capping here
// keeps render-time predictable and prevents one slow image from starving the
// rest of the page's network.
async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let cursor = 0;
  async function pump() {
    while (cursor < items.length) {
      const i = cursor++;
      try {
        results[i] = { status: "fulfilled", value: await worker(items[i]) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => pump());
  await Promise.all(runners);
  return results;
}

export function ImageGallery({ jobId }: { jobId: string }) {
  const [images, setImages] = useState<ImageEntry[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listJobImages(jobId)
      .then(async (names) => {
        const settled = await mapWithLimit(names, IMAGE_FETCH_CONCURRENCY, async (name) => ({
          name,
          src: await resolveJobImageUrl(jobId, name),
        }));
        if (cancelled) return;
        setImages(
          settled
            .filter(
              (r): r is PromiseFulfilledResult<ImageEntry> =>
                r.status === "fulfilled",
            )
            .map((r) => r.value),
        );
      })
      .catch(() => {
        if (!cancelled) setImages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [jobId]);

  if (images === null) return null;
  if (images.length === 0) return null;

  const copyMarkdown = async (name: string) => {
    const md = `![${name}](${jobImageUrl(jobId, name)})`;
    try {
      await navigator.clipboard.writeText(md);
      setCopied(name);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <section className="rounded-2xl border border-uipath-line bg-white/90 backdrop-blur shadow-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-uipath-line bg-gradient-to-r from-uipath-orangeSoft/40 to-transparent px-4 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-uipath-ink">
          Extracted images
          <span className="ml-1.5 text-uipath-muted tabular-nums">
            · {images.length}
          </span>
        </span>
        <span className="text-[10px] text-uipath-muted">
          Click to copy markdown
        </span>
      </div>
      <div className="p-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {images.map(({ name, src }) => (
            <button
              key={name}
              type="button"
              onClick={() => copyMarkdown(name)}
              className="group relative rounded-md border border-uipath-line overflow-hidden hover:border-uipath-orange transition"
              title={`Copy: ![${name}](...)`}
            >
              <img
                src={src}
                alt={name}
                className="w-full h-24 object-cover bg-uipath-cloud"
              />
              <div className="absolute inset-x-0 bottom-0 bg-uipath-navy/80 text-white text-[10px] px-2 py-1 truncate">
                {copied === name ? "Copied ✓" : name}
              </div>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
