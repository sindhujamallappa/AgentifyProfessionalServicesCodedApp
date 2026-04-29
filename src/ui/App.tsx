import { lazy, Suspense } from 'react';
import { getAppBase } from '@uipath/uipath-typescript';
import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router-dom';
import { Logo } from './components/brand/Logo';
import { ConfirmDialogHost } from './components/ConfirmDialog';
import {
  ActivityMenu,
  SettingsMenu,
  SystemStatusMenu,
} from './components/HeaderMenus';
import { ProfileMenu } from './components/ProfileMenu';
import './globals.css';

// Route-level code splitting. JobDetailPage transitively pulls in
// CodeMirror, react-md-editor, streamdown, docx, exceljs and jszip —
// none of which the home page needs. Lazy-loading keeps them out of
// the initial bundle so '/' paints without parsing them.
const HomePage = lazy(() => import('./routes/HomePage'));
const JobsPage = lazy(() => import('./routes/JobsPage'));
const JobDetailPage = lazy(() => import('./routes/JobDetailPage'));
const TemplatesPage = lazy(() => import('./routes/TemplatesPage'));
const TemplateEditorPage = lazy(() => import('./routes/TemplateEditorPage'));

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-uipath-line border-t-uipath-orange" />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter
      basename={getAppBase()}
      future={{ v7_relativeSplatPath: true, v7_startTransition: true }}
    >
      <div className="min-h-screen flex flex-col">
        <header className="sticky top-0 z-40 border-b border-white/10 bg-uipath-navy text-white shadow-sm">
          <div className="page-shell flex items-center justify-between py-3">
            <Link to="/" className="flex items-center">
              <Logo />
            </Link>
            <nav className="flex items-center gap-1 text-sm">
              <NavLink
                to="/"
                aria-label="New Job"
                className={({ isActive }) =>
                  `rounded-md px-2.5 py-1.5 font-medium transition sm:px-3 ${
                    isActive
                      ? 'bg-white/10 text-uipath-orange'
                      : 'text-white/75 hover:bg-white/5 hover:text-white'
                  }`
                }
              >
                <span className="sm:hidden">+</span>
                <span className="hidden sm:inline">New Job</span>
              </NavLink>
              <NavLink
                to="/jobs"
                aria-label="Jobs"
                className={({ isActive }) =>
                  `rounded-md px-2.5 py-1.5 font-medium transition sm:px-3 ${
                    isActive
                      ? 'bg-white/10 text-uipath-orange'
                      : 'text-white/75 hover:bg-white/5 hover:text-white'
                  }`
                }
              >
                <span className="sm:hidden">Runs</span>
                <span className="hidden sm:inline">Jobs</span>
              </NavLink>
              <NavLink
                to="/templates"
                aria-label="Templates"
                className={({ isActive }) =>
                  `rounded-md px-2.5 py-1.5 font-medium transition sm:px-3 ${
                    isActive
                      ? 'bg-white/10 text-uipath-orange'
                      : 'text-white/75 hover:bg-white/5 hover:text-white'
                  }`
                }
              >
                <span className="sm:hidden">Tpl</span>
                <span className="hidden sm:inline">Templates</span>
              </NavLink>
              <SystemStatusMenu />
              <ActivityMenu />
              <SettingsMenu />
              <ProfileMenu />
            </nav>
          </div>
        </header>
        <main className="flex-1">
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/jobs" element={<JobsPage />} />
              <Route path="/jobs/:id" element={<JobDetailPage />} />
              <Route path="/templates" element={<TemplatesPage />} />
              <Route path="/templates/:id/edit" element={<TemplateEditorPage />} />
            </Routes>
          </Suspense>
        </main>
        <footer className="border-t border-line2 py-4 text-center text-xs text-uipath-muted">
          Agentify Delivery lifecycle · ADD → ASDD → Test Cases → Studio Handoff · Powered by UiPath
        </footer>
        <ConfirmDialogHost />
      </div>
    </BrowserRouter>
  );
}
