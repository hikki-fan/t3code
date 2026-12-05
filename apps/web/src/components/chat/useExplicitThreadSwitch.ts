import type { ModelSelection, RunId, ScopedThreadRef } from "@t3tools/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  explicitThreadSwitchBlockReason,
  runExplicitThreadSwitch,
} from "@t3tools/client-runtime/state/explicit-thread-switch";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "../../i18n/messages";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { readEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

const switching = new Set<string>();

export function useExplicitThreadSwitch(input: {
  readonly ref: ScopedThreadRef;
  readonly draftTarget: ComposerThreadTarget | null;
  readonly canOperate: boolean;
  readonly connected: boolean;
  readonly editing: boolean;
  readonly readEditing: () => boolean;
  readonly failedRunId: RunId | undefined;
  readonly busy: boolean;
  readonly readSendInFlight: () => boolean;
  readonly validateTarget: (selection: ModelSelection) => boolean;
}) {
  const gt = useGT();
  const key = scopedThreadKey(input.ref);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const setModelSelection = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    label: "explicitly switch model",
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    label: "continue after provider switch",
  });
  const blockReason = (
    continueRun: boolean,
    live = false,
    ownsLock = false,
    target?: ModelSelection,
  ) => {
    const { ref } = input;
    const permitted = live
      ? readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
      : input.canOperate;
    const connected = live
      ? appAtomRegistry.get(environmentPresentations.connectionPhaseAtom(ref.environmentId)) ===
        "connected"
      : input.connected;
    if (input.draftTarget !== null) {
      return !permitted ? "permission" : input.busy ? "busy" : continueRun ? "no_failed_run" : null;
    }
    return explicitThreadSwitchBlockReason({
      shell: appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)),
      projection: Option.getOrNull(
        appAtomRegistry.get(environmentThreadDetails.stateAtom(ref)).data,
      ),
      permitted,
      connected,
      busy:
        input.busy ||
        (live ? input.readSendInFlight() || (!ownsLock && switching.has(key)) : pendingKey === key),
      editing: live ? input.readEditing() : input.editing,
      hasLocalQueue: false,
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
  const choose = useStableCallback(async (selection: ModelSelection, continueRun: boolean) => {
    if (switching.has(key)) return;
    const reason = reasonText(blockReason(continueRun, true, false, selection));
    if (reason !== null || !input.validateTarget(selection)) {
      toastManager.add({
        type: "error",
        title: reason ?? gt`This model is no longer available for switching.`,
      });
      return;
    }
    const store = useComposerDraftStore.getState();
    if (input.draftTarget !== null) {
      store.setModelSelection(input.draftTarget, selection, {
        explicit: true,
        replaceOptions: true,
      });
      return;
    }
    const { ref } = input;
    const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
    if (!shell) return;
    const draft = store.getComposerDraft(ref);
    const override = draft?.activeProvider
      ? draft.modelSelectionByProvider[draft.activeProvider]
      : undefined;
    const messageId = continueRun ? newMessageId() : null;
    switching.add(key);
    setPendingKey(key);
    let saved = false;
    await runExplicitThreadSwitch({
      ref,
      target: selection,
      continuation:
        messageId !== null
          ? {
              creationSource: "web",
              messageId,
              runtimeMode: shell.runtimeMode,
              interactionMode: shell.interactionMode,
            }
          : null,
      setSelection: async (modelSelection) => {
        const result = await setModelSelection({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, modelSelection },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
      onSelectionSaved: () => {
        saved = true;
        // The explicit choice replaces the override present at click time.
        // Release checks object identity so a newer composer pick survives.
        if (override) {
          useComposerDraftStore.getState().releaseModelSelection(ref, override);
        }
      },
      startTurn: async (turn) => {
        const blocked = reasonText(blockReason(true, true, true, selection));
        if (blocked) throw new Error(blocked);
        const result = await startTurn({ environmentId: ref.environmentId, input: turn });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
    })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: saved
            ? gt`Model switched, but continuation could not be sent.`
            : gt`Could not apply model selection`,
          description: thrownErrorMessage(error, m) ?? gt`Try again.`,
        });
      })
      .finally(() => {
        switching.delete(key);
        setPendingKey((current) => (current === key ? null : current));
      });
  });
  return {
    choose,
    switchBlocked: reasonText(blockReason(false)),
    continueBlocked: reasonText(blockReason(true)),
  };
}
