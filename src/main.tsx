import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {applyTheme, getInitialTheme} from './lib/theme.ts';
import './index.css';

applyTheme(getInitialTheme());

createRoot(document.getElementById('root')!).render(<App />);
