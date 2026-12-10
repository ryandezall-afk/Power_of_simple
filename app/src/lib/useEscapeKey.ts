import { useEffect, useRef } from 'react';
import { isIOS } from './platform';

interface BackEntry {
  id: symbol;
  onBack: () => void;
  escape: boolean;
  isOverlay: boolean;
}

const backStack: BackEntry[] = [];
let globalListenersAttached = false;

declare global {
  interface Window {
    __POS_HANDLE_BACK__?: () => boolean;
  }
}

function handleGlobalBack(): boolean {
  const top = backStack[backStack.length - 1];
  if (!top) return false;
  top.onBack();
  return true;
}

function ensureGlobalListeners(): void {
  if (typeof window === 'undefined' || globalListenersAttached) return;
  globalListenersAttached = true;

  window.__POS_HANDLE_BACK__ = handleGlobalBack;

  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const top = backStack[backStack.length - 1];
    if (!top || !top.escape) return;
    event.preventDefault();
    event.stopPropagation();
    top.onBack();
  });

  if (isIOS()) {
    let swipeStart: { x: number; y: number; time: number } | null = null;
    window.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        if (e.touches.length !== 1) {
          swipeStart = null;
          return;
        }
        const t = e.touches[0];
        if (t.clientX <= 28) {
          swipeStart = { x: t.clientX, y: t.clientY, time: Date.now() };
        } else {
          swipeStart = null;
        }
      },
      { passive: true }
    );
    window.addEventListener(
      'touchend',
      (e: TouchEvent) => {
        if (!swipeStart || e.changedTouches.length !== 1) {
          swipeStart = null;
          return;
        }
        const t = e.changedTouches[0];
        const dx = t.clientX - swipeStart.x;
        const dy = Math.abs(t.clientY - swipeStart.y);
        const dt = Date.now() - swipeStart.time;
        swipeStart = null;

        if (dx > 64 && dy < 48 && dt < 450) {
          const top = backStack[backStack.length - 1];
          if (top && !top.isOverlay) {
            top.onBack();
          }
        }
      },
      { passive: true }
    );
  }
}

export interface BackHandlerOptions {
  /** Whether the Escape key on desktop/Linux should trigger this handler (default: false for sub-views). */
  escape?: boolean;
  /** True for modals/drawers/menus, false for sub-views/tabs (iOS swipe-back only pops non-overlay views). */
  isOverlay?: boolean;
}

/**
 * Registers an active modal, drawer, or sub-view on the LIFO back-navigation stack.
 * - Android hardware/gesture Back pops the top entry before exiting the app.
 * - Linux/desktop Esc pops the top entry when `escape` is true.
 * - iOS edge swipe-back pops the top non-overlay sub-view.
 */
export function useBackHandler(
  active: boolean,
  onBack: () => void,
  options: BackHandlerOptions = {}
): void {
  const { escape = false, isOverlay = false } = options;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    ensureGlobalListeners();
    const id = Symbol('back-entry');
    const entry: BackEntry = {
      id,
      onBack: () => onBackRef.current(),
      escape,
      isOverlay,
    };
    backStack.push(entry);
    return () => {
      const idx = backStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        backStack.splice(idx, 1);
      }
    };
  }, [active, escape, isOverlay]);
}

/**
 * Calls `onEscape` when Escape is pressed on desktop OR when Android Back is pressed
 * while `active` is true.
 */
export function useEscapeKey(active: boolean, onEscape: () => void): void {
  useBackHandler(active, onEscape, { escape: true, isOverlay: true });
}
