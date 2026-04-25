import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Logo } from './components/brand/Logo';
import { ThemeToggle } from './components/ThemeToggle';
import { ConfirmDialogHost } from './components/ConfirmDialog';
import './globals.css';

// Route-level code splitting. JobDetailPage transitively pulls in
// CodeMirror, react-md-editor, streamdown, docx, exceljs and jszip —
// none of which the home page needs. Lazy-loading keeps them out of
// the initial bundle so '/' paints without parsing them.
const HomePage = lazy(() => import('./routes/HomePage'));
const JobsPage = lazy(() => import('./routes/JobsPage'));
const JobDetailPage = lazy(() => import('./routes/JobDetailPage'));

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-uipath-line border-t-uipath-orange" />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <div className="min-h-screen flex flex-col">
        <header className="bg-uipath-navy text-white">
          <div className="w-full px-6 py-4 flex items-center justify-between">
            <Link to="/" className="flex items-center">
              <Logo />
            </Link>
            <nav className="flex items-center gap-6 text-sm">
              <Link
                to="/"
                className="text-white/80 hover:text-uipath-orange transition"
              >
                New Job
              </Link>
              <Link
                to="/jobs"
                className="text-white/80 hover:text-uipath-orange transition"
              >
                Jobs
              </Link>
              <ThemeToggle />
            </nav>
          </div>
          <div className="h-[3px] bg-uipath-orange" />
        </header>
        <main className="flex-1">
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/jobs" element={<JobsPage />} />
              <Route path="/jobs/:id" element={<JobDetailPage />} />
            </Routes>
          </Suspense>
        </main>
        <footer className="border-t border-line2 py-4 text-center text-xs text-uipath-muted">
          Agentify Professional Services · ADD → ASDD → Test Cases → Code Gen · Powered by UiPath
        </footer>
        <ConfirmDialogHost />
      </div>
    </BrowserRouter>
  );
}
