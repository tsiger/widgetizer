(function () {
  "use strict";

  const initialized = new WeakSet();

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function initAudioCard(widget) {
    if (!widget || initialized.has(widget)) return;
    initialized.add(widget);

    const audio = widget.querySelector("audio");
    const playBtn = widget.querySelector(".mono-audio-play-btn");
    const range = widget.querySelector(".mono-audio-range");
    const timeEl = widget.querySelector(".mono-audio-time");
    if (!audio || !playBtn || !range || !timeEl) return;

    playBtn.addEventListener("click", () => {
      if (audio.paused) {
        audio.play().catch(() => {});
      } else {
        audio.pause();
      }
    });

    audio.addEventListener("play", () => playBtn.classList.add("is-playing"));
    audio.addEventListener("pause", () => playBtn.classList.remove("is-playing"));
    audio.addEventListener("ended", () => {
      playBtn.classList.remove("is-playing");
      range.value = "0";
    });
    audio.addEventListener("loadedmetadata", () => {
      timeEl.textContent = formatTime(audio.duration);
    });
    audio.addEventListener("timeupdate", () => {
      if (audio.duration) {
        range.value = String((audio.currentTime / audio.duration) * 100);
        timeEl.textContent = formatTime(audio.currentTime);
      }
    });

    range.addEventListener("input", () => {
      if (audio.duration) {
        audio.currentTime = (Number(range.value) / 100) * audio.duration;
      }
    });
  }

  function scan() {
    document.querySelectorAll('[data-widget-type="audio-card"]').forEach(initAudioCard);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scan);
  } else {
    scan();
  }

  document.addEventListener("widget:updated", (e) => {
    const widget = e.target?.closest?.('[data-widget-type="audio-card"]');
    if (widget) initAudioCard(widget);
  });
})();
