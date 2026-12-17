export type Role = 'admin' | 'sre' | 'devops' | 'viewer';
export interface User {
  id: string;
  name: string;
  username: string;
  email: string;
  role: Role;
  active: boolean;
}
export interface Metrics {
  cpu: number | null;
  ram: number | null;
  disk: number | null;
  load1: number | null;
  uptimeSeconds: number | null;
  source: string;
  timestamp: string;
  quality: 'available' | 'degraded' | 'unavailable';
  fallback: boolean;
}
export interface Probe {
  reachable: boolean;
  statusCode: number | null;
  responseTimeMs: number | null;
}
export interface Service {
  name: string;
  label: string;
  type: string;
  status: string;
  online: boolean | null;
  updatedAt: string;
  http?: Probe;
  health?: Probe;
  pm2Online?: boolean;
  cpu?: number;
  memoryMb?: number;
  url?: string;
  error?: string;
}
export interface Alert {
  id: string;
  title: string;
  message: string;
  severity: string;
  source: string;
  createdAt: string;
  serviceName?: string;
}
export interface Point extends Metrics {
  time: string;
}
export interface Snapshot {
  metrics: Metrics;
  services: Service[];
  alerts: Alert[];
  history: Point[];
  collectedAt: string | null;
  freshnessWindowMs?: number;
}
export interface Diagnosis {
  diagnosis: string;
  impact: string;
  suggestedAction: string | null;
  requiresApproval: boolean;
  confidence: string;
  recommendedNextStep: string;
  riskLevel: string;
  reason: string;
  commandsToInspect: string[];
}
export interface Event {
  type: string;
  actor: string;
  timestamp: string;
}
export interface Execution {
  id: string;
  action: string;
  label: string;
  risk: string;
  target: string;
  status: string;
  executedAt: string;
  stdout?: string;
  stderr?: string;
  error?: string;
  simulated?: boolean;
}
export interface Incident {
  id: string;
  alert: Alert;
  diagnosis: Diagnosis;
  status: string;
  createdAt: string;
  timeline: Event[];
  execution?: Execution;
  automationLevel: number;
  autoExecution?: {
    success: boolean;
    result?: Execution;
  };
  resolvedAt?: string;
  ignoredAt?: string;
}
export interface Action {
  key: string;
  label: string;
  risk: 'low' | 'medium' | 'high';
  autoExecutable: boolean;
  description: string;
  target: string;
}
export interface Target {
  job: string;
  instance: string;
  health: string;
  lastError: string;
  lastScrape: string;
}
export interface Rule {
  name: string;
  state: string;
  type: string;
  query: string;
}
export interface PrometheusSnapshot {
  metrics: Metrics | null;
  targets: Target[] | null;
  alerts: Array<{
    name: string;
    state: string;
    summary?: string;
    severity?: string;
  }> | null;
  rules: Array<{
    name: string;
    rules: Rule[];
  }> | null;
  updatedAt: string;
  errors: string[];
  quality: string;
}
