import { Navigate, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth, type Role } from './auth/AuthContext';
import { LoginPage } from './pages/LoginPage';
import { AdvancementCutsPage } from './pages/admin/AdvancementCutsPage';
import { EventCategoriesPage } from './pages/admin/EventCategoriesPage';
import { AdminLayout, useAdmin } from './pages/admin/AdminLayout';
import { CandidatesPage } from './pages/admin/CandidatesPage';
import { EventDetailsPage } from './pages/admin/EventDetailsPage';
import { EventOverviewPage } from './pages/admin/EventOverviewPage';
import { EventsPage } from './pages/admin/EventsPage';
import { GroupsPage } from './pages/admin/GroupsPage';
import { JudgesPage } from './pages/admin/JudgesPage';
import { ReportsPage } from './pages/admin/ReportsPage';
import { RoundsPage } from './pages/admin/RoundsPage';
import { SettingsPage } from './pages/admin/SettingsPage';
import { DesignSystemPage } from './pages/admin/DesignSystemPage';
import { ScoreSheetPage } from './pages/judge/ScoreSheetPage';

function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <p className="muted" style={{ padding: 24 }}>Loading…</p>;
  if (!user || user.role !== role) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function EventWorkspace({ screen }: { screen: 'overview' | 'setup' | 'cuts' }) {
  const { event } = useAdmin();
  if (!event) return <p>Loading event…</p>;
  if (event.explicitCuts) return screen === 'cuts' ? <AdvancementCutsPage key={event.id} eventId={event.id} /> : <EventCategoriesPage key={event.id + screen} event={event} overview={screen === 'overview'} />;
  return screen === 'overview' ? <EventOverviewPage /> : <RoundsPage />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/admin"
        element={
          <RequireRole role="admin">
            <AdminLayout />
          </RequireRole>
        }
      >
        <Route index element={<Navigate to="events" replace />} />
        <Route path="events" element={<EventsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="design-system" element={<DesignSystemPage />} />
        <Route path="events/:eventId" element={<EventWorkspace screen="overview" />} />
        <Route path="events/:eventId/candidates" element={<CandidatesPage />} />
        <Route path="events/:eventId/groups" element={<GroupsPage />} />
        <Route path="events/:eventId/rounds" element={<EventWorkspace screen="setup" />} />
        <Route path="events/:eventId/categories" element={<EventWorkspace screen="setup" />} />
        <Route path="events/:eventId/cuts" element={<EventWorkspace screen="cuts" />} />
        <Route path="events/:eventId/judges" element={<JudgesPage />} />
        <Route path="events/:eventId/details" element={<EventDetailsPage />} />
        <Route path="events/:eventId/reports" element={<ReportsPage />} />
      </Route>
      <Route
        path="/judge"
        element={
          <RequireRole role="judge">
            <ScoreSheetPage />
          </RequireRole>
        }
      />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
