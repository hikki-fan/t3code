import { EnvironmentId, MessageId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { runExplicitThreadSwitch } from "./explicitThreadSwitch.ts";

const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const target = { instanceId: ProviderInstanceId.make("target"), model: "target-model" };

function setup() {
  return {
    ref,
    target,
    continuation: {
      messageId: MessageId.make("handoff"),
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      creationSource: "mobile" as const,
    },
    setSelection: vi.fn(async () => {}),
    onSelectionSaved: vi.fn(),
    startTurn: vi.fn(async () => {}),
  };
}

it("writes only the selected model for the standalone action", async () => {
  const input = setup();
  await runExplicitThreadSwitch({ ...input, continuation: null });
  expect(input.setSelection).toHaveBeenCalledExactlyOnceWith(target);
  expect(input.onSelectionSaved).toHaveBeenCalledOnce();
  expect(input.startTurn).not.toHaveBeenCalled();
});

it("dispatches the handoff prompt after the model receipt without usage-limit resume flags", async () => {
  const input = setup();
  const { promise, resolve } = Promise.withResolvers<void>();
  input.setSelection.mockReturnValue(promise);
  const switched = runExplicitThreadSwitch(input);
  expect(input.startTurn).not.toHaveBeenCalled();
  expect(input.onSelectionSaved).not.toHaveBeenCalled();
  resolve();
  await switched;
  expect(input.onSelectionSaved).toHaveBeenCalledBefore(input.startTurn);
  expect(input.startTurn).toHaveBeenCalledExactlyOnceWith({
    threadId: ref.threadId,
    modelSelection: target,
    message: {
      role: "user",
      messageId: input.continuation.messageId,
      text: "Continue where you left off.",
      attachments: [],
    },
    runtimeMode: input.continuation.runtimeMode,
    interactionMode: input.continuation.interactionMode,
    creationSource: "mobile",
    dispatchMode: "start",
    resendAfterSocketLoss: false,
  });
});

it("stops on a failed model receipt and leaves a successful selection in place if dispatch fails", async () => {
  const input = setup();
  input.setSelection.mockRejectedValueOnce(new Error("selection rejected"));
  await expect(runExplicitThreadSwitch(input)).rejects.toThrow("selection rejected");
  expect(input.onSelectionSaved).not.toHaveBeenCalled();
  expect(input.startTurn).not.toHaveBeenCalled();
  input.startTurn.mockRejectedValueOnce(new Error("dispatch rejected"));
  await expect(runExplicitThreadSwitch(input)).rejects.toThrow("dispatch rejected");
  expect(input.onSelectionSaved).toHaveBeenCalledOnce();
  expect(input.startTurn).toHaveBeenCalledOnce();
  expect(input.setSelection).toHaveBeenCalledTimes(2);
});
