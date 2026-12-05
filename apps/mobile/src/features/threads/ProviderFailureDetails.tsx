import { secondTick } from "@t3tools/client-runtime/clock";
import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import type {
  ExplicitSwitchCandidate,
  ProviderFailurePresentation,
} from "@t3tools/shared/providerFailurePresentation";
import * as Clipboard from "expo-clipboard";
import { T, useGT, useLocale } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useDeadlinePassed } from "../../lib/clock";
import { subscribeAppActive } from "../../lib/appState";

const noSubscription = () => () => undefined;
const readSecond = () => Math.floor(Date.now() / 1000) * 1000;

function subscribeCooldownClock(listener: () => void) {
  const stopTick = secondTick.subscribe(listener);
  const stopAppActive = subscribeAppActive(listener);
  return () => {
    stopTick();
    stopAppActive();
  };
}

export function ProviderCooldownTime(props: {
  readonly resetAtMs: number | null;
  readonly observedAtMs: number | null;
  readonly reportedDurationMs: number | null;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const expired = useDeadlinePassed(props.resetAtMs);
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
    <View className="gap-1">
      {candidates.map(({ selection, instanceName, modelName }) => {
        const target = `${instanceName} · ${modelName}`;
        return (
          <View key={`${selection.instanceId}:${selection.model}`}>
            <Action
              title={gt`Switch to ${{ target }}`}
              disabled={props.switchBlocked !== null}
              onPress={() => props.choose(selection, false)}
            />
            {props.handoffSource !== null && props.handoffSource !== selection.instanceId ? (
              <Action
                title={gt`Switch to ${{ target }} and hand off to continue`}
                disabled={props.continueBlocked !== null}
                onPress={() => props.choose(selection, true)}
              />
            ) : null}
          </View>
        );
      })}
      {block && candidates.length > 0 ? (
        <Text className="text-xs text-foreground-muted">{block}</Text>
      ) : null}
      {props.onOpenPicker ? (
        <Action title={gt`Open model picker`} onPress={props.onOpenPicker} />
      ) : null}
    </View>
  );
}

function Action(props: {
  readonly title: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      className="min-h-11 justify-center active:opacity-60 disabled:opacity-50"
    >
      <Text className="text-sm text-foreground">{props.title}</Text>
    </Pressable>
  );
}

export function ProviderFailureDetails(props: {
  readonly failure: ProviderFailurePresentation;
  readonly instanceName: string;
  readonly actions: React.ReactNode;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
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
    <View className="gap-1">
      <Text className="text-sm font-t3-medium text-foreground">
        {props.instanceName} · {label}
      </Text>
      {failure.scope !== "unknown" ? (
        <Text className="text-sm text-foreground-muted">
          <ProviderCooldownTime {...failure} />
        </Text>
      ) : null}
      {original ? (
        <>
          <Action
            title={expanded ? gt`Hide original error` : gt`View original error`}
            onPress={() => setExpanded(!expanded)}
          />
          {expanded ? (
            <>
              {failure.notification ? (
                <Text selectable className="text-sm text-foreground-secondary">
                  {failure.notification}
                </Text>
              ) : null}
              {failure.errorMessage ? (
                <Text selectable className="text-sm text-foreground-secondary">
                  {failure.errorMessage}
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Clipboard.setStringAsync(original).then(
                    (copied) => {
                      if (!copied) Dialog.alert(gt`Could not copy`);
                    },
                    () => Dialog.alert(gt`Could not copy`),
                  );
                }}
                className="min-h-11 justify-center"
              >
                <Text className="text-sm text-foreground">
                  <T>Copy original error</T>
                </Text>
              </Pressable>
            </>
          ) : null}
        </>
      ) : null}
      {props.actions}
    </View>
  );
}
