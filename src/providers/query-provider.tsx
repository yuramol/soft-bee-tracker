'use client';

import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useState } from 'react';

// TanStack Query only listens for the tab being shown again. The tab stays visible behind the extension's
// toolbar popup, so a change made there is noticed only when the window gets its focus back.
focusManager.setEventListener((onFocus) => {
  if (typeof window === 'undefined') {
    return;
  }

  function handleFocus() {
    onFocus();
  }

  window.addEventListener('visibilitychange', handleFocus);
  window.addEventListener('focus', handleFocus);

  return () => {
    window.removeEventListener('visibilitychange', handleFocus);
    window.removeEventListener('focus', handleFocus);
  };
});

interface QueryProviderProps {
  children: ReactNode;
}

export function QueryProvider({ children }: QueryProviderProps) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            retry: 1,
            refetchOnWindowFocus: false
          }
        }
      })
  );

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
