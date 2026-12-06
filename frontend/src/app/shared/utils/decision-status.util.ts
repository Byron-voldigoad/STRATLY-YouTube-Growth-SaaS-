/**
 * decision-status.util.ts
 *
 * Traduit le statut brut d'une décision (depuis la DB) en statut visuel
 * exploitable dans l'interface utilisateur (label + classe CSS).
 *
 * Statuts couverts :
 *  - PENDING  + video_id nul  → EN ATELIER   (la vidéo est en cours de création)
 *  - PENDING  + video_id set  → EN ÉVALUATION (la vidéo est en ligne, on attend les stats)
 *  - VALIDATED                → SUCCÈS
 *  - FAILED                   → ÉCHEC
 *  - Tout autre cas           → IGNORÉE
 */

export interface DecisionUIStatus {
  label: string;
  colorClass: string;
}

export function getDecisionUIStatus(decision: any): DecisionUIStatus {
  if (decision.verdict === 'PENDING') {
    if (decision.video_id) {
      // La vidéo a été publiée — on attend les métriques
      return { label: 'EN ÉVALUATION', colorClass: 'bg-primary/10 text-primary border border-primary/30' };
    }
    // Pas encore de vidéo publiée — atelier en cours
    return { label: 'EN ATELIER', colorClass: 'bg-warning/10 text-warning border border-warning/30' };
  }

  if (decision.verdict === 'VALIDATED') {
    return { label: 'SUCCÈS', colorClass: 'bg-success/10 text-success border border-success/30' };
  }

  if (decision.verdict === 'FAILED') {
    return { label: 'ÉCHEC', colorClass: 'bg-danger/10 text-danger border border-danger/30' };
  }

  // SKIPPED ou tout autre verdict non reconnu
  return { label: 'IGNORÉE', colorClass: 'bg-muted text-muted-foreground border border-border' };
}
