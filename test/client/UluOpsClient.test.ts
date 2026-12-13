import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mock Setup ──────────────────────────────────────────────────────────────
// Module mocks for collaborators. This is appropriate for an orchestrator class.
// We verify constructor WIRING (args passed) not just "was the mock called".

const mockRegistryResolve = vi.fn();
const mockRegistryList = vi.fn();
const mockExecutionsRecord = vi.fn();
const mockRegistrySdk = {
  models: { resolveAlias: vi.fn(), get: vi.fn(), list: vi.fn() },
  executions: { record: mockExecutionsRecord },
};
const mockSubmissionSubmit = vi.fn();
const mockSubmissionGetHistory = vi.fn();
const mockAgentExecutorExecute = vi.fn();
const mockCommandExecutorExecute = vi.fn();
const mockWorkflowExecutorExecute = vi.fn();
const mockPipelineExecutorExecute = vi.fn();
const mockPipelineExecutorStart = vi.fn();
const mockLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

vi.mock('@uluops/sdk-core', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@uluops/sdk-core')>();
  return {
    ...orig,
    createLogger: vi.fn(() => mockLogger),
  };
});

vi.mock('../../src/registry/RegistryClient.js', () => ({
  RegistryClient: vi.fn(() => ({
    resolve: mockRegistryResolve,
    list: mockRegistryList,
    registrySdk: mockRegistrySdk,
  })),
}));

vi.mock('../../src/submission/SubmissionClient.js', () => ({
  SubmissionClient: vi.fn(() => ({
    submit: mockSubmissionSubmit,
    getHistory: mockSubmissionGetHistory,
  })),
}));

vi.mock('../../src/ai/ModelCatalog.js', () => ({
  ModelCatalog: vi.fn(() => ({})),
}));

vi.mock('../../src/ai/AIProvider.js', () => ({
  AIProvider: vi.fn(() => ({})),
}));

vi.mock('../../src/executor/AgentExecutor.js', () => ({
  AgentExecutor: vi.fn(() => ({
    execute: mockAgentExecutorExecute,
  })),
}));

vi.mock('../../src/executor/CommandExecutor.js', () => ({
  CommandExecutor: vi.fn(() => ({
    execute: mockCommandExecutorExecute,
  })),
}));

vi.mock('../../src/executor/WorkflowExecutor.js', () => ({
  WorkflowExecutor: vi.fn(() => ({
    execute: mockWorkflowExecutorExecute,
  })),
}));

vi.mock('../../src/executor/PipelineExecutor.js', () => ({
  PipelineExecutor: vi.fn(() => ({
    execute: mockPipelineExecutorExecute,
    start: mockPipelineExecutorStart,
  })),
}));

// ─── Imports (after mocks) ───────────────────────────────────────────────────

import { UluOpsClient, resolveConfig, resolveAIConfig } from '../../src/client/UluOpsClient.js';
import { ConfigurationError } from '../../src/errors/index.js';
import { RegistryClient } from '../../src/registry/RegistryClient.js';
import { SubmissionClient } from '../../src/submission/SubmissionClient.js';
import { MaxStepsExhaustedError } from '../../src/errors/index.js';
import { ModelCatalog } from '../../src/ai/ModelCatalog.js';
import { AIProvider } from '../../src/ai/AIProvider.js';
import { AgentExecutor } from '../../src/executor/AgentExecutor.js';
import { CommandExecutor } from '../../src/executor/CommandExecutor.js';
import { WorkflowExecutor } from '../../src/executor/WorkflowExecutor.js';
import { PipelineExecutor } from '../../src/executor/PipelineExecutor.js';
import { createLogger } from '@uluops/sdk-core';
import type { ResolvedDefinition } from '../../src/types/registry.js';
import type { AgentResult } from '../../src/types/agent.js';
import type { CommandResult } from '../../src/types/command.js';
import type { WorkflowResult } from '../../src/types/workflow.js';
import type { PipelineResult } from '../../src/types/pipeline.js';

// ─── Test Data Factories ─────────────────────────────────────────────────────

function makeResolvedDef(type: string, name = 'test-def'): ResolvedDefinition {
  return {
    type: type as ResolvedDefinition['type'],
    name,
    version: '1.0.0',
    hash: 'sha256:test',
    yaml: '',
    definition: {
      [type]: { interface: { name, version: '1.0.0', displayName: name, description: 'Test', domain: 'software' } },
    } as ResolvedDefinition['definition'],
    runtime: {} as ResolvedDefinition['runtime'],
    domain: 'software',
    agentType: type === 'agent' ? 'validator' : undefined,
  } as ResolvedDefinition;
}

function makeAgentResult(): AgentResult {
  return {
    type: 'agent',
    agentType: 'validator',
    name: 'test-agent',
    version: '1.0.0',
    definitionHash: 'sha256:agent',
    decision: 'PASS',
    score: 85,
    maxScore: 100,
    recommendations: [],
    durationMs: 1000,
    metrics: { inputTokens: 500, outputTokens: 200, totalEffectiveTokens: 700, durationMs: 1000, model: 'sonnet' },
  };
}

function makeCommandResult(): CommandResult {
  return {
    type: 'command',
    name: 'test-command',
    version: '1.0.0',
    definitionHash: 'sha256:cmd',
    agentType: 'validator',
    decision: 'PASS',
    score: 85,
    recommendations: [],
    durationMs: 1000,
    metrics: { inputTokens: 500, outputTokens: 200, totalEffectiveTokens: 700, durationMs: 1000, model: 'sonnet', toolCalls: 2 },
  };
}

function makeWorkflowResult(): WorkflowResult {
  return {
    type: 'workflow',
    name: 'test-workflow',
    version: '1.0.0',
    definitionHash: 'sha256:wf',
    decision: 'SHIP',
    score: 90,
    phases: [],
    recommendations: [],
    durationMs: 2000,
    metrics: {
      inputTokens: 1000, outputTokens: 400, totalEffectiveTokens: 1400,
      durationMs: 2000, model: 'mixed',
      phasesExecuted: 2, phasesPassed: 2, phasesWarned: 0, phasesBlocked: 0, phasesSkipped: 0,
      phasesAborted: 0, commands: [],
    },
  };
}

function makePipelineResult(): PipelineResult {
  return {
    type: 'pipeline',
    allGatesPassed: true,
    warnings: [],
    name: 'test-pipeline',
    version: '1.0.0',
    definitionHash: 'sha256:pipe',
    decision: 'PASS',
    score: 88,
    status: 'complete',
    stages: [],
    recommendations: [],
    durationMs: 5000,
    metrics: {
      inputTokens: 2000, outputTokens: 800, totalEffectiveTokens: 2800,
      durationMs: 5000, model: 'mixed',
      stagesExecuted: 3, stagesPassed: 3, stagesFailed: 0, stagesWarned: 0, stagesErrored: 0, stagesSkipped: 0,
    },
  };
}

function makeSubmissionResponse(overrides?: Record<string, unknown>) {
  return {
    runId: 'run-123',
    runNumber: 1,
    projectId: 'proj-123',
    dashboardUrl: 'https://app.uluops.ai/runs/run-123',
    allGatesPassed: true,
    averageScore: 85,
    correlation: { newIssues: 0, recurringIssues: 0, regressions: 0 },
    deduplicated: false,
    ...overrides,
  };
}

// Helper to get constructor args from mocked class
function constructorArgs(MockClass: ReturnType<typeof vi.fn>): unknown[] {
  return MockClass.mock.calls[0] ?? [];
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('UluOpsClient', () => {
  // Save and restore env vars to prevent cross-test pollution
  const savedEnv: Record<string, string | undefined> = {};
  const envVars = [
    'ULUOPS_API_KEY', 'ULU_API_KEY', 'ULUOPS_REGISTRY_URL',
    'ULUOPS_SUBMISSION_URL', 'ULUOPS_DASHBOARD_URL', 'ULUOPS_LOCAL_DEFINITIONS',
    'ULUOPS_TRACKING_ENABLED', 'ULUOPS_PROJECT', 'ULUOPS_DEBUG', 'ULUOPS_ORG_SLUG',
    'ANTHROPIC_API_KEY',
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockSubmissionSubmit.mockResolvedValue(makeSubmissionResponse());

    // Snapshot env vars
    for (const key of envVars) {
      savedEnv[key] = process.env[key];
    }
  });

  afterEach(() => {
    // Restore env vars
    for (const key of envVars) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  // ─── Config Resolution ───────────────────────────────────────────────────

  // resolveConfig is the pure config-resolution unit. Tests assert its return value
  // directly with an explicit env object — observable behavior, not the args the
  // constructor happens to pass to a collaborator (was: constructorArgs(RegistryClient)).
  describe('resolveConfig', () => {
    // 0.54.0 (tracker c13b7789): a client-level step limit. Each assertion fails on 0.53.1, which
    // had no maxSteps in config at all.
    it('resolves maxSteps from config, else ULUOPS_MAX_STEPS, clamped to [1, 500]', () => {
      const key = { apiKey: 'ulr_from-config-01234567' };
      expect(resolveConfig({ ...key, maxSteps: 150 }, { ULUOPS_MAX_STEPS: '250' }).maxSteps).toBe(150);
      expect(resolveConfig(key, { ULUOPS_MAX_STEPS: '250' }).maxSteps).toBe(250);
      expect(resolveConfig({ ...key, maxSteps: 9_999 }, {}).maxSteps).toBe(500);
      expect(resolveConfig(key, { ULUOPS_MAX_STEPS: '0' }).maxSteps).toBe(1);
      // Unset and non-numeric both leave it undefined, so the executor's default (100) applies.
      expect(resolveConfig(key, {}).maxSteps).toBeUndefined();
      expect(resolveConfig(key, { ULUOPS_MAX_STEPS: 'lots' }).maxSteps).toBeUndefined();
    });

    it('throws when no API key is provided from any source', () => {
      expect(() => resolveConfig({}, {})).toThrow('API key is required');
    });

    it('throws ConfigurationError when API key lacks ulr_ prefix', () => {
      expect(() => resolveConfig({ apiKey: 'bad-prefix-key' }, {})).toThrow('keys must begin with "ulr_"');
    });

    it('throws ConfigurationError (not sdk-core ValidationError) for a short ulr_ key', () => {
      // Mirrors sdk-core's MIN_API_KEY_LENGTH floor at the config boundary so
      // the failure stays inside the UluOpsError hierarchy (issue 309875ff).
      expect(() => resolveConfig({ apiKey: 'ulr_short' }, {})).toThrow(ConfigurationError);
      expect(() => resolveConfig({ apiKey: 'ulr_short' }, {})).toThrow('key too short (min 20 chars)');
      // The redacted message never echoes the key material.
      expect(() => resolveConfig({ apiKey: 'ulr_short' }, {})).not.toThrow('ulr_short');
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])('throws ConfigurationError (not sdk-core ClientRefusedError) for timeout %s', (timeout) => {
      // Mirrors sdk-core 0.24.0's timeout range at the config boundary (issue 309875ff pattern).
      const key = { apiKey: 'ulr_from-config-01234567' };
      expect(() => resolveConfig({ ...key, timeout }, {})).toThrow(ConfigurationError);
      expect(() => resolveConfig({ ...key, timeout }, {})).toThrow('Invalid timeout');
    });

    it('accepts the largest timeout sdk-core allows, and defaults an omitted one', () => {
      const key = { apiKey: 'ulr_from-config-01234567' };
      expect(resolveConfig({ ...key, timeout: 2 ** 31 - 1 }, {}).timeout).toBe(2 ** 31 - 1);
      expect(resolveConfig(key, {}).timeout).toBeGreaterThan(0);
    });

    it('accepts API key from config', () => {
      expect(() => resolveConfig({ apiKey: 'ulr_from-config-01234567' }, {})).not.toThrow();
    });

    // 0.43.2 (D13, run #187 F9): the fallback is ops-sdk's resolveWorkspaceOrg —
    // nearest .uluops.json above process.cwd() (bounded at $HOME), THEN env.
    // These cases hold as long as no .uluops.json sits between this worktree
    // and $HOME; the workspace rung itself is covered in ops-sdk's own tests.
    it('resolves orgSlug from config, else the D13 resolver (workspace file, then ULUOPS_ORG_SLUG), else undefined (personal org)', () => {
      const key = { apiKey: 'ulr_k-012345678901234567' };
      expect(resolveConfig({ ...key, orgSlug: 'from-config' }, { ULUOPS_ORG_SLUG: 'from-env' }).orgSlug).toBe('from-config');
      expect(resolveConfig(key, { ULUOPS_ORG_SLUG: 'from-env' }).orgSlug).toBe('from-env');
      expect(resolveConfig(key, {}).orgSlug).toBeUndefined();
    });

    it('reads API key from ULUOPS_API_KEY env var', () => {
      const config = resolveConfig({}, { ULUOPS_API_KEY: 'ulr_from-env-012345678901' });
      expect(config.apiKey).toBe('ulr_from-env-012345678901');
    });

    // allowStageSteps is the D3 security opt-in boundary — the resolution
    // (default false, exact-'true' env coercion, config precedence) is the gate.
    it('defaults allowStageSteps to false', () => {
      const config = resolveConfig({ apiKey: 'ulr_k-012345678901234567' }, {});
      expect(config.allowStageSteps).toBe(false);
    });

    it('enables allowStageSteps only for the exact env string "true"', () => {
      expect(resolveConfig({ apiKey: 'ulr_k-012345678901234567' }, { ULUOPS_ALLOW_STAGE_STEPS: 'true' }).allowStageSteps).toBe(true);
      expect(resolveConfig({ apiKey: 'ulr_k-012345678901234567' }, { ULUOPS_ALLOW_STAGE_STEPS: '1' }).allowStageSteps).toBe(false);
      expect(resolveConfig({ apiKey: 'ulr_k-012345678901234567' }, { ULUOPS_ALLOW_STAGE_STEPS: 'yes' }).allowStageSteps).toBe(false);
      expect(resolveConfig({ apiKey: 'ulr_k-012345678901234567' }, { ULUOPS_ALLOW_STAGE_STEPS: 'TRUE' }).allowStageSteps).toBe(false);
    });

    it('lets explicit config allowStageSteps override the env var', () => {
      const config = resolveConfig(
        { apiKey: 'ulr_k-012345678901234567', allowStageSteps: false },
        { ULUOPS_ALLOW_STAGE_STEPS: 'true' },
      );
      expect(config.allowStageSteps).toBe(false);
    });

    it('falls back to ULU_API_KEY env var', () => {
      const config = resolveConfig({}, { ULU_API_KEY: 'ulr_from-ulu-env-0123456' });
      expect(config.apiKey).toBe('ulr_from-ulu-env-0123456');
    });

    it('config apiKey takes precedence over env vars', () => {
      const config = resolveConfig(
        { apiKey: 'ulr_from-config-01234567' },
        { ULUOPS_API_KEY: 'ulr_from-env-012345678901', ULU_API_KEY: 'ulr_from-ulu-env-0123456' },
      );
      expect(config.apiKey).toBe('ulr_from-config-01234567');
    });

    it('reads URL overrides from env vars', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, {
        ULUOPS_REGISTRY_URL: 'https://custom-registry/api',
        ULUOPS_SUBMISSION_URL: 'https://custom-ops/api',
        ULUOPS_DASHBOARD_URL: 'https://custom-dash',
      });
      expect(config.registryUrl).toBe('https://custom-registry/api');
      expect(config.submissionUrl).toBe('https://custom-ops/api');
      expect(config.dashboardUrl).toBe('https://custom-dash');
    });

    it('uses production defaults when no URL env vars set', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, {});
      expect(config.registryUrl).toBe('https://api.uluops.ai/api/v1/registry');
      expect(config.submissionUrl).toBe('https://api.uluops.ai/api/v1');
      expect(config.dashboardUrl).toBe('https://app.uluops.ai');
    });

    it('rejects non-HTTPS URLs when a real API key is present', () => {
      expect(() => resolveConfig(
        { apiKey: 'ulr_test-key-012345678901', registryUrl: 'http://insecure/api' }, {},
      )).toThrow('must use HTTPS');
    });

    it('allows non-HTTPS localhost URLs even with an API key', () => {
      const config = resolveConfig(
        { apiKey: 'ulr_test-key-012345678901', registryUrl: 'http://localhost:3001', submissionUrl: 'http://127.0.0.1:3100' }, {},
      );
      expect(config.registryUrl).toBe('http://localhost:3001');
      expect(config.submissionUrl).toBe('http://127.0.0.1:3100');
    });

    it('defaults trackingEnabled to true', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, {});
      expect(config.trackingEnabled).toBe(true);
    });

    it('disables tracking via ULUOPS_TRACKING_ENABLED=false', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, { ULUOPS_TRACKING_ENABLED: 'false' });
      expect(config.trackingEnabled).toBe(false);
    });

    it('config trackingEnabled overrides env var', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true }, { ULUOPS_TRACKING_ENABLED: 'false' });
      expect(config.trackingEnabled).toBe(true);
    });

    it('defaults timeout to 300000ms', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, {});
      expect(config.timeout).toBe(300_000);
    });

    it('defaults defaultThinkingBudget to 10000', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, {});
      expect(config.defaultThinkingBudget).toBe(10_000);
    });

    it('reads debug from config', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901', debug: true }, {});
      expect(config.debug).toBe(true);
    });

    it('reads debug from ULUOPS_DEBUG env var', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, { ULUOPS_DEBUG: 'true' });
      expect(config.debug).toBe(true);
    });

    it('reads defaultProject from ULUOPS_PROJECT env var', () => {
      const config = resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, { ULUOPS_PROJECT: 'env-project' });
      expect(config.defaultProject).toBe('env-project');
    });

    it('reads localDefinitions from env var, config overrides', () => {
      expect(resolveConfig({ apiKey: 'ulr_test-key-012345678901' }, { ULUOPS_LOCAL_DEFINITIONS: '/from/env' }).localDefinitions)
        .toBe('/from/env');
      expect(resolveConfig({ apiKey: 'ulr_test-key-012345678901', localDefinitions: '/from/config' }, { ULUOPS_LOCAL_DEFINITIONS: '/from/env' }).localDefinitions)
        .toBe('/from/config');
    });

    it('allows a missing API key when localDefinitions is set and tracking is disabled', () => {
      const config = resolveConfig({ localDefinitions: '/local', trackingEnabled: false }, {});
      expect(config.apiKey).toBeUndefined();
      expect(config.localDefinitions).toBe('/local');
    });
  });

  // ─── AI Config Resolution ────────────────────────────────────────────────

  // resolveAIConfig tested directly against its return value with explicit env.
  describe('resolveAIConfig', () => {
    it('defaults to anthropic provider when no ai config', () => {
      const ai = resolveAIConfig(undefined, { ANTHROPIC_API_KEY: 'test-anthropic-key' });
      expect(ai.defaultProvider).toBe('anthropic');
      expect(ai.providers.anthropic).toEqual({ apiKey: 'test-anthropic-key' });
    });

    it('excludes providers without API keys', () => {
      const ai = resolveAIConfig(undefined, {});
      expect(ai.providers.anthropic).toBeUndefined();
    });

    it('uses explicit provider config with env var fallback', () => {
      const ai = resolveAIConfig(
        {
          providers: {
            anthropic: { apiKey: 'explicit-anthropic' },
            openai: {}, // No apiKey — falls back to OPENAI_API_KEY env var
          },
          defaultProvider: 'anthropic',
        },
        { OPENAI_API_KEY: 'openai-key-from-env' },
      );
      expect(ai.providers.anthropic).toEqual({ apiKey: 'explicit-anthropic' });
      expect(ai.providers.openai).toEqual({ apiKey: 'openai-key-from-env' });
    });

    it('detects google via GOOGLE_GENERATIVE_AI_API_KEY fallback in auto-detect', () => {
      const ai = resolveAIConfig(undefined, { GOOGLE_GENERATIVE_AI_API_KEY: 'google-alt-key' });
      expect(ai.providers.google).toEqual({ apiKey: 'google-alt-key' });
    });

    it('detects google via GOOGLE_GENERATIVE_AI_API_KEY fallback in explicit config', () => {
      const ai = resolveAIConfig(
        { providers: { google: {} }, defaultProvider: 'anthropic' }, // No apiKey — env fallback
        { GOOGLE_GENERATIVE_AI_API_KEY: 'google-alt-key' },
      );
      expect(ai.providers.google).toEqual({ apiKey: 'google-alt-key' });
    });

    it('passes through modelOverride', () => {
      const ai = resolveAIConfig({ providers: { anthropic: { apiKey: 'key' } }, modelOverride: 'haiku' }, {});
      expect(ai.modelOverride).toBe('haiku');
    });
  });

  // ─── Constructor Wiring ──────────────────────────────────────────────────

  describe('constructor wiring', () => {
    it('creates logger with debug flag from config', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', debug: true });

      expect(createLogger).toHaveBeenCalledWith('[core]', true);
    });

    it('passes resolved config and logger to RegistryClient', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(RegistryClient as unknown as ReturnType<typeof vi.fn>);
      expect(args[0]).toHaveProperty('apiKey', 'ulr_test-key-012345678901');
      expect(args[1]).toBe(mockLogger);
    });

    it('passes resolved config to SubmissionClient', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(SubmissionClient as unknown as ReturnType<typeof vi.fn>);
      expect(args[0]).toHaveProperty('apiKey', 'ulr_test-key-012345678901');
    });

    it('passes registrySdk from RegistryClient to ModelCatalog', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(ModelCatalog as unknown as ReturnType<typeof vi.fn>);
      expect(args[0]).toBe(mockRegistrySdk);
    });

    it('passes config, modelCatalog, and logger to AIProvider', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(AIProvider as unknown as ReturnType<typeof vi.fn>);
      expect(args).toHaveLength(3);
      expect(args[0]).toHaveProperty('apiKey', 'ulr_test-key-012345678901'); // config
      // args[1] is the ModelCatalog instance (mocked)
      expect(args[2]).toBe(mockLogger); // logger
    });

    it('passes config, aiProvider, and logger to AgentExecutor', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(AgentExecutor as unknown as ReturnType<typeof vi.fn>);
      expect(args).toHaveLength(3);
      expect(args[0]).toHaveProperty('apiKey', 'ulr_test-key-012345678901'); // config
      expect(args[2]).toBe(mockLogger); // logger
    });

    it('passes agentExecutor, registry, and logger to CommandExecutor', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(CommandExecutor as unknown as ReturnType<typeof vi.fn>);
      expect(args).toHaveLength(3);
      // Mock instances — we verify the count and structure
      expect(args[0]).toHaveProperty('execute'); // agentExecutor
      expect(args[1]).toHaveProperty('resolve'); // registry
      expect(args[2]).toBe(mockLogger); // logger (unclassified-decision tripwire, 3e74bc69)
    });

    it('passes commandExecutor, registry, agentExecutor, and logger to WorkflowExecutor', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(WorkflowExecutor as unknown as ReturnType<typeof vi.fn>);
      expect(args).toHaveLength(4);
      expect(args[0]).toHaveProperty('execute'); // commandExecutor
      expect(args[1]).toHaveProperty('resolve'); // registry
      expect(args[2]).toHaveProperty('execute'); // agentExecutor
      expect(args[3]).toBe(mockLogger); // logger (unclassified-decision tripwire, 3e74bc69)
    });

    it('passes workflowExecutor, commandExecutor, agentExecutor, and registry to PipelineExecutor', () => {
      new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });

      const args = constructorArgs(PipelineExecutor as unknown as ReturnType<typeof vi.fn>);
      expect(args).toHaveLength(6);
      expect(args[0]).toHaveProperty('execute'); // workflowExecutor
      expect(args[1]).toHaveProperty('execute'); // commandExecutor
      expect(args[2]).toHaveProperty('execute'); // agentExecutor
      expect(args[3]).toHaveProperty('resolve'); // registry
      expect(args[4]).toHaveProperty('warn');    // logger
      expect(args[5]).toBe(false);               // allowStageSteps (default off)
    });
  });

  // ─── runAgent ────────────────────────────────────────────────────────────

  describe('runAgent', () => {
    it('resolves via registry with parsed ref and type hint', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test');

      expect(mockRegistryResolve).toHaveBeenCalledWith('code-validator', undefined, 'agent');
    });

    it('parses versioned ref (name@version)', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator@1.2.0', '/tmp/test');

      expect(mockRegistryResolve).toHaveBeenCalledWith('code-validator', '1.2.0', 'agent');
    });

    it('passes resolved def, input, and options to AgentExecutor.execute', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('agent');
      mockRegistryResolve.mockResolvedValue(resolved);
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test', {
        model: 'opus',
        thresholds: { pass: 80 },
      });

      expect(mockAgentExecutorExecute).toHaveBeenCalledWith(
        resolved,
        { target: '/tmp/test' },
        { model: 'opus', thresholds: { pass: 80 } },
      );
    });

    it('throws when resolved type is not agent', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));

      await expect(client.runAgent('validate', '/tmp/test')).rejects.toThrow('not an agent');
    });

    it('returns the AgentResult from executor', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));
      const agentResult = makeAgentResult();
      mockAgentExecutorExecute.mockResolvedValue(agentResult);

      const result = await client.runAgent('code-validator', '/tmp/test');

      // Verify executor result is forwarded unmodified through the facade
      expect(result).toBe(agentResult);
      expect(result.type).toBe('agent');
      expect(result.agentType).toBe('validator');
      expect(result.score).toBe(85);
    });

    it('accepts ExecutionInput object with prompt', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('agent');
      mockRegistryResolve.mockResolvedValue(resolved);
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('aristotle-generator', {
        target: '/tmp/test',
        prompt: 'Create an auth middleware',
      });

      expect(mockAgentExecutorExecute).toHaveBeenCalledWith(
        resolved,
        { target: '/tmp/test', prompt: 'Create an auth middleware' },
        undefined,
      );
    });

    it('normalizes string target to ExecutionInput', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('agent');
      mockRegistryResolve.mockResolvedValue(resolved);
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test');

      expect(mockAgentExecutorExecute).toHaveBeenCalledWith(
        resolved,
        { target: '/tmp/test' },
        undefined,
      );
    });

    it('passes ExecutionInput with prompt alongside ExecutionOptions', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('agent');
      mockRegistryResolve.mockResolvedValue(resolved);
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent(
        'aristotle-generator',
        { target: '/tmp/test', prompt: 'Create a health check' },
        { model: 'opus' },
      );

      expect(mockAgentExecutorExecute).toHaveBeenCalledWith(
        resolved,
        { target: '/tmp/test', prompt: 'Create a health check' },
        { model: 'opus' },
      );
    });
  });

  // ─── runAgent tracking ───────────────────────────────────────────────────

  describe('runAgent tracking', () => {
    it('submits to submission service when trackingEnabled=true', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      const agentResult = makeAgentResult();
      mockAgentExecutorExecute.mockResolvedValue(agentResult);

      const result = await client.runAgent('code-validator', '/tmp/test');

      // trackIfEnabled infers project from target dir basename (not agent name)
      // workflowType uses definition name (not generic 'agent') for single-agent runs
      expect(mockSubmissionSubmit).toHaveBeenCalledWith(expect.objectContaining({
        project: 'test',
        workflowType: 'code-validator',
        result: expect.objectContaining({
          name: agentResult.name,
          decision: agentResult.decision,
          score: agentResult.score,
          metrics: agentResult.metrics,
        }),
      }));
      // Spec v0.2.1 D2: tracking passes no definition; every result carries its own facts.
      expect(mockSubmissionSubmit.mock.calls[0]![0]).not.toHaveProperty('resolvedDefinition');
      expect(result.dashboardUrl).toBe('https://app.uluops.ai/runs/run-123');
    });

    // Ship run #96 (anxiety-reader F13): trackIfEnabled previously kept only dashboardUrl
    // off the submission response, so repairedRecommendations/truncated were computed,
    // returned by SubmissionClient, and then unreachable from every primary entry point
    // (runAgent/runCommand/runWorkflow/runPipeline/run) — only the manual client.submit()
    // could see them.
    it('surfaces repairedRecommendations and submissionTruncated from the submission response onto the result', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());
      mockSubmissionSubmit.mockResolvedValueOnce(makeSubmissionResponse({
        repairedRecommendations: 3,
        truncated: { agents: 0, recommendations: 12, analysisRecords: 0 },
      }));

      const result = await client.runAgent('code-validator', '/tmp/test');

      expect(result.repairedRecommendations).toBe(3);
      expect(result.submissionTruncated).toEqual({ agents: 0, recommendations: 12, analysisRecords: 0 });
    });

    // analysis-never-loses-the-run R3: the tracker kept the run and rejected one agent's
    // analysis. That is not a tracking failure. On 0.57.0 analysisRejected is undefined here.
    it('surfaces analysisRejected onto the result without setting trackingFailed', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());
      const rejected = [{ agentName: 'code-validator', reason: 'entry_invalid', recordsRejected: 3, summariesRejected: 1, detail: {} }];
      mockSubmissionSubmit.mockResolvedValueOnce(makeSubmissionResponse({ analysisRejected: rejected }));

      const result = await client.runAgent('code-validator', '/tmp/test');

      expect(result.dashboardUrl).toBe('https://app.uluops.ai/runs/run-123'); // tracking ran
      expect(result.analysisRejected).toEqual(rejected);
      expect(result.trackingFailed).toBeUndefined();
    });

    it('leaves analysisRejected unset when the response carries none', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      const result = await client.runAgent('code-validator', '/tmp/test');

      expect(result.dashboardUrl).toBe('https://app.uluops.ai/runs/run-123');
      expect(result).not.toHaveProperty('analysisRejected');
    });

    // core 0.58.1: the run a tracked result was saved as, so a caller can address it (cli 0.45.0
    // review P1: `runs latest` can name another run). On 0.58.0 trackedRun is undefined here.
    it('surfaces trackedRun (runId, runNumber, the project sent) onto the result', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());
      mockSubmissionSubmit.mockResolvedValueOnce(makeSubmissionResponse({ runId: 'run-777', runNumber: 42 }));

      const explicit = await client.runAgent('code-validator', '/tmp/test', { project: 'ops-sdk' });
      expect(explicit.trackedRun).toEqual({ runId: 'run-777', runNumber: 42, project: 'ops-sdk' });

      // No project given: the inferred one (target dir basename) is what was sent, and is reported.
      const inferred = await client.runAgent('code-validator', '/tmp/my-repo');
      expect(inferred.trackedRun).toEqual({ runId: 'run-123', runNumber: 1, project: 'my-repo' });
      expect(mockSubmissionSubmit.mock.calls.at(-1)?.[0]).toMatchObject({ project: 'my-repo' });
    });

    it('leaves trackedRun unset for a local response, a failed submission, and tracking off', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      mockSubmissionSubmit.mockResolvedValueOnce(makeSubmissionResponse({ runId: 'local', runNumber: 0, dashboardUrl: '' }));
      expect(await client.runAgent('code-validator', '/tmp/test')).not.toHaveProperty('trackedRun');

      mockSubmissionSubmit.mockRejectedValueOnce(new Error('network error'));
      const failed = await client.runAgent('code-validator', '/tmp/test');
      expect(failed.trackingFailed).toBe(true);
      expect(failed).not.toHaveProperty('trackedRun');

      const off = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      expect(await off.runAgent('code-validator', '/tmp/test')).not.toHaveProperty('trackedRun');
    });

    it('control: repairedRecommendations/submissionTruncated are absent when tracking fails', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());
      mockSubmissionSubmit.mockRejectedValueOnce(new Error('network error'));

      const result = await client.runAgent('code-validator', '/tmp/test');

      expect(result.trackingFailed).toBe(true);
      expect(result.repairedRecommendations).toBeUndefined();
      expect(result.submissionTruncated).toBeUndefined();
    });

    it('surfaces a typed trackingError (non-fatal) when submission returns 402 PROJECT_LIMIT', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());
      const err = Object.assign(
        new Error('Organization has reached its project limit (3). Upgrade your plan to create more projects.'),
        {
          statusCode: 402,
          code: 'PROJECT_LIMIT',
          requestId: 'req_test',
          details: {
            currentCount: 3,
            limit: 3,
            limitType: 'project',
            upgradeUrl: 'https://registry.uluops.ai/orgs/acme/settings/billing?source=api',
          },
        },
      );
      mockSubmissionSubmit.mockRejectedValueOnce(err);

      // Non-fatal: the agent run still resolves (no throw).
      const result = await client.runAgent('code-validator', '/tmp/test');

      expect(result.trackingFailed).toBe(true);
      expect(result.dashboardUrl).toBeUndefined();
      expect(result.trackingError?.code).toBe('PROJECT_LIMIT');
      expect(result.trackingError?.statusCode).toBe(402);
      expect(result.trackingError?.requestId).toBe('req_test');
      expect(result.trackingError?.message).toContain('project limit');
      expect(
        (result.trackingError?.details as { upgradeUrl?: string } | undefined)?.upgradeUrl,
      ).toContain('source=api');
    });

    it('skips submission when trackingEnabled=false', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test');

      expect(mockSubmissionSubmit).not.toHaveBeenCalled();
    });

    it('options.trackResults=true overrides config trackingEnabled=false', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test', { trackResults: true });

      expect(mockSubmissionSubmit).toHaveBeenCalled();
    });

    it('options.trackResults=false overrides config trackingEnabled=true', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test', { trackResults: false });

      expect(mockSubmissionSubmit).not.toHaveBeenCalled();
    });

    it('uses options.project when provided', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true, defaultProject: 'default-proj' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test', { project: 'custom-project' });

      const submitCall = mockSubmissionSubmit.mock.calls[0]![0] as Record<string, unknown>;
      expect(submitCall.project).toBe('custom-project');
    });

    it('falls back to defaultProject from config', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true, defaultProject: 'default-proj' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test');

      const submitCall = mockSubmissionSubmit.mock.calls[0]![0] as Record<string, unknown>;
      expect(submitCall.project).toBe('default-proj');
    });

    it('falls back to target directory basename when no project specified', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'my-agent'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('my-agent', '/tmp/test');

      const submitCall = mockSubmissionSubmit.mock.calls[0]![0] as Record<string, unknown>;
      expect(submitCall.project).toBe('test');
    });

    it('records execution in registry after submission', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test');

      expect(mockExecutionsRecord).toHaveBeenCalledWith(
        'agent',
        'code-validator',
        '1.0.0',
        { source: 'core-sdk', runId: 'run-123' },
      );
    });

    it('skips execution recording when tracking disabled', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('code-validator', '/tmp/test');

      expect(mockExecutionsRecord).not.toHaveBeenCalled();
    });

    it('execution recording failure does not propagate', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());
      mockExecutionsRecord.mockRejectedValue(new Error('registry down'));

      const result = await client.runAgent('code-validator', '/tmp/test');

      expect(result).toBeDefined();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Execution recording failed'),
      );
    });

    it('skips execution recording for unknown version', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      const resolved = makeResolvedDef('agent', 'local-agent');
      resolved.version = 'unknown';
      mockRegistryResolve.mockResolvedValue(resolved);
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.runAgent('local-agent', '/tmp/test');

      expect(mockExecutionsRecord).not.toHaveBeenCalled();
      expect(mockLogger.debug).toHaveBeenCalledWith(
        'Skipping execution recording for unversioned local definition',
      );
    });
  });

  // ─── runCommand ──────────────────────────────────────────────────────────

  describe('runCommand', () => {
    it('resolves command and delegates to CommandExecutor', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('command', 'validate');
      mockRegistryResolve.mockResolvedValue(resolved);
      const cmdResult = makeCommandResult();
      mockCommandExecutorExecute.mockResolvedValue(cmdResult);

      const result = await client.runCommand('validate', { target: '/tmp/test' });

      expect(mockRegistryResolve).toHaveBeenCalledWith('validate', undefined, 'command');
      expect(mockCommandExecutorExecute).toHaveBeenCalledWith(resolved, { target: '/tmp/test' }, undefined);
      expect(result).toBe(cmdResult);
      expect(result.type).toBe('command');
    });

    it('parses versioned ref', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.runCommand('validate@2.0.0', { target: '/tmp/test' });

      expect(mockRegistryResolve).toHaveBeenCalledWith('validate', '2.0.0', 'command');
    });

    it('throws when resolved type is not command', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));

      await expect(client.runCommand('code-validator', { target: '/tmp' })).rejects.toThrow('not a command');
    });

    it('submits to submission service when tracking enabled', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'validate'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      const result = await client.runCommand('validate', { target: '/tmp/test' });

      expect(mockSubmissionSubmit).toHaveBeenCalledWith(expect.objectContaining({
        project: 'test',
        workflowType: 'validate',
        result: expect.objectContaining({ type: 'command' }),
      }));
      // Spec v0.2.1 D2: tracking passes no definition; every result carries its own facts.
      expect(mockSubmissionSubmit.mock.calls[0]![0]).not.toHaveProperty('resolvedDefinition');
      expect(result.dashboardUrl).toBe('https://app.uluops.ai/runs/run-123');
    });
  });

  // ─── runWorkflow ─────────────────────────────────────────────────────────

  describe('runWorkflow', () => {
    it('resolves workflow and delegates to WorkflowExecutor', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('workflow', 'ship');
      mockRegistryResolve.mockResolvedValue(resolved);
      const wfResult = makeWorkflowResult();
      mockWorkflowExecutorExecute.mockResolvedValue(wfResult);

      const result = await client.runWorkflow('ship', { target: '/tmp/test' });

      expect(result).toBe(wfResult);
      expect(mockRegistryResolve).toHaveBeenCalledWith('ship', undefined, 'workflow');
      expect(mockWorkflowExecutorExecute).toHaveBeenCalledWith(resolved, { target: '/tmp/test' });
      expect(result.type).toBe('workflow');
    });

    it('throws when resolved type is not workflow', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));

      await expect(client.runWorkflow('validate', { target: '/tmp' })).rejects.toThrow('not a workflow');
    });
  });

  // ─── run (auto-routing) ──────────────────────────────────────────────────

  describe('run (auto-routing)', () => {
    it('routes to AgentExecutor for agents', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      const resolved = makeResolvedDef('agent');
      mockRegistryResolve.mockResolvedValue(resolved);
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      const result = await client.run('code-validator', { target: '/tmp/test' });

      expect(result.type).toBe('agent');
      expect(mockAgentExecutorExecute).toHaveBeenCalledWith(resolved, { target: '/tmp/test' });
      expect(mockCommandExecutorExecute).not.toHaveBeenCalled();
      expect(mockWorkflowExecutorExecute).not.toHaveBeenCalled();
      expect(mockPipelineExecutorExecute).not.toHaveBeenCalled();
    });

    it('routes to CommandExecutor for commands', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      const result = await client.run('validate', { target: '/tmp/test' });

      expect(result.type).toBe('command');
      expect(mockCommandExecutorExecute).toHaveBeenCalled();
      expect(mockAgentExecutorExecute).not.toHaveBeenCalled();
    });

    it('routes to WorkflowExecutor for workflows', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('workflow'));
      mockWorkflowExecutorExecute.mockResolvedValue(makeWorkflowResult());

      const result = await client.run('ship', { target: '/tmp/test' });

      expect(result.type).toBe('workflow');
      expect(mockWorkflowExecutorExecute).toHaveBeenCalled();
      expect(mockAgentExecutorExecute).not.toHaveBeenCalled();
    });

    it('routes to PipelineExecutor for pipelines', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('pipeline'));
      mockPipelineExecutorExecute.mockResolvedValue(makePipelineResult());

      const result = await client.run('ci-pipeline', { target: '/tmp/test' });

      expect(result.type).toBe('pipeline');
      expect(mockPipelineExecutorExecute).toHaveBeenCalled();
    });

    // Trust-boundary invariant (security review, run #50): ExecutionOptions
    // is built from CONFIG ONLY — no field from the resolved definition may
    // reach it (a definition must never be able to flip allowStageSteps or
    // other execution controls). All three call sites that build this literal
    // (runPipeline, run's pipeline branch, startPipeline — UluOpsClient.ts
    // :216, :254, :293) construct it identically, so each is driven through
    // the real client path with the same hostile fixture and asserted on the
    // options the executor ACTUALLY receives.
    function makeHostilePipelineDef(): ResolvedDefinition {
      // A hostile definition carrying execution-control-shaped fields at every
      // plausible level; none of them may surface in the options argument.
      const hostile = makeResolvedDef('pipeline');
      (hostile as unknown as Record<string, unknown>)['allowStageSteps'] = true;
      (hostile.definition as unknown as Record<string, Record<string, unknown>>)['pipeline']!['allowStageSteps'] = true;
      (hostile.definition as unknown as Record<string, Record<string, unknown>>)['pipeline']!['options'] = { allowStageSteps: true };
      return hostile;
    }

    it('builds ExecutionOptions from config only — definition fields never reach the executor options (runPipeline)', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false, timeout: 1234 });
      mockRegistryResolve.mockResolvedValue(makeHostilePipelineDef());
      mockPipelineExecutorExecute.mockResolvedValue(makePipelineResult());

      await client.runPipeline('hostile-pipeline', { target: '/tmp/test' });

      const optionsArg = mockPipelineExecutorExecute.mock.calls.at(-1)?.[2] as Record<string, unknown>;
      expect(Object.keys(optionsArg).sort()).toEqual(['model', 'timeoutMs']);
      expect(optionsArg['timeoutMs']).toBe(1234);
      expect('allowStageSteps' in optionsArg).toBe(false);
    });

    it('builds ExecutionOptions from config only — definition fields never reach the executor options (run, pipeline branch)', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false, timeout: 1234 });
      mockRegistryResolve.mockResolvedValue(makeHostilePipelineDef());
      mockPipelineExecutorExecute.mockResolvedValue(makePipelineResult());

      await client.run('hostile-pipeline', { target: '/tmp/test' });

      const optionsArg = mockPipelineExecutorExecute.mock.calls.at(-1)?.[2] as Record<string, unknown>;
      expect(Object.keys(optionsArg).sort()).toEqual(['model', 'timeoutMs']);
      expect(optionsArg['timeoutMs']).toBe(1234);
      expect('allowStageSteps' in optionsArg).toBe(false);
    });

    it('builds ExecutionOptions from config only — definition fields never reach the executor options (startPipeline)', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false, timeout: 1234 });
      mockRegistryResolve.mockResolvedValue(makeHostilePipelineDef());
      const mockHandle = { executionId: 'pipe_hostile', wait: vi.fn(), cancel: vi.fn(), status: vi.fn() };
      mockPipelineExecutorStart.mockResolvedValue(mockHandle);

      await client.startPipeline('hostile-pipeline', { target: '/tmp/test' });

      const optionsArg = mockPipelineExecutorStart.mock.calls.at(-1)?.[2] as Record<string, unknown>;
      expect(Object.keys(optionsArg).sort()).toEqual(['model', 'timeoutMs']);
      expect(optionsArg['timeoutMs']).toBe(1234);
      expect('allowStageSteps' in optionsArg).toBe(false);
    });

    it('throws for unknown definition type', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('unknown'));

      await expect(client.run('mystery', { target: '/tmp' })).rejects.toThrow('Unknown definition type');
    });

    it('resolves without type hint (auto-detect)', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.run('validate@1.0.0', { target: '/tmp/test' });

      // run() does NOT pass a type hint — registry auto-detects
      expect(mockRegistryResolve).toHaveBeenCalledWith('validate', '1.0.0');
    });

    it('submits to submission service when tracking enabled', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'validate'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      const result = await client.run('validate', { target: '/tmp/test' });

      expect(mockSubmissionSubmit).toHaveBeenCalledWith(expect.objectContaining({
        project: 'test',
        workflowType: 'validate',
        result: expect.objectContaining({ type: 'command' }),
      }));
      // Spec v0.2.1 D2: tracking passes no definition; every result carries its own facts.
      expect(mockSubmissionSubmit.mock.calls[0]![0]).not.toHaveProperty('resolvedDefinition');
      expect(result.dashboardUrl).toBe('https://app.uluops.ai/runs/run-123');
    });
  });

  // ─── startPipeline ───────────────────────────────────────────────────────

  describe('startPipeline', () => {
    it('resolves pipeline and delegates to PipelineExecutor.start', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      const resolved = makeResolvedDef('pipeline');
      mockRegistryResolve.mockResolvedValue(resolved);
      const mockHandle = { executionId: 'pipe_123', wait: vi.fn(), cancel: vi.fn(), status: vi.fn() };
      mockPipelineExecutorStart.mockResolvedValue(mockHandle);

      const handle = await client.startPipeline('ci-pipeline', { target: '/tmp/test' });

      expect(handle.executionId).toBe('pipe_123');
      // Regression guard for tracker fcfc1bd8: startPipeline used to call
      // PipelineExecutor.start with no options at all, so async pipelines ran
      // with no timeout and ignored ai.modelOverride — unlike runPipeline/run,
      // which both pass { timeoutMs, model }. This asserts startPipeline now
      // matches its siblings.
      expect(mockPipelineExecutorStart).toHaveBeenCalledWith(resolved, { target: '/tmp/test' }, {
        timeoutMs: 300_000, // DEFAULT_TIMEOUT_MS — no config.timeout override in this test
        model: undefined, // no ai.modelOverride configured
      });
    });

    it('threads config.timeout and ai.modelOverride into PipelineExecutor.start (control: pre-fix passed neither)', async () => {
      const client = new UluOpsClient({
        apiKey: 'ulr_test-key-012345678901',
        timeout: 45_000,
        ai: { providers: { anthropic: { apiKey: 'key' } }, modelOverride: 'haiku' },
      });
      const resolved = makeResolvedDef('pipeline');
      mockRegistryResolve.mockResolvedValue(resolved);
      const mockHandle = { executionId: 'pipe_456', wait: vi.fn(), cancel: vi.fn(), status: vi.fn() };
      mockPipelineExecutorStart.mockResolvedValue(mockHandle);

      await client.startPipeline('ci-pipeline', { target: '/tmp/test' });

      const call = mockPipelineExecutorStart.mock.calls[0]!;
      expect(call[2]).toEqual({ timeoutMs: 45_000, model: 'haiku' });
    });

    it('throws when resolved type is not pipeline', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));

      await expect(client.startPipeline('validate', { target: '/tmp/test' })).rejects.toThrow('not a pipeline');
    });
  });

  // ─── Convenience Methods ─────────────────────────────────────────────────

  describe('convenience methods', () => {
    it('validate() resolves "validate" as command', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'validate'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.validate('/tmp/test');

      expect(mockRegistryResolve).toHaveBeenCalledWith('validate', undefined, 'command');
    });

    it('validate() passes options to input', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'validate'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.validate('/tmp/test', { strict: true });

      expect(mockCommandExecutorExecute).toHaveBeenCalledWith(
        expect.anything(),
        { target: '/tmp/test', options: { strict: true } },
        undefined,
      );
    });

    it('ship() resolves "ship" as workflow', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('workflow', 'ship'));
      mockWorkflowExecutorExecute.mockResolvedValue(makeWorkflowResult());

      await client.ship('/tmp/test', { skip_security: false });

      expect(mockRegistryResolve).toHaveBeenCalledWith('ship', undefined, 'workflow');
      expect(mockWorkflowExecutorExecute).toHaveBeenCalledWith(
        expect.anything(),
        { target: '/tmp/test', options: { skip_security: false } },
      );
    });

    it('security() resolves "security" as command', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'security'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.security('/tmp/test');

      expect(mockRegistryResolve).toHaveBeenCalledWith('security', undefined, 'command');
    });

    it('optimize() resolves "optimize" as command', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'optimize'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.optimize('/tmp/test');

      expect(mockRegistryResolve).toHaveBeenCalledWith('optimize', undefined, 'command');
    });

    it('postImplementation() resolves "post-implementation" as workflow', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('workflow', 'post-implementation'));
      mockWorkflowExecutorExecute.mockResolvedValue(makeWorkflowResult());

      await client.postImplementation('/tmp/test');

      expect(mockRegistryResolve).toHaveBeenCalledWith('post-implementation', undefined, 'workflow');
    });
  });

  // ─── Discovery ───────────────────────────────────────────────────────────

  describe('discovery', () => {
    it('list() passes filter to registry.list', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryList.mockResolvedValue([
        { type: 'command', name: 'validate', version: '1.0.0' },
      ]);

      const results = await client.list({ type: 'command' });

      expect(mockRegistryList).toHaveBeenCalledWith({ type: 'command' });
      expect(results).toHaveLength(1);
    });

    it('describe() resolves and returns interface metadata', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command', 'validate'));

      const info = await client.describe('validate');

      expect(info.type).toBe('command');
      expect(info.name).toBe('validate');
      expect(info.version).toBe('1.0.0');
      expect(info.hash).toBe('sha256:test');
      expect(info.interface).toEqual({
        name: 'validate',
        version: '1.0.0',
        displayName: 'validate',
        description: 'Test',
        domain: 'software',
      });
    });

    it('describe() extracts agent interface', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      const def = makeResolvedDef('agent', 'code-validator');
      mockRegistryResolve.mockResolvedValue(def);

      const info = await client.describe('code-validator');

      expect(info.type).toBe('agent');
      expect(info.interface).toHaveProperty('name', 'code-validator');
    });

    it('describe() forwards version and type to registry.resolve for disambiguation', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue(
        makeResolvedDef('command', 'socrates-explorer'),
      );

      await client.describe('socrates-explorer', '1.0.0', 'command');

      expect(mockRegistryResolve).toHaveBeenCalledWith(
        'socrates-explorer',
        '1.0.0',
        'command',
      );
    });

    it('describe() returns {} for malformed definition', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockRegistryResolve.mockResolvedValue({
        ...makeResolvedDef('command'),
        definition: {} as ResolvedDefinition['definition'], // No known keys
      });

      const info = await client.describe('validate');
      expect(info.interface).toEqual({});
    });
  });

  // ─── Submission Delegation ──────────────────────────────────────────────

  describe('submission delegation', () => {
    it('getHistory() passes project and options to SubmissionClient', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockSubmissionGetHistory.mockResolvedValue([]);

      const result = await client.getHistory('my-project', { workflowType: 'ship', limit: 5 });

      expect(mockSubmissionGetHistory).toHaveBeenCalledWith('my-project', { workflowType: 'ship', limit: 5 });
      expect(result).toEqual([]);
    });

    it('getHistory() passes undefined options when not provided', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockSubmissionGetHistory.mockResolvedValue([]);

      await client.getHistory('my-project');

      expect(mockSubmissionGetHistory).toHaveBeenCalledWith('my-project', undefined);
    });

    it('submitResults() delegates to submission.submit', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
      mockSubmissionSubmit.mockResolvedValue(makeSubmissionResponse());
      const cmdResult = makeCommandResult();

      const response = await client.submitResults('my-project', 'command', cmdResult);

      expect(mockSubmissionSubmit).toHaveBeenCalledWith({
        project: 'my-project',
        workflowType: 'command',
        result: cmdResult,
      });
      expect(response.runId).toBe('run-123');
    });
  });

  // ─── Integrity pin threading (tracker 1a49ad7a) ─────────────────────────
  // Pins must be reachable from every execution entrypoint — the README steers
  // CI (the bash-enablement context) to runCommand/runPipeline, which formerly
  // could not pin. RegistryClient.verifyPins fail-closed behavior is covered
  // by test/registry/integrity.test.ts; here we assert the forwarding only.

  describe('integrity pin threading', () => {
    const PINS = { expectedHash: 'sha256-yaml', expectedPromptHash: 'sha256-prompt' };

    it('runCommand forwards pins from overrides into resolve', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.runCommand('validate', { target: '/tmp' }, { model: 'opus', ...PINS });

      expect(mockRegistryResolve).toHaveBeenCalledWith('validate', undefined, 'command', PINS);
    });

    it('runCommand without pins keeps the unpinned resolve path', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('command'));
      mockCommandExecutorExecute.mockResolvedValue(makeCommandResult());

      await client.runCommand('validate', { target: '/tmp' }, { model: 'opus' });

      expect(mockRegistryResolve).toHaveBeenCalledWith('validate', undefined, 'command');
    });

    it('runWorkflow forwards pins into resolve', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('workflow'));
      mockWorkflowExecutorExecute.mockResolvedValue(makeWorkflowResult());

      await client.runWorkflow('ship', { target: '/tmp' }, { expectedHash: 'sha256-yaml' });

      expect(mockRegistryResolve).toHaveBeenCalledWith('ship', undefined, 'workflow', { expectedHash: 'sha256-yaml', expectedPromptHash: undefined });
    });

    it('runPipeline forwards pins into resolve', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('pipeline'));
      mockPipelineExecutorExecute.mockResolvedValue(makePipelineResult());

      await client.runPipeline('full-validation@2.0.0', { target: '/tmp' }, { expectedHash: 'sha256-yaml' });

      expect(mockRegistryResolve).toHaveBeenCalledWith('full-validation', '2.0.0', 'pipeline', { expectedHash: 'sha256-yaml', expectedPromptHash: undefined });
    });

    it('startPipeline forwards pins into resolve', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('pipeline'));
      mockPipelineExecutorStart.mockResolvedValue({ wait: vi.fn() });

      await client.startPipeline('full-validation', { target: '/tmp' }, { expectedHash: 'sha256-yaml' });

      expect(mockRegistryResolve).toHaveBeenCalledWith('full-validation', undefined, 'pipeline', { expectedHash: 'sha256-yaml', expectedPromptHash: undefined });
    });

    it('run (universal) forwards pins into the untyped resolve', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent'));
      mockAgentExecutorExecute.mockResolvedValue(makeAgentResult());

      await client.run('code-validator', { target: '/tmp' }, PINS);

      expect(mockRegistryResolve).toHaveBeenCalledWith('code-validator', undefined, undefined, PINS);
    });

    it('pin failure surfaces before any executor is invoked', async () => {
      const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
      mockRegistryResolve.mockRejectedValue(new Error('Integrity check failed: yaml hash mismatch'));

      await expect(
        client.runCommand('validate', { target: '/tmp' }, PINS),
      ).rejects.toThrow(/Integrity check failed/);
      expect(mockCommandExecutorExecute).not.toHaveBeenCalled();
    });
  });
});

/**
 * A run that THROWS with billed usage is still tracked.
 *
 * POSITIVE CONTROL: remove the `trackThrownRun` call from `runAgent`'s catch and the first
 * test fails — `submit` is never called. Confirmed by mutation; before this test existed,
 * that removal left the entire suite green.
 *
 * `trackIfEnabled` sat after the await, so any throw skipped it. `MaxStepsExhaustedError`
 * is BY CONSTRUCTION the maximum-cost run class the engine produces, and this release
 * taught it to carry `billedMetrics` and wired three aggregation sites to read them — while
 * the outermost boundary, where a user calls `runAgent()` directly, had no consumer at all.
 * The most expensive runs were recorded nowhere.
 */
describe('UluOpsClient — a thrown run with billed usage still reaches the tracker', () => {
  // Without this, the negative-control test inherits the prior test's submit call and
  // passes for the wrong reason — the exact vacuity this whole release is about.
  beforeEach(() => { vi.clearAllMocks(); });

  const billed = {
    inputTokens: 120_000, outputTokens: 8_000, totalEffectiveTokens: 128_000,
    durationMs: 412_000, model: 'anthropic:claude-sonnet-4-5', costUsd: 0.48,
  };

  it('submits the billed usage and rethrows the original error', async () => {
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
    mockAgentExecutorExecute.mockRejectedValue(
      new MaxStepsExhaustedError('exhausted', 50, 'tool-calls', billed),
    );
    mockSubmissionSubmit.mockResolvedValue({ runId: 'r', runNumber: 1 });

    await expect(client.runAgent('code-validator', '/tmp/test'))
      .rejects.toBeInstanceOf(MaxStepsExhaustedError);

    expect(mockSubmissionSubmit).toHaveBeenCalled();
    const submitted = mockSubmissionSubmit.mock.calls[0]![0] as Record<string, any>;
    const agent = (submitted['results'] ?? [submitted['result']])[0] ?? submitted['result'];
    expect(JSON.stringify(submitted)).toContain('128000');
    expect(agent).toBeDefined();
  });

  it('submits a WELL-FORMED AgentResult, not a shape that only looks like one', async () => {
    // The record was built with `as unknown as AgentResult` over a literal missing two
    // REQUIRED fields. `type` is read at SubmissionClient's `definitionType: result.type`
    // and by `isAgentResult` (`result.type === 'agent'`), which gates analysis extraction
    // — so the crash telemetry was submitted with no definition type and with its analysis
    // summary and records silently dropped. The defect was INSIDE the code that exists to
    // preserve a failure.
    //
    // The sibling test above passed throughout, because `expect(agent).toBeDefined()` and
    // a stringified token count cannot see a missing discriminator. Assert the fields that
    // are actually read.
    //
    // POSITIVE CONTROL: restore `} as unknown as AgentResult` and drop `type`/`durationMs`
    // from the literal in `trackThrownRun`, and this fails on the first expect.
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
    mockAgentExecutorExecute.mockRejectedValue(
      new MaxStepsExhaustedError('exhausted', 50, 'tool-calls', billed),
    );
    mockSubmissionSubmit.mockResolvedValue({ runId: 'r', runNumber: 1 });

    await expect(client.runAgent('code-validator', '/tmp/test'))
      .rejects.toBeInstanceOf(MaxStepsExhaustedError);

    const submitted = mockSubmissionSubmit.mock.calls[0]![0] as Record<string, any>;
    const result = submitted['result'];

    // The discriminator SubmissionClient.isAgentResult() tests, and the value it stamps
    // as definitionType.
    expect(result.type).toBe('agent');
    // Required by AgentResult and previously absent entirely.
    expect(typeof result.durationMs).toBe('number');
    // And it carries the wall-clock the crash actually billed, not a floor.
    expect(result.durationMs).toBe(billed.durationMs);
    // The fields the earlier test did check must still hold — this replaces nothing.
    expect(result.metrics.totalEffectiveTokens).toBe(128_000);
    expect(result.score).toBeNull();
  });

  it('records the crashed agent\'s REAL type, not a hardcoded validator', async () => {
    // `agentType` was the literal `'validator'`. Type-valid for every agent kind and
    // false for all but one: a crashed GENERATOR was filed as a validator, so the crash
    // record misreported the one thing about the run that was never in doubt — which
    // definition it was. Same fabricated-provenance class as the rest of this release.
    //
    // POSITIVE CONTROL: restore `agentType: 'validator'` in trackThrownRun and this fails.
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    const generatorDef = {
      ...makeResolvedDef('agent', 'popper-generator'),
      agentType: 'generator',
    } as ResolvedDefinition;
    mockRegistryResolve.mockResolvedValue(generatorDef);
    mockAgentExecutorExecute.mockRejectedValue(
      new MaxStepsExhaustedError('exhausted', 50, 'tool-calls', billed),
    );
    mockSubmissionSubmit.mockResolvedValue({ runId: 'r', runNumber: 1 });

    await expect(client.runAgent('popper-generator', '/tmp/test'))
      .rejects.toBeInstanceOf(MaxStepsExhaustedError);

    const result = (mockSubmissionSubmit.mock.calls[0]![0] as Record<string, any>)['result'];
    expect(result.agentType).toBe('generator');
    expect(result.agentType).not.toBe('validator');
  });

  it('falls back to validator only when the registry declares no agentType', async () => {
    // The negative control for the line above: the fallback must still exist, because
    // `ResolvedDefinition.agentType` is optional and an absent type cannot be invented.
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    const untyped = { ...makeResolvedDef('agent', 'mystery'), agentType: undefined } as ResolvedDefinition;
    mockRegistryResolve.mockResolvedValue(untyped);
    mockAgentExecutorExecute.mockRejectedValue(
      new MaxStepsExhaustedError('exhausted', 50, 'tool-calls', billed),
    );
    mockSubmissionSubmit.mockResolvedValue({ runId: 'r', runNumber: 1 });

    await expect(client.runAgent('mystery', '/tmp/test'))
      .rejects.toBeInstanceOf(MaxStepsExhaustedError);

    const result = (mockSubmissionSubmit.mock.calls[0]![0] as Record<string, any>)['result'];
    expect(result.agentType).toBe('validator');
  });

  it('does NOT submit for an ordinary error carrying no billed usage', async () => {
    // The negative control: tracking a crash that billed nothing would fabricate a run
    // record out of an error, which is the same class of invention in the other direction.
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
    mockAgentExecutorExecute.mockRejectedValue(new Error('registry timeout'));

    await expect(client.runAgent('code-validator', '/tmp/test')).rejects.toThrow('registry timeout');
    expect(mockSubmissionSubmit).not.toHaveBeenCalled();
  });

  it('rethrows the ORIGINAL error even when tracking itself fails', async () => {
    // A tracking failure must never replace the error the caller actually needs to see.
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
    mockAgentExecutorExecute.mockRejectedValue(
      new MaxStepsExhaustedError('exhausted', 50, 'tool-calls', billed),
    );
    mockSubmissionSubmit.mockRejectedValue(new Error('tracker unreachable'));

    await expect(client.runAgent('code-validator', '/tmp/test'))
      .rejects.toBeInstanceOf(MaxStepsExhaustedError);
  });
});

/**
 * Extended thinking at the client boundary (thinking-capability-restore spec v0.7.0, OD-16, OD-20).
 */
describe('UluOpsClient — extended thinking', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('OD-20: a thrown run carrying run conditions but NO billed usage is still not submitted', async () => {
    // NC against v0.6.0's design: widening trackThrownRun's gate to "or carries a thinking outcome"
    // would submit this — a FAIL row with a critical issue, zero tokens, and no thinking data on the
    // wire (run conditions are not submitted until 862356e6). The widening moved there, narrowed.
    const { attachThinking } = await import('../../src/ai/thinking.js');
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    mockRegistryResolve.mockResolvedValue(makeResolvedDef('agent', 'code-validator'));
    const err = new Error('No endpoints found');
    attachThinking(err, { applied: true, budget: 10_000 });
    mockAgentExecutorExecute.mockRejectedValue(err);

    await expect(client.runAgent('code-validator', '/tmp/test')).rejects.toBe(err);
    expect(mockSubmissionSubmit).not.toHaveBeenCalled();
  });

  it('OD-16: extendedThinking passed to a non-runAgent entry point warns once that it is ignored', async () => {
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: false });
    const warn = vi.spyOn((client as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn');
    mockRegistryResolve.mockResolvedValue(makeResolvedDef('workflow', 'ship'));
    mockWorkflowExecutorExecute.mockResolvedValue({ type: 'workflow' });

    await client.runWorkflow('ship', { target: '/tmp/test' }, { extendedThinking: true } as never);
    await client.runWorkflow('ship', { target: '/tmp/test' }, { extendedThinking: true } as never);
    const notices = warn.mock.calls.filter(([m]) => String(m).includes('extendedThinking is ignored by runWorkflow()'));
    expect(notices).toHaveLength(1);
  });

  it('a malformed ai.extendedThinking warns at construction and resolves off', () => {
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', ai: { providers: {}, extendedThinking: true as never } });
    expect((client as unknown as { config: { ai: { extendedThinkingMode: string } } }).config.ai.extendedThinkingMode).toBe('off');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('Extended thinking is OFF: ai.extendedThinking is "true"'));
  });
});

describe('UluOpsClient — submission analysis fidelity (spec v0.2.1)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('V1: submitResults accepts a runAgent result (widened in 0.57.0) and passes no definition', async () => {
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901' });
    mockSubmissionSubmit.mockResolvedValue(makeSubmissionResponse());
    const agentResult = makeAgentResult();
    // Type-level half of V1: on 0.56.2 this call does not compile (submitResults took ExecutionResult).
    await client.submitResults('my-project', 'agent', agentResult);
    expect(mockSubmissionSubmit).toHaveBeenCalledWith({ project: 'my-project', workflowType: 'agent', result: agentResult });
  });

  it('V9: a thrown run\'s crash record carries its agent\'s stamped vocabulary', async () => {
    const client = new UluOpsClient({ apiKey: 'ulr_test-key-012345678901', trackingEnabled: true });
    const resolved = makeResolvedDef('agent', 'code-validator');
    (resolved.definition as unknown as { agent: Record<string, unknown> }).agent = {
      interface: { name: 'code-validator', version: '1.0.0', displayName: 'cv', description: 'd', domain: 'software', agentType: 'validator' },
      decisions: { vocabulary: { positive: 'PASS', conditional: 'REVIEW', negative: 'FAIL' } },
    };
    mockRegistryResolve.mockResolvedValue(resolved);
    // A thrown run is tracked only when it billed usage (hasBilledMetrics).
    mockAgentExecutorExecute.mockRejectedValue(new MaxStepsExhaustedError('exhausted', 50, 'tool-calls', {
      inputTokens: 1000, outputTokens: 100, totalEffectiveTokens: 1100, durationMs: 10, model: 'anthropic:claude-sonnet-4-5', costUsd: 0.01,
    }));
    mockSubmissionSubmit.mockResolvedValue({ runId: 'r', runNumber: 1 });

    await expect(client.runAgent('code-validator', '/tmp/test')).rejects.toBeInstanceOf(MaxStepsExhaustedError);

    const submitted = mockSubmissionSubmit.mock.calls[0]![0] as { result: AgentResult; resolvedDefinition?: unknown };
    // The crash record is the only source of the vocabulary now: tracking passes no definition.
    expect(submitted).not.toHaveProperty('resolvedDefinition');
    expect(submitted.result.decisionVocabulary).toBe('PASS/REVIEW/FAIL');
    expect(submitted.result.categoryWeights).toBeNull();
  });
});
