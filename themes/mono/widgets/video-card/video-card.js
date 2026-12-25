(function () {
  "use strict";

  const initialized = new WeakSet();

  function initVideoCard(widget) {
    if (!widget || initialized.has(widget)) return;
    initialized.add(widget);

    const facade = widget.querySelector(".mono-video-facade[data-yt-embed]");
    if (!facade) return;

    facade.addEventListener("click", () => {
      if (window.Widgetizer?.designMode) return;
      const src = facade.dataset.ytEmbed;
      if (!src) return;
      const iframe = document.createElement("iframe");
      iframe.src = src;
      iframe.title = facade.dataset.ytTitle || "YouTube video";
      iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
      iframe.allowFullscreen = true;
      facade.replaceWith(iframe);
    });
  }

  function scan() {
    document.querySelectorAll('[data-widget-type="video-card"]').forEach(initVideoCard);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scan);
  } else {
    scan();
  }

  document.addEventListener("widget:updated", (e) => {
    const widget = e.target?.closest?.('[data-widget-type="video-card"]');
    if (widget) initVideoCard(widget);
  });
})();
