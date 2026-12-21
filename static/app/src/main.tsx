import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Launcher } from './components/Launcher';
import { isLauncher } from './lib/api';
import './styles.css';

const start = (small: boolean) => {
  document.documentElement.classList.toggle('small', small);
  createRoot(document.getElementById('root')!).render(<StrictMode>{small ? <Launcher /> : <App />}</StrictMode>);
};
// If the context cannot be read, the full app starts and explains what went wrong.
isLauncher().then(start, () => start(false));
