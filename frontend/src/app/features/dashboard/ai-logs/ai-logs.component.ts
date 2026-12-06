import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SupabaseService, AiLog } from '../../../core/services/supabase.service';
import { NgIconComponent, provideIcons } from '@ng-icons/core';
import { NerraLoaderComponent } from '../../../shared/components/nerra-loader/nerra-loader.component';
import {
  lucideTerminal,
  lucideChevronDown,
  lucideChevronUp,
  lucideRefreshCw,
  lucideAlertCircle,
  lucideLoader,
} from '@ng-icons/lucide';

@Component({
  selector: 'app-ai-logs',
  standalone: true,
  imports: [CommonModule, NgIconComponent, NerraLoaderComponent],
  providers: [
    provideIcons({
      lucideTerminal,
      lucideChevronDown,
      lucideChevronUp,
      lucideRefreshCw,
      lucideAlertCircle,
      lucideLoader,
    }),
  ],
  templateUrl: './ai-logs.component.html',
})
export class AiLogsComponent implements OnInit {
  private supabase = inject(SupabaseService);

  logs = signal<AiLog[]>([]);
  loading = signal(true);
  error = signal<string | null>(null);
  expandedId = signal<string | null>(null);

  async ngOnInit() {
    await this.loadLogs();
  }

  async loadLogs() {
    this.loading.set(true);
    this.error.set(null);
    try {
      const data = await this.supabase.getRecentAiLogs(50);
      this.logs.set(data);
    } catch (err: any) {
      this.error.set(err?.message ?? 'Erreur lors du chargement des logs');
    } finally {
      this.loading.set(false);
    }
  }

  toggleRow(id: string) {
    this.expandedId.set(this.expandedId() === id ? null : id);
  }

  isExpanded(id: string): boolean {
    return this.expandedId() === id;
  }

  scoreClass(score: number | null): string {
    if (score === null) return 'text-muted-foreground';
    if (score >= 7) return 'text-success font-bold';
    if (score < 4) return 'text-danger font-bold';
    return 'text-warning font-bold';
  }

  scoreBadgeClass(score: number | null): string {
    if (score === null) return 'bg-muted text-muted-foreground border border-border';
    if (score >= 7) return 'bg-success/10 text-success border border-success/20';
    if (score < 4) return 'bg-danger/10 text-danger border border-danger/20';
    return 'bg-warning/10 text-warning border border-warning/20';
  }

  logTypeBadge(logType: string): string {
    const map: Record<string, string> = {
      workshop_concept: 'bg-primary/10 text-primary border border-primary/20',
      workshop_brainstorm: 'bg-primary/15 text-primary border border-primary/25',
      workshop_concepts: 'bg-primary/10 text-primary border border-primary/20',
      decision_generation: 'bg-primary/15 text-primary border border-primary/30',
      title_generation: 'bg-success/10 text-success border border-success/20',
      audit: 'bg-warning/10 text-warning border border-warning/20',
      niche_detection: 'bg-success/10 text-success border border-success/20',
    };
    return map[logType] ?? 'bg-muted text-muted-foreground border border-border';
  }

  formatJson(data: any): string {
    try {
      return JSON.stringify(data, null, 2);
    } catch {
      return String(data);
    }
  }
}
