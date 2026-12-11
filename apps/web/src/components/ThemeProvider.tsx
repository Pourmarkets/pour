'use client';

import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';

export type PourTheme = 'light' | 'dark';

const STORAGE_KEY = 'pour:theme';

interface ThemeContextValue {
  readonly theme: PourTheme;
  readonly toggleTheme: () => void;
  readonly setTheme: (next: PourTheme) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  toggleTheme: () => {},
  setTheme: () => {},
});

function applyDocumentTheme(next: PourTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = next;
  if (next === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
}

export function ThemeProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [theme, setThemeState] = useState<PourTheme>('light');

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === 'dark' || stored === 'light') {
        setThemeState(stored);
        applyDocumentTheme(stored);
        return;
      }
    } catch {
      // Ignore storage access errors in restricted browsing contexts.
    }
    applyDocumentTheme('light');
  }, []);

  const setTheme = useCallback((next: PourTheme) => {
    setThemeState(next);
    applyDocumentTheme(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors.
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: PourTheme = prev === 'light' ? 'dark' : 'light';
      applyDocumentTheme(next);
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors.
      }
      return next;
    });
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
