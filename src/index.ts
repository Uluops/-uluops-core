// ─── Main Client ──────────────────────────────────────────────────────────────
export { UluOpsClient } from './client/UluOpsClient.js';

// ─── Executors (for advanced usage) ───────────────────────────────────────────
export { AgentExecutor } from './executor/AgentExecutor.js';
export { CommandExecutor } from './executor/CommandExecutor.js';
export { WorkflowExecutor } from './executor/WorkflowExecutor.js';
export { PipelineExecutor } from './executor/PipelineExecutor.js';

// ─── Service Clients ──────────────────────────────────────────────────────────
export { RegistryClient, type ResolvePinOptions } from './registry/RegistryClient.js';
export { SubmissionClient } from './submission/SubmissionClient.js';

// ─── AI SDK Integration ───────────────────────────────────────────────────────
export { AIProvider } from './ai/AIProvider.js';
export type { AIGenerateResult, AIGenerateOptions, SalvageAction } from './ai/AIProvider.js';
export { ModelCatalog } from './ai/ModelCatalog.js';
export type { ResolvedModel, ResolveOptions } from './ai/ModelCatalog.js';
export { ToolAdapter } from './ai/ToolAdapter.js';
export { TokenBudgetTracker } from './ai/TokenBudgetTracker.js';

// ─── Analysis ────────────────────────────────────────────────────────────────
export { AnalysisSummaryExtractor, type AnalysisExtractionResult } from './analysis/index.js';
export { definitionFacts, type DefinitionFacts } from './analysis/definitionFacts.js';

// ─── Utilities ────────────────────────────────────────────────────────────────
export { OutputExtractor } from './parser/OutputExtractor.js';
export { ToolHandler } from './executor/ToolHandler.js';
export { parseRef } from './utils/parseRef.js';
export { classifyDecision, buildVocabularyMap, resolveDecisionCategory, INVALID_DECISION } from './executor/classifyDecision.js';
export type { DecisionCategory, DecisionVocabularyMap } from './executor/classifyDecision.js';
// Run-artifact types (0.60.0): re-exported so a consumer need not import its transitive dependency
// @uluops/sdk-core directly (fragile under pnpm and other strict layouts).
export type { ArtifactKind, ArtifactDeclaration } from '@uluops/sdk-core/artifacts';
export { deriveCompleteness, resolutionMarkersFromLegacy } from './executor/degradationMarkers.js';
export type { DegradationMarker, DegradationPhase, DegradationSeverity, Completeness } from './types/degradation.js';
export {
  STARTER_DEFINITIONS_DIR,
  DEFAULT_PASS_THRESHOLD,
  DEFAULT_WARN_THRESHOLD,
  DEFAULT_GATE_THRESHOLD,
  DEFAULT_MAX_STEPS,
  DEFAULT_MAX_TOKENS,
  DEFAULT_TEMPERATURE,
} from './constants.js';
export {
  UPSTREAM_STAGE_SLICE_CAP,
  UPSTREAM_STAGE_FULL_CAP,
  UPSTREAM_TOTAL_CAP,
  UPSTREAM_MAX_RECOMMENDATIONS,
  UPSTREAM_FULL_HEAD_CHARS,
  UPSTREAM_FULL_TAIL_CHARS,
  UPSTREAM_KILL_SWITCH_ENV,
} from './executor/upstreamContext.js';

// ─── Types: Config ────────────────────────────────────────────────────────────
export type { UluOpsConfig, AIConfig, AIProviderCredentials, ResolvedConfig, ResolvedAIConfig } from './types/config.js';

// ─── Types: Execution ─────────────────────────────────────────────────────────
export type {
  DefinitionType,
  ExecutionType,
  Domain,
  AgentType,
  ExecutionInput,
  UpstreamStageContext,
  ExecutionResult,
  ExecutionMetrics,
  CostBasis,
  ExecutionOptions,
  Recommendation,
  TrackingError,
  SubmissionTruncation,
  TrackedRun,
} from './types/execution.js';

// ─── Types: Agent ─────────────────────────────────────────────────────────────
export type {
  AgentDefinition,
  AgentInterface,
  AgentDefaults,
  AgentMission,
  AgentScoring,
  AgentDecisions,
  AgentTasks,
  AgentCompletion,
  AgentOutput,
  ScoringCategory,
  ScoringCriterion,
  AgentResult,
  DecisionClass,
  VerdictWarning,
  AgentVerdictRecord,
} from './types/agent.js';

// ─── Types: Command ───────────────────────────────────────────────────────────
export type {
  CommandDefinition,
  CommandResult,
  CommandMetrics,
  CategoryResult,
  Finding,
  Issue,
  ArtifactResult,
  PreflightCheck,
  PostflightAction,
} from './types/command.js';

// ─── Types: Workflow ──────────────────────────────────────────────────────────
export type {
  WorkflowDefinition,
  WorkflowResult,
  WorkflowMetrics,
  PhaseDefinition,
  PhaseResult,
  CommandMetricsSummary,
} from './types/workflow.js';

// ─── Types: Pipeline ──────────────────────────────────────────────────────────
export type {
  PipelineDefinition,
  PipelineResult,
  PipelineMetrics,
  StageDefinition,
  GateDefinition,
  StageResult,
  StepDefinition,
  StepResult,
  TriggerDefinition,
  TriggerInfo,
  PipelineArtifact,
  PipelineHandle,
  StageOutcome,
  GateMode,
  ErroredReason,
  PipelineWarning,
} from './types/pipeline.js';

// ─── Types: Registry ──────────────────────────────────────────────────────────
export type {
  ResolvedDefinition,
  DefinitionSummary,
  Reference,
  SubscriptionTier,
} from './types/registry.js';

// ─── Types: Submission ───────────────────────────────────────────────────────
export type {
  RunSubmission,
  RunSubmissionResponse,
  RunHistoryEntry,
  SubmissionQueryOptions,
  FingerprintedRecommendation,
  RegressionInfo,
} from './types/submission.js';

// ─── Types: Parser ────────────────────────────────────────────────────────────
export type {
  ParsedOutput,
  ParsedCategory,
  ParsedFinding,
  ExtractionOptions,
  ExtractionResult,
} from './types/parser.js';

// ─── Types: Tools ─────────────────────────────────────────────────────────────
export type { ToolUseBlock, ToolResult } from './types/tools.js';

// ─── Types: AI ────────────────────────────────────────────────────────────────
export type { UsageMetrics } from './types/ai.js';

// ─── Logger (re-exported from @uluops/sdk-core) ──────────────────────────────
export type { Logger } from '@uluops/sdk-core';

// ─── Security events (re-exported from @uluops/sdk-core) ─────────────────────
// Consumers set UluOpsConfig.onSecurityEvent and type the handler with these.
export type {
  SecurityEvent,
  SecurityEventType,
  SecurityEventHandler,
  AuthType,
  AuthFailureEvent,
  RedirectRejectedEvent,
  TokenRefreshFailedEvent,
  AuthStrategyReplacedEvent,
} from '@uluops/sdk-core';

// ─── Errors: Core SDK ─────────────────────────────────────────────────────────
// `isApiErrorLike` is exported HERE, not only from './errors', because
// `instanceof SdkApiError` is structurally always false for any error that
// crosses the registry-sdk boundary (two exact sdk-core pins never dedupe, so
// two class objects exist). A consumer reaching for the guard is reaching for
// it from the main entry point; leaving it subpath-only is why @uluops/cli
// ended up hand-reimplementing an identical copy rather than importing this one.
export { isApiErrorLike, type ApiErrorLike } from './errors/index.js';

// An agent stopped by a run stop (cancel, provider-credit trip, caller abortSignal) is recorded
// with decision ABORTED, neutral, no recommendation — not as a crash (aborted-agent-recording).
// Exported so consumers test a predicate instead of string-matching a decision.
export { ABORTED_DECISION, isAbortedRecord, isStoppedResult } from './utils/crashPlaceholder.js';
// Did a run stop (explicit or a deadline) reach this result or anything inside it — including a
// container that kept a FAIL because something inside crashed (aborted-agent-recording OD-12).
export { stopReached } from './utils/stopVerdict.js';

export {
  UluOpsError,
  UluOpsErrorCodes,
  type UluOpsErrorCode,
  ExecutionError,
  CancelledError,
  MaxStepsExhaustedError,
  // Shape of MaxStepsExhaustedError.billedMetrics — exported because a consumer reading
  // that field needs to name its type. An ALIAS of ExecutionMetrics, not a structural
  // copy: it was briefly the latter, justified by an import cycle that does not exist.
  type ExecutionMetricsLike,
  PreflightError,
  ConfigurationError,
  ModelNotFoundError,
  CapabilityError,
  ProviderCreditError,
  SubmissionError,
  SubmissionErrorCodes,
  type SubmissionErrorCode,
  WorkflowError,
  PipelineError,
  // PDL 1.6.0 (P3a): the load errors and refusal a PipelineError carries in `context`.
  type PipelineLoadError,
  type PipelineRefusal,
  ParseError,
  SubscriptionRequiredError,
  IntegrityError,
} from './errors/index.js';

// ─── Errors: Re-exported from @uluops/sdk-core ───────────────────────────────
export {
  SdkApiError,
  RateLimitError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  NetworkError,
  TimeoutError,
  ValidationError,
  isValidationError,
  ClientRefusedError,
  isClientRefusedError,
} from './errors/index.js';
