export type EventStatus = 'DRAFT' | 'ACTIVE' | 'CLOSED';
export type RoundKind = 'SCORED' | 'PAIR_VOTE';
export type TieBreak = 'SHARED_RANK' | 'CATEGORY_SCORE' | 'FIRST_PLACE_COUNT' | 'ADMIN_DECIDES';
export type RoundStatus = 'PENDING' | 'OPEN' | 'CLOSED';

export interface EventListItem {
  id: number;
  name: string;
  date: string | null;
  venue: string | null;
  status: EventStatus;
  testingMode: boolean;
  _count: { candidates: number; judges: number; rounds: number };
}

export interface GroupValue {
  id: number;
  name: string;
  groupId: number;
  _count?: { candidates: number };
}

export interface Group {
  id: number;
  name: string;
  values: GroupValue[];
}

export interface RoundSummary {
  id: number;
  order: number;
  name: string;
  kind: RoundKind;
  advanceCount: number | null;
  carryOverWeight: number | null;
  dropExtremes: boolean;
  tieBreak: TieBreak;
  status: RoundStatus;
  _count: { entries: number; categories?: number };
}

export interface EventDetail extends EventListItem {
  rounds: RoundSummary[];
  groups: Group[];
}

export interface Criterion {
  id: number;
  name: string;
  minPoints: number;
  maxPoints: number;
  weight: number | null;
  order: number;
}

export interface Category {
  id: number;
  name: string;
  weight: number | null;
  criteria: Criterion[];
}

export interface Round extends RoundSummary {
  categories: Category[];
}

export interface Judge {
  id: number;
  name: string;
  categoryIds: number[];
  submittedScores: number;
}

export const STATUS_LABEL: Record<EventStatus, string> = { DRAFT: 'Setting up', ACTIVE: 'Live', CLOSED: 'Finished' };
export const TIE_LABEL: Record<TieBreak, string> = {
  SHARED_RANK: 'Shared rank',
  CATEGORY_SCORE: 'Higher category score',
  FIRST_PLACE_COUNT: 'More first places',
  ADMIN_DECIDES: 'Admin decides',
};

/** The system's identity from Settings, plus the live event, public for the login page. */
export interface Branding {
  appName: string;
  organization: string | null;
  logoUrl: string | null;
  brandColor: string | null;
  liveEvent: { name: string; date: string | null; venue: string | null } | null;
}

export interface EventCategory {
  id: number;
  name: string;
  eventId: number;
  order: number;
  kind: RoundKind;
  status: RoundStatus;
  criteria: Criterion[];
  judgeIds: number[];
  entries: number;
  rosterMode: 'ALL' | 'SELECTED' | 'CUT';
  candidateIds: number[];
  withdrawnCandidateIds?: number[];
  destinationCorrectionAvailable?: boolean;
  destinationCorrected?: boolean;
  openBlocker: 'CUT' | 'JUDGES' | 'CRITERIA' | 'WEIGHTS' | 'EMPTY' | 'ODD' | null;
  fieldCut: { id: number; name: string } | null;
  dropExtremes: boolean;
}

export interface Tabulation {
  entries: number;
  complete: boolean;
  manualAdvancement?: boolean;
  configurationErrors?: string[];
  judges: { id: number; name: string; required: number; scored: number; done: boolean }[];
  standings: { candidateId: number; number: number; name: string; thumbUrl: string | null; score: number; rank: number | null }[];
  direction: 'asc' | 'desc';
  pairs: PairTally[];
  pairTies: number[];
  unpaired: number;
  unmatched?: PairSide[];
  drawn?: boolean;
}

interface PairSide {
  id: number;
  number: number;
  name: string;
  thumbUrl: string | null;
}

interface PairTally {
  id: number;
  a: PairSide;
  b: PairSide;
  castA: number;
  castB: number;
  votesA: number;
  votesB: number;
  winnerId: number | null;
  tied: boolean;
  voided?: boolean;
}
