import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { registerGlobalErrorDiagnostics } from './lib/diagnostics';
import { initPowerOfSimpleEcosystem } from './lib/ecosystem';
import { initSecureStorage } from './lib/secureStorage';
import { applyTextSize, loadTextSize } from './lib/textSize';

registerGlobalErrorDiagnostics();
applyTextSize(loadTextSize());

// iOS WKWebView ignores user-scalable=no for pinch; block the gesture events (scrolling unaffected).
['gesturestart', 'gesturechange', 'gestureend'].forEach((type) =>
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false })
);

initSecureStorage()
  .catch(() => {
    // Fallback to WebView storage if native secret store is unavailable
  })
  .finally(() => {
    initPowerOfSimpleEcosystem();
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>
    );
  });
