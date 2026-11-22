import { beforeEach, describe, expect, it, vi } from "vitest";
import { intercept, keepFields, replay } from "#lib/held.js";

function island(inner: string) {
  const element = document.createElement("div");
  element.innerHTML = inner;
  document.body.append(element);
  return element;
}

function press(target: Element, detail = 1) {
  return target.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, detail }),
  );
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("holding a click", () => {
  it("holds a click on a control whose code hasn't loaded, and presses it again on release", () => {
    const element = island('<div role="button">Add to cart</div>');
    const target = element.firstElementChild as HTMLElement;
    const onHold = vi.fn();
    const held = intercept(element, onHold);
    const seen: Array<string> = [];
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      target.addEventListener(type, () => {
        seen.push(type);
      });
    }
    expect(press(target)).toBe(false);
    expect(onHold).toHaveBeenCalledOnce();
    expect(held.isHolding()).toBe(true);
    const clicked = vi.fn();
    target.addEventListener("click", clicked);
    held.release();
    expect(held.isHolding()).toBe(false);
    expect(seen).toStrictEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
    ]);
    expect(clicked).toHaveBeenCalledOnce();
  });

  it("leaves links and controls the browser handles on its own alone", () => {
    const element = island(
      '<a href="/cart"><button type="button">Cart</button></a><form><button>Send</button><input></form><label for="box">Box</label><input id="box" type="checkbox">',
    );
    const onHold = vi.fn();
    intercept(element, onHold);
    for (const target of element.querySelectorAll("button, input, label")) {
      target.addEventListener("click", (event) => event.preventDefault());
      press(target);
    }
    expect(onHold).not.toHaveBeenCalled();
  });

  it("presses a control again with a plain click for a keyboard press", () => {
    const target = island("<button>Add</button>")
      .firstElementChild as HTMLElement;
    const seen: Array<string> = [];
    for (const type of ["pointerdown", "click"]) {
      target.addEventListener(type, () => {
        seen.push(type);
      });
    }
    replay(target, new MouseEvent("click", { detail: 0 }));
    expect(seen).toStrictEqual(["click"]);
  });

  it("drops a held click when it stops, and a click on a control that's gone", () => {
    const element = island('<div role="button">Add</div>');
    const target = element.firstElementChild as HTMLElement;
    const clicked = vi.fn();
    const stopped = intercept(element, () => {});
    press(target);
    target.addEventListener("click", clicked);
    stopped.stop();
    expect(stopped.isHolding()).toBe(false);
    target.removeEventListener("click", clicked);
    const released = intercept(element, () => {});
    press(target);
    target.addEventListener("click", clicked);
    target.remove();
    released.release();
    expect(clicked).not.toHaveBeenCalled();
  });
});

describe("holding a form", () => {
  it("holds a submit and sends it again with the button that sent it", () => {
    const element = island(
      '<form><button name="size" value="large">Order</button></form>',
    );
    const form = element.querySelector("form")!;
    const button = element.querySelector("button")!;
    const held = intercept(element, () => {});
    const submit = new SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
      submitter: button,
    });
    expect(form.dispatchEvent(submit)).toBe(false);
    const requestSubmit = vi
      .spyOn(form, "requestSubmit")
      .mockImplementation(() => {});
    held.stop();
    expect(requestSubmit).toHaveBeenCalledWith(button);
  });
});

describe("keeping fields", () => {
  it("has nothing to keep before anyone types", () => {
    expect(keepFields(island("<input><textarea></textarea>"))).toBeNull();
  });

  it("puts back what the reader typed, ticked, and chose, and tells the island", () => {
    const element = island(
      '<input value="a"><input type="checkbox"><select><option>S</option><option>M</option></select>',
    );
    const [text, box] = element.querySelectorAll("input");
    if (text == null || box == null) {
      throw new Error("missing fields");
    }
    const select = element.querySelector("select")!;
    text.value = "harbor";
    box.checked = true;
    select.selectedIndex = 1;
    const restore = keepFields(element);
    text.value = "a";
    box.checked = false;
    select.selectedIndex = 0;
    const heard: Array<string> = [];
    element.addEventListener("input", () => {
      heard.push("input");
    });
    element.addEventListener("change", () => {
      heard.push("change");
    });
    restore?.();
    expect([text.value, box.checked, select.selectedIndex]).toStrictEqual([
      "harbor",
      true,
      1,
    ]);
    expect(heard).toHaveLength(6);
  });

  it("skips a field that's no longer on the page", () => {
    const element = island("<input>");
    const field = element.querySelector("input")!;
    field.value = "harbor";
    const restore = keepFields(element);
    field.remove();
    const heard = vi.fn();
    field.addEventListener("input", heard);
    restore?.();
    expect(heard).not.toHaveBeenCalled();
  });
});
