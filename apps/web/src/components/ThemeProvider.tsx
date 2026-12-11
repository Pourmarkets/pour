'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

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

const THEME_COLORS: Record<PourTheme, string> = {
  light: '#F1EDE5',
  dark: '#0A0A0C',
};

function syncThemeColorMeta(next: PourTheme): void {
  if (typeof document === 'undefined') return;
  const color = THEME_COLORS[next];
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length === 0) {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = color;
    document.head?.appendChild(meta);
    return;
  }
  metas.forEach((meta) => {
    meta.content = color;
  });
}

function applyDocumentTheme(next: PourTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = next;
  root.style.colorScheme = next;
  if (next === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  syncThemeColorMeta(next);
}

export function ThemeProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [theme, setThemeState] = useState<PourTheme>('light');

  useIsomorphicLayoutEffect(() => {
    let resolved: PourTheme = 'light';
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === 'dark' || stored === 'light') {
        resolved = stored;
      }
    } catch {
      // Ignore storage access errors in restricted browsing contexts.
    }
    setThemeState(resolved);
    applyDocumentTheme(resolved);

    const frame =
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => {
            document.documentElement.classList.add('pour-theme-ready');
          })
        : 0;
    return () => {
      if (frame !== 0 && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frame);
      }
    };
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
