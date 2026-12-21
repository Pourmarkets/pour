'use client';

import { useEffect, useState } from 'react';

function readDocumentVisible(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }
  return document.visibilityState !== 'hidden';
}

/** Tracks whether the current browser tab is visible so background tabs pause all polling. */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() => readDocumentVisible());

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const handleVisibilityChange = (): void => {
      setVisible(document.visibilityState !== 'hidden');
    };
    handleVisibilityChange();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return visible;
}
