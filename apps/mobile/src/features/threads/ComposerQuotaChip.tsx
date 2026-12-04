import type { ComposerQuotaView } from "@t3tools/shared/composerQuota";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { formatComposerQuotaLine } from "./composerQuotaPresentation";

export function ComposerQuotaChip(props: {
  readonly view: ComposerQuotaView;
  readonly size?: "regular" | "large";
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const label =
    props.view.phase === "cleared"
      ? null
      : props.view.phase === "ready" && props.view.snapshot.windows.length > 0
        ? formatComposerQuotaLine(props.view.snapshot.windows, resolve)
        : "—";
  if (label === null || label.length === 0) return null;
  const unavailable = label === "—";
  return (
    <View className="min-w-0 shrink">
      <Pressable
        accessibilityLabel={
          unavailable ? gt`Quota unavailable` : gt`Remaining quota ${{ quota: label }}`
        }
        accessibilityRole="button"
        accessibilityHint={gt`Show quota details`}
        hitSlop={8}
        onPress={props.onPress}
        className="max-w-full rounded-lg px-1.5 py-1 active:opacity-60"
      >
        <Text
          className={cn(
            props.size === "large" ? "text-sm" : "text-2xs",
            "text-foreground-muted",
          )}
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {label}
        </Text>
      </Pressable>
    </View>
  );
}
