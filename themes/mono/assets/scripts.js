/**
 * Mono Theme Runtime (Bare Essentials)
 * - Share Sheet + Offline QR Code SVG/PNG Generator
 * - Click-to-Copy with Toast feedback
 * - Client-side vCard (.vcf) Generator
 * - Photo Lightbox
 */
(function () {
  "use strict";

  const body = document.body;
  if (!body) return;

  let toastTimer = null;
  function showToast(message) {
    const toast = document.getElementById("mono-toast");
    if (!toast || !message) return;
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2200);
  }

  /* Compact ISO/IEC 18004 Byte-Mode QR Code Encoder (ECC Level L, V1-V8) */
  const QR = (function () {
    const GF_EXP = new Uint8Array(512);
    const GF_LOG = new Uint8Array(256);
    for (let i = 0, x = 1; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

    function gfMul(a, b) {
      return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
    }

    function rsGenPoly(degree) {
      let poly = [1];
      for (let i = 0; i < degree; i++) {
        const next = new Array(poly.length + 1).fill(0);
        const factor = GF_EXP[i];
        for (let j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], factor);
        }
        poly = next;
      }
      return poly;
    }

    function rsRemainder(data, ecCount) {
      const gen = rsGenPoly(ecCount);
      const res = new Uint8Array(ecCount);
      for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ res[0];
        res.copyWithin(0, 1);
        res[ecCount - 1] = 0;
        if (factor !== 0) {
          for (let j = 0; j < ecCount; j++) {
            res[j] ^= gfMul(gen[j + 1], factor);
          }
        }
      }
      return res;
    }

    const VERSIONS = {
      1: { total: 26, ec: 7, blocks: 1, align: [] },
      2: { total: 44, ec: 10, blocks: 1, align: [6, 18] },
      3: { total: 70, ec: 15, blocks: 1, align: [6, 22] },
      4: { total: 100, ec: 20, blocks: 1, align: [6, 26] },
      5: { total: 134, ec: 26, blocks: 1, align: [6, 30] },
      6: { total: 172, ec: 18, blocks: 2, align: [6, 34] },
      7: { total: 196, ec: 20, blocks: 2, align: [6, 22, 38] },
      8: { total: 242, ec: 24, blocks: 2, align: [6, 24, 42] },
    };

    function encode(text) {
      const bytes = new TextEncoder().encode(text);
      let version = 1;
      for (let v = 1; v <= 8; v++) {
        const spec = VERSIONS[v];
        const dataCap = spec.total - spec.ec * spec.blocks;
        if (bytes.length + 2 <= dataCap) {
          version = v;
          break;
        }
        if (v === 8) version = 8;
      }

      const spec = VERSIONS[version];
      const dataCap = spec.total - spec.ec * spec.blocks;
      const clamped = bytes.slice(0, Math.max(0, dataCap - 2));

      const bits = [];
      const pushBits = (val, len) => {
        for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
      };
      pushBits(0b0100, 4);
      pushBits(clamped.length, 8);
      for (let i = 0; i < clamped.length; i++) pushBits(clamped[i], 8);
      const maxBits = dataCap * 8;
      for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
      while (bits.length % 8 !== 0) bits.push(0);
      const padBytes = [0xec, 0x11];
      let padIdx = 0;
      while (bits.length < maxBits) pushBits(padBytes[padIdx++ % 2], 8);

      const dataWords = new Uint8Array(dataCap);
      for (let i = 0; i < dataCap; i++) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
        dataWords[i] = b;
      }

      const blockSize = Math.floor(dataCap / spec.blocks);
      const dataBlocks = [];
      const ecBlocks = [];
      for (let b = 0; b < spec.blocks; b++) {
        const slice = dataWords.slice(b * blockSize, (b + 1) * blockSize);
        dataBlocks.push(slice);
        ecBlocks.push(rsRemainder(slice, spec.ec));
      }

      const codewords = [];
      for (let i = 0; i < blockSize; i++) {
        for (let b = 0; b < spec.blocks; b++) codewords.push(dataBlocks[b][i]);
      }
      for (let i = 0; i < spec.ec; i++) {
        for (let b = 0; b < spec.blocks; b++) codewords.push(ecBlocks[b][i]);
      }

      const size = version * 4 + 17;
      const modules = Array.from({ length: size }, () => new Uint8Array(size));
      const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
      const setFunc = (r, c, val) => {
        if (r < 0 || r >= size || c < 0 || c >= size) return;
        modules[r][c] = val ? 1 : 0;
        isFunc[r][c] = 1;
      };

      const drawFinder = (tr, tc) => {
        for (let dr = -1; dr <= 7; dr++) {
          for (let dc = -1; dc <= 7; dc++) {
            const r = tr + dr;
            const c = tc + dc;
            if (r < 0 || r >= size || c < 0 || c >= size) continue;
            const on =
              dr >= 0 &&
              dr <= 6 &&
              dc >= 0 &&
              dc <= 6 &&
              (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
            setFunc(r, c, on);
          }
        }
      };
      drawFinder(0, 0);
      drawFinder(0, size - 7);
      drawFinder(size - 7, 0);

      for (let i = 8; i < size - 8; i++) {
        setFunc(6, i, i % 2 === 0);
        setFunc(i, 6, i % 2 === 0);
      }

      if (spec.align.length > 0) {
        for (const ar of spec.align) {
          for (const ac of spec.align) {
            if (isFunc[ar][ac]) continue;
            for (let dr = -2; dr <= 2; dr++) {
              for (let dc = -2; dc <= 2; dc++) {
                setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
              }
            }
          }
        }
      }

      for (let i = 0; i < 9; i++) {
        if (i !== 6) {
          setFunc(8, i, 0);
          setFunc(i, 8, 0);
        }
      }
      for (let i = 0; i < 8; i++) {
        setFunc(8, size - 1 - i, 0);
        setFunc(size - 1 - i, 8, 0);
      }
      setFunc(size - 8, 8, 1);

      if (version >= 7) {
        let rem = version;
        for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
        const vbits = (version << 12) | rem;
        for (let i = 0; i < 18; i++) {
          const bit = (vbits >>> i) & 1;
          const a = size - 11 + (i % 3);
          const b = Math.floor(i / 3);
          setFunc(a, b, bit);
          setFunc(b, a, bit);
        }
      }

      let bitIdx = 0;
      const totalBits = codewords.length * 8;
      let upward = true;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let vert = 0; vert < size; vert++) {
          const r = upward ? size - 1 - vert : vert;
          for (let j = 0; j < 2; j++) {
            const c = right - j;
            if (isFunc[r][c]) continue;
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            if ((r + c) % 2 === 0) bit ^= 1;
            modules[r][c] = bit;
          }
        }
        upward = !upward;
      }

      const fmt = 0x77c4;
      for (let i = 0; i <= 5; i++) modules[8][i] = (fmt >>> (14 - i)) & 1;
      modules[8][7] = (fmt >>> 8) & 1;
      modules[8][8] = (fmt >>> 7) & 1;
      modules[7][8] = (fmt >>> 6) & 1;
      for (let i = 9; i < 15; i++) modules[14 - i][8] = (fmt >>> (14 - i)) & 1;
      for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (fmt >>> i) & 1;
      for (let i = 0; i < 7; i++) modules[size - 7 + i][8] = (fmt >>> (14 - i)) & 1;

      return { size, modules };
    }

    function toSvg(text) {
      const { size, modules } = encode(text);
      const quiet = 2;
      const total = size + quiet * 2;
      let d = "";
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (modules[r][c]) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#0f172a"/></svg>`;
    }

    return { encode, toSvg };
  })();

  function initShareModal() {
    const modal = document.getElementById("mono-share-modal");
    if (!modal) return;

    const qrHost = modal.querySelector("[data-mono-qr]");
    const urlText = modal.querySelector("[data-mono-share-url]");
    const copyBtn = modal.querySelector("[data-mono-copy-url]");
    const downloadBtn = modal.querySelector("[data-mono-download-qr]");
    const nativeBtn = modal.querySelector("[data-mono-native-share]");
    let lastTrigger = null;

    function currentShareUrl() {
      const canonical = document.querySelector('link[rel="canonical"]');
      if (canonical && canonical.href && /^https?:\/\//i.test(canonical.href)) return canonical.href;
      return window.location.href;
    }

    function openModal(trigger) {
      lastTrigger = trigger || document.activeElement;
      const url = currentShareUrl();
      if (urlText) urlText.textContent = url;
      if (qrHost) qrHost.innerHTML = QR.toSvg(url);
      if (nativeBtn) nativeBtn.hidden = typeof navigator.share !== "function";
      modal.hidden = false;
      modal.querySelector("[data-modal-close]")?.focus();
    }

    function closeModal() {
      modal.hidden = true;
      lastTrigger?.focus?.();
    }

    document.addEventListener("click", (e) => {
      const trigger = e.target.closest("[data-mono-share-open]");
      if (trigger) {
        e.preventDefault();
        openModal(trigger);
        return;
      }
      if (e.target.closest("#mono-share-modal [data-modal-close]")) {
        e.preventDefault();
        closeModal();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !modal.hidden) closeModal();
    });

    copyBtn?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(currentShareUrl());
      } catch {
        // ignore
      }
      showToast(body.dataset.tCopied || "Copied!");
    });

    nativeBtn?.addEventListener("click", async () => {
      if (typeof navigator.share !== "function") return;
      try {
        await navigator.share({ title: document.title, url: currentShareUrl() });
      } catch {
        // cancelled
      }
    });

    downloadBtn?.addEventListener("click", () => {
      const { size, modules } = QR.encode(currentShareUrl());
      const scale = 12;
      const quiet = 3;
      const dim = (size + quiet * 2) * scale;
      const canvas = document.createElement("canvas");
      canvas.width = dim;
      canvas.height = dim;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, dim, dim);
      ctx.fillStyle = "#0f172a";
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (modules[r][c]) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = "qr-code.png";
      a.click();
    });
  }

  function initCopyButtons() {
    document.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-copy-value]");
      if (!btn || window.Widgetizer?.designMode) return;
      e.preventDefault();
      const value = btn.dataset.copyValue || "";
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        // ignore
      }
      btn.classList.add("is-copied");
      showToast(btn.dataset.copyToast || body.dataset.tCopied || "Copied!");
      setTimeout(() => btn.classList.remove("is-copied"), 1800);
    });
  }

  function initVCardButtons() {
    const vcardEscape = (str) =>
      String(str || "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");

    document.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vcard-name]");
      if (!btn || window.Widgetizer?.designMode) return;
      e.preventDefault();

      const name = btn.dataset.vcardName || document.title || "Contact";
      const lines = ["BEGIN:VCARD", "VERSION:3.0", `FN:${vcardEscape(name)}`];
      if (btn.dataset.vcardOrg) lines.push(`ORG:${vcardEscape(btn.dataset.vcardOrg)}`);
      if (btn.dataset.vcardRole) lines.push(`TITLE:${vcardEscape(btn.dataset.vcardRole)}`);
      if (btn.dataset.vcardPhone) lines.push(`TEL;TYPE=CELL:${btn.dataset.vcardPhone.replace(/[^\d+]/g, "")}`);
      if (btn.dataset.vcardEmail) lines.push(`EMAIL;TYPE=INTERNET:${vcardEscape(btn.dataset.vcardEmail)}`);
      lines.push(`URL:${btn.dataset.vcardUrl || window.location.href}`);
      if (btn.dataset.vcardAddress) lines.push(`ADR;TYPE=WORK:;;${vcardEscape(btn.dataset.vcardAddress)};;;;`);
      lines.push("END:VCARD");

      const blob = new Blob([lines.join("\r\n")], { type: "text/vcard;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "contact"}.vcf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      showToast(body.dataset.tVcardSaved || "Contact card downloaded");
    });
  }

  function initLightbox() {
    let overlay = null;
    let imgEl = null;
    let items = [];
    let current = 0;

    function ensureOverlay() {
      if (overlay) return;
      overlay = document.createElement("div");
      overlay.className = "mono-lightbox";
      overlay.hidden = true;
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", body.dataset.tLightboxPreview || "Image preview");
      overlay.innerHTML = `
        <button type="button" class="mono-lightbox-close" aria-label="${body.dataset.tLightboxClose || "Close"}">&times;</button>
        <button type="button" class="mono-lightbox-prev" aria-label="${body.dataset.tLightboxPrevious || "Previous"}">&#8249;</button>
        <img class="mono-lightbox-img" alt="" />
        <button type="button" class="mono-lightbox-next" aria-label="${body.dataset.tLightboxNext || "Next"}">&#8250;</button>
      `;
      imgEl = overlay.querySelector(".mono-lightbox-img");
      overlay.querySelector(".mono-lightbox-close").addEventListener("click", close);
      overlay.querySelector(".mono-lightbox-prev").addEventListener("click", () => show(current - 1));
      overlay.querySelector(".mono-lightbox-next").addEventListener("click", () => show(current + 1));
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
      document.body.appendChild(overlay);
    }

    function show(idx) {
      if (!items.length) return;
      current = (idx + items.length) % items.length;
      imgEl.src = items[current].src;
      imgEl.alt = items[current].alt || "";
      overlay.querySelector(".mono-lightbox-prev").hidden = items.length < 2;
      overlay.querySelector(".mono-lightbox-next").hidden = items.length < 2;
    }

    function close() {
      if (overlay) overlay.hidden = true;
    }

    document.addEventListener("click", (e) => {
      const trigger = e.target.closest("[data-mono-lightbox]");
      if (!trigger || window.Widgetizer?.designMode) return;
      e.preventDefault();
      const group = trigger.closest("[data-widget-id]") || document;
      const triggers = Array.from(group.querySelectorAll("[data-mono-lightbox]"));
      items = triggers.map((el) => ({ src: el.dataset.monoLightbox, alt: el.dataset.monoLightboxAlt || "" }));
      ensureOverlay();
      show(triggers.indexOf(trigger));
      overlay.hidden = false;
    });

    document.addEventListener("keydown", (e) => {
      if (!overlay || overlay.hidden) return;
      if (e.key === "Escape") close();
      if (e.key === "ArrowLeft") show(current - 1);
      if (e.key === "ArrowRight") show(current + 1);
    });
  }

  initShareModal();
  initCopyButtons();
  initVCardButtons();
  initLightbox();
})();
