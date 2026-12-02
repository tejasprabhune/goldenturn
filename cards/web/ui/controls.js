const installations = new WeakMap();
// A value set in script (`select.value = "b"`) changes no markup, so nothing observes it. The
// two setters, once per window, tell the control of the select they were called on, and are
// the native ones for every other select.
const mirrors = new WeakMap(),
  reporting = new WeakSet();
const report = (win) => {
  const prototype = win.HTMLSelectElement.prototype;
  if (reporting.has(prototype)) return;
  reporting.add(prototype);
  for (const name of ["value", "selectedIndex"]) {
    const native = Object.getOwnPropertyDescriptor(prototype, name);
    if (!native?.set) continue;
    Object.defineProperty(prototype, name, {
      ...native,
      set(next) {
        native.set.call(this, next);
        mirrors.get(this)?.();
      },
    });
  }
};

// `selectsOnly` upgrades every select and leaves plain buttons, fields and checkboxes as the
// surface styled them, for a surface that gives those their classes itself.
export function installControls(
  root = document,
  { iconURL = "/icons.svg", selectsOnly = false } = {},
) {
  if (installations.has(root)) return installations.get(root);
  const doc = root.ownerDocument || root,
    win = doc.defaultView;
  const selects = new WeakMap(),
    lifecycle = new win.AbortController();
  report(win);
  const listen = (element, name, callback, capture = false) =>
    element.addEventListener(name, callback, { capture, signal: lifecycle.signal });
  let current = null,
    sequence = 0;
  const set = (element, name, value) => {
    if (element.getAttribute(name) !== String(value)) element.setAttribute(name, String(value));
  };
  const icon = (name) => {
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("ui-icon");
    svg.setAttribute("aria-hidden", "true");
    const use = doc.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", `${iconURL}#ui-${name}-16`);
    svg.append(use);
    return svg;
  };
  const close = (focus = false) => {
    const state = current;
    if (!state) return;
    current = null;
    set(state.trigger, "aria-expanded", false);
    state.trigger.removeAttribute("aria-activedescendant");
    if (typeof state.list.hidePopover === "function" && state.list.matches(":popover-open"))
      state.list.hidePopover();
    state.list.hidden = true;
    if (focus && state.trigger.isConnected) state.trigger.focus();
  };
  const enhance = (select) => {
    if (selects.has(select)) return selects.get(select);
    if (select.multiple || select.size > 1) return null;
    const original = {
      tabindex: select.getAttribute("tabindex"),
      hidden: select.getAttribute("aria-hidden"),
    };
    const id = `ui-select-${++sequence}`;
    const wrapper = doc.createElement("div"),
      trigger = doc.createElement("button");
    const value = doc.createElement("span"),
      list = doc.createElement("div");
    const error = doc.createElement("span"),
      sizer = doc.createElement("span");
    wrapper.className = "ui-select";
    trigger.className = "ui-combobox";
    trigger.type = "button";
    trigger.id = `${id}-trigger`;
    trigger.setAttribute("role", "combobox");
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", id);
    value.className = "ui-select-value";
    trigger.append(value, icon("chevron-down"));
    list.id = id;
    list.className = "ui-listbox";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    if (typeof list.showPopover === "function") list.setAttribute("popover", "manual");
    sizer.className = "ui-select-sizer";
    sizer.setAttribute("aria-hidden", "true");
    error.className = "ui-select-error";
    error.id = `${id}-error`;
    error.setAttribute("role", "alert");
    error.hidden = true;
    const state = {
      select,
      original,
      wrapper,
      trigger,
      value,
      list,
      error,
      items: [],
      active: -1,
      fingerprint: "",
      labels: null,
      search: "",
      searched: 0,
    };
    selects.set(select, state);
    const labels = [...select.labels];
    for (const [i, label] of labels.entries()) if (!label.id) label.id = `${id}-label-${i}`;
    const label = labels.map((item) => item.id).join(" ");
    if (label) trigger.setAttribute("aria-labelledby", label);
    else
      trigger.setAttribute(
        "aria-label",
        select.getAttribute("aria-label") || select.name || "Select",
      );
    if (label) list.setAttribute("aria-labelledby", label);
    else list.setAttribute("aria-label", trigger.getAttribute("aria-label"));
    select.before(wrapper);
    wrapper.append(select, trigger, sizer, list, error);
    select.classList.add("ui-native-select");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    const options = () => [...select.options];
    const enabled = () =>
      options()
        .map((item, i) => (item.disabled || item.parentElement.disabled ? -1 : i))
        .filter((i) => i >= 0);
    const activate = (index) => {
      state.active = index;
      for (const [i, option] of state.items.entries())
        option.classList.toggle("ui-option-active", i === index);
      if (index >= 0) {
        trigger.setAttribute("aria-activedescendant", `${id}-option-${index}`);
        state.items[index]?.scrollIntoView({ block: "nearest" });
      } else trigger.removeAttribute("aria-activedescendant");
    };
    // Options are children of the list, in the select's order. An optgroup's options sit in a
    // group under its name.
    const populate = () => {
      let from = null,
        group = null;
      list.replaceChildren();
      state.items = options().map((item, index) => {
        const option = doc.createElement("div"),
          text = doc.createElement("span");
        option.className = "ui-option";
        option.id = `${id}-option-${index}`;
        option.dataset.index = String(index);
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(index === select.selectedIndex));
        option.setAttribute(
          "aria-disabled",
          String(item.disabled || !!item.parentElement.disabled),
        );
        text.textContent = item.label;
        option.append(icon("check"), text);
        const parent = item.parentElement;
        if (parent.localName !== "optgroup") {
          from = null;
          list.append(option);
        } else {
          if (parent !== from) {
            const name = doc.createElement("div");
            from = parent;
            group = doc.createElement("div");
            name.className = "ui-option-group";
            name.id = `${id}-group-${index}`;
            name.textContent = parent.label;
            group.setAttribute("role", "group");
            group.setAttribute("aria-labelledby", name.id);
            group.append(name);
            list.append(group);
          }
          group.append(option);
        }
        return option;
      });
      state.active = enabled().includes(state.active)
        ? state.active
        : enabled().includes(select.selectedIndex)
          ? select.selectedIndex
          : (enabled()[0] ?? -1);
      activate(state.active);
    };
    const refresh = () => {
      const disabled = select.matches(":disabled");
      if (trigger.disabled !== disabled) trigger.disabled = disabled;
      set(trigger, "aria-required", select.required);
      const text = select.options[select.selectedIndex]?.label || "";
      if (value.textContent !== text) value.textContent = text;
      const fingerprint = JSON.stringify(
        options().map((item) => [
          item.label,
          item.disabled,
          !!item.parentElement.disabled,
          item.selected,
          item.parentElement.label || "",
        ]),
      );
      // Every label, unseen, holds the control as wide as its longest option.
      const labels = options().map((item) => item.label);
      if (state.labels !== labels.join("\n")) {
        state.labels = labels.join("\n");
        sizer.replaceChildren(
          ...labels.map((text) => {
            const line = doc.createElement("span");
            line.textContent = text;
            return line;
          }),
        );
      }
      if (current === state) {
        if (!select.isConnected || trigger.disabled) close();
        else if (state.fingerprint !== fingerprint) close();
      }
      state.fingerprint = fingerprint;
    };
    state.refresh = refresh;
    mirrors.set(select, refresh);
    const commit = () => {
      const previous = select.selectedIndex,
        index = state.active;
      close(true);
      if (!enabled().includes(index)) return;
      select.selectedIndex = index;
      refresh();
      error.hidden = true;
      trigger.removeAttribute("aria-invalid");
      if (select.getAttribute("aria-describedby"))
        trigger.setAttribute("aria-describedby", select.getAttribute("aria-describedby"));
      else trigger.removeAttribute("aria-describedby");
      if (previous !== index) {
        select.dispatchEvent(new win.Event("input", { bubbles: true }));
        select.dispatchEvent(new win.Event("change", { bubbles: true }));
      }
    };
    const open = () => {
      refresh();
      if (trigger.disabled || !enabled().length) return;
      close();
      current = state;
      state.active = select.selectedIndex;
      state.search = "";
      populate();
      list.hidden = false;
      if (typeof list.showPopover === "function") list.showPopover();
      const bounds = trigger.getBoundingClientRect(),
        edge = 8,
        gap = 4;
      const below = win.innerHeight - bounds.bottom - edge - gap,
        above = bounds.top - edge - gap;
      list.style.width = `${Math.min(Math.max(bounds.width, 160), win.innerWidth - edge * 2)}px`;
      list.style.maxHeight = `${Math.max(32, Math.min(320, Math.max(below, above)))}px`;
      const height = list.getBoundingClientRect().height;
      list.style.left = `${Math.max(edge, Math.min(bounds.left, win.innerWidth - list.getBoundingClientRect().width - edge))}px`;
      list.style.top = `${Math.max(edge, below >= height || below >= above ? bounds.bottom + gap : bounds.top - height - gap)}px`;
      set(trigger, "aria-expanded", true);
      activate(state.active);
    };
    listen(trigger, "click", () => (current === state ? close() : open()));
    listen(trigger, "keydown", (event) => {
      if (event.isComposing) return;
      const key = event.key,
        shown = current === state;
      if (key === "Tab") {
        if (shown) commit();
        return;
      }
      if (key === "Escape") {
        if (shown) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
        return;
      }
      if (event.altKey && key === "ArrowUp") {
        if (shown) {
          event.preventDefault();
          commit();
        }
        return;
      }
      if (["Enter", " "].includes(key) && !(key === " " && shown && state.search)) {
        event.preventDefault();
        if (shown) commit();
        else open();
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(key)) {
        event.preventDefault();
        if (!shown) open();
        if (current !== state) return;
        const choices = enabled(),
          at = choices.indexOf(state.active);
        if (key === "Home") activate(choices[0]);
        else if (key === "End") activate(choices.at(-1));
        else if (shown) {
          const distance = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 }[key];
          activate(choices[(at + distance + choices.length * 5) % choices.length]);
        }
        return;
      }
      if (key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (!shown) open();
        if (current !== state) return;
        const now = Date.now();
        state.search = now - state.searched > 700 ? key : state.search + key;
        state.searched = now;
        if ([...state.search].every((char) => char === key)) state.search = key;
        const choices = enabled(),
          start = choices.indexOf(state.active) + (state.search.length === 1 ? 1 : 0);
        const match = choices
          .map((_, offset) => choices[(start + offset) % choices.length])
          .find((index) =>
            options()
              [index].label.trim()
              .toLocaleLowerCase()
              .startsWith(state.search.toLocaleLowerCase()),
          );
        if (match !== undefined) activate(match);
      }
    });
    listen(list, "pointerdown", (event) => event.preventDefault());
    listen(list, "pointermove", (event) => {
      const option = event.target.closest('[role="option"]');
      if (option && enabled().includes(Number(option.dataset.index)))
        activate(Number(option.dataset.index));
    });
    listen(list, "click", (event) => {
      const option = event.target.closest('[role="option"]');
      if (option && enabled().includes(Number(option.dataset.index))) {
        activate(Number(option.dataset.index));
        commit();
      }
    });
    listen(select, "change", refresh);
    listen(select, "focus", () => trigger.focus());
    listen(select, "invalid", (event) => {
      event.preventDefault();
      error.textContent = select.validationMessage;
      error.hidden = false;
      trigger.setAttribute("aria-invalid", "true");
      trigger.setAttribute(
        "aria-describedby",
        `${select.getAttribute("aria-describedby") || ""} ${error.id}`.trim(),
      );
      trigger.focus();
    });
    if (select.getAttribute("aria-describedby"))
      trigger.setAttribute("aria-describedby", select.getAttribute("aria-describedby"));
    refresh();
    return state;
  };
  const scan = () => {
    if (current && !current.select.isConnected) close();
    for (const select of root.querySelectorAll("select")) {
      const state = enhance(select);
      if (!state) continue;
      // A select the page moved takes its control with it.
      if (select.parentNode !== state.wrapper) {
        select.before(state.wrapper);
        state.wrapper.prepend(select);
      }
      state.refresh();
    }
    if (selectsOnly) return;
    for (const [selector, name] of [
      ["button:not(.tab):not(.icon-button):not(.text-button):not(.ui-combobox)", "ui-button"],
      ['input:not([type="checkbox"]):not([type="radio"]), textarea:not(.code-input)', "ui-field"],
      ['input[type="checkbox"]', "ui-checkbox"],
    ])
      for (const element of root.querySelectorAll(selector))
        if (!element.classList.contains(name)) element.classList.add(name);
  };
  const outside = (event) => {
    if (current && !current.wrapper.contains(event.target)) close();
  };
  const blur = (event) => {
    if (
      current &&
      (!(event.relatedTarget instanceof win.Node) || !current.wrapper.contains(event.relatedTarget))
    )
      close();
  };
  const labelClick = (event) => {
    const label = event.target.closest("label");
    const state = label?.control && selects.get(label.control);
    if (state && event.target !== state.trigger && !state.trigger.contains(event.target)) {
      event.preventDefault();
      state.trigger.focus();
    }
  };
  const scroll = (event) => {
    if (current && (!(event.target instanceof win.Node) || !current.list.contains(event.target)))
      close();
  };
  const resize = () => close();
  const reset = () => win.queueMicrotask(scan);
  listen(doc, "pointerdown", outside, true);
  listen(doc, "focusout", blur);
  listen(doc, "click", labelClick);
  listen(doc, "reset", reset);
  listen(win, "scroll", scroll, true);
  listen(win, "resize", resize);
  scan();
  const observer = new win.MutationObserver(scan);
  observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  const dispose = () => {
    if (installations.get(root) !== dispose) return;
    close();
    observer.disconnect();
    doc.removeEventListener("pointerdown", outside, true);
    doc.removeEventListener("focusout", blur);
    doc.removeEventListener("click", labelClick);
    doc.removeEventListener("reset", reset);
    win.removeEventListener("scroll", scroll, true);
    win.removeEventListener("resize", resize);
    lifecycle.abort();
    for (const select of root.querySelectorAll("select.ui-native-select")) {
      const state = selects.get(select);
      if (!state) continue;
      state.wrapper.before(select);
      state.wrapper.remove();
      select.classList.remove("ui-native-select");
      mirrors.delete(select);
      for (const [name, value] of [
        ["tabindex", state.original.tabindex],
        ["aria-hidden", state.original.hidden],
      ]) {
        if (value === null) select.removeAttribute(name);
        else select.setAttribute(name, value);
      }
    }
    installations.delete(root);
  };
  installations.set(root, dispose);
  return dispose;
}
