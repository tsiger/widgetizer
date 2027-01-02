(function () {
  "use strict";

  const timers = new WeakMap();

  function initCountdown(widget) {
    if (!widget) return;
    if (timers.has(widget)) {
      clearInterval(timers.get(widget));
      timers.delete(widget);
    }

    const dateStr = (widget.dataset.targetDate || "").trim();
    const timeStr = (widget.dataset.targetTime || "00:00").trim();
    const grid = widget.querySelector("[data-countdown-grid]");
    const doneEl = widget.querySelector("[data-countdown-done]");
    const daysEl = widget.querySelector("[data-cd-days]");
    const hoursEl = widget.querySelector("[data-cd-hours]");
    const minsEl = widget.querySelector("[data-cd-mins]");
    const secsEl = widget.querySelector("[data-cd-secs]");
    if (!dateStr || !daysEl) return;

    const target = new Date(`${dateStr}T${/^\d{2}:\d{2}/.test(timeStr) ? timeStr : "00:00"}:00`);
    if (Number.isNaN(target.getTime())) return;

    function tick() {
      if (!widget.isConnected) {
        clearInterval(id);
        timers.delete(widget);
        return;
      }
      const diff = target.getTime() - Date.now();
      if (diff <= 0) {
        if (grid) grid.hidden = true;
        if (doneEl) doneEl.hidden = false;
        clearInterval(id);
        timers.delete(widget);
        return;
      }
      const totalSecs = Math.floor(diff / 1000);
      const d = Math.floor(totalSecs / 86400);
      const h = Math.floor((totalSecs % 86400) / 3600);
      const m = Math.floor((totalSecs % 3600) / 60);
      const s = totalSecs % 60;

      daysEl.textContent = String(d).padStart(2, "0");
      hoursEl.textContent = String(h).padStart(2, "0");
      minsEl.textContent = String(m).padStart(2, "0");
      secsEl.textContent = String(s).padStart(2, "0");
    }

    const id = setInterval(tick, 1000);
    timers.set(widget, id);
    tick();
  }

  function scan() {
    document.querySelectorAll('[data-widget-type="countdown-card"]').forEach(initCountdown);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scan);
  } else {
    scan();
  }

  document.addEventListener("widget:updated", (e) => {
    const widget = e.target?.closest?.('[data-widget-type="countdown-card"]');
    if (widget) initCountdown(widget);
  });
})();
