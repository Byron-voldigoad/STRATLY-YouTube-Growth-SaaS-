import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { SupabaseService } from '../../../core/services/supabase.service';
import { NerraLoaderComponent } from '../../../shared/components/nerra-loader/nerra-loader.component';

@Component({
  selector: 'app-callback',
  standalone: true,
  imports: [CommonModule, RouterLink, NerraLoaderComponent],
  template: `
    <div class="min-h-screen flex items-center justify-center bg-background text-foreground font-sans selection:bg-primary/25">
      <div class="text-center max-w-md w-full px-6">
        @if (error) {
          <div class="bg-danger/10 border border-danger/20 text-danger p-8 rounded-2xl shadow-xl">
            <p class="font-black text-lg tracking-tight mb-2">Erreur d'authentification</p>
            <p class="text-sm text-muted-foreground font-medium leading-relaxed mb-6">{{ error }}</p>
            <a routerLink="/login" class="inline-flex h-[42px] px-6 items-center justify-center rounded-xl bg-card border border-border text-[13px] font-bold text-foreground hover:bg-accent hover:text-accent-foreground transition-colors shadow-lg shadow-black/10 cursor-pointer">
              Retourner à la connexion
            </a>
          </div>
        } @else {
          <nerra-loader variant="section" message="Authentification en cours..."></nerra-loader>
        }
      </div>
    </div>
  `,
})
export class CallbackComponent implements OnInit {
  error = '';

  constructor(
    private supabase: SupabaseService,
    private router: Router
  ) { }

  async ngOnInit() {
    try {
      // Supabase gère automatiquement l'échange du code via l'URL
      // On attend juste que la session soit établie
      const session = await this.supabase.getSession();
      if (session) {
        const profile = await this.supabase.getProfile();
        if (!profile?.youtube_channel_id) {
          this.router.navigate(['/onboarding']);
        } else {
          this.router.navigate(['/dashboard']);
        }
      } else {
        // Attendre un peu que Supabase récupère la session depuis l'URL
        setTimeout(async () => {
          const retrySession = await this.supabase.getSession();
          if (retrySession) {
            const profile = await this.supabase.getProfile();
            if (!profile?.youtube_channel_id) {
              this.router.navigate(['/onboarding']);
            } else {
              this.router.navigate(['/dashboard']);
            }
          } else {
            this.error = 'Session non trouvée. Veuillez réessayer.';
          }
        }, 2000);
      }
    } catch (err: any) {
      this.error = err?.message || 'Erreur lors de l\'authentification.';
    }
  }
}
