import { finitePositive, externalInt, parseExternalNumber } from '../utils/externalValue.js';
import { resolveWorkspaceOrg } from '@uluops/ops-sdk';
import * as path from 'node:path';
import { RegistryClient, type ResolvePinOptions } from '../registry/RegistryClient.js';
import { SubmissionClient } from '../submission/SubmissionClient.js';
import { AIProvider } from '../ai/AIProvider.js';
import { ModelCatalog } from '../ai/ModelCatalog.js';
import { AgentExecutor } from '../executor/AgentExecutor.js';
import { CommandExecutor } from '../executor/CommandExecutor.js';
import { WorkflowExecutor } from '../executor/WorkflowExecutor.js';
import { PipelineExecutor } from '../executor/PipelineExecutor.js';
import { createLogger } from '@uluops/sdk-core';
import { MIN_API_KEY_LENGTH, MAX_TIMEOUT_MS } from '@uluops/sdk-core/config';
import { ConfigurationError, hasBilledMetrics } from '../errors/index.js';
import { crashMetrics } from '../utils/crashMetrics.js';
import { formatErrorMessage } from '../utils/formatError.js';
import type { UluOpsConfig, AIConfig, ResolvedConfig, ResolvedAIConfig } from '../types/config.js';
import type { ExecutionInput, ExecutionResult, ExecutionOptions } from '../types/execution.js';
import type { AgentResult } from '../types/agent.js';
import type { CommandResult } from '../types/command.js';
import type { WorkflowResult } from '../types/workflow.js';
import type { PipelineHandle, PipelineResult } from '../types/pipeline.js';
import type { DefinitionSummary, ResolvedDefinition } from '../types/registry.js';
import type { DefinitionType } from '../types/execution.js';
import { parseRef } from '../utils/parseRef.js';
import { definitionFactsFromResolved } from '../analysis/definitionFacts.js';
import { DEFAULT_MAX_CONCURRENCY, DEFAULT_MAX_STEPS, MAX_STEPS_CEILING } from '../constants.js';
import type { RunSubmissionResponse, RunHistoryEntry, SubmissionQueryOptions } from '../types/submission.js';
import { firstDataCollection } from '../utils/dataCollection.js';
import { resolveThinkingMode } from '../ai/thinking.js';

/** Default request timeout: 5 minutes. Allows for model cold-start + multi-step tool loops in agent execution. */
const DEFAULT_TIMEOUT_MS = 300_000;

/**
 * Unified UluOps SDK client.
 *
 * Wires together registry, submission, AI, and execution layers.
 * Provides type-safe methods for each execution type plus auto-routing.
 *
 * Execution methods:
 * - `runAgent(name, target, options?)` — Direct agent execution with call-time options
 * - `runCommand(name, input)` — Command execution with saved configuration
 * - `runWorkflow(name, input)` — Workflow execution
 * - `runPipeline(name, input, options?)` — Pipeline execution, synchronous to completion
 * - `run(name, input)` — Auto-detect type and route
 * - `startPipeline(name, input)` — Async pipeline execution
 */
export class UluOpsClient {
  private registry: RegistryClient;
  private submission: SubmissionClient;
  private agentExecutor: AgentExecutor;
  private commandExecutor: CommandExecutor;
  private workflowExecutor: WorkflowExecutor;
  private pipelineExecutor: PipelineExecutor;
  private config: ResolvedConfig;
  private logger: ReturnType<typeof createLogger>;

  constructor(config: UluOpsConfig) {
    this.config = resolveConfig(config);

    this.logger = createLogger('[core]', this.config.debug);
    const logger = this.logger;
    const badThinking = this.config.ai.extendedThinkingMalformed;
    if (badThinking) {
      logger.warn(
        `Extended thinking is OFF: ${badThinking.layer === 'env' ? 'ULUOPS_EXTENDED_THINKING' : 'ai.extendedThinking'} `
        + `is "${badThinking.value}", which is not 'on' or 'off'. A malformed value turns thinking off at that layer; `
        + `it does not fall through.`,
      );
    }

    this.registry = new RegistryClient(this.config, logger);
    this.submission = new SubmissionClient(this.config, logger);

    // ModelCatalog resolves aliases via registry (no auto-sync; cache cleared via refresh())
    const modelCatalog = new ModelCatalog(this.registry.registrySdk, logger);
    const aiProvider = new AIProvider(this.config, modelCatalog, logger);

    this.agentExecutor = new AgentExecutor(this.config, aiProvider, logger);
    this.commandExecutor = new CommandExecutor(this.agentExecutor, this.registry, logger);
    this.workflowExecutor = new WorkflowExecutor(this.commandExecutor, this.registry, this.agentExecutor, logger);
    this.pipelineExecutor = new PipelineExecutor(
      this.workflowExecutor,
      this.commandExecutor,
      this.agentExecutor,
      this.registry,
      logger,
      this.config.allowStageSteps,
    );
  }

  // ─── Primary Execution Methods ──────────────────────────────────────────

  /**
   * Direct agent execution with call-time options.
   *
   * Use for interactive/ad-hoc validation, experimentation, and development.
   * For reproducible CI runs, use `runCommand()` instead.
   *
   * @param name - Agent name or `name@version` ref (e.g. `'code-validator'` or `'code-validator@1.2.0'`).
   * @param targetOrInput - Target path (absolute or relative to the current working directory), or a full {@link ExecutionInput} object.
   * @param options - Optional runtime overrides: `model`, `maxTokens`, `thresholds`, `reportMode`,
   *   and caller-pinned integrity hashes (`expectedHash`/`expectedPromptHash`).
   * @returns The {@link AgentResult} — score, decision, category breakdown, `completeness`, and `degradationMarkers`.
   * @throws {ConfigurationError} If the resolved definition is not an agent.
   * @throws {IntegrityError} If integrity pins are supplied and do not match the resolved content.
   * @throws {MaxStepsExhaustedError} If the tool loop exhausts its step ceiling with empty output.
   * @example
   * ```typescript
   * const result = await client.runAgent('code-validator', './src');
   * console.log(`${result.decision} · ${result.score}`);
   *
   * // With overrides and an integrity pin:
   * await client.runAgent('security-analyst', { target: './src' }, {
   *   model: 'opus',
   *   expectedHash: 'sha256:…',
   * });
   * ```
   */
  async runAgent(
    name: string,
    targetOrInput: string | ExecutionInput,
    options?: ExecutionOptions,
  ): Promise<AgentResult> {
    const input: ExecutionInput = typeof targetOrInput === 'string'
      ? { target: targetOrInput }
      : targetOrInput;

    // Forward caller-pinned integrity hashes (if any) into resolve, which verifies
    // fail-closed before the definition is executed. Only pass pins when present
    // so unpinned resolves keep their original (unverified) call path.
    const resolved = await this.resolveByRef(name, 'agent', toPins(options));

    if (resolved.type !== 'agent') {
      throw new ConfigurationError(`${name} is not an agent (type: ${resolved.type}). Use runCommand() instead.`);
    }

    // A THROWN run must still be tracked when it carries billed metrics.
    //
    // trackIfEnabled sat after the await, so any throw skipped it entirely — and
    // MaxStepsExhaustedError is by construction the maximum-cost run class core produces.
    // 0.42.0 taught that error to carry `billedMetrics` and wired three aggregation
    // sites to read them; the outermost boundary, where a user calls runAgent() directly,
    // had no consumer at all, so the most expensive runs were recorded nowhere.
    //
    // The error is always rethrown — tracking is a side effect, never a swallow — and a
    // tracking failure must not mask the original error, hence the inner catch.
    let result: AgentResult;
    try {
      result = await this.agentExecutor.execute(resolved, input, options);
    } catch (error) {
      await this.trackThrownRun(error, resolved, options, input.target);
      throw error;
    }
    await this.trackIfEnabled(result, resolved, resolved.name, options, input.target);
    return result;
  }

  /**
   * `extendedThinking` is a `runAgent` option only (spec OD-16): every other entry point takes thinking
   * from the client config and environment. An untyped caller passing it here would otherwise see it
   * dropped silently (lens D11), so the first such call warns.
   */
  private warnIgnoredThinking(entry: string, options: unknown): void {
    if (this.ignoredThinkingWarned || typeof options !== 'object' || options === null || !('extendedThinking' in options)) return;
    this.logger.warn(
      `extendedThinking is ignored by ${entry}(): it is a runAgent() option only. `
      + `Set ai.extendedThinking or ULUOPS_EXTENDED_THINKING to turn thinking on for commands, workflows and pipelines.`,
    );
    this.ignoredThinkingWarned = true;
  }

  private ignoredThinkingWarned = false;

  /**
   * Record a run that ended in a throw, when the error carries usage that was already
   * billed. Best-effort: a tracking failure here must never replace the original error,
   * which is what the caller actually needs to see.
   */
  private async trackThrownRun(
    error: unknown,
    resolved: ResolvedDefinition,
    options?: { trackResults?: boolean; project?: string },
    target?: string,
  ): Promise<void> {
    if (!hasBilledMetrics(error)) return;
    try {
      // Built as a REAL AgentResult, not force-cast into one.
      //
      // This was `} as unknown as AgentResult`, over a literal that was genuinely missing
      // two REQUIRED fields — `type` and `durationMs`. The double assertion silenced the
      // compiler about an object that was actually incomplete, and the omission was read
      // downstream, not merely tolerated: SubmissionClient stamps `definitionType:
      // result.type` (undefined) and gates analysis extraction on `isAgentResult`, which
      // tests `result.type === 'agent'` and returned FALSE. So the crash record this
      // method exists to capture was submitted with no definition type and with its
      // analysis summary and records dropped — the failure mode was inside the telemetry
      // written to preserve a failure.
      //
      // The annotation is the guard. With `: AgentResult` and no cast, omitting a required
      // field is a compile error, which is what should have happened the first time.
      const metrics = crashMetrics(error);
      const synthesized: AgentResult = {
        type: 'agent',
        name: resolved.name,
        version: resolved.version,
        definitionHash: resolved.hash,
        // Derived, not hardcoded. This was a literal `'validator'`, which is type-valid
        // (every AgentType is) and semantically false for any other kind: a crashed
        // GENERATOR was filed as a validator, so the crash record misreported the one
        // thing about the run that was never in doubt. Falls back to 'validator' only
        // when the registry itself did not declare a type.
        agentType: resolved.agentType ?? 'validator',
        decision: 'FAIL',
        decisionCategory: 'negative',
        score: null,
        maxScore: null,
        recommendations: [{
          title: `Agent ${resolved.name} did not complete: ${formatErrorMessage(error)}`,
          priority: 'critical',
          severity: 'critical',
          failureCode: 'PRA-FRA/C',
        }],
        // The same wall-clock the metrics carry — a crash that billed real tokens billed
        // real time with them. crashMetrics floors it to 0 only when nothing is known,
        // which is the documented "nothing known" branch, not a fabrication here.
        durationMs: metrics.durationMs,
        metrics,
        // Stamped like every result AgentExecutor builds (spec v0.2.1 D1): with trackIfEnabled no
        // longer passing a definition, this is the only source of the crash summary's vocabulary.
        ...definitionFactsFromResolved(resolved),
      };
      await this.trackIfEnabled(synthesized, resolved, resolved.name, options, target);
    } catch (trackingError) {
      this.logger.debug(`Tracking a thrown run failed (original error is being rethrown): ${formatErrorMessage(trackingError)}`);
    }
  }

  /**
   * Execute a saved command configuration.
   *
   * Uses model, thresholds, and aggregation from the command definition.
   * Pass `overrides.model` to override the definition's default model at runtime.
   * Ideal for CI/CD pipelines and team-standardized validation.
   *
   * @param name - Command name or `name@version` ref.
   * @param input - Execution input ({@link ExecutionInput}); `target` is the project path, absolute or relative to the current working directory.
   * @param overrides - Optional runtime overrides; `model` overrides the definition's default model.
   *   `expectedHash`/`expectedPromptHash` pin the resolved definition — verified fail-closed
   *   before anything executes. Pin in CI, especially with `bash` enabled (see README →
   *   Integrity Verification).
   * @returns The aggregated {@link CommandResult} with per-agent scores, decision, and recommendations.
   * @throws {ConfigurationError} If the resolved definition is not a command.
   * @throws {IntegrityError} If a supplied pin does not match the resolved definition.
   * @throws {PreflightError} If a preflight check fails.
   * @throws {ExecutionError} If an underlying agent execution fails.
   */
  async runCommand(
    name: string,
    input: ExecutionInput,
    overrides?: { model?: string; expectedHash?: string; expectedPromptHash?: string },
  ): Promise<CommandResult> {
    this.warnIgnoredThinking('runCommand', overrides);
    const resolved = await this.resolveByRef(name, 'command', toPins(overrides));

    if (resolved.type !== 'command') {
      throw new ConfigurationError(`${name} is not a command (type: ${resolved.type}). Use runAgent() for agents or runWorkflow() for workflows.`);
    }

    const result = await this.commandExecutor.execute(resolved, input, overrides);
    await this.trackIfEnabled(result, resolved, resolved.name, undefined, input.target);
    return result;
  }

  /**
   * Execute a workflow with multi-phase orchestration.
   *
   * Phases run as a DAG with quality gates between them; a gate failure
   * surfaces as a {@link WorkflowError} carrying partial phase results.
   *
   * @param name - Workflow name or `name@version` ref.
   * @param input - Execution input ({@link ExecutionInput}); `target` is the project path, absolute or relative to the current working directory.
   * @param options - Optional integrity pins ({@link ResolvePinOptions}), verified fail-closed
   *   at resolve time. Workflows have no rendered prompt — pin `expectedHash` (YAML) only;
   *   `expectedPromptHash` throws `IntegrityError` (`kind: 'unavailable'`).
   * @returns The {@link WorkflowResult} with per-phase results and aggregate metrics.
   * @throws {ConfigurationError} If the resolved definition is not a workflow.
   * @throws {IntegrityError} If a supplied pin does not match the resolved definition.
   * @throws {WorkflowError} If a phase gate fails (`error.context.partialResult` holds completed phases).
   */
  async runWorkflow(name: string, input: ExecutionInput, options?: ResolvePinOptions): Promise<WorkflowResult> {
    this.warnIgnoredThinking('runWorkflow', options);
    const resolved = await this.resolveByRef(name, 'workflow', toPins(options));

    if (resolved.type !== 'workflow') {
      throw new ConfigurationError(`${name} is not a workflow (type: ${resolved.type}). Use runAgent() for agents or runCommand() for commands.`);
    }

    const result = await this.workflowExecutor.execute(resolved, input);
    await this.trackIfEnabled(result, resolved, result.name, undefined, input.target);
    return result;
  }

  /**
   * Execute a pipeline with multi-stage orchestration.
   *
   * Runs synchronously to completion. For long-running pipelines you want to
   * monitor or cancel, use {@link UluOpsClient.startPipeline} instead.
   *
   * @param name - Pipeline name or `name@version` ref.
   * @param input - Execution input ({@link ExecutionInput}); `target` is the project path, absolute or relative to the current working directory.
   * @param options - Optional integrity pins ({@link ResolvePinOptions}), verified fail-closed
   *   at resolve time. Pins cover the pipeline YAML only (`expectedHash`) — stage refs are
   *   resolved separately downstream and are NOT individually pinned (per-stage pinning is
   *   lockfile territory). `expectedPromptHash` throws `IntegrityError` (`kind: 'unavailable'`).
   * @returns The {@link PipelineResult} with per-stage results and aggregate metrics.
   * @throws {ConfigurationError} If the resolved definition is not a pipeline.
   * @throws {IntegrityError} If a supplied pin does not match the resolved definition.
   * @throws {PipelineError} If the run is refused before launch (`error.context.loadErrors` /
   *   `refusal`), or ends `failed` (a deadline, a credit stop, a thrown execution;
   *   `error.context.partialResult`). A failed gate, an abort included, does not throw: read
   *   `result.decision` / `result.allGatesPassed` (PDL 1.6.0).
   */
  async runPipeline(name: string, input: ExecutionInput, options?: ResolvePinOptions): Promise<PipelineResult> {
    this.warnIgnoredThinking('runPipeline', options);
    const resolved = await this.resolveByRef(name, 'pipeline', toPins(options));

    if (resolved.type !== 'pipeline') {
      throw new ConfigurationError(`${name} is not a pipeline (type: ${resolved.type}). Use runWorkflow() for workflows or runCommand() for commands.`);
    }

    const result = await this.pipelineExecutor.execute(resolved, input, {
      // EXTERNAL-OK: an HTTP/SDK timeout handed straight to a client that validates its own options; it reaches
    // no arithmetic and no threshold in this package.
      timeoutMs: this.config.timeout,
      model: this.config.ai.modelOverride,
    });
    await this.trackIfEnabled(result, resolved, result.name, undefined, input.target);
    return result;
  }

  /**
   * Universal execution — auto-routes based on definition type.
   *
   * Resolves the definition name and delegates to the appropriate executor.
   * Use when the definition type is not known at the call site; prefer the
   * typed `run*` methods when it is, for a precise return type.
   *
   * @param name - Definition name or `name@version` ref (any of the four types).
   * @param input - Execution input ({@link ExecutionInput}); `target` is the project path, absolute or relative to the current working directory.
   * @param options - Optional integrity pins ({@link ResolvePinOptions}), verified fail-closed
   *   at resolve time. `expectedPromptHash` applies to agent/command resolutions only.
   * @returns An {@link AgentResult} for agents, or an {@link ExecutionResult} for command/workflow/pipeline.
   * @throws {ConfigurationError} If the resolved definition has an unknown type.
   * @throws {IntegrityError} If a supplied pin does not match the resolved definition.
   */
  async run(name: string, input: ExecutionInput, options?: ResolvePinOptions): Promise<ExecutionResult | AgentResult> {
    this.warnIgnoredThinking('run', options);
    const resolved = await this.resolveByRef(name, undefined, toPins(options));
    let result: ExecutionResult | AgentResult;

    switch (resolved.type) {
      case 'agent':
        result = await this.agentExecutor.execute(resolved, input);
        break;
      case 'command':
        result = await this.commandExecutor.execute(resolved, input);
        break;
      case 'workflow':
        result = await this.workflowExecutor.execute(resolved, input);
        break;
      case 'pipeline':
        result = await this.pipelineExecutor.execute(resolved, input, {
          // EXTERNAL-OK: an HTTP/SDK timeout handed straight to a client that validates its own options; it reaches
    // no arithmetic and no threshold in this package.
          timeoutMs: this.config.timeout,
          model: this.config.ai.modelOverride,
        });
        break;
      default: {
        // The union is discriminated on `type`, so `resolved` itself narrows
        // to never once all four variants are handled.
        const _exhaustive: never = resolved;
        throw new ConfigurationError(`Unknown definition type: ${JSON.stringify(_exhaustive)}`);
      }
    }

    await this.trackIfEnabled(result, resolved, resolved.name, undefined, input.target);
    return result;
  }

  /**
   * Start an async pipeline execution.
   *
   * Returns a {@link PipelineHandle} for monitoring and control. Calling
   * `handle.wait()` resolves with the final {@link PipelineResult} and tracks
   * it (when tracking is enabled), mirroring {@link UluOpsClient.runPipeline}.
   *
   * @param name - Pipeline name or `name@version` ref.
   * @param input - Execution input ({@link ExecutionInput}); `target` is the project path, absolute or relative to the current working directory.
   * @param options - Optional integrity pins ({@link ResolvePinOptions}); same semantics as
   *   {@link UluOpsClient.runPipeline} — pipeline YAML only, verified before the run starts.
   * @returns A {@link PipelineHandle} exposing `wait()`, status polling, and cancellation.
   * @throws {ConfigurationError} If the resolved definition is not a pipeline.
   * @throws {IntegrityError} If a supplied pin does not match the resolved definition.
   */
  async startPipeline(name: string, input: ExecutionInput, options?: ResolvePinOptions): Promise<PipelineHandle> {
    this.warnIgnoredThinking('startPipeline', options);
    const resolved = await this.resolveByRef(name, 'pipeline', toPins(options));

    if (resolved.type !== 'pipeline') {
      throw new ConfigurationError(`${name} is not a pipeline (type: ${resolved.type}). Use runWorkflow() for workflows or runCommand() for commands.`);
    }

    const handle = await this.pipelineExecutor.start(resolved, input, {
      // EXTERNAL-OK: an HTTP/SDK timeout handed straight to a client that validates its own options; it reaches
    // no arithmetic and no threshold in this package.
      timeoutMs: this.config.timeout,
      model: this.config.ai.modelOverride,
    });

    // Wrap wait() to track results on completion — without this, async pipeline
    // users get no tracking data (only runPipeline's synchronous path tracked).
    const originalWait = handle.wait.bind(handle);
    handle.wait = async (pollIntervalMs?: number): Promise<PipelineResult> => {
      const result = await originalWait(pollIntervalMs);
      await this.trackIfEnabled(result, resolved, result.name, undefined, input.target);
      return result;
    };

    return handle;
  }

  // ─── Convenience Methods ────────────────────────────────────────────────

  /**
   * Run the built-in `validate` command against a target.
   * @param target - Target path to validate, absolute or relative to the current working directory
   * @param options - Optional overrides passed to the command executor
   * @returns Aggregated command result with scores and recommendations
   */
  async validate(target: string, options?: Record<string, unknown>): Promise<CommandResult> {
    return this.runCommand('validate', { target, options });
  }

  /**
   * Run the built-in `security` command against a target.
   * @param target - Target path to scan, absolute or relative to the current working directory
   * @param options - Optional overrides passed to the command executor
   * @returns Aggregated command result with security findings
   */
  async security(target: string, options?: Record<string, unknown>): Promise<CommandResult> {
    return this.runCommand('security', { target, options });
  }

  /**
   * Run the built-in `optimize` command against a target.
   * @param target - Target path to analyze, absolute or relative to the current working directory
   * @param options - Optional overrides passed to the command executor
   * @returns Aggregated command result with optimization recommendations
   */
  async optimize(target: string, options?: Record<string, unknown>): Promise<CommandResult> {
    return this.runCommand('optimize', { target, options });
  }

  /**
   * Run the built-in `ship` workflow against a target.
   * @param target - Target path to validate for shipping, absolute or relative to the current working directory
   * @param options - Optional overrides passed to the workflow executor
   * @returns Workflow result with per-phase outcomes and aggregate decision
   */
  async ship(target: string, options?: Record<string, unknown>): Promise<WorkflowResult> {
    return this.runWorkflow('ship', { target, options });
  }

  /**
   * Run the built-in `post-implementation` workflow against a target.
   * @param target - Target path to validate, absolute or relative to the current working directory
   * @param options - Optional overrides passed to the workflow executor
   * @returns Workflow result with iterative validation outcomes
   */
  async postImplementation(target: string, options?: Record<string, unknown>): Promise<WorkflowResult> {
    return this.runWorkflow('post-implementation', { target, options });
  }

  // ─── Discovery ──────────────────────────────────────────────────────────

  /**
   * List available definitions from local files and registry.
   * @param filter - Optional filter by definition type or domain
   * @returns Array of definition summaries matching the filter
   */
  async list(filter?: { type?: DefinitionType; domain?: string }): Promise<DefinitionSummary[]> {
    return this.registry.list(filter);
  }

  /**
   * Inspect a definition's metadata and interface.
   * @param name - Definition name, optionally with version suffix (e.g. "code-validator@1.2.0")
   * @param version - Optional explicit version (overrides any suffix in `name`)
   * @param type - Optional definition type to disambiguate when the same name exists across types
   * @returns Resolved definition metadata including type, version, hash, and interface
   * @example
   * ```typescript
   * // When a name is registered as more than one type, pass `type` to disambiguate:
   * const meta = await client.describe('socrates-explorer', undefined, 'agent');
   * console.log(meta.type, meta.version, meta.hash);
   * ```
   */
  async describe(
    name: string,
    version?: string,
    type?: DefinitionType,
  ): Promise<{
    type: DefinitionType;
    name: string;
    version: string;
    hash: string;
    interface: Record<string, unknown>;
    riskProfile: Record<string, unknown> | null;
  }> {
    const resolved = await this.registry.resolve(name, version, type);
    return {
      type: resolved.type,
      name: resolved.name,
      version: resolved.version,
      hash: resolved.hash,
      interface: this.extractInterface(resolved.definition),
      riskProfile: resolved.riskProfile ?? null,
    };
  }

  // ─── Submission Service Delegation ──────────────────────────────────────

  /**
   * Query run history for a project. Delegates to {@link SubmissionClient.getHistory}.
   *
   * @param project - Target project name.
   * @param options - Optional filters (`workflowType`, `limit`).
   * @returns An array of {@link RunHistoryEntry} (most recent first).
   * @throws {SdkApiError} For transport/auth failures from the submission service.
   *   Test with `isApiErrorLike()`, not `instanceof SdkApiError`: the class can come from a
   *   different copy of sdk-core (dual-package hazard; see the README).
   */
  async getHistory(
    project: string,
    options?: SubmissionQueryOptions,
  ): Promise<RunHistoryEntry[]> {
    return this.submission.getHistory(project, options);
  }

  /**
   * Get details for a specific run by ID. Delegates to {@link SubmissionClient.getRun}.
   *
   * @param runId - The run's UUID.
   * @returns The {@link RunSubmissionResponse} for the run (correlation counts are zeroed).
   * @throws {NotFoundError} If no run exists with that id.
   * @throws {SdkApiError} For transport/auth failures from the submission service.
   *   Test with `isApiErrorLike()`, not `instanceof SdkApiError`: the class can come from a
   *   different copy of sdk-core (dual-package hazard; see the README).
   */
  async getRun(runId: string): Promise<RunSubmissionResponse> {
    return this.submission.getRun(runId);
  }

  /**
   * Preview what a submission would do without saving (dry run).
   * Delegates to {@link SubmissionClient.previewSubmission}.
   *
   * @param project - Target project name.
   * @param workflowType - Workflow type (`agent`/`command`/`workflow`/`pipeline`).
   * @param result - The execution result that would be submitted.
   * @returns Whether the submit would create/update/regress, plus any validation errors.
   * @throws {SdkApiError} For transport/auth failures from the submission service.
   *   Test with `isApiErrorLike()`, not `instanceof SdkApiError`: the class can come from a
   *   different copy of sdk-core (dual-package hazard; see the README).
   */
  async previewSubmission(
    project: string,
    workflowType: string,
    result: ExecutionResult | AgentResult,
  ): Promise<{ wouldCreate: boolean; wouldUpdate: boolean; wouldRegress: boolean; validationErrors: string[] }> {
    return this.submission.previewSubmission(project, workflowType, result);
  }

  /**
   * Manually submit execution results to the submission service.
   * Delegates to {@link SubmissionClient.submit}.
   *
   * Analysis (per-agent summaries and records) is extracted for every agent in the result, each with
   * the decision vocabulary and category weights core stamped on it when it ran (core >= 0.57.0). A
   * result that was not built by core's executors (hand-built, or serialized by an older core) is
   * still submitted with its analysis; those two fields are omitted and one warning names the agents.
   * Stamp a hand-built result with `definitionFacts` to include them.
   *
   * @param project - Target project name.
   * @param workflowType - Workflow type (`agent`/`command`/`workflow`/`pipeline`).
   * @param result - The execution result to submit: a command, workflow or pipeline result, or an
   *   agent result from `runAgent` (accepted since 0.57.0).
   *
   * @example
   * ```ts
   * const result = await client.runAgent('code-validator', { target: './src' }, { trackResults: false });
   * const saved = await client.submitResults('my-project', 'agent', result);
   * saved.truncated; // what, if anything, was dropped to fit the tracker's limits
   * ```
   * @returns The {@link RunSubmissionResponse} — run id/number, dashboard URL, correlation counts.
   * @throws {InputValidationError} (from `@uluops/ops-sdk`) If the payload fails the SDK's
   *   client-side envelope checks. A rejected agent's analysis does not throw: see
   *   {@link RunSubmissionResponse.analysisRejected}.
   * @throws {SdkApiError} For transport/auth failures from the submission service.
   *   Test with `isApiErrorLike()`, not `instanceof SdkApiError`: the class can come from a
   *   different copy of sdk-core (dual-package hazard; see the README).
   */
  async submitResults(
    project: string,
    workflowType: string,
    result: ExecutionResult | AgentResult,
  ): Promise<RunSubmissionResponse> {
    return this.submission.submit({ project, workflowType, result });
  }

  /** Clear the definition resolution cache. Call after registry updates in long-lived processes. */
  clearCache(): void {
    this.registry.clearCache();
  }

  // ─── Private Helpers ────────────────────────────────────────────────────

  private async resolveByRef(name: string, type?: DefinitionType, opts?: ResolvePinOptions) {
    const [refName, refVersion] = parseRef(name);
    if (opts) {
      return this.registry.resolve(refName, refVersion, type, opts);
    }
    return type
      ? this.registry.resolve(refName, refVersion, type)
      : this.registry.resolve(refName, refVersion);
  }

  private async trackIfEnabled(
    result: ExecutionResult | AgentResult,
    resolved: ResolvedDefinition,
    workflowType: string,
    options?: { trackResults?: boolean; project?: string },
    target?: string,
  ): Promise<void> {
    const shouldTrack = options?.trackResults ?? this.config.trackingEnabled;
    if (!shouldTrack) return;

    if (!this.config.apiKey) {
      this.logger.debug('Tracking skipped: no UluOps API key configured. Set trackingEnabled: false to disable tracking (this is a debug log; it does not appear unless debug logging is on).');
      return;
    }

    try {
      // Project resolution: explicit option > config default > target dir basename > definition name.
      // Without this, running `exec agent dx-validator ./my-project` would create a project
      // named "dx-validator" instead of "my-project".
      const inferredProject = target ? path.basename(path.resolve(target)) : resolved.name;
      const project = options?.project ?? this.config.defaultProject ?? inferredProject;
      const response = await this.submission.submit({
        project,
        workflowType,
        // Pass original result — WorkflowResult.phases needed for per-agent decomposition.
        // No resolvedDefinition (spec v0.2.1 D2): every result carries its own definition facts
        // (stamped by AgentExecutor.buildResult, or at the crash record above). Passing `resolved`
        // here sent a composite's definition to extraction, where it masked the stamp in tests and
        // was never the children's definition. `resolved` is still used for recordExecutions.
        result,
      });
      // Attach dashboard URL to original result for caller convenience
      result.dashboardUrl = response.dashboardUrl;
      // Surface the submission's repair/truncation signals onto the result too —
      // previously only the low-level manual client.submit() could see these; every
      // primary entry point (runAgent/runCommand/runWorkflow/runPipeline/run) discarded
      // them here, reproducing the exact "computed and dropped at a boundary" defect
      // this field exists to announce (ship run #96, anxiety-reader F13).
      result.repairedRecommendations = response.repairedRecommendations;
      result.submissionTruncated = response.truncated;
      // The tracker's per-agent rejection (ops-api R2): the run is saved, so this is not
      // trackingFailed. Mirrored for the same reason as the two fields above.
      // Set or cleared on every pass, like the fields above, so a result tracked twice
      // never keeps the first pass's value (R3 review, code-auditor).
      if (response.analysisRejected !== undefined) result.analysisRejected = response.analysisRejected;
      else delete result.analysisRejected;
      // Which run this was saved as, so a caller can address it (e.g. to repair rejected
      // analysis) without looking it up (core 0.58.1). A local client's response is not a run.
      if (response.runId && response.runId !== 'local') {
        result.trackedRun = { runId: response.runId, runNumber: response.runNumber, project };
      } else {
        delete result.trackedRun;
      }

      await this.recordExecutions(resolved, result, response.runId);
    } catch (error) {
      result.trackingFailed = true;
      delete result.trackedRun;
      const errMsg = error instanceof Error ? error.message : String(error);
      const errName = error instanceof Error ? error.constructor.name : typeof error;
      // SdkApiError carries statusCode/code/details/requestId; duck-type to stay
      // decoupled from the SDK error class.
      const e = error as { statusCode?: number; code?: string; details?: unknown; requestId?: string };
      const errCode = typeof e.code === 'string' ? e.code : undefined;
      // Surface a typed reason on the result so hosts (e.g. the CLI) can render the
      // failure (e.g. a PROJECT_LIMIT upgrade prompt) instead of it dying in the WARN
      // log below. Non-fatal — the run already succeeded; only recording failed.
      result.trackingError = {
        message: errMsg,
        ...(errCode !== undefined ? { code: errCode } : {}),
        ...(typeof e.statusCode === 'number' ? { statusCode: e.statusCode } : {}),
        ...(typeof e.requestId === 'string' ? { requestId: e.requestId } : {}),
        ...(e.details !== null && typeof e.details === 'object'
          ? { details: e.details as Record<string, unknown> }
          : {}),
      };
      this.logger.warn(`Tracking submission failed (non-fatal): [${errName}${errCode ? `:${errCode}` : ''}] ${errMsg}. Set trackingEnabled: false in config to disable result tracking.`);
      // Log SdkApiError details for diagnosis
      if (error instanceof Error) {
        this.logger.warn(`  statusCode=${e.statusCode} requestId=${e.requestId} details=${JSON.stringify(e.details ?? null)}`);
      }
    }
  }

  /** Record definition-level and per-agent executions in the registry (non-fatal). */
  private async recordExecutions(
    resolved: ResolvedDefinition,
    result: ExecutionResult | AgentResult,
    runId: string,
  ): Promise<void> {
    if (resolved.version === 'unknown') {
      this.logger.debug('Skipping execution recording for unversioned local definition');
      return;
    }

    // Definition-level recording
    try {
      await this.registry.registrySdk.executions.record(
        resolved.type as Parameters<typeof this.registry.registrySdk.executions.record>[0],
        resolved.name,
        resolved.version,
        { source: 'core-sdk', runId },
      );
      this.logger.debug(`Execution recorded for ${resolved.type}/${resolved.name}@${resolved.version}`);
    } catch (execError) {
      this.logger.warn(
        `Execution recording failed (non-fatal): ${execError instanceof Error ? execError.message : String(execError)}`,
      );
    }

    // Per-agent recording for compound definitions
    if (resolved.type !== 'agent') {
      const agents = this.submission.extractAgents(result);
      for (const agent of agents) {
        if (!agent.version || agent.version === 'unknown') continue;
        try {
          await this.registry.registrySdk.executions.record(
            'agent', agent.name, agent.version,
            { source: 'core-sdk', runId },
          );
        } catch (agentExecError) {
          // Non-fatal — agent may not have a published registry definition
          this.logger.debug(
            `Per-agent recording skipped for ${agent.name}: ${agentExecError instanceof Error ? agentExecError.message : String(agentExecError)}`,
          );
        }
      }
    }
  }

  private extractInterface(definition: unknown): Record<string, unknown> {
    const def = definition as Record<string, unknown>;
    for (const key of ['agent', 'command', 'workflow', 'pipeline']) {
      const section = def[key];
      if (section && typeof section === 'object') {
        const iface = (section as Record<string, unknown>)['interface'];
        if (iface && typeof iface === 'object') {
          return iface as Record<string, unknown>;
        }
      }
    }
    return {};
  }
}

/**
 * Resolve a partial {@link UluOpsConfig} into a fully-defaulted {@link ResolvedConfig},
 * applying config → environment-variable → built-in-default precedence.
 *
 * Pure: reads only its two arguments and module constants, with no `this` or
 * collaborator dependency. This is the directly-testable unit for config-resolution
 * behavior — assert its return value rather than introspecting what the constructor
 * passes to RegistryClient/SubmissionClient/etc.
 *
 * @param config - Caller-supplied configuration.
 * @param env - Environment source (defaults to `process.env`); pass an explicit
 *   object in tests to avoid mutating/restoring global env.
 * @returns The fully-defaulted resolved configuration.
 * @throws {ConfigurationError} If an API key is required but absent, malformed
 *   (missing `ulr_` prefix), or paired with a non-HTTPS URL while a real key is set.
 */
export function resolveConfig(config: UluOpsConfig, env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  const apiKey = config.apiKey ?? env['ULUOPS_API_KEY'] ?? env['ULU_API_KEY'];

  // API key is optional when using local definitions with tracking disabled.
  // Remote operations (registry resolve, submission) will fail at call
  // time if no key is available — but local-only usage works without one.
  const needsRemoteAccess = !config.localDefinitions || config.trackingEnabled !== false;
  if (!apiKey && needsRemoteAccess) {
    throw new ConfigurationError(
      'UluOps API key is required for registry and tracking access. ' +
      'Provide via config.apiKey, ULUOPS_API_KEY, or ULU_API_KEY environment variable. ' +
      'Generate a key at https://app.uluops.ai. ' +
      'For offline usage, set localDefinitions and trackingEnabled: false.',
    );
  }

  if (apiKey && !apiKey.startsWith('ulr_')) {
    throw new ConfigurationError(
      `Invalid API key format: keys must begin with "ulr_". ` +
      `Got: "[redacted]". ` +
      `Generate a valid key at https://app.uluops.ai.`,
    );
  }

  // Mirror sdk-core's length floor HERE so a short key fails at the config
  // boundary as a ConfigurationError (UluOpsError hierarchy). Left to sdk-core,
  // the same key throws its ValidationError from deep inside client
  // construction — outside the documented error contract (issue 309875ff).
  if (apiKey && apiKey.startsWith('ulr_') && apiKey.length < MIN_API_KEY_LENGTH) {
    throw new ConfigurationError(
      `Invalid API key format: key too short (min ${MIN_API_KEY_LENGTH} chars). ` +
      `Got: "[redacted]". ` +
      `Generate a valid key at https://app.uluops.ai.`,
    );
  }

  // Mirror sdk-core 0.24.0's timeout range HERE for the same reason as the key floor above: left to
  // sdk-core, an out-of-range timeout throws its ClientRefusedError from inside client construction,
  // outside this package's ConfigurationError contract (issue 309875ff; tier-2 review 2026-12-13).
  // EXTERNAL-OK: a range check that refuses, never arithmetic; the bound is sdk-core's own constant.
  const timeout = config.timeout ?? DEFAULT_TIMEOUT_MS;
  if (!(timeout > 0 && timeout <= MAX_TIMEOUT_MS)) {
    throw new ConfigurationError(
      // EXTERNAL-OK: the raw value is echoed into the refusal message only; it is never used as a number here.
      `Invalid timeout: ${String(config.timeout)} (expected milliseconds greater than 0 and at most ${MAX_TIMEOUT_MS}).`,
    );
  }

  const registryUrl = config.registryUrl ?? env['ULUOPS_REGISTRY_URL'] ?? 'https://api.uluops.ai/api/v1/registry';
  const submissionUrl = config.submissionUrl ?? env['ULUOPS_SUBMISSION_URL'] ?? 'https://api.uluops.ai/api/v1';
  const dashboardUrl = config.dashboardUrl ?? env['ULUOPS_DASHBOARD_URL'] ?? 'https://app.uluops.ai';
  // Org routing (spec §3.5, D13): explicit config wins; otherwise the SAME
  // resolver every other client uses — nearest `.uluops.json` above cwd, then
  // `ULUOPS_ORG_SLUG`, then personal (no header). Until 0.43.2 core read the
  // env var directly, i.e. the process-scoped default D13 rejected, and only
  // the CLI (which resolves and passes `orgSlug`) agreed with the MCP; direct
  // consumers such as the autosave hook did not (security audit run #187,
  // trust-boundary F9). The resolver throws InputValidationError on a bad
  // slug or a malformed/foreign-owned workspace file — loud, never silent.
  // EXTERNAL-OK: a header VALUE, never a number or threshold; validated by ops-sdk's resolver
  // (ORG_SLUG_PATTERN, 1–100 alphanumeric/hyphen/underscore — no CRLF can reach the wire) before
  // it is returned. Nothing in this package reads it beyond passing it through.
  const orgSlug = config.orgSlug ?? resolveWorkspaceOrg({ cwd: process.cwd(), env }).org;

  // Enforce HTTPS when a real API key is present to prevent credential exfiltration.
  // Allow HTTP for local development (no key, test_ prefix, or localhost/127.0.0.1).
  const isLocalUrl = (url: string) => {
    try { const u = new URL(url); return u.hostname === 'localhost' || u.hostname === '127.0.0.1'; }
    catch { return false; }
  };
  if (apiKey && !apiKey.startsWith('test_')) {
    for (const [label, url] of [['registryUrl', registryUrl], ['submissionUrl', submissionUrl]] as const) {
      if (!url.startsWith('https://') && !isLocalUrl(url)) {
        throw new ConfigurationError(
          `${label} must use HTTPS when an API key is configured (got "${url}"). ` +
          `Use HTTPS to prevent credential exposure, or omit the API key for local-only usage.`,
        );
      }
    }
  }

  return {
    apiKey,
    ai: resolveAIConfig(config.ai, env),
    registryUrl,
    submissionUrl,
    dashboardUrl,
    orgSlug,
    localDefinitions: config.localDefinitions ?? env['ULUOPS_LOCAL_DEFINITIONS'],
    trackingEnabled: config.trackingEnabled ?? (env['ULUOPS_TRACKING_ENABLED'] !== 'false'),
    // Pass-through: a callback, nothing to default or resolve.
    onSecurityEvent: config.onSecurityEvent,
    // Range-checked above; handed straight to the SDK clients.
    timeout,
    defaultProject: config.defaultProject ?? env['ULUOPS_PROJECT'],
    writer: config.writer,
    // EXTERNAL-OK: the raw value is only forwarded here; it is seamed through finitePositive and capped
    // by planThinking (src/ai/thinking.ts) before use, never read arithmetically on this line. Direct
    // Anthropic has no thinking mapping yet (OD-13) — an opt-in there records 'no-mapping',
    // like any unmapped provider; this value does not reach the Anthropic provider at all in that case.
    defaultThinkingBudget: config.defaultThinkingBudget ?? 10_000,
    debug: config.debug ?? (env['ULUOPS_DEBUG'] === 'true'),
    // EXTERNAL-OK: routed through usableBudget at both readers (deriveContextBudget and the eviction trigger);
    // this line only forwards the raw config value to them.
    contextBudget: config.contextBudget,
    // EXTERNAL-OK: forwarded to the AI SDK, which validates and clamps its own retry count.
    maxRetries: config.maxRetries,
    // config.maxConcurrency is PUBLIC API and bypassed parseMaxConcurrency entirely — the
    // env path was validated and the programmatic path was not, which is the same
    // primary/degraded split 0.42.0 keeps finding.
    maxConcurrency: finitePositive(config.maxConcurrency)
      // EXTERNAL-OK: parseMaxConcurrency IS the seam for this value — it applies an
      // explicit Number.isFinite + range check before returning.
      ?? parseMaxConcurrency(env['ULUOPS_MAX_CONCURRENCY'])
      ?? DEFAULT_MAX_CONCURRENCY,
    // EXTERNAL-OK: resolveMaxSteps IS the seam for both values — parseExternalNumber on the env text,
    // then externalInt clamps to [1, MAX_STEPS_CEILING]; nothing reads them arithmetically here.
    maxSteps: resolveMaxSteps(config.maxSteps, env['ULUOPS_MAX_STEPS']),
    allowedTools: config.allowedTools ?? parseAllowedTools(env['ULUOPS_ALLOWED_TOOLS']),
    allowStageSteps: config.allowStageSteps ?? (env['ULUOPS_ALLOW_STAGE_STEPS'] === 'true'),
  };
}

/**
 * The client-level step limit: config, else the ULUOPS_MAX_STEPS env var, clamped to
 * [1, MAX_STEPS_CEILING]; undefined when neither is set. A non-numeric env value is ignored, not
 * turned into a limit.
 */
function resolveMaxSteps(configured: unknown, envValue: string | undefined): number | undefined {
  const raw = configured ?? parseExternalNumber(envValue);
  if (raw === undefined) return undefined;
  return externalInt(raw, { min: 1, max: MAX_STEPS_CEILING, fallback: DEFAULT_MAX_STEPS });
}

/**
 * Resolve AI config with env var fallbacks.
 *
 * Default: Anthropic provider with ANTHROPIC_API_KEY env var.
 * Env var convention: <PROVIDER>_API_KEY (e.g., ANTHROPIC_API_KEY, OPENAI_API_KEY).
 *
 * @param ai - Caller-supplied AI config (providers, defaultProvider, modelOverride).
 * @param env - Environment source (defaults to `process.env`).
 */
export function resolveAIConfig(ai: AIConfig | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedAIConfig {
  const providers: Record<string, { apiKey: string }> = {};

  if (ai?.providers) {
    // Use explicitly configured providers with env var fallback
    for (const [name, creds] of Object.entries(ai.providers)) {
      const apiKey = creds.apiKey ?? resolveProviderApiKey(name, env);
      if (apiKey) {
        providers[name] = { apiKey };
      }
    }
  } else {
    // Auto-detect: scan env vars for known provider API keys
    const KNOWN_PROVIDERS = ['anthropic', 'openai', 'google', 'mistral', 'cohere', 'openrouter'] as const;
    for (const name of KNOWN_PROVIDERS) {
      const apiKey = resolveProviderApiKey(name, env);
      if (apiKey) {
        providers[name] = { apiKey };
      }
    }
  }

  return {
    providers,
    defaultProvider: ai?.defaultProvider ?? 'anthropic',
    modelOverride: ai?.modelOverride,
    additionalProviders: ai?.additionalProviders,
    // D7: deny unless explicitly allowed. A misspelled value fails safe to 'deny' at the layer that
    // set it — it does not fall through to the env var. The source is kept for the allow notice.
    ...(() => {
      // EXTERNAL-OK: the env value is allowlisted by firstDataCollection (only 'allow'/'deny' survive).
      const hit = firstDataCollection(ai?.openRouterDataCollection, env['OPENROUTER_DATA_COLLECTION']);
      return {
        openRouterDataCollection: hit?.value ?? 'deny',
        openRouterDataCollectionSource: hit === undefined ? 'default' : hit.layer === 0 ? 'config' : 'env',
      } as const;
    })(),
    // Extended thinking: off unless set. A malformed value is 'off' at the layer that set it and is
    // reported back for a warning at construction (this function has no logger). Spec §5.2, OD-6.
    ...(() => {
      // EXTERNAL-OK: allowlisted by resolveThinkingMode (only 'on'/'off' survive; anything else is 'off').
      const t = resolveThinkingMode(ai?.extendedThinking, env['ULUOPS_EXTENDED_THINKING']);
      return {
        extendedThinkingMode: t.mode,
        extendedThinkingSource: t.source,
        ...(t.malformed ? { extendedThinkingMalformed: t.malformed } : {}),
      };
    })(),
  };
}


/**
 * Parse ULUOPS_MAX_CONCURRENCY env var into a positive integer, or undefined
 * if unset/invalid (caller falls back to DEFAULT_MAX_CONCURRENCY).
 */
function parseMaxConcurrency(envValue?: string): number | undefined {
  if (!envValue) return undefined;
  // EXTERNAL-OK: guarded on the next lines by an explicit Number.isFinite + range check
  // before use; this is the one env value that already had a real validator.
  const n = Number.parseInt(envValue, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Parse a comma-separated ULUOPS_ALLOWED_TOOLS env var into a trimmed list. */
function parseAllowedTools(envValue?: string): string[] | undefined {
  if (!envValue) return undefined;
  return envValue.split(',').map(t => t.trim()).filter(Boolean);
}

/**
 * Resolve an API key for a provider from environment variables.
 * Checks `<PROVIDER>_API_KEY` first, then provider-specific fallbacks
 * (e.g., `GOOGLE_GENERATIVE_AI_API_KEY` for Google's SDK default).
 */
function resolveProviderApiKey(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const envKey = `${name.toUpperCase()}_API_KEY`;
  const apiKey = env[envKey];
  if (apiKey) return apiKey;

  // Google SDK uses GOOGLE_GENERATIVE_AI_API_KEY by default
  if (name === 'google') {
    return env['GOOGLE_GENERATIVE_AI_API_KEY'];
  }

  return undefined;
}

/**
 * Build resolve-time integrity pins from caller options — only when a pin is
 * actually present, so unpinned resolves keep their original (unverified)
 * call path. Shared by every execution entrypoint: pinning must be reachable
 * from the surfaces the README steers CI toward, not just runAgent
 * (tracker 1a49ad7a).
 */
function toPins(options?: { expectedHash?: string; expectedPromptHash?: string }): ResolvePinOptions | undefined {
  return options?.expectedHash || options?.expectedPromptHash
    ? { expectedHash: options.expectedHash, expectedPromptHash: options.expectedPromptHash }
    : undefined;
}
