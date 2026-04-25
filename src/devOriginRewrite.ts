/**
 * Dev-only fetch shim that rewrites absolute UiPath base-URL requests onto
 * the Vite dev origin so they route through the proxy in vite.config.ts.
 * This exists to work around UiPath Orchestrator's CORS policy not allowing
 * http://localhost:*. In the managed Coded App deployment the app is served
 * same-origin with UiPath, so this shim is a no-op in production.
 */
export function installDevOriginRewrite(): void {
  if (!import.meta.env.DEV) return;

  const configured = import.meta.env.VITE_UIPATH_BASE_URL;
  if (!configured) return;

  let targetHost: string;
  try {
    targetHost = new URL(configured).host;
  } catch {
    return;
  }

  const devOrigin = window.location.origin;
  const realFetch = window.fetch.bind(window);

  window.fetch = (input, init) => {
    const url = extractUrl(input);
    if (!url) return realFetch(input, init);
    try {
      const u = new URL(url);
      if (u.host !== targetHost) return realFetch(input, init);
      const rewritten = devOrigin + u.pathname + u.search + u.hash;
      if (typeof input === 'string' || input instanceof URL) {
        return realFetch(rewritten, init);
      }
      // Request instance: preserve method/headers/body but swap URL.
      return realFetch(new Request(rewritten, input), init);
    } catch {
      return realFetch(input, init);
    }
  };
}

function extractUrl(input: RequestInfo | URL): string | undefined {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return undefined;
}
