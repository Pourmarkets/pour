'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import { type ReactNode, useState } from 'react';
import { type Config, type State, WagmiProvider } from 'wagmi';
import { ThemeProvider } from '@/components/ThemeProvider';
import { getWebConfig } from '@/lib/config';
import { wagmiConfig } from '@/lib/wagmi';

export interface ProvidersProps {
  readonly children: ReactNode;
  readonly config?: Config;
  readonly queryClient?: QueryClient;
  readonly initialState?: State;
}

function createDefaultQueryClient(): QueryClient {
  const cfg = getWebConfig();
  const hasLiveApi = cfg.appLive && Boolean(cfg.apiUrl);
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        retry: 1,
        refetchOnWindowFocus: hasLiveApi,
        refetchInterval: hasLiveApi ? 15_000 : false,
      },
    },
  });
}

/** Root Web3, TanStack Query, Motion, and Theme providers for `@pour/web`. */
export function Providers({ children, config, queryClient, initialState }: ProvidersProps) {
  const [defaultClient] = useState<QueryClient>(() => createDefaultQueryClient());
  const resolvedClient = queryClient ?? defaultClient;

  return (
    <ThemeProvider>
      <MotionConfig reducedMotion="user">
        <WagmiProvider config={config ?? wagmiConfig} initialState={initialState}>
          <QueryClientProvider client={resolvedClient}>{children}</QueryClientProvider>
        </WagmiProvider>
      </MotionConfig>
    </ThemeProvider>
  );
}
