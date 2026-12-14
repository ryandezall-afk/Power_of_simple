import { useEffect, useState } from 'react';

export type TextSizePreference = 'system' | 'small' | 'default' | 'large' | 'xlarge';

const TEXT_SIZE_STORAGE_KEY = 'pos.textSize.v1';
const VALID: TextSizePreference[] = ['system', 'small', 'default', 'large', 'xlarge'];
const listeners = new Set<(pref: TextSizePreference) => void>();

export function loadTextSize(): TextSizePreference {
  try {
    const saved = localStorage.getItem(TEXT_SIZE_STORAGE_KEY);
    if (saved && (VALID as string[]).includes(saved)) return saved as TextSizePreference;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

/** Sets/clears data-text-size on <html>. "system" removes it so the OS text size is followed. */
export function applyTextSize(pref: TextSizePreference): void {
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-text-size');
  else root.setAttribute('data-text-size', pref);
}

export function saveTextSize(pref: TextSizePreference): void {
  try {
    localStorage.setItem(TEXT_SIZE_STORAGE_KEY, pref);
  } catch {
    // ignore storage errors
  }
  for (const listener of listeners) {
    try {
      listener(pref);
    } catch {
      // ignore listener errors
    }
  }
}

export function useTextSize() {
  const [preference, setPreferenceState] = useState<TextSizePreference>(loadTextSize);
  useEffect(() => {
    listeners.add(setPreferenceState);
    return () => {
      listeners.delete(setPreferenceState);
    };
  }, []);
  const setPreference = (pref: TextSizePreference) => {
    setPreferenceState(pref);
    applyTextSize(pref);
    saveTextSize(pref);
  };
  return { preference, setPreference };
}
