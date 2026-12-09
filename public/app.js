(() => {
  "use strict";

  const HISTORY_KEY = "sahb_recent_links_v4";
  const STATS_KEY = "sahb_user_stats_v1";
  const THEME_KEY = "sahb_theme_v1";
  const $ = (id) => document.getElementById(id);

  let currentMedia = null;
  let currentClientUsed = "default";
  let currentPlaylist = null;
  let activeTab = "video";
  let activePollTimer = null;
  let lastDownloadUrl = "";

  // --- Theme ---
  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem(THEME_KEY, t);
    $("btnToggleTheme").textContent = t === "light" ? "🌙" : "☀️";
  }
  applyTheme(localStorage.getItem(THEME_KEY) || "dark");
  $("btnToggleTheme").onclick = () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "light" ? "dark" : "light");
  };

  // --- User Stats ---
  function loadStats() {
    let st = { count: 0, mb: 0 };
    try { st = JSON.parse(localStorage.getItem(STATS_KEY) || "null") || st; } catch {}
    $("statDlCount").textContent = String(st.count || 0);
    $("statDlMb").textContent = Number(st.mb || 0).toFixed(1) + " MB";
    return st;
  }
  function addDownloadStat(sizeMB) {
    const st = loadStats();
    st.count = (Number(st.count) || 0) + 1;
    st.mb = Number(((Number(st.mb) || 0) + (Number(sizeMB) || 0)).toFixed(2));
    try { localStorage.setItem(STATS_KEY, JSON.stringify(st)); } catch {}
    loadStats();
  }

  function showToast(msg, isError = false) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("err", Boolean(isError));
    t.classList.remove("hidden");
    clearTimeout(window._sahbToast);
    window._sahbToast = setTimeout(() => t.classList.add("hidden"), 4200);
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[m]));
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const mm = String(m).padStart(2, "0");
    const rr = String(r).padStart(2, "0");
    return h > 0 ? (h + ":" + mm + ":" + rr) : (mm + ":" + rr);
  }

  function parseSec(str) {
    const p = String(str || "").trim().split(":").map(Number);
    if (!p.length || p.some(isNaN)) return 0;
    if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
    if (p.length === 2) return p[0] * 60 + p[1];
    return p[0] || 0;
  }

  function fmtSize(mb, isExact = true) {
    if (mb === null || mb === undefined || isNaN(mb) || mb <= 0) return "يُحسب عند التحميل";
    return (isExact ? "" : "≈ ") + mb + " MB";
  }

  function detectPlatform(val) {
    const s = String(val || "").toLowerCase();
    if (/youtube\.com|youtu\.be/.test(s)) return { key: "youtube", name: "YouTube", icon: "▶️", color: "#dc2626" };
    if (/facebook\.com|fb\.watch/.test(s)) return { key: "facebook", name: "Facebook", icon: "📘", color: "#2563eb" };
    if (/tiktok\.com/.test(s)) return { key: "tiktok", name: "TikTok", icon: "🎵", color: "#db2777" };
    if (/instagram\.com/.test(s)) return { key: "instagram", name: "Instagram", icon: "📸", color: "#ea580c" };
    if (/twitter\.com|x\.com/.test(s)) return { key: "x", name: "X", icon: "✖️", color: "#475569" };
    if (/soundcloud\.com/.test(s)) return { key: "soundcloud", name: "SoundCloud", icon: "☁️", color: "#d97706" };
    return null;
  }

  function syncUrlInputBadge() {
    const val = $("inpUrl").value.trim();
    $("btnClearInput").classList.toggle("hidden", !val);
    const plat = detectPlatform(val);
    const tag = $("detectedPlatformTag");
    document.querySelectorAll(".plat-pill").forEach((p) => p.classList.toggle("active", Boolean(plat && p.dataset.plat === plat.key)));
    if (plat) {
      tag.textContent = plat.icon + " " + plat.name;
      tag.style.background = plat.color;
      tag.classList.remove("hidden");
    } else {
      tag.classList.add("hidden");
    }
  }
  $("inpUrl").addEventListener("input", syncUrlInputBadge);
  $("btnClearInput").onclick = () => { $("inpUrl").value = ""; syncUrlInputBadge(); $("inpUrl").focus(); };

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
        badge.textContent = "● جاهز (" + (h.ytDlpVersion || "yt-dlp") + ")" + (h.hasCookies ? " • 🍪" : "");
        badge.className = "status-pill ok";
      } else {
        const miss = [!h.ytDlpReady ? "yt-dlp" : "", !h.ffmpegReady ? "ffmpeg" : ""].filter(Boolean).join(" + ");
        badge.textContent = "⚠️ ينقص: " + miss;
        badge.className = "status-pill warn";
      }
      const ci = h.cookiesInfo || {};
      $("cookiesStateHint").textContent = ci.present
        ? ("✅ محفوظ (" + ci.ytLines + " سطر يوتيوب) — آخر تحديث: " + new Date(ci.updatedAt).toLocaleString("ar-EG"))
        : "لا يوجد cookies.txt حالياً — اتبع الخطوات الأربعة بالأسفل لتفعيل يوتيوب بدون قيود.";

      if (h.settings) {
        $("inpProxyUrl").value = h.settings.proxy || "";
        $("chkForceIpv4").checked = h.settings.forceIpv4 !== false;
        $("chkEmbedMeta").checked = h.settings.embedMeta !== false;
        $("chkPublicFallback").checked = h.settings.usePublicFallback !== false;
      }
    } catch {
      $("engineStatusBadge").textContent = "⚠️ السيرفر غير متصل";
      $("engineStatusBadge").className = "status-pill warn";
    }
  }

  // --- Visual Dual-Range Trim Slider ---
  function setupVisualTrimmer(totalDur) {
    const card = $("visualTrimCard");
    const rStart = $("rngTrimStart");
    const rEnd = $("rngTrimEnd");
    const iStart = $("inpTrimStart");
    const iEnd = $("inpTrimEnd");
    const fill = $("dualRangeFill");
    const durBadge = $("trimDurationBadge");

    iStart.value = "";
    iEnd.value = "";

    if (!totalDur || totalDur < 5) {
      $("dualRangeWrap").classList.add("hidden");
      durBadge.textContent = "اكتب الوقت يدوياً إذا أردت القص";
      return;
    }

    $("dualRangeWrap").classList.remove("hidden");
    rStart.max = String(totalDur);
    rEnd.max = String(totalDur);
    rStart.value = "0";
    rEnd.value = String(totalDur);

    const refreshFill = (syncInputs = false) => {
      let s = Number(rStart.value);
      let e = Number(rEnd.value);
      if (s > e - 2) { s = Math.max(0, e - 2); rStart.value = String(s); }
      const leftPct = (s / totalDur) * 100;
      const rightPct = 100 - (e / totalDur) * 100;
      fill.style.left = leftPct + "%";
      fill.style.right = rightPct + "%";

      if (s === 0 && e === totalDur) {
        durBadge.textContent = "المقطع بالكامل (" + fmtDuration(totalDur) + ")";
        if (syncInputs) { iStart.value = ""; iEnd.value = ""; }
      } else {
        durBadge.textContent = "مدة الجزء: " + fmtDuration(e - s);
        if (syncInputs) { iStart.value = fmtDuration(s); iEnd.value = fmtDuration(e); }
      }
    };

    rStart.oninput = () => refreshFill(true);
    rEnd.oninput = () => refreshFill(true);
    iStart.onchange = () => {
      const s = Math.max(0, Math.min(totalDur - 2, parseSec(iStart.value)));
      rStart.value = String(s);
      refreshFill(false);
    };
    iEnd.onchange = () => {
      const e = iEnd.value.trim() ? Math.max(2, Math.min(totalDur, parseSec(iEnd.value))) : totalDur;
      rEnd.value = String(e);
      refreshFill(false);
    };

    $("btnQuick30s").onclick = () => { rStart.value = "0"; rEnd.value = String(Math.min(30, totalDur)); refreshFill(true); };
    $("btnQuick60s").onclick = () => { rStart.value = "0"; rEnd.value = String(Math.min(60, totalDur)); refreshFill(true); };
    $("btnResetTrim").onclick = () => { rStart.value = "0"; rEnd.value = String(totalDur); refreshFill(true); };
    refreshFill(true);
    card.classList.remove("hidden");
  }

  async function loadStoredFiles() {
    const listEl = $("storedFilesList");
    const box = $("storedFilesBox");
    try {
      const res = await api("/files");
      const files = res.files || [];
      if (!files.length) { box.classList.add("hidden"); return; }
      box.classList.remove("hidden");
      listEl.innerHTML = files.map((f) =>
        '<div class="stored-row">' +
          '<div class="stored-info"><strong>' + esc(f.title) + '</strong><span>' + esc(f.ext) + ' • ' + f.sizeMB + ' MB</span></div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button type="button" class="btn-ghost" data-qr-url="' + esc(f.downloadUrl) + '">📱 QR</button>' +
            '<a class="btn-dl" href="' + esc(f.downloadUrl) + '" download>⬇ حفظ</a>' +
            '<button type="button" class="btn-danger" data-del-file="' + esc(f.jobId) + '">🗑</button>' +
          '</div>' +
        '</div>'
      ).join("");
      listEl.querySelectorAll("[data-qr-url]").forEach((btn) => {
        btn.onclick = () => openQrModal(location.origin + btn.dataset.qrUrl);
      });
      listEl.querySelectorAll("[data-del-file]").forEach((btn) => {
        btn.onclick = async () => {
          await api("/files/" + encodeURIComponent(btn.dataset.delFile), { method: "DELETE" });
          showToast("تم حذف الملف");
          loadStoredFiles();
        };
      });
    } catch {}
  }

  function openQrModal(fullUrl) {
    $("qrImg").src = "https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=6&data=" + encodeURIComponent(fullUrl);
    $("qrModal").classList.remove("hidden");
  }
  $("btnCloseQrModal").onclick = () => $("qrModal").classList.add("hidden");
  $("btnShowQrTransfer").onclick = () => { if (lastDownloadUrl) openQrModal(location.origin + lastDownloadUrl); };

  function saveToHistory(media) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); } catch {}
    list = list.filter((x) => x.url !== media.url);
    list.unshift({ url: media.url, title: media.title, platform: media.platform, thumbnail: media.thumbnail || "", duration: media.duration || 0 });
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
        '<div class="hist-info"><strong>' + esc(item.title) + '</strong><span>' + esc(item.platform) + ' • ' + fmtDuration(item.duration) + '</span></div>' +
      '</button>'
    ).join("");
    listEl.querySelectorAll("[data-hist-idx]").forEach((btn) => {
      btn.onclick = () => {
        const it = list[Number(btn.dataset.histIdx)];
        if (it?.url) { $("inpUrl").value = it.url; syncUrlInputBadge(); handleUrlOrSearch(it.url); }
      };
    });
  }

  function getFxPayload() {
    return {
      customFilename: $("inpCustomName")?.value.trim() || "",
      audioBoostDb: Number($("selAudioBoost")?.value || 0),
      speed: Number($("selAudioSpeed")?.value || 1),
      voiceClean: Boolean($("chkVoiceClean")?.checked),
      muteVideo: Boolean($("chkMuteVideo")?.checked)
    };
  }

  function renderSingleOptions() {
    if (!currentMedia) return;
    const grid = $("formatsGrid");

    if (activeTab === "video") {
      const opts = currentMedia.videoOptions || [];
      const waRef = opts.find((x) => x.height <= 720) || opts[0] || {};
      const waCard =
        '<div class="fmt-card special">' +
          '<div class="fmt-meta">' +
            '<strong>📱 جاهز للواتساب والستوري (H.264)</strong>' +
            '<div class="fmt-tags"><span class="tag-ext">MP4</span><span class="tag-size">متوافق 100% مع كل الهواتف</span></div>' +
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
          ...getFxPayload(),
          url: currentMedia.url, title: currentMedia.title, mode: "video",
          whatsappReady: true, clientUsed: currentClientUsed,
          directVideoUrl: waRef.directVideoUrl || "", directAudioUrl: waRef.directAudioUrl || ""
        });
      });

      grid.querySelectorAll("[data-dl-video]").forEach((btn) => {
        btn.onclick = () => {
          const o = opts[Number(btn.dataset.dlVideo)];
          startDownload({
            ...getFxPayload(),
            url: currentMedia.url, title: currentMedia.title, mode: "video",
            height: o.height, formatId: o.formatId,
            directVideoUrl: o.directVideoUrl || "", directAudioUrl: o.directAudioUrl || "",
            embedSubLang: $("selEmbedSub")?.value || "", clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "audio") {
      const opts = currentMedia.audioOptions || [];
      grid.innerHTML = opts.map((o, idx) =>
        '<div class="fmt-card">' +
          '<div class="fmt-meta">' +
            '<strong>🎵 ' + esc(o.label) + '</strong>' +
            '<div class="fmt-tags"><span class="tag-ext">' + esc(o.format.toUpperCase()) + '</span><span class="tag-size">💾 ' + fmtSize(o.sizeMB, false) + '</span></div>' +
          '</div>' +
          '<button type="button" class="btn-dl audio" data-dl-audio="' + idx + '">⬇ صوت</button>' +
        '</div>'
      ).join("");

      grid.querySelectorAll("[data-dl-audio]").forEach((btn) => {
        btn.onclick = () => {
          const o = opts[Number(btn.dataset.dlAudio)];
          startDownload({
            ...getFxPayload(),
            url: currentMedia.url, title: currentMedia.title, mode: "audio",
            audioFormat: o.format, audioBitrate: o.bitrate,
            directAudioUrl: o.directAudioUrl || "", clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "subs") {
      const subs = currentMedia.subtitles || [];
      if (!subs.length) {
        grid.innerHTML = '<div class="empty-note">لا توجد ترجمات متاحة لهذا الفيديو.</div>';
        return;
      }
      grid.innerHTML = subs.map((s, idx) =>
        '<div class="fmt-card">' +
          '<div class="fmt-meta"><strong>💬 ' + esc(s.label) + '</strong><div class="fmt-tags"><span class="tag-ext">' + esc(s.lang.toUpperCase()) + '</span></div></div>' +
          '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
            '<button type="button" class="btn-dl audio" data-read-sub="' + idx + '">📜 قراءة</button>' +
            '<button type="button" class="btn-dl" data-dl-sub="' + idx + '" data-sub-fmt="srt">SRT</button>' +
          '</div>' +
        '</div>'
      ).join("");

      grid.querySelectorAll("[data-read-sub]").forEach((btn) => {
        btn.onclick = async () => {
          const s = subs[Number(btn.dataset.readSub)];
          btn.disabled = true; btn.textContent = "⏳...";
          try {
            const res = await api("/transcript", { method: "POST", body: { url: currentMedia.url, lang: s.lang, directSubUrl: s.directSubUrl || "" } });
            $("txtTranscript").value = res.transcript || "";
            $("transcriptBox").classList.remove("hidden");
            $("transcriptBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
          } catch (err) { showToast(err.message, true); }
          finally { btn.disabled = false; btn.textContent = "📜 قراءة"; }
        };
      });

      grid.querySelectorAll("[data-dl-sub]").forEach((btn) => {
        btn.onclick = () => {
          const s = subs[Number(btn.dataset.dlSub)];
          startDownload({
            customFilename: $("inpCustomName")?.value.trim() || "",
            url: currentMedia.url, title: currentMedia.title + " - " + s.lang, mode: "subtitle",
            subLang: s.lang, subFormat: btn.dataset.subFmt, directSubUrl: s.directSubUrl || "", clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "extras") {
      const firstVid = (currentMedia.videoOptions || []).find((x) => x.height <= 480) || (currentMedia.videoOptions || [])[0] || {};
      const firstAud = (currentMedia.audioOptions || [])[0] || {};
      grid.innerHTML =
        '<div class="fmt-card special">' +
          '<div class="fmt-meta"><strong>🔔 صنع نغمة رنين (30 ثانية MP3)</strong><div class="fmt-tags"><span class="tag-ext">MP3</span><span class="tag-size">تبدأ من وقت «من» بالأعلى</span></div></div>' +
          '<button type="button" class="btn-dl audio" id="btnDlRingtone">⬇ نغمة 30ث</button>' +
        '</div>' +
        '<div class="fmt-card">' +
          '<div class="fmt-meta"><strong>🖼️ صورة الغلاف بأعلى دقة (Thumbnail HD)</strong><div class="fmt-tags"><span class="tag-ext">JPG</span></div></div>' +
          '<button type="button" class="btn-dl" id="btnDlThumb">⬇ حفظ الغلاف</button>' +
        '</div>' +
        '<div class="fmt-card">' +
          '<div class="fmt-meta"><strong>🎞️ تحويل جزء من الفيديو إلى GIF متحرك</strong><div class="fmt-tags"><span class="tag-ext">GIF</span><span class="tag-size">افتراضي 6 ثوانٍ</span></div></div>' +
          '<button type="button" class="btn-dl audio" id="btnDlGif">⬇ إنشاء GIF</button>' +
        '</div>';

      $("btnDlRingtone").onclick = () => startDownload({ ...getFxPayload(), url: currentMedia.url, title: currentMedia.title, mode: "ringtone", audioBitrate: 192, directAudioUrl: firstAud.directAudioUrl || "", clientUsed: currentClientUsed });
      $("btnDlThumb").onclick = () => startDownload({ customFilename: $("inpCustomName")?.value.trim() || "", url: currentMedia.url, title: currentMedia.title, mode: "thumbnail", thumbnail: currentMedia.thumbnail });
      $("btnDlGif").onclick = () => startDownload({ customFilename: $("inpCustomName")?.value.trim() || "", url: currentMedia.url, title: currentMedia.title, mode: "gif", directVideoUrl: firstVid.directVideoUrl || "", clientUsed: currentClientUsed });
    }
  }

  function renderPlaylistCard(pl) {
    currentPlaylist = pl;
    $("playlistTitle").textContent = "📂 " + pl.title + " (" + pl.count + " عنصر)";
    $("playlistSub").textContent = (pl.uploader ? ("👤 " + pl.uploader + " • ") : "") + "حدّد المقاطع لتحميلها في ملف ZIP واحد";
    const listEl = $("playlistEntries");
    listEl.innerHTML = pl.entries.map((e, idx) =>
      '<label class="pl-row">' +
        '<input type="checkbox" class="pl-chk" data-pl-url="' + esc(e.url) + '" checked />' +
        '<span class="pl-idx">' + e.index + '</span>' +
        '<div class="pl-info"><strong>' + esc(e.title) + '</strong><span>' + (e.duration ? fmtDuration(e.duration) : '') + '</span></div>' +
        '<button type="button" class="btn-ghost" data-pl-single="' + idx + '">تفاصيل</button>' +
      '</label>'
    ).join("");
    listEl.querySelectorAll("[data-pl-single]").forEach((btn) => {
      btn.onclick = (ev) => {
        ev.preventDefault();
        const item = pl.entries[Number(btn.dataset.plSingle)];
        if (item?.url) { $("inpUrl").value = item.url; syncUrlInputBadge(); handleUrlOrSearch(item.url, true); }
      };
    });
    $("playlistCard").classList.remove("hidden");
  }

  async function runYoutubeSearch(query) {
    const btn = $("btnInspect");
    btn.disabled = true; btn.textContent = "⏳ جاري البحث...";
    $("inspectLoaderTxt").textContent = "🔍 جاري البحث في يوتيوب عن «" + query + "»...";
    $("inspectLoader").classList.remove("hidden");
    $("searchResultsCard").classList.add("hidden");

    try {
      const res = await api("/search", { method: "POST", body: { query } });
      const items = res.results || [];
      $("searchResultsTitle").textContent = "🔍 نتائج البحث عن: «" + query + "» (" + items.length + ")";
      const grid = $("searchResultsGrid");
      grid.innerHTML = items.map((it, idx) =>
        '<button type="button" class="sr-card" data-sr-idx="' + idx + '">' +
          '<div class="sr-thumb-wrap">' +
            (it.thumbnail ? '<img src="' + esc(it.thumbnail) + '" alt="" loading="lazy" />' : '') +
            (it.duration ? '<span class="sr-dur">' + fmtDuration(it.duration) + '</span>' : '') +
          '</div>' +
          '<div class="sr-body"><strong>' + esc(it.title) + '</strong><span>👤 ' + esc(it.uploader) + '</span></div>' +
        '</button>'
      ).join("");
      grid.querySelectorAll("[data-sr-idx]").forEach((card) => {
        card.onclick = () => {
          const chosen = items[Number(card.dataset.srIdx)];
          if (chosen?.url) {
            $("inpUrl").value = chosen.url;
            syncUrlInputBadge();
            $("searchResultsCard").classList.add("hidden");
            handleUrlOrSearch(chosen.url, true);
          }
        };
      });
      $("searchResultsCard").classList.remove("hidden");
    } catch (err) { showToast(err.message, true); }
    finally { btn.disabled = false; btn.textContent = "تحليل / بحث 🔍"; $("inspectLoader").classList.add("hidden"); }
  }

  async function handleUrlOrSearch(rawInput, forceSingle = false) {
    const val = String(rawInput || "").trim();
    if (!val) { showToast("اكتب اسم فيديو أو الصق رابطاً أولاً", true); return; }
    if (!/^https?:\/\//i.test(val)) return runYoutubeSearch(val);

    const btn = $("btnInspect");
    btn.disabled = true; btn.textContent = "⏳ جاري التحليل...";
    $("inspectLoaderTxt").textContent = "⚡ جاري التحليل وحساب أحجام كل الجودات...";
    $("inspectLoader").classList.remove("hidden");
    $("resultCard").classList.add("hidden");
    $("playlistCard").classList.add("hidden");
    $("transcriptBox").classList.add("hidden");
    $("progressBox").classList.add("hidden");

    try {
      const res = await api("/inspect", { method: "POST", body: { url: val, forceSingle } });
      if (res.type === "playlist" && res.playlist) { renderPlaylistCard(res.playlist); return; }

      currentMedia = res.media;
      currentClientUsed = res.clientUsed || "default";
      saveToHistory(currentMedia);

      $("mediaThumb").src = currentMedia.thumbnail || "";
      $("thumbBox").classList.toggle("hidden", !currentMedia.thumbnail);
      $("btnPreviewVideo").classList.toggle("hidden", !currentMedia.videoId);
      $("mediaPlatform").textContent = currentMedia.platform || "Media";
      $("mediaDuration").textContent = currentMedia.duration > 0 ? ("⏱ " + fmtDuration(currentMedia.duration)) : "مباشر";
      $("mediaTitle").textContent = currentMedia.title;
      $("mediaUploader").textContent = currentMedia.uploader ? ("👤 " + currentMedia.uploader) : "";
      $("inpCustomName").value = currentMedia.title;

      setupVisualTrimmer(currentMedia.duration || 0);

      const subSel = $("selEmbedSub");
      const subs = currentMedia.subtitles || [];
      subSel.innerHTML = '<option value="">💬 بدون دمج ترجمة</option>' +
        subs.map((s) => '<option value="' + esc(s.lang) + '">💬 دمج: ' + esc(s.label) + '</option>').join("");
      $("embedSubWrap").classList.toggle("hidden", !subs.length || currentClientUsed.includes("bridge"));

      const chWrap = $("chaptersBar");
      const chs = currentMedia.chapters || [];
      if (chs.length) {
        chWrap.classList.remove("hidden");
        chWrap.innerHTML = '<span class="muted">📑 الفصول (اضغط لقص الفصل):</span>' +
          chs.map((c, idx) => '<button type="button" class="ch-chip" data-ch-idx="' + idx + '">' + esc(c.title) + ' (' + fmtDuration(c.start) + ')</button>').join("");
        chWrap.querySelectorAll("[data-ch-idx]").forEach((b) => {
          b.onclick = () => {
            const ch = chs[Number(b.dataset.chIdx)];
            $("inpTrimStart").value = fmtDuration(ch.start);
            $("inpTrimEnd").value = ch.end > ch.start ? fmtDuration(ch.end) : "";
            $("rngTrimStart").value = String(ch.start);
            if (ch.end > ch.start) $("rngTrimEnd").value = String(ch.end);
            $("rngTrimStart").dispatchEvent(new Event("input"));
            showToast("✂️ تم تحديد وقت الفصل: " + ch.title);
          };
        });
      } else { chWrap.classList.add("hidden"); }

      activeTab = (currentMedia.videoOptions && currentMedia.videoOptions.length) ? "video" : "audio";
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b.dataset.mtab === activeTab));
      renderSingleOptions();
      $("resultCard").classList.remove("hidden");
    } catch (err) { showToast(err.message, true); }
    finally { btn.disabled = false; btn.textContent = "تحليل / بحث 🔍"; $("inspectLoader").classList.add("hidden"); }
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
    $("btnShowQrTransfer").classList.add("hidden");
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
            $("progMeta").textContent = [st.speed ? ("السرعة: " + st.speed) : "", st.eta ? ("المتبقي: " + st.eta) : ""].filter(Boolean).join(" • ");
          } else if (st.status === "done") {
            clearInterval(activePollTimer);
            lastDownloadUrl = st.downloadUrl;
            $("progStage").textContent = "✅ اكتمل التجهيز (" + (st.sizeMB || 0) + " MB) — بدأ الحفظ تلقائياً!";
            $("progPct").textContent = "100%";
            $("progFill").style.width = "100%";
            $("manualSaveBtn").href = st.downloadUrl;
            $("manualSaveBtn").classList.remove("hidden");
            $("btnShowQrTransfer").classList.remove("hidden");
            addDownloadStat(st.sizeMB || 0);
            showToast("تم تجهيز الملف بنجاح ✓");
            loadStoredFiles();
            const a = document.createElement("a");
            a.href = st.downloadUrl; a.download = "";
            document.body.appendChild(a); a.click(); a.remove();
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

  // Events
  $("inspectForm").addEventListener("submit", (e) => { e.preventDefault(); handleUrlOrSearch($("inpUrl").value); });
  $("btnPasteUrl").addEventListener("click", async () => {
    try { const txt = await navigator.clipboard.readText(); if (txt) { $("inpUrl").value = txt.trim(); syncUrlInputBadge(); handleUrlOrSearch(txt.trim()); } }
    catch { showToast("استخدم Ctrl+V للصق الرابط"); $("inpUrl").focus(); }
  });
  $("btnPreviewVideo").onclick = () => {
    if (!currentMedia?.videoId) return;
    $("previewIframe").src = "https://www.youtube.com/embed/" + encodeURIComponent(currentMedia.videoId) + "?autoplay=1";
    $("previewModal").classList.remove("hidden");
  };
  $("btnClosePreviewModal").onclick = () => { $("previewIframe").src = "about:blank"; $("previewModal").classList.add("hidden"); };
  $("btnToggleFxPanel").onclick = () => {
    const hidden = $("fxPanelBody").classList.toggle("hidden");
    $("fxChevron").textContent = hidden ? "▾" : "▴";
  };

  $("btnCloseSearchCard").onclick = () => $("searchResultsCard").classList.add("hidden");
  $("btnCloseTranscript").onclick = () => $("transcriptBox").classList.add("hidden");
  $("btnCopyTranscript").onclick = async () => { try { await navigator.clipboard.writeText($("txtTranscript").value); showToast("تم نسخ النص الكامل ✓"); } catch {} };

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
    startDownload({ mode: "batch", urls, title: currentPlaylist?.title || "sahb-playlist", batchType: $("selPlType").value, height: Number($("selPlQuality").value) || 720 });
  };

  $("btnToggleBatchBox").onclick = () => $("batchCard").classList.toggle("hidden");
  $("btnStartBatchUrls").onclick = () => {
    const urls = $("inpBatchUrls").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!urls.length) { showToast("الصق رابطاً واحداً في كل سطر أولاً", true); return; }
    startDownload({ mode: "batch", urls, title: "sahb-batch-" + urls.length, batchType: $("selBatchType").value, height: Number($("selBatchQuality").value) || 720 });
  };

  $("btnToggleLog").onclick = () => $("progLogPre").classList.toggle("hidden");
  $("btnClearAllFiles").onclick = async () => {
    if (!confirm("مسح كل الملفات المؤقتة من السيرفر؟")) return;
    const res = await api("/files", { method: "DELETE" });
    showToast(res.message || "تم التنظيف ✓");
    loadStoredFiles();
  };

  $("btnOpenCookiesModal").onclick = () => { $("ytTestResultBox").classList.add("hidden"); $("cookiesModal").classList.remove("hidden"); };
  $("btnCloseCookiesModal").onclick = () => $("cookiesModal").classList.add("hidden");
  $("cookiesFileInput").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (f) $("inpCookiesText").value = await f.text();
  });

  $("btnTestYoutube").onclick = async () => {
    const btn = $("btnTestYoutube");
    const box = $("ytTestResultBox");
    btn.disabled = true; btn.textContent = "⏳ جاري الاختبار...";
    box.classList.add("hidden");
    try {
      const res = await api("/test-youtube", { method: "POST" });
      box.textContent = res.message;
      box.className = "test-result " + (res.ok ? "ok" : "err");
      box.classList.remove("hidden");
    } catch (err) {
      box.textContent = "❌ " + err.message;
      box.className = "test-result err";
      box.classList.remove("hidden");
    } finally { btn.disabled = false; btn.textContent = "🧪 فحص اتصال يوتيوب"; }
  };

  $("btnSaveCookies").onclick = async () => {
    try { const res = await api("/cookies", { method: "POST", body: { cookies: $("inpCookiesText").value } }); showToast(res.message || "تم الحفظ ✓"); loadHealth(); }
    catch (err) { showToast(err.message, true); }
  };
  $("btnClearCookies").onclick = async () => {
    $("inpCookiesText").value = "";
    const res = await api("/cookies", { method: "POST", body: { cookies: "" } });
    showToast(res.message || "تم الحذف"); loadHealth();
  };
  $("btnSaveEngineSettings").onclick = async () => {
    try {
      const res = await api("/settings", {
        method: "POST",
        body: { proxy: $("inpProxyUrl").value.trim(), forceIpv4: $("chkForceIpv4").checked, embedMeta: $("chkEmbedMeta").checked, usePublicFallback: $("chkPublicFallback").checked }
      });
      showToast(res.message || "تم حفظ الإعدادات ✓");
      loadHealth();
    } catch (err) { showToast(err.message, true); }
  };
  $("btnUpdateEngine").onclick = async () => {
    const b = $("btnUpdateEngine");
    b.disabled = true; b.textContent = "⏳ جاري التحديث...";
    try { const res = await api("/update-engine", { method: "POST" }); showToast(res.message || "تم التحديث ✓"); loadHealth(); }
    catch (err) { showToast(err.message, true); }
    finally { b.disabled = false; b.textContent = "🔄 تحديث yt-dlp"; }
  };

  loadStats();
  loadHealth();
  renderHistory();
  loadStoredFiles();
})();
