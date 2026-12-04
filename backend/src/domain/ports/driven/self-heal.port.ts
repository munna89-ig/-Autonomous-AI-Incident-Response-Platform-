export interface SourceSnippet {
  path: string;
  startLine: number;
  endLine: number;
  lines: string[];
  highlightedLine?: number;
}

export interface CodeSearchMatch {
  filePath: string;
  line: number;
  preview: string;
}

export interface GitCommitSummary {
  sha: string;
  author: string;
  date: string;
  subject: string;
  files: string[];
  diffExcerpt?: string;
}

export interface SourceInspectorPort {
  readSnippet(
    relativePath: string,
    line: number,
    radius?: number,
  ): Promise<SourceSnippet | null>;
  listRecentCommits(limit?: number): Promise<string[]>;
  searchCodebase?(query: string, limit?: number): Promise<CodeSearchMatch[]>;
  readConfig?(name?: string): Promise<Record<string, string>>;
  inspectGitCommits?(input?: {
    sha?: string;
    limit?: number;
  }): Promise<GitCommitSummary[]>;
}

export const RUNTIME_MITIGATION_ACTIONS = [
  'flush_cache',
  'recycle_db_pool',
  'trip_dependency_circuit',
  'enable_degraded_fallback',
  'rate_limit_shed_load',
  'isolate_failing_route',
  'reset_fault_flag',
  'restart_stalled_worker',
] as const;

export type RuntimeMitigationAction =
  (typeof RUNTIME_MITIGATION_ACTIONS)[number];

export interface RuntimeHealthSnapshot {
  dbConnected: boolean;
  dbLatencyMs: number | null;
  memoryRssMb: number;
  heapUsedMb: number;
  uptimeSec: number;
  activeFaults: string[];
  activeMitigations: string[];
  degradedModes: string[];
}

export interface RuntimeMitigationResult {
  action: RuntimeMitigationAction;
  target: string;
  applied: boolean;
  dryRun: boolean;
  reversible: boolean;
  detail: string;
  verifiedHealthy: boolean;
}

export interface RuntimeMitigatorPort {
  snapshotHealth(): Promise<RuntimeHealthSnapshot>;
  execute(input: {
    action: RuntimeMitigationAction;
    target: string;
    dryRun: boolean;
    idempotencyKey: string;
    reason: string;
  }): Promise<RuntimeMitigationResult>;
  verifyHealth(input: {
    route?: string;
    target?: string;
    fault?: string;
  }): Promise<{ healthy: boolean; detail: string }>;
}

export interface CodePatchProposal {
  filePath: string;
  originalSnippet: string;
  patchedSnippet: string;
  explanation: string;
  regressionTestHint?: string;
}

export interface AppliedSourcePatch {
  filePath: string;
  appliedToLiveSource: boolean;
  sandboxScope: 'live-repo-source' | 'external-diff-sandbox';
  beforeHash: string;
  afterHash: string;
  snapshotId: string;
  appliedAt: string;
  appliedBy: string;
  postVerifyPassed: boolean;
  postVerifyDetail: string;
  autoRolledBack: boolean;
  rolledBackAt?: string;
  rollbackDetail?: string;
  prBranch?: string;
  commitSha?: string;
}

export interface GitRevertProposal {
  commitSha: string;
  reason: string;
  targetFiles: string[];
  idempotencyKey: string;
}

export interface StructuredRemediationPlan {
  rootCause: string;
  category: string;
  blastRadius: 'low' | 'medium' | 'high';
  strategy: 'runtime_mitigation' | 'code_patch' | 'config_patch' | 'git_revert' | 'escalate';
  steps: string[];
  rollbackPlan: string;
  verificationCheck: string;
}

export interface PatchVerificationResult {
  verified: boolean;
  compileOk: boolean;
  testsOk: boolean;
  sandboxScope?: 'live-repo-source' | 'external-diff-sandbox';
  diff: string;
  commandOutput: string;
  checkedFiles: string[];
  rejectedReason?: string;
}

export interface PatchBranchResult {
  branch: string;
  commitSha: string;
  applied: boolean;
  detail: string;
}

export interface PatchSandboxPort {
  verifyPatch(
    proposal: CodePatchProposal,
    context?: { rawDiff?: string; rawPayload?: string },
  ): Promise<PatchVerificationResult>;
  applyVerifiedPatch?(input: {
    caseId: string;
    proposal: CodePatchProposal;
    actor: string;
    reason: string;
    rawDiff?: string;
  }): Promise<AppliedSourcePatch>;
  rollbackAppliedPatch?(input: {
    caseId: string;
    snapshotId: string;
    actor: string;
    reason: string;
  }): Promise<{ rolledBack: boolean; filePath: string; detail: string }>;
  isLiveSourceFixed?(filePath: string): boolean;
  createApprovedPatchBranch?(input: {
    caseId: string;
    proposal: CodePatchProposal;
    actor: string;
    reason: string;
  }): Promise<PatchBranchResult>;
}
