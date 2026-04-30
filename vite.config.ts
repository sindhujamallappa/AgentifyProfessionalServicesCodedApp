import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readGitShortSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

const BUILD_ID = readGitShortSha();
const BUILD_TIME = new Date().toISOString();

function manualVendorChunk(id: string): string | undefined {
  const normalized = id.split(path.sep).join('/');
  if (!normalized.includes('/node_modules/')) return undefined;

  if (
    /\/node_modules\/(react|react-dom|react-router|react-router-dom)\//.test(normalized)
  ) {
    return 'vendor-react';
  }
  if (
    normalized.includes('/node_modules/@uipath/') ||
    normalized.includes('/node_modules/zod/')
  ) {
    return 'vendor-uipath';
  }
  if (normalized.includes('/node_modules/exceljs/')) return 'vendor-exceljs';
  if (normalized.includes('/node_modules/docx-preview/')) return 'vendor-docx-preview';
  if (normalized.includes('/node_modules/docx/')) return 'vendor-docx';
  if (normalized.includes('/node_modules/jszip/')) return 'vendor-zip';
  if (normalized.includes('/node_modules/pdfjs-dist/')) return 'vendor-pdfjs';
  if (normalized.includes('/node_modules/mammoth/')) return 'vendor-mammoth';
  if (
    normalized.includes('/node_modules/@codemirror/') ||
    normalized.includes('/node_modules/@uiw/react-codemirror/')
  ) {
    return 'vendor-editor';
  }
  if (
    normalized.includes('/node_modules/streamdown/') ||
    normalized.includes('/node_modules/katex/')
  ) {
    return 'vendor-markdown';
  }

  return undefined;
}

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
    define: {
      __BUILD_ID__: JSON.stringify(BUILD_ID),
      __BUILD_TIME__: JSON.stringify(BUILD_TIME),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src/ui'),
      },
    },
    build: {
      // Large office/PDF/diagram libraries are loaded on demand. Keep the
      // warning focused on unexpectedly huge app chunks, not known lazy vendor
      // packages such as ExcelJS and Mermaid.
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks: manualVendorChunk,
        },
      },
    },
    server: { host: '127.0.0.1', port, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port, strictPort: true },
  };
});
