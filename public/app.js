(() => {
  "use strict";

  const HISTORY_KEY = "sahb_recent_links_v1";
  const $ = (id) => document.getElementById(id);

  let currentMedia = null;
  let activeTab = "video";
  let activePollTimer = null;

  function showToast(msg, isError = false) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("err", Boolean(isError));
    t.classList.remove("hidden");
    clearTimeout(window._sahbToast);
    window._sahbToast = setTimeout(() => t.classList.add("hidden"), 3400);
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[m]));
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = Math.floor(s % 60);
    const mm = String(m).padStart(2, "0");
    const rr = String(r).padStart(2, "0");
    return h > 0 ? (h + ":" + mm + ":" + rr) : (mm + ":" + rr);
  }

  function fmtSize(mb, isExact = true) {
    if (mb === null || mb === undefined || isNaN(mb) || mb <= 0) return "يُحسب عند التحميل";
    return (isExact ? "" : "≈ ") + mb + " MB";
  }

  async function api(path, { method = "GET", body = null } = {}) {
    const res = await fetch("/api" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body !== null ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "تعذر إتمام الطلب (HTTP " + res.status + ")");
    return data;
  }

  async function loadHealth() {
    try {
      const h = await api("/health");
      const badge = $("engineStatusBadge");
      if (h.ytDlpReady && h.ffmpegReady) {
        badge.textContent = "● المحرك جاهز (yt-dlp + FFmpeg)" + (h.hasCookies ? " • 🍪" : "");
        badge.className = "status-pill ok";
      } else {
        const miss = [!h.ytDlpReady ? "yt-dlp" : "", !h.ffmpegReady ? "ffmpeg" : ""].filter(Boolean).join(" + ");
        badge.textContent = "⚠️ ينقص التثبيت: " + miss;
        badge.className = "status-pill warn";
      }
      $("cookiesStateHint").textContent = h.hasCookies
        ? "✅ يوجد ملف cookies.txt محفوظ حالياً ومفعّل لتجاوز قيود يوتيوب."
        : "لا يوجد ملف كوكيز محفوظ حالياً (مطلوب فقط إذا طلب يوتيوب تسجيل دخول من السيرفر).";
    } catch {
      $("engineStatusBadge").textContent = "⚠️ السيرفر غير متصل";
      $("engineStatusBadge").className = "status-pill warn";
    }
  }

  function saveToHistory(media) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); } catch {}
    list = list.filter((x) => x.url !== media.url);
    list.unshift({
      url: media.url,
      title: media.title,
      platform: media.platform,
      thumbnail: media.thumbnail,
      duration: media.duration
    });
    list = list.slice(0, 8);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch {}
    renderHistory();
  }

  function renderHistory() {
    const box = $("historyWrap");
    const listEl = $("historyList");
    let list = [];
    try { list = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); } catch {}
    if (!list.length) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    listEl.innerHTML = list.map((item, idx) =>
      '<button type="button" class="hist-item" data-hist-idx="' + idx + '">' +
        (item.thumbnail ? '<img src="' + esc(item.thumbnail) + '" alt="" />' : '<div class="hist-ph">🎬</div>') +
        '<div class="hist-info">' +
          '<strong>' + esc(item.title) + '</strong>' +
          '<span>' + esc(item.platform) + ' • ' + fmtDuration(item.duration) + '</span>' +
        '</div>' +
      '</button>'
    ).join("");

    listEl.querySelectorAll("[data-hist-idx]").forEach((btn) => {
      btn.onclick = () => {
        const it = list[Number(btn.dataset.histIdx)];
        if (it?.url) {
          $("inpUrl").value = it.url;
          runInspect(it.url);
        }
      };
    });
  }

  function renderOptions() {
    if (!currentMedia) return;
    const grid = $("formatsGrid");

    if (activeTab === "video") {
      const opts = currentMedia.videoOptions || [];
      if (!opts.length) {
        grid.innerHTML = '<div class="empty-note">لا توجد صيغ فيديو متاحة لهذا الرابط — جرّب تبويب الصوت فقط 🎵</div>';
        return;
      }
      grid.innerHTML = opts.map((o, idx) =>
        '<div class="fmt-card">' +
          '<div class="fmt-meta">' +
            '<strong>' + esc(o.label) + '</strong>' +
            '<div class="fmt-tags">' +
              '<span class="tag-ext">MP4</span>' +
              (o.fps >= 50 ? '<span class="tag-fps">' + o.fps + 'fps</span>' : '') +
              '<span class="tag-size">💾 ' + fmtSize(o.sizeMB, o.sizeExact) + '</span>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="btn-dl" data-dl-video="' + idx + '">⬇ تحميل</button>' +
        '</div>'
      ).join("");

      grid.querySelectorAll("[data-dl-video]").forEach((btn) => {
        btn.onclick = () => {
          const o = opts[Number(btn.dataset.dlVideo)];
          startDownload({
            url: currentMedia.url,
            title: currentMedia.title,
            mode: "video",
            height: o.height,
            formatId: o.formatId
          });
        };
      });
    } else {
      const opts = currentMedia.audioOptions || [];
      grid.innerHTML = opts.map((o, idx) =>
        '<div class="fmt-card">' +
          '<div class="fmt-meta">' +
            '<strong>🎵 ' + esc(o.label) + '</strong>' +
            '<div class="fmt-tags">' +
              '<span class="tag-ext">' + esc(o.format.toUpperCase()) + '</span>' +
              '<span class="tag-size">💾 ' + fmtSize(o.sizeMB, false) + '</span>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="btn-dl audio" data-dl-audio="' + idx + '">⬇ تحميل الصوت</button>' +
        '</div>'
      ).join("");

      grid.querySelectorAll("[data-dl-audio]").forEach((btn) => {
        btn.onclick = () => {
          const o = opts[Number(btn.dataset.dlAudio)];
          startDownload({
            url: currentMedia.url,
            title: currentMedia.title,
            mode: "audio",
            audioFormat: o.format,
            audioBitrate: o.bitrate
          });
        };
      });
    }
  }

  async function runInspect(rawUrl) {
    const url = String(rawUrl || "").trim();
    if (!url) {
      showToast("الصق رابط الفيديو أو الصوت أولاً", true);
      return;
    }

    const btn = $("btnInspect");
    btn.disabled = true;
    btn.textContent = "⏳ جاري التحليل...";
    $("inspectLoader").classList.remove("hidden");
    $("resultCard").classList.add("hidden");
    $("progressBox").classList.add("hidden");

    try {
      const res = await api("/inspect", { method: "POST", body: { url } });
      currentMedia = res.media;
      saveToHistory(currentMedia);

      $("mediaThumb").src = currentMedia.thumbnail || "";
      $("mediaThumb").classList.toggle("hidden", !currentMedia.thumbnail);
      $("mediaPlatform").textContent = currentMedia.platform || "Media";
      $("mediaDuration").textContent = currentMedia.duration > 0 ? ("⏱ " + fmtDuration(currentMedia.duration)) : "بث / غير محدد";
      $("mediaTitle").textContent = currentMedia.title;
      $("mediaUploader").textContent = currentMedia.uploader ? ("👤 " + currentMedia.uploader) : "";

      activeTab = (currentMedia.videoOptions && currentMedia.videoOptions.length) ? "video" : "audio";
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b.dataset.mtab === activeTab));

      renderOptions();
      $("resultCard").classList.remove("hidden");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "تحليل الرابط 🔍";
      $("inspectLoader").classList.add("hidden");
    }
  }

  async function startDownload(payload) {
    clearInterval(activePollTimer);

    const startTime = $("inpTrimStart").value.trim();
    const endTime = $("inpTrimEnd").value.trim();
    if (startTime || endTime) {
      payload.startTime = startTime;
      payload.endTime = endTime;
    }

    const pBox = $("progressBox");
    pBox.classList.remove("hidden");
    $("progStage").textContent = "⏳ جاري بدء مهمة التحميل على السيرفر...";
    $("progPct").textContent = "0%";
    $("progFill").style.width = "0%";
    $("progMeta").textContent = "";
    $("manualSaveBtn").classList.add("hidden");
    pBox.scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      const { jobId } = await api("/download", { method: "POST", body: payload });

      activePollTimer = setInterval(async () => {
        try {
          const st = await api("/jobs/" + encodeURIComponent(jobId));
          if (st.status === "running") {
            $("progStage").textContent = st.stage || "⬇️ جاري التحميل...";
            $("progPct").textContent = (st.percent || 0) + "%";
            $("progFill").style.width = (st.percent || 0) + "%";
            const bits = [];
            if (st.speed) bits.push("السرعة: " + st.speed);
            if (st.eta) bits.push("المتبقي: " + st.eta);
            $("progMeta").textContent = bits.join(" • ");
          } else if (st.status === "done") {
            clearInterval(activePollTimer);
            $("progStage").textContent = "✅ اكتمل التجهيز (" + (st.sizeMB || 0) + " MB) — بدأ الحفظ تلقائياً!";
            $("progPct").textContent = "100%";
            $("progFill").style.width = "100%";
            const dlBtn = $("manualSaveBtn");
            dlBtn.href = st.downloadUrl;
            dlBtn.classList.remove("hidden");
            showToast("تم تجهيز الملف بنجاح ✓");
            const a = document.createElement("a");
            a.href = st.downloadUrl;
            a.download = "";
            document.body.appendChild(a);
            a.click();
            a.remove();
          } else if (st.status === "error") {
            clearInterval(activePollTimer);
            $("progStage").textContent = "❌ " + (st.error || "فشل التحميل");
            showToast(st.error || "تعذر إكمال التحميل", true);
          }
        } catch (pollErr) {
          clearInterval(activePollTimer);
          $("progStage").textContent = "❌ " + pollErr.message;
          showToast(pollErr.message, true);
        }
      }, 850);
    } catch (err) {
      $("progStage").textContent = "❌ " + err.message;
      showToast(err.message, true);
    }
  }

  $("inspectForm").addEventListener("submit", (e) => {
    e.preventDefault();
    runInspect($("inpUrl").value);
  });

  $("btnPasteUrl").addEventListener("click", async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        $("inpUrl").value = txt.trim();
        runInspect(txt.trim());
      }
    } catch {
      showToast("استخدم Ctrl+V للصق الرابط داخل الخانة");
      $("inpUrl").focus();
    }
  });

  document.querySelectorAll("[data-mtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.mtab;
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b === btn));
      renderOptions();
    });
  });

  $("btnOpenCookiesModal").addEventListener("click", () => $("cookiesModal").classList.remove("hidden"));
  $("btnCloseCookiesModal").addEventListener("click", () => $("cookiesModal").classList.add("hidden"));
  $("cookiesFileInput").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    $("inpCookiesText").value = await f.text();
  });
  $("btnSaveCookies").addEventListener("click", async () => {
    try {
      const res = await api("/cookies", { method: "POST", body: { cookies: $("inpCookiesText").value } });
      showToast(res.message || "تم الحفظ ✓");
      $("cookiesModal").classList.add("hidden");
      loadHealth();
    } catch (err) { showToast(err.message, true); }
  });
  $("btnClearCookies").addEventListener("click", async () => {
    $("inpCookiesText").value = "";
    const res = await api("/cookies", { method: "POST", body: { cookies: "" } });
    showToast(res.message || "تم المسح");
    loadHealth();
  });

  loadHealth();
  renderHistory();
})();
