import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ThemeProvider, readStoredTheme, setThemeAttribute } from './theme.tsx';
import { WatchlistsProvider } from './watchlists.tsx';
import './theme.css';

setThemeAttribute(readStoredTheme());

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <WatchlistsProvider>
      <App />
    </WatchlistsProvider>
  </ThemeProvider>,
);
