import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Dev server runs on the port advertised in VITE_UIPATH_REDIRECT_URI so the
 * OAuth callback lands back on the app.
 *
 * Also proxies UiPath tenant paths through the dev origin to sidestep the
 * Orchestrator CORS policy (which does not whitelist http://localhost:*).
 * Pairs with the dev-only fetch interceptor in src/main.tsx that rewrites
 * absolute https://<host>/... URLs onto the Vite origin.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const redirectUri = env.VITE_UIPATH_REDIRECT_URI || 'http://localhost:3001';
  const baseUrl = (env.VITE_UIPATH_BASE_URL || 'https://cloud.uipath.com').replace(/\/$/, '');
  const orgName = env.VITE_UIPATH_ORG_NAME || '';

  let port = 3001;
  try {
    port = Number(new URL(redirectUri).port) || 3001;
  } catch {
    /* fall back to 3001 */
  }

  const proxyOptions = {
    target: baseUrl,
    changeOrigin: true,
    secure: true,
  };

  const proxy: Record<string, typeof proxyOptions> = {};
  if (orgName) {
    proxy[`/${orgName}`] = proxyOptions;
  }
  proxy['/identity_'] = proxyOptions;
  proxy['/llmgateway_'] = proxyOptions;

  return {
    base: './',
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src/ui'),
      },
    },
    server: { host: '127.0.0.1', port, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port, strictPort: true },
  };
});
