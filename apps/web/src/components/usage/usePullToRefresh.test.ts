import { expect, it, vi } from "vite-plus/test";

import { observePullToRefresh } from "./usePullToRefresh";

class TestElement extends EventTarget {
  scrollTop: number;
  parentElement: TestElement | null;

  constructor(
    readonly ancestorSelector?: string,
    {
      scrollTop = 0,
      parentElement = null,
    }: { scrollTop?: number; parentElement?: TestElement | null } = {},
  ) {
    super();
    this.scrollTop = scrollTop;
    this.parentElement = parentElement;
  }

  closest(selector: string): TestElement | null {
    if (selector.split(",").some((part) => part.trim() === this.ancestorSelector)) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
}

function fixture({
  scrollTop = 0,
  enabled = true,
  refreshing = false,
}: {
  scrollTop?: number;
  enabled?: boolean;
  refreshing?: boolean;
} = {}) {
  vi.stubGlobal("Element", TestElement);
  const ownerDocument = new EventTarget();
  const viewport = Object.assign(new TestElement(undefined, { scrollTop }), { ownerDocument });
  const onRefresh = vi.fn();
  const onPull = vi.fn<(distance: number) => void>();
  const detach = observePullToRefresh(
    viewport as unknown as HTMLDivElement,
    { enabled, refreshing, onRefresh },
    onPull,
  );
  const touch = (
    type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
    points: readonly (readonly [number, number])[],
    options: { origin?: TestElement; outside?: boolean } = {},
  ) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      touches: points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier })),
    });
    if (options.origin) Object.defineProperty(event, "target", { value: options.origin });
    (options.outside ? ownerDocument : viewport).dispatchEvent(event);
    return event;
  };
  return {
    onRefresh,
    onPull,
    touch,
    viewport,
    [Symbol.dispose]: () => {
      detach?.();
      vi.unstubAllGlobals();
    },
  };
}

it("dampens and caps a pull at the top, prevents overscroll, and refreshes on release", () => {
  using test = fixture({ scrollTop: -2 });
  test.touch("touchstart", [[10, 20]]);

  expect(test.touch("touchmove", [[12, 120]]).defaultPrevented).toBe(true);
  expect(test.onPull).toHaveBeenLastCalledWith(41.4);
  test.touch("touchmove", [[12, 240]]);
  expect(test.onPull).toHaveBeenLastCalledWith(84);
  test.touch("touchmove", [[12, 168]]);
  expect(test.onPull).toHaveBeenLastCalledWith(63);
  expect(test.onRefresh).not.toHaveBeenCalled();

  test.touch("touchend", []);
  expect(test.onRefresh).toHaveBeenCalledTimes(1);
  expect(test.onPull).toHaveBeenLastCalledWith(0);
});

it("resets without refreshing when released below the threshold", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 0]]);
  test.touch("touchmove", [[0, 120]]);
  expect(test.onPull).toHaveBeenLastCalledWith(50.4);

  test.touch("touchend", []);
  expect(test.onRefresh).not.toHaveBeenCalled();
  expect(test.onPull).toHaveBeenLastCalledWith(0);
});

it("ignores gestures that started away from the top even after reaching it", () => {
  using test = fixture({ scrollTop: 5 });
  test.touch("touchstart", [[0, 0]]);
  test.viewport.scrollTop = 0;

  expect(test.touch("touchmove", [[0, 180]]).defaultPrevented).toBe(false);
  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("abandons a horizontal swipe even if it later becomes vertical", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 0]]);
  expect(test.touch("touchmove", [[25, 4]]).defaultPrevented).toBe(false);
  expect(test.touch("touchmove", [[25, 180]]).defaultPrevented).toBe(false);

  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("cancels a pull when a second touch lands outside the viewport", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 0]]);
  test.touch("touchmove", [[0, 180]]);

  test.touch(
    "touchstart",
    [
      [0, 180],
      [90, 100],
    ],
    { outside: true },
  );
  expect(test.onPull).toHaveBeenLastCalledWith(0);
  expect(test.touch("touchmove", [[0, 200]]).defaultPrevented).toBe(false);
  test.touch("touchend", []);
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("ignores a gesture that starts with multiple touches", () => {
  using test = fixture();
  test.touch("touchstart", [
    [0, 0],
    [90, 0],
  ]);
  expect(test.touch("touchmove", [[0, 180]]).defaultPrevented).toBe(false);

  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it.each([{ enabled: false }, { refreshing: true }])("ignores touch events with %j", (options) => {
  using test = fixture(options);
  test.touch("touchstart", [[0, 0]]);
  expect(test.touch("touchmove", [[0, 180]]).defaultPrevented).toBe(false);
  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("resets immediately when the browser cancels a touch", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 0]]);
  test.touch("touchmove", [[0, 180]]);

  test.touch("touchcancel", []);
  expect(test.onPull).toHaveBeenLastCalledWith(0);
  test.touch("touchend", []);
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("resets when the finger returns to the starting height", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 20]]);
  test.touch("touchmove", [[0, 200]]);

  expect(test.touch("touchmove", [[0, 20]]).defaultPrevented).toBe(false);
  expect(test.onPull).toHaveBeenLastCalledWith(0);
  test.touch("touchend", []);
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it.each(["input", "textarea", "select", "button", '[role="slider"]'])(
  "ignores touches that start inside %s",
  (selector) => {
    using test = fixture();
    test.touch("touchstart", [[0, 0]], { origin: new TestElement(selector) });
    expect(test.touch("touchmove", [[0, 180]]).defaultPrevented).toBe(false);
    test.touch("touchend", []);
    expect(test.onPull).not.toHaveBeenCalled();
    expect(test.onRefresh).not.toHaveBeenCalled();
  },
);

it("leaves mouse and wheel events alone", () => {
  using test = fixture();
  for (const type of ["mousedown", "mousemove", "mouseup", "wheel"]) {
    const event = new Event(type, { cancelable: true });
    test.viewport.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("ignores gestures starting inside a scrolled nested container even when viewport is at top", () => {
  using test = fixture({ scrollTop: 0 });
  const nestedScroller = new TestElement(undefined, {
    scrollTop: 24,
    parentElement: test.viewport,
  });
  const leaf = new TestElement(undefined, { parentElement: nestedScroller });

  test.touch("touchstart", [[0, 0]], { origin: leaf });
  expect(test.touch("touchmove", [[0, 180]]).defaultPrevented).toBe(false);

  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("allows pull-to-refresh when nested containers and viewport are all at scrollTop 0", () => {
  using test = fixture({ scrollTop: 0 });
  const nestedScroller = new TestElement(undefined, {
    scrollTop: 0,
    parentElement: test.viewport,
  });
  const leaf = new TestElement(undefined, { parentElement: nestedScroller });

  test.touch("touchstart", [[0, 0]], { origin: leaf });
  expect(test.touch("touchmove", [[0, 180]]).defaultPrevented).toBe(true);

  test.touch("touchend", []);
  expect(test.onRefresh).toHaveBeenCalledTimes(1);
});

it("does not preventDefault before activation slop and cancels cleanly on horizontal swipe", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 0]]);
  expect(test.touch("touchmove", [[0, 3]]).defaultPrevented).toBe(false);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.touch("touchmove", [[25, 4]]).defaultPrevented).toBe(false);
  expect(test.touch("touchmove", [[25, 180]]).defaultPrevented).toBe(false);

  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});

it("abandons gesture when scrolling upward past activation slop and ignores subsequent downward drag", () => {
  using test = fixture();
  test.touch("touchstart", [[0, 20]]);
  expect(test.touch("touchmove", [[0, 8]]).defaultPrevented).toBe(false);
  expect(test.touch("touchmove", [[0, 220]]).defaultPrevented).toBe(false);

  test.touch("touchend", []);
  expect(test.onPull).not.toHaveBeenCalled();
  expect(test.onRefresh).not.toHaveBeenCalled();
});
