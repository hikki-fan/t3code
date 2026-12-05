import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import fixtures from "./fixtures/provider-failure-cases.json" with { type: "json" };
import {
  deriveInstanceCooldownState,
  deriveThreadFailurePresentation,
  rankExplicitSwitchCandidates,
  type ObservedProviderFailure,
} from "./providerFailurePresentation.ts";

const { defaults } = fixtures;
const now = DateTime.makeUnsafe(defaults.completedAt);
const environmentId = EnvironmentId.make("fixture-environment");
const instanceId = ProviderInstanceId.make(defaults.providerInstanceId);
const baseRun: OrchestrationV2Run = {
  id: RunId.make(defaults.runId),
  threadId: ThreadId.make(defaults.threadId),
  ordinal: 1,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: defaults.model },
  providerThreadId: ProviderThreadId.make(defaults.assistant.providerThreadId),
  userMessageId: MessageId.make("user"),
  rootNodeId: NodeId.make(defaults.rootNodeId),
  activeAttemptId: null,
  status: "failed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
};
const baseItem = {
  threadId: baseRun.threadId,
  runId: baseRun.id,
  providerThreadId: baseRun.providerThreadId,
  providerTurnId: ProviderTurnId.make(defaults.assistant.providerTurnId),
  nativeItemRef: null,
  parentItemId: null,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
};
const baseError: Extract<OrchestrationV2TurnItem, { type: "error" }> = {
  ...baseItem,
  id: TurnItemId.make("error"),
  nodeId: baseRun.rootNodeId,
  ordinal: defaults.error.ordinal,
  status: "failed",
  type: "error",
  failure: { class: "provider_error", message: defaults.errorMessage, code: null, retryable: null },
};
const assistant: Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> = {
  ...baseItem,
  id: TurnItemId.make("assistant"),
  nodeId: NodeId.make(defaults.assistant.nodeId),
  ordinal: defaults.assistant.ordinal,
  status: "completed",
  type: "assistant_message",
  text: defaults.assistantText,
  messageId: MessageId.make("assistant"),
  streaming: false,
};

const cases: readonly {
  id: string;
  model?: string;
  completedAt?: string | null;
  assistant?: {
    runId?: string;
    threadId?: string;
    parentItemId?: string;
    providerTurnId?: string;
    providerThreadId?: string;
    ordinal?: number;
    status?: string;
  };
  assistantText?: string | null;
  failure?: { class?: string; kind?: string; resetAt?: string; code?: string };
  errorMessage?: string;
  interveningError?: { ordinal: number };
  expectedBeforeAssistant?: { kind: string };
  expected: {
    kind: string;
    scope?: string;
    serverClass?: string;
    durationMs?: number;
    resetAtMs?: number | null;
  };
}[] = fixtures.cases;

describe("deriveThreadFailurePresentation", () => {
  it.each(cases)("$id", (fixture) => {
    const run = {
      ...baseRun,
      modelSelection: { ...baseRun.modelSelection, model: fixture.model ?? defaults.model },
      completedAt:
        fixture.completedAt === undefined
          ? now
          : fixture.completedAt === null
            ? null
            : DateTime.makeUnsafe(fixture.completedAt),
    };
    const error = {
      ...baseError,
      failure: {
        ...baseError.failure,
        ...fixture.failure,
        message: fixture.errorMessage ?? defaults.errorMessage,
      },
    } as typeof baseError;
    const notice = {
      ...assistant,
      ...fixture.assistant,
      text: fixture.assistantText ?? assistant.text,
    } as typeof assistant;
    const items = [
      error,
      ...(fixture.assistantText === null ? [] : [notice]),
      ...(fixture.interveningError
        ? [{ ...error, id: TurnItemId.make("first-error"), ...fixture.interveningError }]
        : []),
    ];
    const { durationMs, ...expected } = fixture.expected;
    if (fixture.expectedBeforeAssistant) {
      expect(deriveThreadFailurePresentation({ runs: [run], turnItems: [error] })).toMatchObject(
        fixture.expectedBeforeAssistant,
      );
    }
    expect(deriveThreadFailurePresentation({ runs: [run], turnItems: items })).toMatchObject({
      ...expected,
      ...(durationMs === undefined ? {} : { reportedDurationMs: durationMs }),
    });
  });

  it.each([
    ...fixtures.durations,
    { raw: "0.1ns", expectedMs: 1 },
    { raw: "8760h0.01ns", expectedMs: null },
  ])("parses a full Go duration: $raw", ({ raw, expectedMs }) => {
    const result = deriveThreadFailurePresentation({
      runs: [baseRun],
      turnItems: [baseError, { ...assistant, text: `Individual quota reached. Resets in ${raw}.` }],
    });
    expect(result?.reportedDurationMs).toBe(expectedMs);
    expect(result?.kind).toBe(expectedMs === null ? "provider_error" : "individual_quota");
  });

  it("requires a duration and supports old entries without provider IDs", () => {
    expect(
      deriveThreadFailurePresentation({
        runs: [baseRun],
        turnItems: [baseError, { ...assistant, text: "Individual quota reached." }],
      })?.kind,
    ).toBe("provider_error");
    expect(
      deriveThreadFailurePresentation({
        runs: [baseRun],
        turnItems: [baseError, { ...assistant, providerThreadId: null, providerTurnId: null }],
      })?.kind,
    ).toBe("individual_quota");
  });

  it("keeps a structured third-party quota model-scoped even with a native usage class", () => {
    const error = {
      ...baseError,
      failure: { ...baseError.failure, class: "usage_limit" as const, code: "THIRD_PARTY_QUOTA" },
    };
    expect(deriveThreadFailurePresentation({ runs: [baseRun], turnItems: [error] })).toMatchObject({
      kind: "third_party_quota",
      scope: "model",
      serverClass: "usage_limit",
    });
  });

  it("uses the last executed run and the nearest valid notice", () => {
    const earlier = { ...assistant, ordinal: 2, text: "Individual quota reached. Resets in 1s." };
    const queued = { ...baseRun, id: RunId.make("queued"), ordinal: 2, status: "queued" as const };
    expect(
      deriveThreadFailurePresentation({
        runs: [baseRun, queued],
        turnItems: [assistant, baseError, earlier],
      })?.reportedDurationMs,
    ).toBe(268_485_000);
    expect(
      deriveThreadFailurePresentation({
        runs: [baseRun, { ...queued, status: "running" }],
        turnItems: [assistant, baseError],
      }),
    ).toBeNull();
  });
});

const checkedAt = defaults.completedAt;
const observedAtMs = Date.parse(checkedAt);
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  displayName: "Fixture",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  availability: "available",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
};
const window = (id: string, usedPercent: number, resetsAt?: string): ServerProviderUsageWindow => ({
  id,
  kind: "session",
  label: id,
  usedPercent,
  ...(resetsAt ? { resetsAt } : {}),
});
const observed: ObservedProviderFailure = {
  environmentId,
  instanceId,
  model: baseRun.modelSelection.model,
  runId: baseRun.id,
  scope: "instance",
  reason: "individual_quota",
  observedAtMs,
  estimatedResetAtMs: observedAtMs + 60_000,
  reportedDurationMs: 60_000,
};
const cooldown = {
  environmentId,
  providerInstance: provider,
  modelSelection: baseRun.modelSelection,
  nowMs: observedAtMs,
};

describe("deriveInstanceCooldownState", () => {
  it("keeps a recent notice through a stale or failed probe, and accepts a fresh covered recovery", () => {
    const active = { ...cooldown, observedFailures: [observed] };
    const windows = [window("weekly", 5)];
    expect(
      deriveInstanceCooldownState({
        ...active,
        usageSnapshot: { windows, checkedAt: "2026-12-05T00:00:00Z" },
      }).phase,
    ).toBe("cooldown");
    expect(
      deriveInstanceCooldownState({
        ...active,
        usageSnapshot: { windows, checkedAt, unavailable: { reason: "probeFailed" } },
      }).phase,
    ).toBe("cooldown");
    expect(
      deriveInstanceCooldownState({
        ...active,
        usageSnapshot: { windows: [window("gemini-only", 0)], checkedAt },
      }).phase,
    ).toBe("cooldown");
    expect(
      deriveInstanceCooldownState({ ...active, usageSnapshot: { windows, checkedAt } }).phase,
    ).toBe("clear");
  });

  it("separates environments, models, unavailable probes, and disabled providers", () => {
    const modelFailure = {
      ...observed,
      scope: "model" as const,
      model: "claude-fixture",
      reason: "third_party_quota" as const,
    };
    expect(
      deriveInstanceCooldownState({ ...cooldown, observedFailures: [modelFailure] }).phase,
    ).toBe("clear");
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        environmentId: EnvironmentId.make("other"),
        observedFailures: [observed],
      }).phase,
    ).toBe("clear");
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        usageSnapshot: {
          windows: [window("weekly", 100)],
          checkedAt,
          unavailable: { reason: "unsupported" },
        },
      }).phase,
    ).toBe("clear");
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        providerInstance: { ...provider, enabled: false },
        observedFailures: [observed],
      }).phase,
    ).toBe("disabled");
  });

  it("uses raw exhaustion, combines applicable windows, and respects their scopes", () => {
    const windows = [
      window("weekly", 100, "2026-12-06T00:00:00Z"),
      window("gemini-session", 100, "2026-12-07T00:00:00Z"),
      window("3p-session", 100),
      window("almost", 99.9),
    ];
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        usageSnapshot: { checkedAt, windows },
      }),
    ).toMatchObject({ phase: "cooldown", resetAtMs: Date.parse("2026-12-07T00:00:00Z") });
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        usageSnapshot: { checkedAt, windows: [...windows, window("monthly", 100)] },
      }),
    ).toMatchObject({ phase: "cooldown", resetAtMs: null });
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        usageSnapshot: { checkedAt, windows: [window("almost", 99.9)] },
      }).phase,
    ).toBe("clear");
    expect(
      deriveInstanceCooldownState({
        ...cooldown,
        observedFailures: [observed],
        nowMs: observed.estimatedResetAtMs ?? 0,
      }).phase,
    ).toBe("clear");
  });
});

it("ranks only usable explicit targets, preferring the same model and dropping foreign options", () => {
  const alternate = { ...provider, instanceId: ProviderInstanceId.make("b"), displayName: "B" };
  const other = { ...provider, instanceId: ProviderInstanceId.make("a"), displayName: "A" };
  const unknown = {
    ...provider,
    instanceId: ProviderInstanceId.make("unknown"),
    auth: { status: "unknown" as const },
  };
  const cooled = {
    ...provider,
    instanceId: ProviderInstanceId.make("cooled"),
    usageLimits: { checkedAt, windows: [window("weekly", 100)] },
  };
  const providers = [alternate, other, unknown, cooled, provider];
  const input = {
    environmentId,
    providers,
    currentSelection: baseRun.modelSelection,
    nowMs: observedAtMs,
    options: providers.map(({ instanceId }) => ({
      label: "Model",
      selection: {
        instanceId,
        model: instanceId === other.instanceId ? "other" : defaults.model,
        options: [{ id: "foreign", value: true }],
      },
    })),
    canSwitchProvider: true,
    allowModelChange: true,
  };
  expect(rankExplicitSwitchCandidates(input).map(({ selection }) => selection)).toEqual([
    { instanceId: alternate.instanceId, model: defaults.model },
    { instanceId: other.instanceId, model: "other" },
  ]);
  expect(rankExplicitSwitchCandidates({ ...input, canSwitchProvider: false })).toEqual([]);
});
