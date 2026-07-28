export type PollOption = {
  optionId: string;
  label: string;
};

export type PollSummary = {
  counts: Record<string, number>;
  totalVotes: number;
};

export type Poll = {
  pollId: string;
  ownerId: string;
  question: string;
  options: PollOption[];
  status: 'open' | 'closed';
  closesAt: string;
  closedAt: string | null;
  createdAt: string;
  revision: number;
  summary: PollSummary | null;
};

export type ResultSnapshot = {
  pollId: string;
  counts: Record<string, number>;
  totalVotes: number;
  status: 'open' | 'closed';
  revision: number;
  updatedAt: string;
};

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
