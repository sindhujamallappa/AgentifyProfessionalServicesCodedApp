import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { installDevOriginRewrite } from './devOriginRewrite';
import { installExportClickInterceptor } from './ui/exportClickInterceptor';

installDevOriginRewrite();
installExportClickInterceptor();

// Apply saved theme before React paints, so there's no flash of wrong theme.
try {
  const saved = localStorage.getItem('ps-delivery-theme');
  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = saved === 'dark' || (!saved && prefersDark);
  if (dark) document.documentElement.classList.add('dark');
  if (localStorage.getItem('ps-delivery-motion') === 'reduced') {
    document.documentElement.classList.add('app-reduce-motion');
  }
} catch {
  /* localStorage unavailable — ignore */
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element in index.html');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
