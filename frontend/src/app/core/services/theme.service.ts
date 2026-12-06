import { Injectable, PLATFORM_ID, computed, effect, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';

export type ThemeMode = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'nerra-theme';

/**
 * Manages the application color theme ('system' | 'light' | 'dark') using Angular signals,
 * syncing the `.dark` class on `<html>`, `color-scheme`, and `localStorage`.
 */
@Injectable({
  providedIn: 'root',
})
export class ThemeService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  private readonly systemPrefersDark = signal<boolean>(this.readSystemPreference());
  readonly mode = signal<ThemeMode>(this.readStoredMode());

  readonly resolvedTheme = computed<'light' | 'dark'>(() => {
    const current = this.mode();
    if (current === 'system') {
      return this.systemPrefersDark() ? 'dark' : 'light';
    }
    return current;
  });

  readonly isDark = computed<boolean>(() => this.resolvedTheme() === 'dark');

  constructor() {
    if (this.isBrowser && window.matchMedia) {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = (event: MediaQueryListEvent) => {
        this.systemPrefersDark.set(event.matches);
      };
      mediaQuery.addEventListener('change', onChange);
    }

    effect(() => {
      const theme = this.resolvedTheme();
      const mode = this.mode();
      this.applyTheme(theme, mode);
    });
  }

  setMode(mode: ThemeMode): void {
    this.mode.set(mode);
  }

  toggle(): void {
    this.mode.set(this.isDark() ? 'light' : 'dark');
  }

  cycleMode(): void {
    const order: ThemeMode[] = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(this.mode()) + 1) % order.length];
    this.mode.set(next);
  }

  private readStoredMode(): ThemeMode {
    if (!this.isBrowser) return 'dark';
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored === 'light' || stored === 'dark' || stored === 'system') {
        return stored;
      }
    } catch {
      // Ignore storage access errors
    }
    return 'dark';
  }

  private readSystemPreference(): boolean {
    if (!this.isBrowser || !window.matchMedia) return true;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  private applyTheme(theme: 'light' | 'dark', mode: ThemeMode): void {
    if (!this.isBrowser) return;

    const root = document.documentElement;
    const isDark = theme === 'dark';
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = theme;

    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', isDark ? '#09090b' : '#f9f9fb');
    }

    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Ignore storage access errors
    }
  }
}
