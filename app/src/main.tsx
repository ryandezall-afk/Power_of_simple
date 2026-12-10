import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { registerGlobalErrorDiagnostics } from './lib/diagnostics';
import { initSecureStorage } from './lib/secureStorage';

registerGlobalErrorDiagnostics();

initSecureStorage()
  .catch(() => {
    // Fallback to WebView storage if native secret store is unavailable
  })
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>
    );
  });
