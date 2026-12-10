'use client';

import { useEffect, useState } from 'react';

/** Returns `false` on SSR and the initial client hydration pass, then `true` after mount. */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return mounted;
}
