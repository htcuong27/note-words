import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import CapturePillApp from './components/CapturePillApp.jsx';

const isCapturePill =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('view') === 'capture-pill';

createRoot(document.getElementById('root')).render(
  <StrictMode>{isCapturePill ? <CapturePillApp /> : <App />}</StrictMode>
);
