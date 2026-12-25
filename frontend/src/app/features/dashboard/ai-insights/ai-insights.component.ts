import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';
import {
  GenkitService,
  VideoData,
  ChannelStats,
  ChannelAnalysis,
} from '../../../core/services/genkit.service';
import { YouTubeService } from '../../../core/services/youtube.service';
import { SupabaseService } from '../../../core/services/supabase.service';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmButton } from '@spartan-ng/helm/button';
import { NgIconComponent, provideIcons } from '@ng-icons/core';
import { NerraLoaderComponent } from '../../../shared/components/nerra-loader/nerra-loader.component';
import {
  lucideSparkles,
  lucideBarChart2,
  lucideLightbulb,
  lucideLoader2,
  lucideCheckCircle2,
  lucideAlertCircle,
  lucideTrendingUp,
  lucideTrendingDown,
  lucideMinus,
  lucideRefreshCw,
} from '@ng-icons/lucide';

@Component({
  selector: 'app-ai-insights',
  standalone: true,
  imports: [CommonModule, HlmCardImports, HlmButton, NgIconComponent, NerraLoaderComponent],
  providers: [
    provideIcons({
      lucideSparkles,
      lucideBarChart2,
      lucideLightbulb,
      lucideLoader2,
      lucideCheckCircle2,
      lucideAlertCircle,
      lucideTrendingUp,
      lucideTrendingDown,
      lucideMinus,
      lucideRefreshCw,
      lucSparkles: lucideSparkles,
      lucBarChart2: lucideBarChart2,
      lucLightbulb: lucideLightbulb,
      lucLoader2: lucideLoader2,
      lucCheckCircle2: lucideCheckCircle2,
      lucAlertCircle: lucideAlertCircle,
      lucTrendUp: lucideTrendingUp,
      lucTrendDown: lucideTrendingDown,
      lucMinus: lucideMinus,
    }),
  ],
  templateUrl: './ai-insights.component.html',
})
export class AiInsightsComponent implements OnInit {
  isAnalyzing = false;
  analysisError = '';
  isGenerating = false;
  showNextStep = false;
  showGenerateDecisionPrompt = false;
  isGenesisFeatureUnavailable = false;

  analysisResult: ChannelAnalysis | null = null;
  ideas: string[] = [];
  lastVideoDaysAgo: number | null = null;

  constructor(
    private genkit: GenkitService,
    private youtube: YouTubeService,
    private supabase: SupabaseService,
    private router: Router,
    private route: ActivatedRoute,
  ) {}

  ngOnInit() {
    this.route.queryParams.subscribe(params => {
      if (params['action'] === 'generate_decision') {
        this.showGenerateDecisionPrompt = true;
      }
    });
    this.loadStoredAnalyses();
  }

  viewerRatio(engagement: number): string {
    if (!engagement || engagement <= 0) return 'Pas assez de données';
    const ratio = Math.round(100 / engagement);
    return `1 viewer sur ${ratio} a réagi`;
  }

  async loadStoredAnalyses() {
    try {
      const profile = await this.supabase.getProfile();
      console.log('Loading profile for AI analyses:', profile?.id);
      if (!profile?.youtube_channel_id) {
        console.warn('No youtube_channel_id found for profile');
        return;
      }

      // 1. Récupérer l'audit (channel)
      const channelResponse = await this.genkit.getLatestAnalysis(profile.id, profile.youtube_channel_id, 'channel');
      if (channelResponse?.result) {
        const parsed = channelResponse.result;
        if (parsed.channelStatus && parsed.recommendation?.action) {
          parsed.patterns = parsed.patterns || { toAvoid: [], toRepeat: [] };
          parsed.patterns.toAvoid = Array.isArray(parsed.patterns.toAvoid) ? parsed.patterns.toAvoid : [];
          parsed.patterns.toRepeat = Array.isArray(parsed.patterns.toRepeat) ? parsed.patterns.toRepeat : [];
          this.analysisResult = parsed;
          console.log('Analysis result successfully loaded from backend.');
        } else {
          this.analysisResult = null;
          this.runAnalysis(); // Auto-trigger pour le premier cycle
        }
      } else {
        this.analysisResult = null;
        this.runAnalysis(); // Auto-trigger pour les nouveaux utilisateurs sans historique
      }

      // 2. Récupérer les idées
      const ideasResponse = await this.genkit.getLatestAnalysis(profile.id, profile.youtube_channel_id, 'ideas');
      if (ideasResponse?.result && Array.isArray(ideasResponse.result)) {
         this.ideas = ideasResponse.result;
         console.log('Loaded stored ideas:', this.ideas.length);
      }

      // 3. Récupérer lastVideoDaysAgo pour l'UI
      const videos = await this.youtube.getVideoAnalytics();
      if (videos && videos.length > 0) {
        const sorted = [...videos].sort((a, b) =>
          new Date(b.published_at).getTime() - 
          new Date(a.published_at).getTime()
        );
        this.lastVideoDaysAgo = Math.floor(
          (Date.now() - new Date(sorted[0].published_at).getTime()) / (1000 * 60 * 60 * 24)
        );
      }

    } catch (err) {
      console.error('Error loading stored analyses:', err);
    }
  }

  async runAnalysis(forceSync = false) {
    this.isAnalyzing = true;
    this.analysisError = '';
    try {
      const profile = await this.supabase.getProfile();
      
      if (forceSync) {
         try {
             await this.youtube.importData();
         } catch(e) {
             console.warn("Erreur silencieuse lors de l'import forcé:", e);
         }
      }

      const stats = await this.youtube.getChannelAnalytics();
      const videos = await this.youtube.getVideoAnalytics();

      if (!videos || videos.length === 0) {
        this.isGenesisFeatureUnavailable = true;
        this.isAnalyzing = false;
        return;
      }

      if (videos && videos.length > 0) {
        const sorted = [...videos].sort((a, b) =>
          new Date(b.published_at).getTime() - 
          new Date(a.published_at).getTime()
        );
        this.lastVideoDaysAgo = Math.floor(
          (Date.now() - new Date(
            sorted[0].published_at
          ).getTime()) / (1000 * 60 * 60 * 24)
        );
        console.log('LAST VIDEO DAYS AGO:', 
          this.lastVideoDaysAgo);
      }

      if (!profile || !profile.youtube_channel_id) {
        alert("Chaîne YouTube non connectée.");
        return;
      }

      // On prépare les données même si elles sont vides (pour les nouveaux créateurs)
      const latestStats = (stats && stats.length > 0) ? stats[stats.length - 1] : { subscribers: 0, total_views: 0, total_videos: 0 };
      
      const channelStats: ChannelStats = {
        subscriberCount: latestStats.subscribers || 0,
        viewCount: latestStats.total_views || 0,
        videoCount: latestStats.total_videos || 0,
        channelTitle: profile.youtube_channel_title || 'Votre Chaîne',
      };

      const videoData: VideoData[] = (videos || []).map((v: any) => ({
        id: v.video_id,
        title: v.video_title,
        views: v.views || 0,
        likes: v.likes || 0,
        comments: v.comments || 0,
        publishedAt: v.published_at || '',
        thumbnailUrl: v.thumbnail_url || ''
      }));



      // Charger les niches sélectionnées par l'utilisateur
      let focusNiches: string[] = [];
      try {
        const { data: nicheData } = await this.supabase.client
          .from('user_niches')
          .select('selected_niches')
          .eq('user_id', profile.id)
          .eq('channel_id', profile.youtube_channel_id)
          .maybeSingle();

        if (nicheData?.selected_niches) {
          focusNiches =
            typeof nicheData.selected_niches === 'string'
              ? JSON.parse(nicheData.selected_niches)
              : nicheData.selected_niches;
          console.log('Focus niches loaded:', focusNiches);
        }
      } catch (e) {
        console.warn(
          'Impossible de charger les niches, analyse sans filtre:',
          e,
        );
      }

      const response = await this.genkit.analyzeChannel(
        profile.id,
        profile.youtube_channel_id,
        videoData,
        channelStats,
        focusNiches.length > 0 ? focusNiches : undefined,
      );

      if (response && response.result) {
        this.analysisResult = response.result;
      } else {
        throw new Error('Réponse Genkit invalide');
      }
    } catch (err) {
      console.error('Analysis Error:', err);
      const error = err as any;
      const detail = String(error?.error?.error?.message || error?.error?.message || error?.message || '');
      if (error?.status === 0) {
        this.analysisError = 'Le serveur est inaccessible. Vérifiez qu’il est démarré puis réessayez.';
      } else if (error?.status === 429 || error?.status === 503 || detail.includes('UNAVAILABLE')) {
        this.analysisError = 'Le modèle IA est temporairement indisponible. Réessayez dans quelques instants.';
      } else if (/supabase|fetch failed|timeout|save analysis|enregistr/i.test(detail)) {
        this.analysisError = 'Impossible d’enregistrer l’audit. La base de données ne répond pas correctement. Réessayez.';
      } else {
        this.analysisError = 'L’audit n’a pas abouti. Réessayez. Si le problème persiste, consultez les journaux du serveur.';
      }
    } finally {
      this.isAnalyzing = false;
    }
  }

  async runGenerateIdeas() {
    this.isGenerating = true;
    try {
      const profile = await this.supabase.getProfile();
      const videos = await this.youtube.getVideoAnalytics();

      if (
        !profile ||
        !profile.youtube_channel_id ||
        !videos ||
        videos.length === 0
      ) {
        alert('Besoin de données vidéos pour générer des idées.');
        return;
      }

      const topVideos = videos
        .sort((a, b) => b.views - a.views)
        .slice(0, 5)
        .map((v) => ({ title: v.video_title, views: v.views }));

      const response = await this.genkit.generateIdeas(
        profile.id,
        profile.youtube_channel_id,
        profile.youtube_channel_title || 'votre niche',
        topVideos,
      );
      if (response && response.result) {
        this.ideas = response.result;
      }
    } catch (err) {
      console.error('Generation Error:', err);
      alert("Erreur lors de la génération d'idées.");
    } finally {
      this.isGenerating = false;
    }
  }

  getStatusCardClass(status: string): string {
    switch (status.toLowerCase()) {
      case 'inactive':
        return 'bg-danger/10 border-danger/30';
      case 'stable':
        return 'bg-muted/50 border-border';
      case 'en_croissance':
        return 'bg-success/10 border-success/30';
      case 'en_déclin':
        return 'bg-warning/10 border-warning/30';
      default:
        return 'bg-muted/50 border-border';
    }
  }

  getStatusBadgeClass(status: string): string {
    switch (status.toLowerCase()) {
      case 'inactive':
        return 'bg-danger text-danger-foreground';
      case 'stable':
        return 'bg-secondary text-secondary-foreground';
      case 'en_croissance':
        return 'bg-success text-success-foreground';
      case 'en_déclin':
        return 'bg-warning text-warning-foreground';
      default:
        return 'bg-secondary text-secondary-foreground';
    }
  }

  /**
   * Navigue vers la page décision en transmettant les insights de l'audit
   * via le state du router (chaînage Audit → Decide)
   */
  goToDecision() {
    if (!this.analysisResult) return;

    const auditInsights = {
      channelStatus: this.analysisResult.channelStatus,
      statusExplanation: this.analysisResult.statusExplanation,
      engagement: this.analysisResult.metrics.engagement,
      trend: this.analysisResult.metrics.trend,
      patternsToRepeat: this.analysisResult.patterns.toRepeat,
      patternsToAvoid: this.analysisResult.patterns.toAvoid,
      recommendedAction: this.analysisResult.recommendation.action,
      recommendedProof: this.analysisResult.recommendation.proof,
      recommendedNextStep: this.analysisResult.recommendation.nextStep,
    };

    this.router.navigate(['/dashboard/decision'], {
      state: { auditInsights },
    });
  }
}
