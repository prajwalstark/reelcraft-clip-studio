import "@testing-library/jest-dom/vitest";

// Browser shims only apply to jsdom tests; some files opt into the plain Node environment.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "scrollTo", {
    writable: true,
    value: () => {},
  });

  // Resizable panes measure themselves; jsdom has no layout, so observing does nothing.
  if (!("ResizeObserver" in window))
    Object.defineProperty(window, "ResizeObserver", {
      writable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });

  if (typeof window.DOMRect !== "function")
    Object.defineProperty(window, "DOMRect", {
      writable: true,
      value: class {
        constructor(
          public x = 0,
          public y = 0,
          public width = 0,
          public height = 0,
        ) {}
        get left() {
          return this.x;
        }
        get top() {
          return this.y;
        }
        get right() {
          return this.x + this.width;
        }
        get bottom() {
          return this.y + this.height;
        }
        toJSON() {
          return this;
        }
      },
    });

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}
