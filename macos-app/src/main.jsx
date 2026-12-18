import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';
import QuickCapturePanel from './components/QuickCapturePanel.jsx';
import MiniReviewPanel from './components/MiniReviewPanel.jsx';

const windowMode = new URLSearchParams(window.location.search).get('window');

function RootView() {
  if (windowMode === 'quick-capture') {
    return <QuickCapturePanel />;
  }
  if (windowMode === 'mini-review') {
    return <MiniReviewPanel />;
  }
  return <App />;
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <RootView />
  </StrictMode>
);
