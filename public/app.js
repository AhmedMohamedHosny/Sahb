(() => {
  "use strict";

  const HISTORY_KEY = "sahb_recent_links_v2";
  const $ = (id) => document.getElementById(id);

  let currentMedia = null;
  let currentClientUsed = "default";
  let currentPlaylist = null;
  let activeTab = "video";
  let activePollTimer = null;

  function showToast(msg, isError = false) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("err", Boolean(isError));
    t.classList.remove("hidden");
    clearTimeout(window._sahbToast);
    window._sahbToast = setTimeout(() => t.classList.add("hidden"), 3600);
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
        badge.textContent = "● جاهز (" + (h.ytDlpVersion || "yt-dlp") + ")" + (h.hasCookies ? " • 🍪" : "") + (h.hasProxy ? " • 🌐" : "");
        badge.className = "status-pill ok";
      } else {
        const miss = [!h.ytDlpReady ? "yt-dlp" : "", !h.ffmpegReady ? "ffmpeg" : ""].filter(Boolean).join(" + ");
        badge.textContent = "⚠️ ينقص: " + miss;
        badge.className = "status-pill warn";
      }
      $("cookiesStateHint").textContent = h.hasCookies
        ? "✅ ملف cookies.txt محفوظ ومفعّل — يتجاوز تحقق يوتيوب والفيديوهات المقيدة بالعمر."
        : "لا يوجد cookies.txt حالياً — المحرك يستخدم تدوير العملاء التلقائي (android_vr / tv_embedded / ios).";

      if (h.settings) {
        $("inpProxyUrl").value = h.settings.proxy || "";
        $("chkForceIpv4").checked = h.settings.forceIpv4 !== false;
        $("chkEmbedMeta").checked = h.settings.embedMeta !== false;
      }
    } catch {
      $("engineStatusBadge").textContent = "⚠️ السيرفر غير متصل";
      $("engineStatusBadge").className = "status-pill warn";
    }
  }

  async function loadStoredFiles() {
    const listEl = $("storedFilesList");
    const box = $("storedFilesBox");
    try {
      const res = await api("/files");
      const files = res.files || [];
      if (!files.length) {
        box.classList.add("hidden");
        return;
      }
      box.classList.remove("hidden");
      listEl.innerHTML = files.map((f) =>
        '<div class="stored-row">' +
          '<div class="stored-info">' +
            '<strong>' + esc(f.title) + '</strong>' +
            '<span>' + esc(f.ext) + ' • ' + f.sizeMB + ' MB</span>' +
          '</div>' +
          '<div style="display:flex;gap:6px;">' +
            '<a class="btn-dl" href="' + esc(f.downloadUrl) + '" download>⬇ حفظ</a>' +
            '<button type="button" class="btn-danger" data-del-file="' + esc(f.jobId) + '">🗑</button>' +
          '</div>' +
        '</div>'
      ).join("");

      listEl.querySelectorAll("[data-del-file]").forEach((btn) => {
        btn.onclick = async () => {
          await api("/files/" + encodeURIComponent(btn.dataset.delFile), { method: "DELETE" });
          showToast("تم حذف الملف من السيرفر");
          loadStoredFiles();
        };
      });
    } catch {}
  }

  function saveToHistory(media) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); } catch {}
    list = list.filter((x) => x.url !== media.url);
    list.unshift({
      url: media.url,
      title: media.title,
      platform: media.platform,
      thumbnail: media.thumbnail || "",
      duration: media.duration || 0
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
    if (!list.length) { box.classList.add("hidden"); return; }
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
        if (it?.url) { $("inpUrl").value = it.url; runInspect(it.url); }
      };
    });
  }

  function renderSingleOptions() {
    if (!currentMedia) return;
    const grid = $("formatsGrid");

    if (activeTab === "video") {
      const opts = currentMedia.videoOptions || [];
      const waCard =
        '<div class="fmt-card special">' +
          '<div class="fmt-meta">' +
            '<strong>📱 جاهز للواتساب والستوري (H.264)</strong>' +
            '<div class="fmt-tags"><span class="tag-ext">MP4</span><span class="tag-size">متوافق 100% مع كل الموبايلات</span></div>' +
          '</div>' +
          '<button type="button" class="btn-dl" id="btnDlWhatsapp">⬇ تحميل</button>' +
        '</div>';

      const cards = opts.map((o, idx) =>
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

      grid.innerHTML = opts.length ? (cards + waCard) : '<div class="empty-note">لا توجد صيغ فيديو — جرّب تبويب الصوت 🎵</div>';

      $("btnDlWhatsapp")?.addEventListener("click", () => {
        startDownload({
          url: currentMedia.url,
          title: currentMedia.title,
          mode: "video",
          whatsappReady: true,
          clientUsed: currentClientUsed
        });
      });

      grid.querySelectorAll("[data-dl-video]").forEach((btn) => {
        btn.onclick = () => {
          const o = opts[Number(btn.dataset.dlVideo)];
          const embedSub = $("selEmbedSub")?.value || "";
          startDownload({
            url: currentMedia.url,
            title: currentMedia.title,
            mode: "video",
            height: o.height,
            formatId: o.formatId,
            embedSubLang: embedSub,
            clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "audio") {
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
          '<button type="button" class="btn-dl audio" data-dl-audio="' + idx + '">⬇ صوت</button>' +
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
            audioBitrate: o.bitrate,
            clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "subs") {
      const subs = currentMedia.subtitles || [];
      if (!subs.length) {
        grid.innerHTML = '<div class="empty-note">لا توجد ترجمات متاحة لهذا الفيديو على المنصة.</div>';
        return;
      }
      grid.innerHTML = subs.map((s, idx) =>
        '<div class="fmt-card">' +
          '<div class="fmt-meta">' +
            '<strong>💬 ' + esc(s.label) + '</strong>' +
            '<div class="fmt-tags"><span class="tag-ext">' + esc(s.lang.toUpperCase()) + '</span></div>' +
          '</div>' +
          '<div style="display:flex;gap:5px;">' +
            '<button type="button" class="btn-dl" data-dl-sub="' + idx + '" data-sub-fmt="srt">SRT</button>' +
            '<button type="button" class="btn-ghost" data-dl-sub="' + idx + '" data-sub-fmt="vtt">VTT</button>' +
          '</div>' +
        '</div>'
      ).join("");

      grid.querySelectorAll("[data-dl-sub]").forEach((btn) => {
        btn.onclick = () => {
          const s = subs[Number(btn.dataset.dlSub)];
          startDownload({
            url: currentMedia.url,
            title: currentMedia.title + " - " + s.lang,
            mode: "subtitle",
            subLang: s.lang,
            subFormat: btn.dataset.subFmt,
            clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "extras") {
      grid.innerHTML =
        '<div class="fmt-card">' +
          '<div class="fmt-meta">' +
            '<strong>🖼️ الصورة المصغرة بأعلى دقة (Thumbnail HD)</strong>' +
            '<div class="fmt-tags"><span class="tag-ext">JPG</span><span class="tag-size">حفظ مباشر للغلاف</span></div>' +
          '</div>' +
          '<button type="button" class="btn-dl" id="btnDlThumb">⬇ حفظ الصورة</button>' +
        '</div>' +
        '<div class="fmt-card">' +
          '<div class="fmt-meta">' +
            '<strong>🎞️ تحويل جزء من الفيديو إلى صورة متحركة (GIF)</strong>' +
            '<div class="fmt-tags"><span class="tag-ext">GIF</span><span class="tag-size">يستخدم وقت القص بالأعلى (افتراضي 6 ثوانٍ)</span></div>' +
          '</div>' +
          '<button type="button" class="btn-dl audio" id="btnDlGif">⬇ إنشاء GIF</button>' +
        '</div>';

      $("btnDlThumb").onclick = () => {
        startDownload({
          url: currentMedia.url,
          title: currentMedia.title,
          mode: "thumbnail",
          thumbnail: currentMedia.thumbnail
        });
      };
      $("btnDlGif").onclick = () => {
        startDownload({
          url: currentMedia.url,
          title: currentMedia.title,
          mode: "gif",
          clientUsed: currentClientUsed
        });
      };
    }
  }

  function renderPlaylistCard(pl) {
    currentPlaylist = pl;
    $("playlistTitle").textContent = "📂 " + pl.title + " (" + pl.count + " عنصر)";
    $("playlistSub").textContent = (pl.uploader ? ("👤 " + pl.uploader + " • ") : "") + "حدّد المقاطع المطلوبة لتحميلها كلها في ملف ZIP واحد أو افتح أي فيديو منفرداً";

    const listEl = $("playlistEntries");
    listEl.innerHTML = pl.entries.map((e, idx) =>
      '<label class="pl-row">' +
        '<input type="checkbox" class="pl-chk" data-pl-url="' + esc(e.url) + '" checked />' +
        '<span class="pl-idx">' + e.index + '</span>' +
        '<div class="pl-info">' +
          '<strong>' + esc(e.title) + '</strong>' +
          '<span>' + (e.duration ? fmtDuration(e.duration) : '') + '</span>' +
        '</div>' +
        '<button type="button" class="btn-ghost" data-pl-single="' + idx + '">تفاصيل</button>' +
      '</label>'
    ).join("");

    listEl.querySelectorAll("[data-pl-single]").forEach((btn) => {
      btn.onclick = (ev) => {
        ev.preventDefault();
        const item = pl.entries[Number(btn.dataset.plSingle)];
        if (item?.url) {
          $("inpUrl").value = item.url;
          runInspect(item.url, true);
        }
      };
    });

    $("playlistCard").classList.remove("hidden");
  }

  async function runInspect(rawUrl, forceSingle = false) {
    const url = String(rawUrl || "").trim();
    if (!url) { showToast("الصق الرابط أولاً", true); return; }

    const btn = $("btnInspect");
    btn.disabled = true;
    btn.textContent = "⏳ جاري التحليل...";
    $("inspectLoader").classList.remove("hidden");
    $("resultCard").classList.add("hidden");
    $("playlistCard").classList.add("hidden");
    $("progressBox").classList.add("hidden");

    try {
      const res = await api("/inspect", { method: "POST", body: { url, forceSingle } });

      if (res.type === "playlist" && res.playlist) {
        renderPlaylistCard(res.playlist);
        return;
      }

      currentMedia = res.media;
      currentClientUsed = res.clientUsed || "default";
      saveToHistory(currentMedia);

      $("mediaThumb").src = currentMedia.thumbnail || "";
      $("mediaThumb").classList.toggle("hidden", !currentMedia.thumbnail);
      $("mediaPlatform").textContent = currentMedia.platform || "Media";
      $("mediaDuration").textContent = currentMedia.duration > 0 ? ("⏱ " + fmtDuration(currentMedia.duration)) : "مباشر";
      $("mediaTitle").textContent = currentMedia.title;
      $("mediaUploader").textContent = currentMedia.uploader ? ("👤 " + currentMedia.uploader) : "";

      const subSel = $("selEmbedSub");
      const subs = currentMedia.subtitles || [];
      subSel.innerHTML = '<option value="">بدون دمج ترجمة</option>' +
        subs.map((s) => '<option value="' + esc(s.lang) + '">دمج: ' + esc(s.label) + '</option>').join("");
      $("embedSubWrap").classList.toggle("hidden", !subs.length);

      const chWrap = $("chaptersBar");
      const chs = currentMedia.chapters || [];
      if (chs.length) {
        chWrap.classList.remove("hidden");
        chWrap.innerHTML = '<span class="muted">📑 فصول الفيديو (اضغط لقص الفصل):</span>' +
          chs.map((c, idx) =>
            '<button type="button" class="ch-chip" data-ch-idx="' + idx + '">' + esc(c.title) + ' (' + fmtDuration(c.start) + ')</button>'
          ).join("");
        chWrap.querySelectorAll("[data-ch-idx]").forEach((b) => {
          b.onclick = () => {
            const ch = chs[Number(b.dataset.chIdx)];
            $("inpTrimStart").value = fmtDuration(ch.start);
            $("inpTrimEnd").value = ch.end > ch.start ? fmtDuration(ch.end) : "";
            showToast("✂️ تم تحديد وقت الفصل: " + ch.title);
          };
        });
      } else {
        chWrap.classList.add("hidden");
      }

      activeTab = (currentMedia.videoOptions && currentMedia.videoOptions.length) ? "video" : "audio";
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b.dataset.mtab === activeTab));
      renderSingleOptions();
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

    const startTime = $("inpTrimStart")?.value.trim() || "";
    const endTime = $("inpTrimEnd")?.value.trim() || "";
    if (payload.mode !== "batch" && (startTime || endTime)) {
      payload.startTime = startTime;
      payload.endTime = endTime;
    }

    const pBox = $("progressBox");
    pBox.classList.remove("hidden");
    $("progStage").textContent = "⏳ جاري بدء مهمة التحميل على السيرفر...";
    $("progPct").textContent = "0%";
    $("progFill").style.width = "0%";
    $("progMeta").textContent = "";
    $("progLogPre").textContent = "";
    $("manualSaveBtn").classList.add("hidden");
    pBox.scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      const { jobId } = await api("/download", { method: "POST", body: payload });

      activePollTimer = setInterval(async () => {
        try {
          const st = await api("/jobs/" + encodeURIComponent(jobId));
          if (st.logTail) $("progLogPre").textContent = st.logTail;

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
            loadStoredFiles();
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
      }, 900);
    } catch (err) {
      $("progStage").textContent = "❌ " + err.message;
      showToast(err.message, true);
    }
  }

  $("inspectForm").addEventListener("submit", (e) => { e.preventDefault(); runInspect($("inpUrl").value); });
  $("btnPasteUrl").addEventListener("click", async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) { $("inpUrl").value = txt.trim(); runInspect(txt.trim()); }
    } catch { showToast("استخدم Ctrl+V للصق الرابط"); $("inpUrl").focus(); }
  });

  document.querySelectorAll("[data-mtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.mtab;
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b === btn));
      renderSingleOptions();
    });
  });

  $("btnPlSelectAll").onclick = () => document.querySelectorAll(".pl-chk").forEach((c) => { c.checked = true; });
  $("btnPlClearAll").onclick = () => document.querySelectorAll(".pl-chk").forEach((c) => { c.checked = false; });
  $("btnPlDownloadZip").onclick = () => {
    const urls = Array.from(document.querySelectorAll(".pl-chk:checked")).map((c) => c.dataset.plUrl);
    if (!urls.length) { showToast("حدّد فيديو واحداً على الأقل", true); return; }
    startDownload({
      mode: "batch",
      urls,
      title: currentPlaylist?.title || "sahb-playlist",
      batchType: $("selPlType").value,
      height: Number($("selPlQuality").value) || 720
    });
  };

  $("btnToggleBatchBox").onclick = () => $("batchCard").classList.toggle("hidden");
  $("btnStartBatchUrls").onclick = () => {
    const urls = $("inpBatchUrls").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!urls.length) { showToast("الصق رابطاً واحداً في كل سطر أولاً", true); return; }
    startDownload({
      mode: "batch",
      urls,
      title: "sahb-batch-" + urls.length,
      batchType: $("selBatchType").value,
      height: Number($("selBatchQuality").value) || 720
    });
  };

  $("btnToggleLog").onclick = () => $("progLogPre").classList.toggle("hidden");

  $("btnOpenCookiesModal").onclick = () => $("cookiesModal").classList.remove("hidden");
  $("btnCloseCookiesModal").onclick = () => $("cookiesModal").classList.add("hidden");
  $("cookiesFileInput").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    $("inpCookiesText").value = await f.text();
  });
  $("btnSaveCookies").onclick = async () => {
    try {
      const res = await api("/cookies", { method: "POST", body: { cookies: $("inpCookiesText").value } });
      showToast(res.message || "تم الحفظ ✓");
      loadHealth();
    } catch (err) { showToast(err.message, true); }
  };
  $("btnClearCookies").onclick = async () => {
    $("inpCookiesText").value = "";
    const res = await api("/cookies", { method: "POST", body: { cookies: "" } });
    showToast(res.message || "تم الحذف");
    loadHealth();
  };
  $("btnSaveEngineSettings").onclick = async () => {
    try {
      const res = await api("/settings", {
        method: "POST",
        body: {
          proxy: $("inpProxyUrl").value.trim(),
          forceIpv4: $("chkForceIpv4").checked,
          embedMeta: $("chkEmbedMeta").checked
        }
      });
      showToast(res.message || "تم حفظ الإعدادات ✓");
      loadHealth();
    } catch (err) { showToast(err.message, true); }
  };
  $("btnUpdateEngine").onclick = async () => {
    const b = $("btnUpdateEngine");
    b.disabled = true;
    b.textContent = "⏳ جاري تحديث yt-dlp...";
    try {
      const res = await api("/update-engine", { method: "POST" });
      showToast(res.message || "تم التحديث ✓");
      loadHealth();
    } catch (err) { showToast(err.message, true); }
    finally { b.disabled = false; b.textContent = "🔄 تحديث yt-dlp لآخر إصدار"; }
  };

  loadHealth();
  renderHistory();
  loadStoredFiles();
})();
