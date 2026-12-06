import { Component, inject } from '@angular/core';
import { NgIconComponent, provideIcons } from '@ng-icons/core';
import { lucideMoon, lucideSun, lucideMonitor } from '@ng-icons/lucide';
import { ThemeService } from '../../../core/services/theme.service';

/**
 * Compact button to cycle between 'dark', 'light', and 'system' themes.
 */
@Component({
  selector: 'app-theme-toggle',
  standalone: true,
  imports: [NgIconComponent],
  providers: [provideIcons({ lucideMoon, lucideSun, lucideMonitor })],
  template: `
    <button
      type="button"
      (click)="theme.cycleMode()"
      [title]="getTooltip()"
      [attr.aria-label]="getTooltip()"
      class="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-accent transition-colors text-xs font-semibold cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring/30"
    >
      @if (theme.mode() === 'dark') {
        <ng-icon name="lucideMoon" class="w-4 h-4 text-primary"></ng-icon>
        <span class="hidden sm:inline">Sombre</span>
      } @else if (theme.mode() === 'light') {
        <ng-icon name="lucideSun" class="w-4 h-4 text-warning"></ng-icon>
        <span class="hidden sm:inline">Clair</span>
      } @else {
        <ng-icon name="lucideMonitor" class="w-4 h-4 text-primary"></ng-icon>
        <span class="hidden sm:inline">Système</span>
      }
    </button>
  `,
})
export class ThemeToggleComponent {
  readonly theme = inject(ThemeService);

  getTooltip(): string {
    const mode = this.theme.mode();
    if (mode === 'dark') return 'Thème : Sombre (cliquer pour passer en Clair)';
    if (mode === 'light') return 'Thème : Clair (cliquer pour passer en Système)';
    return 'Thème : Système (cliquer pour passer en Sombre)';
  }
}
