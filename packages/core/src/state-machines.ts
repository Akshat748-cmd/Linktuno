export type AnalysisStatus = 'queued' | 'running' | 'needs_category' | 'done' | 'failed';
export type CampaignStatus = 'draft' | 'sending' | 'completed';
export type CampaignTargetStatus =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'bounced'
  | 'failed'
  | 'skipped_suppressed'
  | 'skipped_recent'
  | 'skipped_duplicate';

type Graph<S extends string> = Record<S, readonly S[]>;

export const ANALYSIS_TRANSITIONS: Graph<AnalysisStatus> = {
  queued: ['running', 'failed'],
  running: ['needs_category', 'done', 'failed'],
  needs_category: ['running', 'failed'],
  done: [],
  failed: [],
};

export const CAMPAIGN_TRANSITIONS: Graph<CampaignStatus> = {
  draft: ['sending'],
  sending: ['completed'],
  completed: [],
};

// Monotonic: a bounce webhook may arrive after "sent", but nothing ever returns to "sent".
export const CAMPAIGN_TARGET_TRANSITIONS: Graph<CampaignTargetStatus> = {
  queued: ['sending'],
  sending: ['sent', 'failed', 'skipped_suppressed', 'skipped_recent', 'queued'],
  sent: ['bounced', 'failed'],
  bounced: [],
  failed: [],
  skipped_suppressed: [],
  skipped_recent: [],
  skipped_duplicate: [],
};

export function canTransition<S extends string>(graph: Graph<S>, from: S, to: S): boolean {
  return graph[from].includes(to);
}

export const TERMINAL_TARGET_STATUSES: readonly CampaignTargetStatus[] = [
  'sent',
  'bounced',
  'failed',
  'skipped_suppressed',
  'skipped_recent',
  'skipped_duplicate',
];
