'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  ArenaOverview,
  resolveArenaEpochStatus,
} from '@/components/arena/ArenaOverview';
import { ArenaReferrerTable } from '@/components/arena/ArenaReferrerTable';
import { ArenaTokenTable } from '@/components/arena/ArenaTokenTable';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { fetchArenaLeaderboard } from '@/lib/api';
import { getPreviewArenaLeaderboard } from '@/lib/previewData';

/** Interactive Daily HYPE Buyback Arena view wired to live WebSocket updates and epoch selection. */
export function ArenaView() {
  useLiveStream({ subscribeArena: true });
  const mounted = useMounted();
  const [selectedEpoch, setSelectedEpoch] = useState<number | undefined>(undefined);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!mounted) return;
    const updateClock = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    updateClock();
    const timer = setInterval(updateClock, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [mounted]);

  const { data: currentResult } = useQuery({
    queryKey: pourQueryKeys.arena(),
    queryFn: () => fetchArenaLeaderboard(),
    placeholderData: () => ({ data: getPreviewArenaLeaderboard(), isPreview: true }),
  });

  const currentEpoch = (currentResult?.data ?? getPreviewArenaLeaderboard()).epoch;

  const { data: activeResult } = useQuery({
    queryKey: pourQueryKeys.arena(selectedEpoch),
    queryFn: () => fetchArenaLeaderboard(selectedEpoch),
    placeholderData: () => ({
      data: getPreviewArenaLeaderboard(selectedEpoch),
      isPreview: true,
    }),
  });

  const arena = activeResult?.data ?? getPreviewArenaLeaderboard(selectedEpoch);
  const isPreview = activeResult?.isPreview ?? true;
  const isCurrentSelection = selectedEpoch === undefined || selectedEpoch === currentEpoch;

  const status = resolveArenaEpochStatus({
    finalized: arena.finalized,
    isPreview,
    isCurrentSelection,
    mounted,
    nowSeconds,
    epochEnd: arena.epochEnd,
    challengeWindowEnd: arena.challengeWindowEnd,
  });

  return (
    <div className="space-y-8">
      <ArenaOverview
        arena={arena}
        currentEpoch={currentEpoch}
        selectedEpoch={selectedEpoch}
        onSelectEpoch={setSelectedEpoch}
        status={status}
        isPreview={isPreview}
      />
      <ArenaTokenTable arena={arena} status={status} />
      <ArenaReferrerTable arena={arena} status={status} />
    </div>
  );
}
