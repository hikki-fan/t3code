import type {
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  RunId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";

import type { StartThreadTurnInput } from "../operations/commands.ts";
import type { EnvironmentThreadShell } from "./shell.ts";
import { threadHandoffClosesComposer } from "./peerLinks.ts";
import { resolveActiveThreadRun } from "./threadWorkflows.ts";

export function explicitThreadSwitchBlockReason(input: {
  readonly shell: EnvironmentThreadShell | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly permitted: boolean;
  readonly connected: boolean;
  readonly busy: boolean;
  readonly editing: boolean;
  readonly hasLocalQueue: boolean;
  readonly continueRun: boolean;
  readonly expectedFailedRunId?: RunId | undefined;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
}) {
  if (!input.permitted) return "permission";
  if (!input.connected) return "offline";
  const { shell, projection } = input;
  if (
    !shell ||
    !projection ||
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    threadHandoffClosesComposer(shell.handoff)
  )
    return "thread_unavailable";
  if (input.editing) return "editing";
  if (
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    projection.runtimeRequests.some((request) => request.status === "pending")
  )
    return "pending_request";
  if (input.busy || shell.runtime?.activeRunId || resolveActiveThreadRun(projection)) return "busy";
  if (input.continueRun) {
    if (input.hasLocalQueue || projection.runs.some((run) => run.status === "queued"))
      return "queued";
    const latest = latestExecutedRun(projection.runs);
    if (
      latest?.status !== "failed" ||
      (input.expectedFailedRunId !== undefined && latest.id !== input.expectedFailedRunId) ||
      latest.providerInstanceId === input.targetInstanceId
    )
      return "no_failed_run";
  }
  return null;
}

export async function runExplicitThreadSwitch(input: {
  readonly ref: ScopedThreadRef;
  readonly target: ModelSelection;
  readonly continuation:
    | (Pick<StartThreadTurnInput, "runtimeMode" | "interactionMode" | "creationSource"> & {
        readonly messageId: StartThreadTurnInput["message"]["messageId"];
      })
    | null;
  readonly setSelection: (target: ModelSelection) => Promise<void>;
  readonly onSelectionSaved: () => void;
  readonly startTurn: (input: StartThreadTurnInput) => Promise<void>;
}) {
  await input.setSelection(input.target);
  input.onSelectionSaved();
  if (input.continuation === null) return;
  const { messageId, ...settings } = input.continuation;

  await input.startTurn({
    threadId: input.ref.threadId,
    ...settings,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- This prompt goes to the provider.
    message: { messageId, role: "user", text: "Continue where you left off.", attachments: [] },
    modelSelection: input.target,
    dispatchMode: "start",
    resendAfterSocketLoss: false,
  });
}
