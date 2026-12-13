import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { ZvrCategory } from '../shared/zvr.ts';

export type Theme = 'dark' | 'light';
export const THEME_KEY = 'rea-theme';

export function readStoredTheme(): Theme {
  if (typeof window === 'undefined') return 'dark';
  const query = new URLSearchParams(window.location.search).get('theme');
  if (query === 'light' || query === 'dark') return query;
  return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
}

export function setThemeAttribute(theme: Theme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme;
  }
}

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => readStoredTheme());

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
  }, []);

  const toggle = useCallback(() => {
    setThemeState((current) => (current === 'dark' ? 'light' : 'dark'));
  }, []);

  useEffect(() => {
    setThemeAttribute(theme);
    window.localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type !== 'theme') return;
      if (event.data.theme === 'dark' || event.data.theme === 'light') {
        setThemeState(event.data.theme);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_KEY) return;
      setThemeState(event.newValue === 'light' ? 'light' : 'dark');
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside ThemeProvider');
  return value;
}

export interface ChartColors {
  up: string;
  down: string;
  flat: string;
  text: string;
  grid: string;
  border: string;
  volumeUp: string;
  volumeDown: string;
  volumeAverage: string;
  zeroLine: string;
  macdHistUp: string;
  macdHistDown: string;
  kstHistUp: string;
  kstHistDown: string;
  macdLine: string;
  macdSignal: string;
  lmacdLine: string;
  lmacdSignal: string;
  rtFillUp: string;
  rtFillDown: string;
  zvrExtreme: string;
  zvrHigh: string;
  zvrNormal: string;
  zvrLight: string;
  zvrDryOut: string;
  cammoGreen: string;
  cammoRed: string;
  cammoYellow: string;
  cammoTrailUp: string;
  cammoTrailDown: string;
  cammoEma: string;
  cammoSma: string;
}

export const CHART_COLORS: Record<Theme, ChartColors> = {
  dark: {
    up: '#2fbf71',
    down: '#ef4d5a',
    flat: '#7d879b',
    text: '#8b93a7',
    grid: 'rgba(255,255,255,0.04)',
    border: 'rgba(255,255,255,0.08)',
    volumeUp: 'rgba(47,191,113,0.42)',
    volumeDown: 'rgba(239,77,90,0.42)',
    volumeAverage: '#5b8cff',
    zeroLine: 'rgba(233,236,244,0.22)',
    macdHistUp: '96,165,250',
    macdHistDown: '251,146,60',
    kstHistUp: '168,85,247',
    kstHistDown: '245,158,11',
    macdLine: '#5b8cff',
    macdSignal: '#f2b544',
    lmacdLine: '#2fbf71',
    lmacdSignal: '#0e74fa',
    rtFillUp: 'rgba(47,191,113,0.22)',
    rtFillDown: 'rgba(239,77,90,0.22)',
    zvrExtreme: '#e879f9',
    zvrHigh: '#ef4d5a',
    zvrNormal: 'rgba(139,147,167,0.7)',
    zvrLight: '#22d3ee',
    zvrDryOut: '#3b82f6',
    cammoGreen: '#2fbf71',
    cammoRed: '#ef4d5a',
    cammoYellow: '#e7d63b',
    cammoTrailUp: '#2fbf71',
    cammoTrailDown: '#ef4d5a',
    cammoEma: '#5b8cff',
    cammoSma: '#f2b544',
  },
  light: {
    up: '#15803d',
    down: '#dc2626',
    flat: '#64748b',
    text: '#475569',
    grid: 'rgba(15,23,42,0.07)',
    border: 'rgba(15,23,42,0.16)',
    volumeUp: 'rgba(21,128,61,0.30)',
    volumeDown: 'rgba(220,38,38,0.30)',
    volumeAverage: '#2563eb',
    zeroLine: 'rgba(15,23,42,0.2)',
    macdHistUp: '29,78,216',
    macdHistDown: '194,65,12',
    kstHistUp: '126,34,206',
    kstHistDown: '180,83,9',
    macdLine: '#2563eb',
    macdSignal: '#b45309',
    lmacdLine: '#15803d',
    lmacdSignal: '#1d4ed8',
    rtFillUp: 'rgba(21,128,61,0.16)',
    rtFillDown: 'rgba(220,38,38,0.16)',
    zvrExtreme: '#c026d3',
    zvrHigh: '#dc2626',
    zvrNormal: 'rgba(100,116,139,0.75)',
    zvrLight: '#0891b2',
    zvrDryOut: '#2563eb',
    cammoGreen: '#15803d',
    cammoRed: '#dc2626',
    cammoYellow: '#a16207',
    cammoTrailUp: '#15803d',
    cammoTrailDown: '#dc2626',
    cammoEma: '#2563eb',
    cammoSma: '#b45309',
  },
};

/** Bar colour for a ZVR category. */
export function zvrColor(category: ZvrCategory, colors: ChartColors): string {
  switch (category) {
    case 'extreme': return colors.zvrExtreme;
    case 'high': return colors.zvrHigh;
    case 'light': return colors.zvrLight;
    case 'dry-out': return colors.zvrDryOut;
    default: return colors.zvrNormal;
  }
}

export function chartColors(theme: Theme): ChartColors {
  return CHART_COLORS[theme];
}

/** Return the same color with the requested alpha (0–1). */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const text = String(color || '').trim();
  if (text.startsWith('rgba(')) {
    const body = text.slice(5, -1).split(',').slice(0, 3).join(',');
    return `rgba(${body},${a})`;
  }
  if (text.startsWith('rgb(')) {
    const body = text.slice(4, -1);
    return `rgba(${body},${a})`;
  }
  if (text.startsWith('#')) {
    const hex = text.slice(1);
    if (hex.length === 3) {
      return `rgba(${parseInt(hex[0] + hex[0], 16)},${parseInt(hex[1] + hex[1], 16)},${parseInt(hex[2] + hex[2], 16)},${a})`;
    }
    if (hex.length === 6) {
      return `rgba(${parseInt(hex.slice(0, 2), 16)},${parseInt(hex.slice(2, 4), 16)},${parseInt(hex.slice(4, 6), 16)},${a})`;
    }
  }
  return text;
}

const LIGHT_MA: Record<string, string> = {
  ma10: 'rgba(180,83,9,0.85)',
  ma21: 'rgba(37,99,235,0.82)',
  ma55: 'rgba(109,40,217,0.82)',
};

const LIGHT_GUPPY: Record<string, string> = {
  'guppy-3': '#15803d',
  'guppy-5': '#16a34a',
  'guppy-8': '#65a30d',
  'guppy-10': '#ca8a04',
  'guppy-12': '#d97706',
  'guppy-15': '#ea580c',
  'guppy-30': '#0284c7',
  'guppy-35': '#2563eb',
  'guppy-40': '#4f46e5',
  'guppy-45': '#7c3aed',
  'guppy-50': '#9333ea',
  'guppy-60': '#c026d3',
};

export function overlayColor(key: string, fallback: string, theme: Theme): string {
  if (theme === 'dark') return fallback;
  return LIGHT_MA[key] ?? LIGHT_GUPPY[key] ?? fallback;
}
