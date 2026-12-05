import {
  AuthOrchestrationOperateScope,
  MessageId,
  type ModelSelection,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  explicitThreadSwitchBlockReason,
  runExplicitThreadSwitch,
} from "@t3tools/client-runtime/state/explicit-thread-switch";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { getQueuedRunEdit } from "../../state/queued-run-edit";
import { readEnvironmentScope } from "../../state/session";
import { threadOutboxManager } from "../../state/thread-outbox";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import {
  getComposerDraftSnapshot,
  releaseComposerDraftModelSelection,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";

const switching = new Set<string>();

export function useExplicitThreadSwitch(input: {
  readonly ref: ScopedThreadRef;
  readonly draftKey: string | null;
  readonly canOperate: boolean;
  readonly connected: boolean;
  readonly editing: boolean;
  readonly failedRunId: RunId | undefined;
  readonly busy: boolean;
  readonly hasLocalQueue: boolean;
  readonly validateTarget: (selection: ModelSelection) => boolean;
}) {
  const gt = useGT();
  const { ref } = input;
  const key = scopedThreadKey(ref.environmentId, ref.threadId);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const blockReason = (
    continueRun: boolean,
    live = false,
    ownsLock = false,
    target?: ModelSelection,
  ) => {
    const permitted = live
      ? readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
      : input.canOperate;
    if (input.draftKey !== null) {
      return !permitted ? "permission" : input.busy ? "busy" : continueRun ? "no_failed_run" : null;
    }
    return explicitThreadSwitchBlockReason({
      shell: appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)),
      projection: Option.getOrNull(
        appAtomRegistry.get(environmentThreadDetails.stateAtom(ref)).data,
      ),
      permitted,
      connected: live
        ? appAtomRegistry.get(environmentPresentations.connectionPhaseAtom(ref.environmentId)) ===
          "connected"
        : input.connected,
      busy: input.busy || (live ? !ownsLock && switching.has(key) : pendingKey === key),
      editing: live ? getQueuedRunEdit(key) !== null : input.editing,
      hasLocalQueue: live
        ? (appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)[key]?.length ??
            0) > 0
        : input.hasLocalQueue,
      continueRun,
      expectedFailedRunId: input.failedRunId,
      targetInstanceId: target?.instanceId,
    });
  };
  const reasonText = (reason: ReturnType<typeof blockReason>) => {
    switch (reason) {
      case "permission":
        return gt`This connection cannot change threads.`;
      case "offline":
        return gt`Reconnect to switch models.`;
      case "editing":
        return gt`Finish editing the queued message first.`;
      case "pending_request":
        return gt`Answer the pending request before switching.`;
      case "busy":
        return gt`Wait for the thread to become idle.`;
      case "queued":
        return gt`Clear the queue before continuing on another instance.`;
      case "thread_unavailable":
        return gt`This thread is unavailable for switching.`;
      case "no_failed_run":
        return gt`Only the latest failed run can be continued here.`;
      case null:
        return null;
    }
  };
  const choose = async (selection: ModelSelection, continueRun: boolean) => {
    if (switching.has(key)) return;
    const reason = reasonText(blockReason(continueRun, true, false, selection));
    if (reason !== null || !input.validateTarget(selection)) {
      Dialog.alert(reason ?? gt`This model is no longer available for switching.`);
      return;
    }
    if (input.draftKey !== null) {
      updateComposerDraftSettings(input.draftKey, { modelSelection: selection });
      return;
    }
    const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
    if (!shell) return;
    const override = getComposerDraftSnapshot(key).modelSelection;
    const messageId = continueRun ? MessageId.make(uuidv4()) : null;
    switching.add(key);
    setPendingKey(key);
    let saved = false;
    await runExplicitThreadSwitch({
      ref,
      target: selection,
      continuation:
        messageId !== null
          ? {
              creationSource: "mobile",
              messageId,
              runtimeMode: shell.runtimeMode,
              interactionMode: shell.interactionMode,
            }
          : null,
      setSelection: async (modelSelection) => {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.setModelSelection,
          { environmentId: ref.environmentId, input: { threadId: ref.threadId, modelSelection } },
          { label: "explicitly switch model", reportFailure: true, reportDefect: true },
        );
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
      onSelectionSaved: () => {
        saved = true;
        // The explicit choice replaces the override present at click time.
        // Release checks object identity so a newer composer pick survives.
        if (override) {
          releaseComposerDraftModelSelection(key, override);
        }
      },
      startTurn: async (turn) => {
        const blocked = reasonText(blockReason(true, true, true, selection));
        if (blocked) throw new Error(blocked);
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.startTurn,
          { environmentId: ref.environmentId, input: turn },
          { label: "continue after provider switch", reportFailure: true, reportDefect: true },
        );
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
    })
      .catch((error: unknown) => {
        Dialog.alert(
          saved
            ? gt`Model switched, but continuation could not be sent.`
            : gt`Could not apply model selection`,
          errorDisplayMessage(error, m) ?? gt`Try again.`,
        );
      })
      .finally(() => {
        switching.delete(key);
        setPendingKey((current) => (current === key ? null : current));
      });
  };
  return {
    choose,
    switchBlocked: reasonText(blockReason(false)),
    continueBlocked: reasonText(blockReason(true)),
  };
}
