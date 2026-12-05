import { deadlineStore, secondTick } from "@t3tools/client-runtime/clock";
import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import type {
  ExplicitSwitchCandidate,
  InstanceCooldownPresentation,
  ProviderFailurePresentation,
} from "@t3tools/shared/providerFailurePresentation";
import { T, useGT, useLocale } from "gt-react";
import { useSyncExternalStore } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const noSubscription = () => () => undefined;
const readSecond = () => Math.floor(Date.now() / 1000) * 1000;

function subscribeCooldownClock(listener: () => void) {
  const stop = secondTick.subscribe(listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    stop();
    document.removeEventListener("visibilitychange", listener);
  };
}

function ProviderCooldownTime(props: {
  readonly resetAtMs: number | null;
  readonly observedAtMs: number | null;
  readonly reportedDurationMs: number | null;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const deadline = deadlineStore(props.resetAtMs);
  const expired = useSyncExternalStore(
    deadline.subscribe,
    deadline.getSnapshot,
    deadline.getSnapshot,
  );
  const now = useSyncExternalStore(
    props.resetAtMs !== null && !expired ? subscribeCooldownClock : noSubscription,
    readSecond,
    readSecond,
  );
  const durationText = (ms: number) => {
    const total = Math.ceil(ms / 60_000);
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return hours > 0 ? gt`${{ hours }}h ${{ minutes }}m` : gt`${{ minutes }}m`;
  };
  if (props.resetAtMs === null) {
    return props.reportedDurationMs === null
      ? gt`Recovery time unknown`
      : gt`Provider reported about ${{ duration: durationText(props.reportedDurationMs) }}. Recovery time unknown.`;
  }
  const date = new Date(props.resetAtMs).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  if (props.observedAtMs !== null && now < props.observedAtMs - 60_000) {
    return props.compact ? date : gt`Estimated recovery ${{ date }}. Your device clock may be off.`;
  }
  if (expired || props.resetAtMs <= now) {
    return props.compact
      ? null
      : gt`Estimated recovery time has passed. Retry to check availability.`;
  }
  const remaining = durationText(props.resetAtMs - now);
  return props.compact ? remaining : gt`Estimated recovery ${{ date }} · ${{ remaining }} left`;
}

export function ExplicitSwitchButtons(props: {
  readonly candidates: readonly ExplicitSwitchCandidate[];
  readonly choose: (selection: ModelSelection, continueRun: boolean) => void;
  readonly switchBlocked: string | null;
  readonly continueBlocked: string | null;
  readonly handoffSource: ProviderInstanceId | null;
  readonly onOpenPicker?: (() => void) | undefined;
}) {
  const gt = useGT();
  const candidates = props.candidates.slice(0, 2);
  if (candidates.length === 0 && !props.onOpenPicker) return null;
  const block =
    props.switchBlocked ?? (props.handoffSource !== null ? props.continueBlocked : null);
  return (
    <div className="flex flex-col gap-1">
      {candidates.map(({ selection, instanceName, modelName }) => {
        const target = `${instanceName} · ${modelName}`;
        return (
          <div className="flex flex-wrap gap-1" key={`${selection.instanceId}:${selection.model}`}>
            <Button
              size="xs"
              variant="outline"
              disabled={props.switchBlocked !== null}
              onClick={() => props.choose(selection, false)}
            >
              {gt`Switch to ${{ target }}`}
            </Button>
            {props.handoffSource !== null && props.handoffSource !== selection.instanceId ? (
              <Button
                size="xs"
                variant="outline"
                disabled={props.continueBlocked !== null}
                onClick={() => props.choose(selection, true)}
              >
                {gt`Switch to ${{ target }} and hand off to continue`}
              </Button>
            ) : null}
          </div>
        );
      })}
      {block && candidates.length > 0 ? (
        <small className="text-muted-foreground">{block}</small>
      ) : null}
      {props.onOpenPicker ? (
        <Button className="self-start" size="xs" variant="ghost" onClick={props.onOpenPicker}>
          <T>Open model picker</T>
        </Button>
      ) : null}
    </div>
  );
}

export function ProviderFailureDetails(props: {
  readonly failure: ProviderFailurePresentation;
  readonly instanceName: string;
  readonly actions: React.ReactNode;
}) {
  const gt = useGT();
  const { failure } = props;
  const label = {
    individual_quota: gt`Individual quota reached`,
    usage_limit: gt`Usage limit reached`,
    third_party_quota: gt`Third-party model quota reached`,
    rate_limited: gt`Rate limited`,
    auth_expired: gt`Sign-in expired`,
    validation_required: gt`Account verification required`,
    provider_error: gt`Provider error`,
  }[failure.kind];
  const original = [failure.notification, failure.errorMessage].filter(Boolean).join("\n\n");
  return (
    <div className="space-y-1">
      <p className="font-medium">
        {props.instanceName} · {label}
      </p>
      {failure.scope !== "unknown" ? (
        <p>
          <ProviderCooldownTime {...failure} />
        </p>
      ) : null}
      {original ? (
        <details>
          <summary className="cursor-pointer">
            <T>View original error</T>
          </summary>
          {failure.notification ? (
            <p className="whitespace-pre-wrap break-all">{failure.notification}</p>
          ) : null}
          {failure.errorMessage ? (
            <p className="whitespace-pre-wrap break-all">{failure.errorMessage}</p>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void writeTextToClipboard(original).catch(() =>
                toastManager.add({ type: "error", title: gt`Could not copy` }),
              );
            }}
          >
            <T>Copy original error</T>
          </Button>
        </details>
      ) : null}
      {props.actions}
    </div>
  );
}

export function ComposerCooldown(props: {
  readonly cooldown: InstanceCooldownPresentation;
  readonly actions: React.ReactNode;
}) {
  const gt = useGT();
  const end = props.cooldown.phase === "cooldown" ? props.cooldown.resetAtMs : null;
  const deadline = deadlineStore(end);
  const expired = useSyncExternalStore(
    deadline.subscribe,
    deadline.getSnapshot,
    deadline.getSnapshot,
  );
  if (props.cooldown.phase !== "cooldown" || expired) return null;
  return (
    <details className="relative">
      <summary className="cursor-pointer text-xs text-muted-foreground">
        {props.cooldown.reason === "rate_limited" ? gt`Rate limited` : gt`Quota cooldown`}
        {" · "}
        <ProviderCooldownTime {...props.cooldown} compact />
      </summary>
      <div className="absolute bottom-full z-20 w-max max-w-[min(24rem,80vw)] space-y-1 rounded-lg border bg-popover p-2 text-xs text-popover-foreground shadow-sm">
        <p>
          <ProviderCooldownTime {...props.cooldown} />
        </p>
        {props.actions}
      </div>
    </details>
  );
}
