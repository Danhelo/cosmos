// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { flush, mount } from "../../test/dom";
import { Dialog } from "./Dialog";

beforeAll(() => {
  // jsdom has <dialog> but not its modal methods
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

const fire = (target: Element, type: string) => act(async () => void target.dispatchEvent(new MouseEvent(type, { bubbles: true })));

async function open() {
  const onClose = vi.fn();
  const m = await mount(h(Dialog, { open: true, onClose, title: "Share" }, h("input", { "aria-label": "note" })));
  await flush();
  const dialog = m.container.querySelector("dialog")!;
  const field = m.container.querySelector("input")!;
  return { m, onClose, dialog, field };
}

describe("Dialog", () => {
  it("closes on a click that starts and ends on the backdrop", async () => {
    const { m, onClose, dialog } = await open();
    await fire(dialog, "pointerdown");
    await fire(dialog, "click");
    expect(onClose).toHaveBeenCalledOnce();
    await m.unmount();
  });

  it("stays open when a text selection dragged out of a field ends on the backdrop", async () => {
    const { m, onClose, dialog, field } = await open();
    await fire(field, "pointerdown");
    // the browser sends the click to the common ancestor: the dialog itself
    await fire(dialog, "click");
    expect(onClose).not.toHaveBeenCalled();
    // and a later real backdrop click still closes it
    await fire(dialog, "pointerdown");
    await fire(dialog, "click");
    expect(onClose).toHaveBeenCalledOnce();
    await m.unmount();
  });

  it("stays open when a press on the backdrop is dragged into its content", async () => {
    const { m, onClose, dialog, field } = await open();
    await fire(dialog, "pointerdown");
    await fire(field, "pointerup");
    await fire(dialog, "click");
    expect(onClose).not.toHaveBeenCalled();
    await m.unmount();
  });

  it("stays open on a click inside its content", async () => {
    const { m, onClose, field } = await open();
    await fire(field, "pointerdown");
    await fire(field, "click");
    expect(onClose).not.toHaveBeenCalled();
    await m.unmount();
  });
});
