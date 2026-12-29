// without the styles a dialog's backdrop covers its own buttons
import '../../src/app/globals.css';

import { createRoot } from 'react-dom/client';

import { LiveTrackerWidget } from '@components/tracker/live-tracker/live-tracker-widget';
import { Toaster } from '@ui/sonner';
import { QueryProvider } from '@/providers/query-provider';

// The real widget, query client and Supabase client, without the pages around them: those need a signed-in
// server render and a database.
createRoot(document.getElementById('root')!).render(
  <QueryProvider>
    <LiveTrackerWidget />
    <Toaster />
  </QueryProvider>
);
