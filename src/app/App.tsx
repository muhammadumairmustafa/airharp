import { AppProvider } from '@/app/state/AppStateContext';
import { useAppState } from '@/app/state/useAppState';
import { GuitarRoute } from '@/app/routes/GuitarRoute';
import { LandingRoute } from '@/app/routes/LandingRoute';
import { InstrumentRoute } from '@/app/routes/InstrumentRoute';
import { TopBar } from '@/components/controls/TopBar';
import { StatusPanel } from '@/components/overlays/StatusPanel';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';

function AppShell() {
  const { route } = useAppState();

  return (
    <div className="app-shell">
      <TopBar />
      {route === 'instrument' ? (
        <InstrumentRoute />
      ) : route === 'guitar' ? (
        <GuitarRoute />
      ) : (
        <LandingRoute />
      )}
      <StatusPanel />
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AppShell />
      </AppProvider>
    </ErrorBoundary>
  );
}
