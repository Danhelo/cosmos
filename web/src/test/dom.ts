// Rendering into a real (jsdom) document for the tests that need effects, state and error boundaries, which
// `renderToStaticMarkup` does not run. A test file opts in with `// @vitest-environment jsdom` on its first line.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export interface Mounted {
  container: HTMLElement;
  render(node: ReactNode): Promise<void>;
  unmount(): Promise<void>;
}

/** Mounts `node` in a fresh container; every later `render` and the `unmount` run inside `act`. */
export async function mount(node: ReactNode): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const mounted: Mounted = {
    container,
    render: (next) => act(async () => root.render(next)),
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
  await mounted.render(node);
  return mounted;
}

/** Lets pending promises settle and effects run. */
export async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
