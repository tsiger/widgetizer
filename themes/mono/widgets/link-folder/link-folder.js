(function () {
  "use strict";

  const initialized = new WeakSet();

  function initFolder(widget) {
    if (!widget || initialized.has(widget)) return;
    initialized.add(widget);

    const allowMultiple = widget.dataset.allowMultiple === "true";
    const triggers = Array.from(widget.querySelectorAll(".mono-folder-trigger"));

    function setOpen(trigger, open) {
      const panelId = trigger.getAttribute("aria-controls");
      const panel = panelId ? widget.querySelector(`#${CSS.escape(panelId)}`) : null;
      trigger.setAttribute("aria-expanded", String(open));
      if (panel) panel.hidden = !open;
    }

    triggers.forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const isOpen = trigger.getAttribute("aria-expanded") === "true";
        if (!allowMultiple && !isOpen) {
          triggers.forEach((other) => {
            if (other !== trigger) setOpen(other, false);
          });
        }
        setOpen(trigger, !isOpen);
      });
    });

    if (window.Widgetizer?.designMode) {
      widget.addEventListener("widget:block-select", (e) => {
        const blockId = e.detail?.blockId;
        if (!blockId) return;
        const item = widget.querySelector(`.mono-folder-item[data-block-id="${CSS.escape(blockId)}"]`);
        const trigger = item?.querySelector(".mono-folder-trigger");
        if (trigger) setOpen(trigger, true);
      });
    }
  }

  function scan() {
    document.querySelectorAll('[data-widget-type="link-folder"]').forEach(initFolder);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scan);
  } else {
    scan();
  }

  document.addEventListener("widget:updated", (e) => {
    const widget = e.target?.closest?.('[data-widget-type="link-folder"]');
    if (widget) initFolder(widget);
  });
})();
