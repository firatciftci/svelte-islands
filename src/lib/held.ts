import { on } from "svelte/events";

const ACTIVE =
  'button, input, select, textarea, label, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="menuitem"], [role="option"], [tabindex]:not([tabindex="-1"])';

/**
 * Presses an element again as if the reader had, for a click held before the
 * code behind it had loaded.
 *
 * @param target The element to press.
 * @param press The original click.
 */
export function replay(target: HTMLElement, press: MouseEvent): void {
  if (press.detail === 0) {
    target.click();
    return;
  }
  const { detail } = press;
  const init = {
    altKey: press.altKey,
    bubbles: true,
    button: press.button,
    cancelable: true,
    clientX: press.clientX,
    clientY: press.clientY,
    composed: true,
    ctrlKey: press.ctrlKey,
    isPrimary: true,
    metaKey: press.metaKey,
    pointerType:
      press instanceof PointerEvent && press.pointerType !== ""
        ? press.pointerType
        : matchMedia("(pointer: coarse)").matches
          ? "touch"
          : "mouse",
    shiftKey: press.shiftKey,
  };
  const fire = (type: string, extra: MouseEventInit = {}) => {
    const Kind = type.startsWith("mouse") ? MouseEvent : PointerEvent;
    return target.dispatchEvent(new Kind(type, { ...init, ...extra }));
  };
  const isCompatible = fire("pointerdown", { buttons: 1 });
  if (isCompatible) {
    fire("mousedown", { buttons: 1, detail });
  }
  fire("pointerup");
  if (isCompatible) {
    fire("mouseup", { detail });
  }
  fire("click", { detail });
}

function isNative(target: HTMLElement): boolean {
  if (target instanceof HTMLLabelElement) {
    return target.control instanceof HTMLElement && isNative(target.control);
  }
  if (target instanceof HTMLButtonElement) {
    return target.type === "submit" && target.form != null;
  }
  if (target instanceof HTMLInputElement) {
    if (target.type === "submit" || target.type === "image") {
      return target.form != null;
    }
    return target.type !== "button" && target.type !== "reset";
  }
  return (
    target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
  );
}

type Held =
  | { kind: "press"; press: MouseEvent; target: HTMLElement }
  | { kind: "submit"; form: HTMLFormElement; submitter: HTMLElement | null };

export function intercept(element: Element, onHold: () => void) {
  let held: Held | null = null;
  const stops = [
    on(
      element,
      "click",
      (event) => {
        if (!(event instanceof MouseEvent && event.target instanceof Element)) {
          return;
        }
        const target = event.target.closest(ACTIVE);
        if (
          target instanceof HTMLElement &&
          element.contains(target) &&
          target.closest("a[href]") == null &&
          !isNative(target)
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          held = { kind: "press", press: event, target };
          onHold();
        }
      },
      { capture: true },
    ),
    on(
      element,
      "submit",
      (event) => {
        if (!(event.target instanceof HTMLFormElement)) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        const { submitter } = event as SubmitEvent;
        held = { kind: "submit", form: event.target, submitter };
        onHold();
      },
      { capture: true },
    ),
  ];
  const stop = () => {
    for (const each of stops.splice(0)) {
      each();
    }
  };
  const resend = () => {
    const last = held;
    held = null;
    if (last?.kind === "press" && last.target.isConnected) {
      replay(last.target, last.press);
    } else if (last?.kind === "submit" && last.form.isConnected) {
      last.form.requestSubmit(
        last.submitter?.isConnected === true ? last.submitter : null,
      );
    }
  };
  return {
    isHolding: () => held != null,
    release: () => {
      stop();
      resend();
    },
    stop: () => {
      stop();
      if (held?.kind === "submit") {
        resend();
      }
      held = null;
    },
  };
}

const FIELDS = "input, textarea, select";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isField(element: Element): element is Field {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}

function checkable(field: Field) {
  return field instanceof HTMLInputElement &&
    (field.type === "checkbox" || field.type === "radio")
    ? field
    : null;
}

function isDirty(field: Field) {
  if (field instanceof HTMLSelectElement) {
    return [...field.options].some(
      (option) => option.selected !== option.defaultSelected,
    );
  }
  const box = checkable(field);
  return box == null
    ? field.value !== field.defaultValue
    : box.checked !== box.defaultChecked;
}

function snapshot(field: Field) {
  if (field instanceof HTMLSelectElement) {
    const chosen = [...field.options].map((option) => option.selected);
    return () => {
      for (const [at, option] of [...field.options].entries()) {
        option.selected = chosen[at] ?? false;
      }
    };
  }
  const box = checkable(field);
  if (box != null) {
    const { checked } = box;
    return () => {
      box.checked = checked;
    };
  }
  const { value } = field;
  const isFocused = document.activeElement === field;
  const range =
    isFocused && field.selectionStart != null
      ? [field.selectionStart, field.selectionEnd ?? field.selectionStart]
      : null;
  return () => {
    field.value = value;
    if (range != null && document.activeElement === field) {
      field.setSelectionRange(range[0] ?? 0, range[1] ?? 0);
    }
  };
}

export function keepFields(element: Element) {
  const kept: Array<{ field: Field; restore: () => void }> = [];
  for (const found of element.querySelectorAll(FIELDS)) {
    if (isField(found) && isDirty(found)) {
      kept.push({ field: found, restore: snapshot(found) });
    }
  }
  if (kept.length === 0) {
    return null;
  }
  return () => {
    for (const { field, restore } of kept) {
      if (!field.isConnected) {
        continue;
      }
      restore();
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };
}
