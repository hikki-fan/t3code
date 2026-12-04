import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { msg, plural, part, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { HomeProjectHeaderListItem } from "./home-thread-list-layout";

export function HomeProjectHeaderRow(props: {
  readonly item: HomeProjectHeaderListItem;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: (scopeKey: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { item } = props;
  const sidebarPane = props.pane === "sidebar";
  const label = item.expanded
    ? item.title
    : gt`${{ label: item.title }} (${{ count: item.count }})`;
  const accessibilityLabel = messages(
    msg`${plural(
      { count: item.count },
      {
        one: part`${{ title: item.title }}, ${{ count: item.count }} thread`,
        other: part`${{ title: item.title }}, ${{ count: item.count }} threads`,
      },
    )}`,
  );
  const representative = item.representative;

  return (
    <Pressable
      accessibilityHint={messages(
        item.expanded
          ? msg("Collapses this project's threads.")
          : msg("Expands this project's threads."),
      )}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ expanded: item.expanded }}
      className={cn("mb-1.5 mt-4 flex-row items-center gap-2.5", sidebarPane ? "px-3" : "px-5")}
      onPress={() => props.onToggle(item.scopeKey)}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {representative ? (
        <ProjectFavicon
          environmentId={representative.environmentId}
          fallbackProjects={groupIconFallbacks(
            item.fallbackProjects.length > 0 ? item.fallbackProjects : [representative],
            representative,
          )}
          faviconPath={representative.faviconPath}
          projectIcon={representative.projectIcon}
          projectTitle={item.title}
          size={16}
          workspaceRoot={representative.workspaceRoot}
        />
      ) : null}
      <Text
        className={cn(
          "min-w-0 shrink text-xs font-t3-medium",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary",
        )}
        numberOfLines={1}
      >
        {label}
      </Text>
      <View className={cn("h-px flex-1", sidebarPane ? "bg-drawer-border" : "bg-border")} />
      <SymbolView
        name="chevron.down"
        size={10}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
        type="monochrome"
        style={{ transform: [{ rotate: item.expanded ? "180deg" : "0deg" }] }}
      />
    </Pressable>
  );
}
