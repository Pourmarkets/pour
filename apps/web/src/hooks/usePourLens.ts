'use client';

import { ELYSIUM_V3_WHYPE_USDC_500, POUR_LENS_ABI } from '@pour/shared';
import { keepPreviousData } from '@tanstack/react-query';
import { type Address, zeroAddress } from 'viem';
import { useReadContract } from 'wagmi';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import {
  LENS_QUOTE_ASSETS,
  type PourLensProtocolSnapshot,
  V3_SLOT0_ABI,
} from '@/lib/lens';

/** Reads live `sqrtPriceX96` from Elysium WHYPE/USDC V3 pool (fee 500) directly on-chain. */
export function useOnChainHypeUsdSlot0(enabled: boolean = true) {
  const mounted = useMounted();
  const webConfig = getWebConfig();
  const isEnabled = mounted && enabled && webConfig.appLive;

  const query = useReadContract({
    address: ELYSIUM_V3_WHYPE_USDC_500,
    abi: V3_SLOT0_ABI,
    functionName: 'slot0',
    chainId: webConfig.chainId,
    query: {
      enabled: isEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const tuple = query.data as readonly [bigint, ...unknown[]] | undefined;
  const sqrtPriceX96 = tuple && typeof tuple[0] === 'bigint' ? tuple[0] : null;
  return {
    sqrtPriceX96,
    isPending: query.isPending,
    refetch: query.refetch,
  };
}

/** Reads `PourLens.getProtocolSnapshot` in one on-chain call for global launches, pot, and burn totals. */
export function useProtocolSnapshot(
  enabled: boolean = true,
  quoteAssets: readonly Address[] = LENS_QUOTE_ASSETS,
) {
  const mounted = useMounted();
  const webConfig = getWebConfig();
  const pourLensAddress = webConfig.contracts.pourLens;
  const lensReady = pourLensAddress !== zeroAddress;
  const isEnabled = mounted && enabled && webConfig.appLive && lensReady;

  const query = useReadContract({
    address: pourLensAddress,
    abi: POUR_LENS_ABI,
    functionName: 'getProtocolSnapshot',
    args: [quoteAssets],
    chainId: webConfig.chainId,
    query: {
      enabled: isEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  return {
    snapshot: (query.data as PourLensProtocolSnapshot | undefined) ?? null,
    lensReady,
    isPending: isEnabled && query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}
