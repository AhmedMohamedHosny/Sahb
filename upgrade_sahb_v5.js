const fs = require("fs");
const path = require("path");

function write(relPath, content) {
  const dir = path.dirname(relPath);
  if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(relPath, content, "utf8");
  console.log("✅ تم تحديث:", relPath);
}

// ============================================================================
// 1. ملفات PWA للتثبيت كتطبيق على شاشة الموبايل (manifest.json + icon.svg)
// ============================================================================
write("public/icon.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#047857"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="118" fill="url(#g)"/>
  <path d="M276 88L144 276h98l-26 148 152-196h-98l6-140z" fill="#042f2e"/>
</svg>
`);

write("public/manifest.json", JSON.stringify({
  name: "سَحب Pro — محمّل الفيديو والصوت",
  short_name: "سَحب Pro",
  description: "تحميل الفيديو والصوت وقوائم التشغيل من يوتيوب وفيسبوك وتيك توك وأكثر من 1000 منصة",
  start_url: "/",
  display: "standalone",
  background_color: "#070d12",
  theme_color: "#0b1714",
  dir: "rtl",
  lang: "ar",
  icons: [
    { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }
  ]
}, null, 2) + "\n");

// ============================================================================
// 2. ترقية src/MediaService.php إلى v5
//    (إضافة عميل InnerTube المباشر ANDROID_VR/TV/IOS + عملاء yt-dlp 2026 + oEmbed Fallback المضمون)
// ============================================================================
write("src/MediaService.php", String.raw`<?php
declare(strict_types=1);

class MediaService
{
    public static function storageDir(): string
    {
        $dir = dirname(__DIR__) . '/storage';
        foreach ([$dir, $dir . '/jobs', $dir . '/downloads'] as $d) {
            if (!is_dir($d)) mkdir($d, 0775, true);
        }
        return $dir;
    }

    public static function cookiesPath(): string
    {
        return self::storageDir() . '/cookies.txt';
    }

    public static function settingsPath(): string
    {
        return self::storageDir() . '/settings.json';
    }

    public static function getSettings(): array
    {
        $p = self::settingsPath();
        $defaults = [
            'proxy' => '',
            'forceIpv4' => true,
            'embedMeta' => true,
            'usePublicFallback' => true,
        ];
        if (!is_file($p)) return $defaults;
        $d = json_decode((string)file_get_contents($p), true);
        return is_array($d) ? array_merge($defaults, $d) : $defaults;
    }

    public static function saveSettings(array $input): array
    {
        $cur = self::getSettings();
        if (array_key_exists('proxy', $input)) $cur['proxy'] = trim((string)$input['proxy']);
        if (array_key_exists('forceIpv4', $input)) $cur['forceIpv4'] = (bool)$input['forceIpv4'];
        if (array_key_exists('embedMeta', $input)) $cur['embedMeta'] = (bool)$input['embedMeta'];
        if (array_key_exists('usePublicFallback', $input)) $cur['usePublicFallback'] = (bool)$input['usePublicFallback'];
        file_put_contents(self::settingsPath(), json_encode($cur, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
        return $cur;
    }

    public static function cookiesInfo(): array
    {
        $p = self::cookiesPath();
        if (!is_file($p) || filesize($p) < 20) {
            return ['present' => false, 'ytLines' => 0, 'updatedAt' => null];
        }
        $lines = file($p, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [];
        $ytCount = 0;
        foreach ($lines as $ln) {
            $t = trim($ln);
            if ($t !== '' && !str_starts_with($t, '#') && stripos($t, 'youtube.com') !== false) $ytCount++;
        }
        return ['present' => true, 'ytLines' => $ytCount, 'updatedAt' => (int)filemtime($p) * 1000];
    }

    public static function saveCookies(string $rawTxt): array
    {
        $clean = trim($rawTxt);
        if ($clean === '') {
            @unlink(self::cookiesPath());
            return ['ok' => true, 'saved' => false, 'message' => 'تم حذف ملف الكوكيز ✓'];
        }
        if (stripos($clean, 'youtube.com') === false && stripos($clean, 'google.com') === false) {
            Response::error('النص لا يحتوي على كوكيز يوتيوب — تأكد من تصديره وأنت فاتح youtube.com.', 422);
        }
        if (!str_starts_with($clean, '# Netscape') && !str_starts_with($clean, '# HTTP Cookie')) {
            $clean = "# Netscape HTTP Cookie File\n" . $clean;
        }
        file_put_contents(self::cookiesPath(), $clean . "\n");
        $info = self::cookiesInfo();
        return [
            'ok' => true,
            'saved' => true,
            'cookiesInfo' => $info,
            'message' => 'تم حفظ cookies.txt (' . $info['ytLines'] . ' سطر يوتيوب) — اضغط «فحص اتصال يوتيوب» للتأكد ✓',
        ];
    }

    public static function findBin(string $name): ?string
    {
        $candidates = [
            dirname(__DIR__) . '/bin/' . $name,
            '/usr/local/bin/' . $name,
            '/usr/bin/' . $name,
            (getenv('HOME') ?: '') . '/.deno/bin/' . $name,
            (getenv('HOME') ?: '') . '/.local/bin/' . $name,
        ];
        foreach ($candidates as $bin) {
            if ($bin === '' || str_starts_with($bin, '/.')) continue;
            if (is_file($bin) && is_executable($bin)) return $bin;
        }
        $which = trim((string)shell_exec('command -v ' . escapeshellarg($name) . ' 2>/dev/null'));
        return $which !== '' ? $which : null;
    }

    public static function health(): array
    {
        $ytdlp = self::findBin('yt-dlp');
        $ffmpeg = self::findBin('ffmpeg');
        $deno = self::findBin('deno');
        $node = self::findBin('node');
        $ytVer = $ytdlp ? trim((string)shell_exec(escapeshellcmd($ytdlp) . ' --version 2>/dev/null')) : null;
        $sets = self::getSettings();
        $cInfo = self::cookiesInfo();

        return [
            'ok' => true,
            'ytDlpReady' => $ytdlp !== null,
            'ytDlpVersion' => $ytVer ?: '',
            'ffmpegReady' => $ffmpeg !== null,
            'jsRuntime' => $deno ? 'deno' : ($node ? 'node' : 'none'),
            'hasCookies' => $cInfo['present'],
            'cookiesInfo' => $cInfo,
            'hasProxy' => trim((string)$sets['proxy']) !== '',
            'settings' => $sets,
        ];
    }

    public static function testYoutubeConnection(): array
    {
        $testUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
        $cInfo = self::cookiesInfo();

        // 1) فحص InnerTube المباشر أولاً (الأسرع وبدون كوكيز)
        $it = self::innerTubeInspect('jNQXAC9IVRw', $testUrl);
        if ($it !== null) {
            return [
                'ok' => true,
                'mode' => $it['clientUsed'],
                'message' => '✅ ممتاز! عميل يوتيوب المباشر (' . $it['clientUsed'] . ') يعمل بدون قيود! (اختبار: ' . $it['media']['title'] . ')',
            ];
        }

        // 2) فحص yt-dlp
        $ytdlp = self::findBin('yt-dlp');
        if ($ytdlp) {
            foreach (['android_vr', 'tv_simply', 'default'] as $cl) {
                $args = array_merge(self::buildArgs($testUrl, $cl, false), ['--get-title', $testUrl]);
                $res = self::runCmd($ytdlp, $args);
                if ($res['code'] === 0 && trim($res['out']) !== '') {
                    return [
                        'ok' => true,
                        'mode' => $cInfo['present'] ? 'cookies' : $cl,
                        'message' => '✅ يوتيوب يعمل بنجاح عبر ' . ($cInfo['present'] ? 'cookies.txt' : $cl) . ' (اختبار: ' . trim($res['out']) . ')',
                    ];
                }
            }
        }

        // 3) فحص الجسر السحابي
        $fb = self::fallbackYoutubeInspect('jNQXAC9IVRw', $testUrl);
        if ($fb !== null) {
            return [
                'ok' => true,
                'mode' => $fb['clientUsed'],
                'message' => '⚡ الجسر السحابي البديل يعمل الآن بدون كوكيز! (لأقصى سرعة وجودة 4K أضف cookies.txt).',
            ];
        }

        return [
            'ok' => false,
            'mode' => 'blocked',
            'message' => '❌ سيرفر الاستضافة الحالي محظور تماماً من يوتيوب — الحل الأكيد: ارفع cookies.txt بالأسفل أو شغّل start-windows.bat على جهازك المنزلي.',
        ];
    }

    public static function updateYtDlp(): array
    {
        $binDir = dirname(__DIR__) . '/bin';
        if (!is_dir($binDir)) mkdir($binDir, 0775, true);
        $target = $binDir . '/yt-dlp';
        $cmd = 'curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o '
            . escapeshellarg($target) . ' && chmod a+rx ' . escapeshellarg($target) . ' && '
            . escapeshellarg($target) . ' --version 2>&1';
        $out = trim((string)shell_exec($cmd));
        if ($out === '' || !is_file($target)) {
            Response::error('تعذر تحديث yt-dlp تلقائياً — تأكد من اتصال السيرفر بـ GitHub.', 500);
        }
        return ['ok' => true, 'version' => $out, 'message' => 'تم تحديث yt-dlp إلى أحدث إصدار: ' . $out . ' ✓'];
    }

    public static function cleanupOldFiles(): void
    {
        $now = time();
        $ttl = 2700;
        foreach ([self::storageDir() . '/downloads', self::storageDir() . '/jobs'] as $dir) {
            foreach (glob($dir . '/*') ?: [] as $file) {
                if (basename($file) === '.gitkeep') continue;
                if (is_file($file) && ($now - filemtime($file)) > $ttl) @unlink($file);
            }
        }
    }

    public static function listStoredFiles(): array
    {
        self::cleanupOldFiles();
        $dir = self::storageDir();
        $out = [];
        foreach (glob($dir . '/downloads/*') ?: [] as $file) {
            $base = basename($file);
            if ($base === '.gitkeep' || str_ends_with($base, '.part') || str_ends_with($base, '.ytdl')) continue;
            if (!is_file($file)) continue;
            $jobId = pathinfo($base, PATHINFO_FILENAME);
            $ext = pathinfo($base, PATHINFO_EXTENSION);
            $metaFile = $dir . '/jobs/' . $jobId . '.json';
            $meta = is_file($metaFile) ? (json_decode((string)file_get_contents($metaFile), true) ?: []) : [];
            $out[] = [
                'jobId' => $jobId,
                'title' => (string)($meta['title'] ?? $base),
                'ext' => strtoupper($ext),
                'sizeMB' => round((filesize($file) ?: 0) / (1024 * 1024), 2),
                'createdAt' => (int)filemtime($file) * 1000,
                'downloadUrl' => '/api/files/' . $jobId,
            ];
        }
        usort($out, static fn(array $a, array $b): int => $b['createdAt'] <=> $a['createdAt']);
        return ['ok' => true, 'files' => $out];
    }

    public static function deleteStoredFile(string $jobId): array
    {
        $cleanId = preg_replace('/[^a-zA-Z0-9_]/', '', $jobId);
        $dir = self::storageDir();
        foreach (glob($dir . '/downloads/' . $cleanId . '.*') ?: [] as $f) @unlink($f);
        foreach (glob($dir . '/jobs/' . $cleanId . '.*') ?: [] as $f) @unlink($f);
        return ['ok' => true];
    }

    public static function clearAllStoredFiles(): array
    {
        $dir = self::storageDir();
        foreach ([$dir . '/downloads', $dir . '/jobs'] as $d) {
            foreach (glob($d . '/*') ?: [] as $f) {
                if (basename($f) === '.gitkeep') continue;
                if (is_file($f)) @unlink($f);
            }
        }
        return ['ok' => true, 'message' => 'تم تنظيف جميع الملفات المؤقتة على السيرفر ✓'];
    }

    public static function isYoutubeUrl(string $url): bool
    {
        return (bool)preg_match('/youtube\.com|youtu\.be/i', $url);
    }

    public static function extractYoutubeId(string $url): ?string
    {
        if (preg_match('#(?:youtu\.be/|youtube\.com/(?:watch\?v=|shorts/|embed/|live/))([a-zA-Z0-9_-]{11})#', $url, $m)) {
            return $m[1];
        }
        if (preg_match('/[?&]v=([a-zA-Z0-9_-]{11})/', $url, $m)) return $m[1];
        return null;
    }

    private static function buildArgs(string $url, ?string $ytClient = null, bool $allowPlaylist = false): array
    {
        $sets = self::getSettings();
        $args = [
            $allowPlaylist ? '--yes-playlist' : '--no-playlist',
            '--no-warnings',
            '--geo-bypass',
            '--socket-timeout', '20',
            '--retries', '3',
            '--fragment-retries', '3',
        ];

        $deno = self::findBin('deno');
        $node = self::findBin('node');
        if ($deno) {
            $args[] = '--js-runtimes'; $args[] = 'deno:' . $deno;
            $args[] = '--remote-components'; $args[] = 'ejs:github';
        } elseif ($node) {
            $args[] = '--js-runtimes'; $args[] = 'node:' . $node;
            $args[] = '--remote-components'; $args[] = 'ejs:github';
        }

        if (!empty($sets['forceIpv4'])) $args[] = '-4';
        if (!empty($sets['proxy'])) { $args[] = '--proxy'; $args[] = (string)$sets['proxy']; }

        $cookies = self::cookiesPath();
        if (is_file($cookies) && filesize($cookies) > 20) {
            $args[] = '--cookies'; $args[] = $cookies;
        }

        if (!self::isYoutubeUrl($url)) {
            $args[] = '--user-agent';
            $args[] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
        } elseif ($ytClient !== null && $ytClient !== '' && $ytClient !== 'default') {
            $args[] = '--extractor-args';
            $args[] = 'youtube:player_client=' . $ytClient;
        }

        return $args;
    }

    private static function runCmd(string $bin, array $args): array
    {
        $escaped = escapeshellcmd($bin) . ' ' . implode(' ', array_map('escapeshellarg', $args));
        $proc = proc_open($escaped, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($proc)) return ['code' => 1, 'out' => '', 'err' => 'تعذر تشغيل محرك التحميل.'];
        $out = stream_get_contents($pipes[1]) ?: '';
        $err = stream_get_contents($pipes[2]) ?: '';
        fclose($pipes[1]);
        fclose($pipes[2]);
        $code = proc_close($proc);
        return ['code' => $code, 'out' => $out, 'err' => $err];
    }

    private static function httpGetJson(string $url, int $timeout = 6): ?array
    {
        $ctx = stream_context_create([
            'http' => [
                'timeout' => $timeout,
                'header' => "User-Agent: Mozilla/5.0\r\nAccept: application/json\r\n",
                'ignore_errors' => true,
            ],
            'ssl' => ['verify_peer' => false, 'verify_peer_name' => false],
        ]);
        $raw = @file_get_contents($url, false, $ctx);
        if (!is_string($raw) || $raw === '') return null;
        $j = json_decode($raw, true);
        return is_array($j) ? $j : null;
    }

    // الطبقة 1 (جديد v5): عميل YouTube InnerTube مباشر من PHP (ANDROID_VR / TV_EMBEDDED / IOS)
    private static function innerTubeInspect(string $videoId, string $origUrl): ?array
    {
        $clients = [
            [
                'label' => 'innertube_vr',
                'ua' => 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
                'context' => [
                    'client' => [
                        'clientName' => 'ANDROID_VR',
                        'clientVersion' => '1.60.19',
                        'deviceMake' => 'Oculus',
                        'deviceModel' => 'Quest 3',
                        'osName' => 'Android',
                        'osVersion' => '12L',
                        'hl' => 'ar',
                        'gl' => 'EG',
                    ],
                ],
            ],
            [
                'label' => 'innertube_tv',
                'ua' => 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
                'context' => [
                    'client' => [
                        'clientName' => 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
                        'clientVersion' => '2.0',
                        'hl' => 'ar',
                        'gl' => 'EG',
                    ],
                    'thirdParty' => ['embedUrl' => 'https://www.youtube.com/'],
                ],
            ],
            [
                'label' => 'innertube_ios',
                'ua' => 'com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
                'context' => [
                    'client' => [
                        'clientName' => 'IOS',
                        'clientVersion' => '19.45.4',
                        'deviceMake' => 'Apple',
                        'deviceModel' => 'iPhone16,2',
                        'osName' => 'iPhone',
                        'osVersion' => '18.1.0.22B83',
                        'hl' => 'ar',
                        'gl' => 'EG',
                    ],
                ],
            ],
        ];

        foreach ($clients as $cl) {
            $body = json_encode([
                'videoId' => $videoId,
                'context' => $cl['context'],
                'contentCheckOk' => true,
                'racyCheckOk' => true,
            ], JSON_UNESCAPED_SLASHES);

            $ctx = stream_context_create([
                'http' => [
                    'method' => 'POST',
                    'timeout' => 7,
                    'header' => "Content-Type: application/json\r\nUser-Agent: " . $cl['ua'] . "\r\nOrigin: https://www.youtube.com\r\n",
                    'content' => $body,
                    'ignore_errors' => true,
                ],
                'ssl' => ['verify_peer' => false, 'verify_peer_name' => false],
            ]);

            $raw = @file_get_contents('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', false, $ctx);
            if (!is_string($raw) || $raw === '') continue;
            $json = json_decode($raw, true);
            if (!is_array($json)) continue;

            if ((string)($json['playabilityStatus']['status'] ?? '') !== 'OK') continue;
            $sd = $json['streamingData'] ?? null;
            if (!is_array($sd)) continue;

            $vd = is_array($json['videoDetails'] ?? null) ? $json['videoDetails'] : [];
            $duration = (int)($vd['lengthSeconds'] ?? 0);
            $allFormats = array_merge((array)($sd['formats'] ?? []), (array)($sd['adaptiveFormats'] ?? []));

            $bestAudioUrl = '';
            $bestAudioSize = 0;
            $bestAudioBitrate = 128000;
            foreach ($allFormats as $f) {
                $mime = (string)($f['mimeType'] ?? '');
                $u = (string)($f['url'] ?? '');
                if ($u === '' || stripos($mime, 'audio/') !== 0) continue;
                $br = (int)($f['bitrate'] ?? 128000);
                if ($bestAudioUrl === '' || ($br >= $bestAudioBitrate && stripos($mime, 'mp4') !== false)) {
                    $bestAudioUrl = $u;
                    $bestAudioBitrate = $br;
                    $bestAudioSize = (int)($f['contentLength'] ?? 0);
                }
            }
            if ($bestAudioSize <= 0 && $duration > 0) $bestAudioSize = (int)(($bestAudioBitrate / 8) * $duration);

            $byHeight = [];
            foreach ($allFormats as $f) {
                $mime = (string)($f['mimeType'] ?? '');
                $u = (string)($f['url'] ?? '');
                $h = (int)($f['height'] ?? 0);
                if ($u === '' || $h < 144 || stripos($mime, 'video/') !== 0) continue;
                $hasAudio = stripos($mime, 'mp4a') !== false || isset($f['audioQuality']);
                $isMp4 = stripos($mime, 'video/mp4') === 0;
                $sz = (int)($f['contentLength'] ?? 0);
                if ($sz <= 0 && $duration > 0 && !empty($f['bitrate'])) $sz = (int)(((int)$f['bitrate'] / 8) * $duration);
                $total = $hasAudio ? $sz : ($sz > 0 ? ($sz + $bestAudioSize) : 0);
                $score = ($isMp4 ? 30 : 0) + ($hasAudio ? 20 : 0);
                if (!isset($byHeight[$h]) || $score > $byHeight[$h]['_s']) {
                    $byHeight[$h] = [
                        '_s' => $score, 'formatId' => 'direct',
                        'directVideoUrl' => $u, 'directAudioUrl' => $hasAudio ? '' : $bestAudioUrl,
                        'height' => $h, 'label' => self::qualityLabel($h), 'fps' => (int)($f['fps'] ?? 30),
                        'ext' => 'mp4', 'hasAudio' => $hasAudio, 'sizeBytes' => $total,
                        'sizeMB' => $total > 0 ? round($total / (1024 * 1024), 1) : null,
                        'sizeExact' => !empty($f['contentLength']) && $hasAudio,
                    ];
                }
            }

            if (empty($byHeight) && $bestAudioUrl === '') continue;
            krsort($byHeight);
            $videoOptions = [];
            foreach ($byHeight as $o) { unset($o['_s']); $videoOptions[] = $o; }

            $calcMB = static fn(int $kbps): ?float => $duration > 0 ? round((($kbps * 1000 / 8) * $duration) / (1024 * 1024), 1) : null;
            $audioOptions = [
                ['key' => 'mp3_320', 'format' => 'mp3', 'bitrate' => 320, 'label' => 'MP3 — 320 kbps (أعلى نقاء)', 'sizeMB' => $calcMB(320), 'directAudioUrl' => $bestAudioUrl],
                ['key' => 'mp3_192', 'format' => 'mp3', 'bitrate' => 192, 'label' => 'MP3 — 192 kbps (ممتاز)', 'sizeMB' => $calcMB(192), 'directAudioUrl' => $bestAudioUrl],
                ['key' => 'mp3_128', 'format' => 'mp3', 'bitrate' => 128, 'label' => 'MP3 — 128 kbps (خفيف)', 'sizeMB' => $calcMB(128), 'directAudioUrl' => $bestAudioUrl],
                ['key' => 'm4a_best', 'format' => 'm4a', 'bitrate' => (int)round($bestAudioBitrate / 1000), 'label' => 'M4A — الصوت الأصلي', 'sizeMB' => $bestAudioSize > 0 ? round($bestAudioSize / (1024 * 1024), 1) : $calcMB(128), 'directAudioUrl' => $bestAudioUrl],
            ];

            $subtitles = [];
            $tracks = (array)($json['captions']['playerCaptionsTracklistRenderer']['captionTracks'] ?? []);
            foreach (array_slice($tracks, 0, 12) as $tr) {
                if (empty($tr['languageCode']) || empty($tr['baseUrl'])) continue;
                $name = (string)($tr['name']['simpleText'] ?? $tr['name']['runs'][0]['text'] ?? $tr['languageCode']);
                $subtitles[] = ['lang' => (string)$tr['languageCode'], 'label' => $name, 'auto' => (($tr['kind'] ?? '') === 'asr'), 'directSubUrl' => (string)$tr['baseUrl'] . '&fmt=vtt'];
            }

            return [
                'ok' => true, 'type' => 'single', 'clientUsed' => $cl['label'],
                'media' => [
                    'url' => $origUrl, 'videoId' => $videoId,
                    'title' => (string)($vd['title'] ?? 'فيديو يوتيوب'),
                    'uploader' => (string)($vd['author'] ?? ''),
                    'platform' => 'YouTube Direct ⚡',
                    'thumbnail' => 'https://i.ytimg.com/vi/' . $videoId . '/hqdefault.jpg',
                    'duration' => $duration, 'viewCount' => (int)($vd['viewCount'] ?? 0),
                    'videoOptions' => $videoOptions, 'audioOptions' => $audioOptions,
                    'subtitles' => $subtitles, 'chapters' => [],
                ],
            ];
        }
        return null;
    }

    private static function fallbackYoutubeInspect(string $videoId, string $origUrl): ?array
    {
        $pipedMirrors = [
            'https://api.piped.private.coffee',
            'https://pipedapi.kavin.rocks',
            'https://pipedapi.adminforge.de',
            'https://api.piped.projectsegfau.lt',
        ];
        foreach ($pipedMirrors as $base) {
            $data = self::httpGetJson($base . '/streams/' . rawurlencode($videoId), 6);
            if (!$data || empty($data['title']) || (empty($data['videoStreams']) && empty($data['audioStreams']))) continue;

            $duration = (int)($data['duration'] ?? 0);
            $audioStreams = is_array($data['audioStreams'] ?? null) ? $data['audioStreams'] : [];
            usort($audioStreams, static fn(array $a, array $b): int => (int)($b['bitrate'] ?? 0) <=> (int)($a['bitrate'] ?? 0));
            $bestAudio = $audioStreams[0] ?? null;
            $bestAudioUrl = (string)($bestAudio['url'] ?? '');
            $bestAudioSize = (int)($bestAudio['contentLength'] ?? 0);
            if ($bestAudioSize <= 0 && $duration > 0) $bestAudioSize = (int)((128000 / 8) * $duration);

            $byHeight = [];
            foreach ((array)($data['videoStreams'] ?? []) as $vs) {
                $h = (int)($vs['height'] ?? 0);
                if ($h < 144 || empty($vs['url'])) continue;
                $videoOnly = !empty($vs['videoOnly']);
                $sz = (int)($vs['contentLength'] ?? 0);
                if ($sz <= 0 && $duration > 0 && !empty($vs['bitrate'])) $sz = (int)(((int)$vs['bitrate'] / 8) * $duration);
                $total = $videoOnly ? ($sz > 0 ? $sz + $bestAudioSize : 0) : $sz;
                $isMp4 = stripos((string)($vs['mimeType'] ?? ''), 'mp4') !== false;
                $score = ($isMp4 ? 30 : 0) + (!$videoOnly ? 20 : 0);
                if (!isset($byHeight[$h]) || $score > $byHeight[$h]['_s']) {
                    $byHeight[$h] = [
                        '_s' => $score, 'formatId' => 'direct',
                        'directVideoUrl' => (string)$vs['url'], 'directAudioUrl' => $videoOnly ? $bestAudioUrl : '',
                        'height' => $h, 'label' => self::qualityLabel($h), 'fps' => (int)($vs['fps'] ?? 30),
                        'ext' => 'mp4', 'hasAudio' => !$videoOnly, 'sizeBytes' => $total,
                        'sizeMB' => $total > 0 ? round($total / (1024 * 1024), 1) : null, 'sizeExact' => false,
                    ];
                }
            }
            krsort($byHeight);
            $videoOptions = [];
            foreach ($byHeight as $o) { unset($o['_s']); $videoOptions[] = $o; }

            $calcMB = static fn(int $kbps): ?float => $duration > 0 ? round((($kbps * 1000 / 8) * $duration) / (1024 * 1024), 1) : null;
            $audioOptions = [
                ['key' => 'mp3_320', 'format' => 'mp3', 'bitrate' => 320, 'label' => 'MP3 — 320 kbps (أعلى نقاء)', 'sizeMB' => $calcMB(320), 'directAudioUrl' => $bestAudioUrl],
                ['key' => 'mp3_192', 'format' => 'mp3', 'bitrate' => 192, 'label' => 'MP3 — 192 kbps (ممتاز)', 'sizeMB' => $calcMB(192), 'directAudioUrl' => $bestAudioUrl],
                ['key' => 'mp3_128', 'format' => 'mp3', 'bitrate' => 128, 'label' => 'MP3 — 128 kbps (خفيف)', 'sizeMB' => $calcMB(128), 'directAudioUrl' => $bestAudioUrl],
                ['key' => 'm4a_best', 'format' => 'm4a', 'bitrate' => 128, 'label' => 'M4A — الصوت الأصلي', 'sizeMB' => $bestAudioSize > 0 ? round($bestAudioSize / (1024 * 1024), 1) : $calcMB(128), 'directAudioUrl' => $bestAudioUrl],
            ];
            return [
                'ok' => true, 'type' => 'single', 'clientUsed' => 'piped_bridge',
                'media' => [
                    'url' => $origUrl, 'videoId' => $videoId, 'title' => (string)$data['title'],
                    'uploader' => (string)($data['uploader'] ?? ''), 'platform' => 'YouTube (جسر سحابي ⚡)',
                    'thumbnail' => (string)($data['thumbnailUrl'] ?? ('https://i.ytimg.com/vi/' . $videoId . '/hqdefault.jpg')),
                    'duration' => $duration, 'viewCount' => (int)($data['views'] ?? 0),
                    'videoOptions' => $videoOptions, 'audioOptions' => $audioOptions,
                    'subtitles' => [], 'chapters' => [],
                ],
            ];
        }

        foreach (['https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://yewtu.be'] as $base) {
            $data = self::httpGetJson($base . '/api/v1/videos/' . rawurlencode($videoId), 6);
            if (!$data || empty($data['title']) || (empty($data['formatStreams']) && empty($data['adaptiveFormats']))) continue;

            $duration = (int)($data['lengthSeconds'] ?? 0);
            $bestAudioUrl = ''; $bestAudioSize = 0;
            foreach ((array)($data['adaptiveFormats'] ?? []) as $af) {
                if (stripos((string)($af['type'] ?? ''), 'audio/') === 0 && !empty($af['url'])) {
                    $sz = (int)($af['clen'] ?? 0);
                    if ($sz >= $bestAudioSize) { $bestAudioSize = $sz; $bestAudioUrl = (string)$af['url']; }
                }
            }
            $byHeight = [];
            foreach ((array)($data['formatStreams'] ?? []) as $fs) {
                if (empty($fs['url'])) continue;
                $h = (int)preg_replace('/\D+/', '', (string)($fs['resolution'] ?? $fs['qualityLabel'] ?? '720')) ?: 720;
                $byHeight[$h] = ['formatId' => 'direct', 'directVideoUrl' => (string)$fs['url'], 'directAudioUrl' => '', 'height' => $h, 'label' => self::qualityLabel($h), 'fps' => (int)($fs['fps'] ?? 30), 'ext' => 'mp4', 'hasAudio' => true, 'sizeBytes' => 0, 'sizeMB' => null, 'sizeExact' => false];
            }
            foreach ((array)($data['adaptiveFormats'] ?? []) as $af) {
                if (stripos((string)($af['type'] ?? ''), 'video/mp4') !== 0 || empty($af['url'])) continue;
                $h = (int)preg_replace('/\D+/', '', (string)($af['resolution'] ?? $af['qualityLabel'] ?? '0'));
                if ($h < 144 || isset($byHeight[$h])) continue;
                $sz = (int)($af['clen'] ?? 0);
                $tot = $sz > 0 ? ($sz + $bestAudioSize) : 0;
                $byHeight[$h] = ['formatId' => 'direct', 'directVideoUrl' => (string)$af['url'], 'directAudioUrl' => $bestAudioUrl, 'height' => $h, 'label' => self::qualityLabel($h), 'fps' => (int)($af['fps'] ?? 30), 'ext' => 'mp4', 'hasAudio' => false, 'sizeBytes' => $tot, 'sizeMB' => $tot > 0 ? round($tot / (1024 * 1024), 1) : null, 'sizeExact' => false];
            }
            krsort($byHeight);
            $calcMB = static fn(int $kbps): ?float => $duration > 0 ? round((($kbps * 1000 / 8) * $duration) / (1024 * 1024), 1) : null;
            return [
                'ok' => true, 'type' => 'single', 'clientUsed' => 'invidious_bridge',
                'media' => [
                    'url' => $origUrl, 'videoId' => $videoId, 'title' => (string)$data['title'],
                    'uploader' => (string)($data['author'] ?? ''), 'platform' => 'YouTube (جسر بديل ⚡)',
                    'thumbnail' => 'https://i.ytimg.com/vi/' . $videoId . '/hqdefault.jpg',
                    'duration' => $duration, 'viewCount' => (int)($data['viewCount'] ?? 0),
                    'videoOptions' => array_values($byHeight),
                    'audioOptions' => [
                        ['key' => 'mp3_320', 'format' => 'mp3', 'bitrate' => 320, 'label' => 'MP3 — 320 kbps', 'sizeMB' => $calcMB(320), 'directAudioUrl' => $bestAudioUrl],
                        ['key' => 'mp3_192', 'format' => 'mp3', 'bitrate' => 192, 'label' => 'MP3 — 192 kbps', 'sizeMB' => $calcMB(192), 'directAudioUrl' => $bestAudioUrl],
                    ],
                    'subtitles' => [], 'chapters' => [],
                ],
            ];
        }
        return null;
    }

    // الطبقة الأخيرة (مضمونة دائماً): إرجاع بيانات oEmbed + زر فتح على يوتيوب ومعاينة وحفظ الغلاف
    private static function oembedRestrictedFallback(string $videoId, string $origUrl): array
    {
        $oe = self::httpGetJson('https://www.youtube.com/oembed?url=' . rawurlencode('https://www.youtube.com/watch?v=' . $videoId) . '&format=json', 5);
        return [
            'ok' => true,
            'type' => 'single',
            'restricted' => true,
            'restrictedMessage' => 'يوتيوب قيّد IP السيرفر السحابي لهذا الفيديو — يمكنك فتحه مباشرة على يوتيوب أو معاينته أو حفظ الغلاف، وللتحميل المباشر ارفع cookies.txt مرة واحدة في الإعدادات.',
            'clientUsed' => 'oembed_only',
            'media' => [
                'url' => $origUrl,
                'videoId' => $videoId,
                'title' => (string)($oe['title'] ?? 'فيديو يوتيوب'),
                'uploader' => (string)($oe['author_name'] ?? ''),
                'platform' => 'YouTube (مقيّد مؤقتاً)',
                'thumbnail' => (string)($oe['thumbnail_url'] ?? ('https://i.ytimg.com/vi/' . $videoId . '/hqdefault.jpg')),
                'duration' => 0,
                'viewCount' => 0,
                'videoOptions' => [],
                'audioOptions' => [],
                'subtitles' => [],
                'chapters' => [],
            ],
        ];
    }

    public static function searchYoutube(string $query): array
    {
        $q = trim($query);
        if (mb_strlen($q) < 2) Response::error('اكتب كلمة بحث واضحة (حرفين على الأقل).', 422);

        foreach (['https://api.piped.private.coffee', 'https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de'] as $base) {
            $data = self::httpGetJson($base . '/search?q=' . rawurlencode($q) . '&filter=videos', 6);
            if ($data && !empty($data['items'])) {
                $results = [];
                foreach (array_slice($data['items'], 0, 12) as $it) {
                    if (($it['type'] ?? '') !== 'stream' || empty($it['url'])) continue;
                    $vidUrl = str_starts_with((string)$it['url'], 'http') ? (string)$it['url'] : ('https://www.youtube.com' . (string)$it['url']);
                    $results[] = ['title' => (string)($it['title'] ?? ''), 'uploader' => (string)($it['uploaderName'] ?? ''), 'duration' => (int)($it['duration'] ?? 0), 'thumbnail' => (string)($it['thumbnail'] ?? ''), 'url' => $vidUrl];
                }
                if ($results) return ['ok' => true, 'results' => $results];
            }
        }

        $ytdlp = self::findBin('yt-dlp');
        if ($ytdlp) {
            $args = array_merge(self::buildArgs('https://www.youtube.com/', 'default', true), ['--flat-playlist', '-J', 'ytsearch8:' . $q]);
            $res = self::runCmd($ytdlp, $args);
            if ($res['code'] === 0 && trim($res['out']) !== '') {
                $json = json_decode($res['out'], true);
                $results = [];
                foreach ((array)($json['entries'] ?? []) as $e) {
                    $id = (string)($e['id'] ?? '');
                    if ($id === '') continue;
                    $results[] = ['title' => (string)($e['title'] ?? ''), 'uploader' => (string)($e['uploader'] ?? $e['channel'] ?? ''), 'duration' => (int)round((float)($e['duration'] ?? 0)), 'thumbnail' => (string)($e['thumbnails'][0]['url'] ?? ('https://i.ytimg.com/vi/' . $id . '/hqdefault.jpg')), 'url' => 'https://www.youtube.com/watch?v=' . $id];
                }
                if ($results) return ['ok' => true, 'results' => $results];
            }
        }
        Response::error('تعذر البحث في يوتيوب حالياً — يمكنك لصق الرابط مباشرة أو فتح البحث على يوتيوب.', 503);
    }

    public static function fetchTranscript(array $d): array
    {
        $directUrl = trim((string)($d['directSubUrl'] ?? ''));
        $rawText = '';
        if ($directUrl !== '' && preg_match('#^https?://#i', $directUrl)) {
            $ctx = stream_context_create(['http' => ['timeout' => 10, 'header' => "User-Agent: Mozilla/5.0\r\n"]]);
            $rawText = (string)(@file_get_contents($directUrl, false, $ctx) ?: '');
        } else {
            $url = self::validateUrl((string)($d['url'] ?? ''));
            $lang = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($d['lang'] ?? 'ar')) ?: 'ar';
            $ytdlp = self::findBin('yt-dlp');
            if (!$ytdlp) Response::error('yt-dlp غير متاح.', 500);
            $tmpId = 'tr_' . bin2hex(random_bytes(5));
            $tpl = self::storageDir() . '/jobs/' . $tmpId . '.%(ext)s';
            $args = array_merge(self::buildArgs($url, 'default', false), ['--skip-download', '--write-sub', '--write-auto-sub', '--sub-lang', $lang, '--convert-subs', 'srt', '-o', $tpl, $url]);
            self::runCmd($ytdlp, $args);
            $files = glob(self::storageDir() . '/jobs/' . $tmpId . '.*') ?: [];
            if (!empty($files)) {
                $rawText = (string)file_get_contents($files[0]);
                foreach ($files as $f) @unlink($f);
            }
        }
        if (trim($rawText) === '') Response::error('تعذر استخراج النص لهذه اللغة.', 404);
        $lines = preg_split('/\r?\n/', $rawText) ?: [];
        $clean = []; $prev = '';
        foreach ($lines as $ln) {
            $t = trim(strip_tags($ln));
            if ($t === '' || $t === 'WEBVTT' || preg_match('/^\d+$/', $t) || str_contains($t, '-->') || str_starts_with($t, 'Kind:') || str_starts_with($t, 'Language:')) continue;
            $t = html_entity_decode($t, ENT_QUOTES | ENT_HTML5, 'UTF-8');
            if ($t !== $prev) { $clean[] = $t; $prev = $t; }
        }
        return ['ok' => true, 'transcript' => implode("\n", $clean)];
    }

    public static function validateUrl(string $url): string
    {
        $u = trim($url);
        if ($u === '' || !preg_match('#^https?://#i', $u) || !filter_var($u, FILTER_VALIDATE_URL)) {
            Response::error('الرابط غير صالح — الصق رابطاً يبدأ بـ https://', 422);
        }
        return $u;
    }

    private static function isPlaylistUrl(string $url): bool
    {
        return (bool)preg_match('/[?&]list=|\/playlist\b|\/sets\//i', $url);
    }

    public static function inspect(string $rawUrl, bool $forceSingle = false): array
    {
        self::cleanupOldFiles();
        $url = self::validateUrl($rawUrl);
        $ytdlp = self::findBin('yt-dlp');
        $isYt = self::isYoutubeUrl($url);
        $vidId = $isYt ? self::extractYoutubeId($url) : null;
        $hasCookies = self::cookiesInfo()['present'];

        // 1) قائمة تشغيل
        if (!$forceSingle && $ytdlp && self::isPlaylistUrl($url)) {
            $plArgs = array_merge(self::buildArgs($url, 'default', true), ['--flat-playlist', '-J', $url]);
            $plRes = self::runCmd($ytdlp, $plArgs);
            if ($plRes['code'] === 0 && trim($plRes['out']) !== '') {
                $plJson = json_decode($plRes['out'], true);
                if (is_array($plJson) && !empty($plJson['entries']) && count($plJson['entries']) > 1) {
                    $entries = [];
                    foreach (array_slice($plJson['entries'], 0, 50) as $idx => $e) {
                        if (!is_array($e)) continue;
                        $eUrl = (string)($e['url'] ?? $e['webpage_url'] ?? '');
                        if ($eUrl !== '' && !preg_match('#^https?://#i', $eUrl) && !empty($e['id'])) $eUrl = 'https://www.youtube.com/watch?v=' . $e['id'];
                        if ($eUrl === '') continue;
                        $entries[] = ['index' => $idx + 1, 'id' => (string)($e['id'] ?? $idx), 'title' => (string)($e['title'] ?? ('فيديو #' . ($idx + 1))), 'url' => $eUrl, 'duration' => (int)round((float)($e['duration'] ?? 0)), 'thumbnail' => (string)($e['thumbnails'][0]['url'] ?? $e['thumbnail'] ?? '')];
                    }
                    if (count($entries) > 1) {
                        return ['ok' => true, 'type' => 'playlist', 'playlist' => ['url' => $url, 'title' => (string)($plJson['title'] ?? 'قائمة تشغيل'), 'uploader' => (string)($plJson['uploader'] ?? $plJson['channel'] ?? ''), 'platform' => (string)($plJson['extractor_key'] ?? 'Playlist'), 'count' => count($entries), 'entries' => $entries]];
                    }
                }
            }
        }

        // 2) ليوتيوب بدون كوكيز: نجرّب أولاً عميل InnerTube المباشر السريع (ANDROID_VR / TV / IOS)
        if ($isYt && $vidId && !$hasCookies) {
            $directIt = self::innerTubeInspect($vidId, $url);
            if ($directIt !== null) return $directIt;
        }

        // 3) yt-dlp متعدد العملاء (يعمل لجميع المنصات + يوتيوب مع أو بدون كوكيز)
        $res = ['code' => 1, 'out' => '', 'err' => ''];
        $usedClient = 'default';
        if ($ytdlp) {
            $clients = $isYt ? ($hasCookies ? ['default', 'tv_simply', 'web_embedded,mweb'] : ['android_vr', 'tv_simply', 'web_embedded,ios', 'default']) : [null];
            foreach ($clients as $cl) {
                $args = array_merge(self::buildArgs($url, $cl, false), ['-J', $url]);
                $res = self::runCmd($ytdlp, $args);
                if ($res['code'] === 0 && trim($res['out']) !== '') { $usedClient = $cl ?: 'default'; break; }
            }
        }

        // 4) لو يوتيوب ما استجابش عبر yt-dlp: نجرّب InnerTube (في حال الكوكيز منتهية) ثم Piped/Invidious ثم oEmbed الآمن!
        if (($res['code'] !== 0 || trim($res['out']) === '') && $isYt && $vidId) {
            if ($hasCookies) {
                $directIt = self::innerTubeInspect($vidId, $url);
                if ($directIt !== null) return $directIt;
            }
            $sets = self::getSettings();
            if (!empty($sets['usePublicFallback'])) {
                $fallback = self::fallbackYoutubeInspect($vidId, $url);
                if ($fallback !== null) return $fallback;
            }
            // بدلاً من إظهار خطأ فاضي: نرجع بيانات oEmbed + زر فتح على يوتيوب ومعاينة وغلاف HD
            return self::oembedRestrictedFallback($vidId, $url);
        }

        if ($res['code'] !== 0 || trim($res['out']) === '') {
            Response::error('تعذر قراءة الرابط: ' . mb_substr(trim($res['err']) ?: 'تأكد أن الفيديو عام.', 0, 220), 422);
        }

        $info = json_decode($res['out'], true);
        if (!is_array($info)) Response::error('استجابة غير متوقعة من محرك التحليل.', 500);
        if (isset($info['entries'][0]) && is_array($info['entries'][0])) $info = $info['entries'][0];

        $duration = (float)($info['duration'] ?? 0);
        $formats = is_array($info['formats'] ?? null) ? $info['formats'] : [];

        $bestAudioSize = 0; $bestAudioAbr = 128.0;
        foreach ($formats as $f) {
            $vcodec = (string)($f['vcodec'] ?? 'none'); $acodec = (string)($f['acodec'] ?? 'none');
            if ($vcodec === 'none' && $acodec !== 'none') {
                $sz = (int)($f['filesize'] ?? $f['filesize_approx'] ?? 0);
                $abr = (float)($f['abr'] ?? $f['tbr'] ?? 0);
                if ($sz === 0 && $duration > 0 && $abr > 0) $sz = (int)(($abr * 1000 / 8) * $duration);
                if ($abr >= $bestAudioAbr || $bestAudioSize === 0) { $bestAudioAbr = $abr > 0 ? $abr : 128.0; $bestAudioSize = $sz; }
            }
        }
        if ($bestAudioSize === 0 && $duration > 0) $bestAudioSize = (int)((128000 / 8) * $duration);

        $byHeight = [];
        foreach ($formats as $f) {
            $vcodec = (string)($f['vcodec'] ?? 'none');
            if ($vcodec === 'none') continue;
            $h = (int)($f['height'] ?? 0);
            if ($h < 144) continue;
            $ext = (string)($f['ext'] ?? 'mp4');
            $hasAudio = (string)($f['acodec'] ?? 'none') !== 'none';
            $fps = (int)round((float)($f['fps'] ?? 30));
            $sz = (int)($f['filesize'] ?? $f['filesize_approx'] ?? 0);
            $vbr = (float)($f['vbr'] ?? $f['tbr'] ?? 0);
            if ($sz === 0 && $duration > 0 && $vbr > 0) $sz = (int)(($vbr * 1000 / 8) * $duration);
            $totalBytes = $hasAudio ? $sz : ($sz > 0 ? ($sz + $bestAudioSize) : 0);
            $score = ($ext === 'mp4' ? 30 : 0) + (str_starts_with($vcodec, 'avc') ? 20 : 0) + ($hasAudio ? 15 : 0) + ($fps >= 50 ? 5 : 0);
            if (!isset($byHeight[$h]) || $score > $byHeight[$h]['_score']) {
                $byHeight[$h] = [
                    '_score' => $score, 'formatId' => (string)($f['format_id'] ?? ''), 'height' => $h,
                    'label' => self::qualityLabel($h), 'fps' => $fps, 'ext' => 'mp4', 'hasAudio' => $hasAudio,
                    'sizeBytes' => $totalBytes, 'sizeMB' => $totalBytes > 0 ? round($totalBytes / (1024 * 1024), 1) : null,
                    'sizeExact' => !empty($f['filesize']) && $hasAudio,
                ];
            }
        }
        krsort($byHeight);
        $videoOptions = [];
        foreach ($byHeight as $opt) { unset($opt['_score']); $videoOptions[] = $opt; }
        if (!$videoOptions && !empty($info['url'])) {
            $sz = (int)($info['filesize'] ?? $info['filesize_approx'] ?? 0);
            $videoOptions[] = ['formatId' => 'best', 'height' => (int)($info['height'] ?? 720), 'label' => 'أفضل جودة متاحة', 'fps' => (int)round((float)($info['fps'] ?? 30)), 'ext' => 'mp4', 'hasAudio' => true, 'sizeBytes' => $sz, 'sizeMB' => $sz > 0 ? round($sz / (1024 * 1024), 1) : null, 'sizeExact' => !empty($info['filesize'])];
        }

        $calcAudioMB = static fn(int $kbps): ?float => $duration > 0 ? round((($kbps * 1000 / 8) * $duration) / (1024 * 1024), 1) : null;
        $audioOptions = [
            ['key' => 'mp3_320', 'format' => 'mp3', 'bitrate' => 320, 'label' => 'MP3 — 320 kbps (أعلى نقاء + الغلاف)', 'sizeMB' => $calcAudioMB(320)],
            ['key' => 'mp3_192', 'format' => 'mp3', 'bitrate' => 192, 'label' => 'MP3 — 192 kbps (ممتاز + الغلاف)', 'sizeMB' => $calcAudioMB(192)],
            ['key' => 'mp3_128', 'format' => 'mp3', 'bitrate' => 128, 'label' => 'MP3 — 128 kbps (حجم خفيف)', 'sizeMB' => $calcAudioMB(128)],
            ['key' => 'm4a_best', 'format' => 'm4a', 'bitrate' => (int)round($bestAudioAbr), 'label' => 'M4A — الصوت الأصلي السريع', 'sizeMB' => $bestAudioSize > 0 ? round($bestAudioSize / (1024 * 1024), 1) : $calcAudioMB(128)],
            ['key' => 'wav_lossless', 'format' => 'wav', 'bitrate' => 320, 'label' => 'WAV — صوت خام للمونتاج', 'sizeMB' => $calcAudioMB(1411)],
        ];

        $subtitles = [];
        $langNames = ['ar' => 'العربية', 'en' => 'الإنجليزية', 'fr' => 'الفرنسية', 'tr' => 'التركية', 'es' => 'الإسبانية', 'de' => 'الألمانية', 'ur' => 'الأردية', 'id' => 'الإندونيسية'];
        $seenLang = [];
        foreach (['subtitles' => false, 'automatic_captions' => true] as $key => $isAuto) {
            if (!is_array($info[$key] ?? null)) continue;
            foreach ($info[$key] as $langCode => $tracks) {
                $lc = (string)$langCode;
                if (isset($seenLang[$lc])) continue;
                $shortCode = explode('-', $lc)[0];
                if ($isAuto && !isset($langNames[$shortCode])) continue;
                $seenLang[$lc] = true;
                $subtitles[] = ['lang' => $lc, 'label' => ($langNames[$shortCode] ?? strtoupper($lc)) . ($isAuto ? ' (تلقائية)' : ' (رسمية ✓)'), 'auto' => $isAuto];
                if (count($subtitles) >= 16) break 2;
            }
        }
        usort($subtitles, static fn(array $a, array $b): int => (str_starts_with($a['lang'], 'ar') ? 0 : (str_starts_with($a['lang'], 'en') ? 1 : 2)) <=> (str_starts_with($b['lang'], 'ar') ? 0 : (str_starts_with($b['lang'], 'en') ? 1 : 2)));

        $chapters = [];
        foreach (array_slice((array)($info['chapters'] ?? []), 0, 25) as $ch) {
            if (!is_array($ch)) continue;
            $chapters[] = ['title' => (string)($ch['title'] ?? ''), 'start' => (int)round((float)($ch['start_time'] ?? 0)), 'end' => (int)round((float)($ch['end_time'] ?? 0))];
        }

        return [
            'ok' => true, 'type' => 'single', 'clientUsed' => $usedClient,
            'media' => [
                'url' => $url, 'videoId' => $vidId,
                'title' => (string)($info['title'] ?? 'ملف ميديا'),
                'uploader' => (string)($info['uploader'] ?? $info['channel'] ?? ''),
                'platform' => (string)($info['extractor_key'] ?? $info['extractor'] ?? 'Web'),
                'thumbnail' => (string)($info['thumbnail'] ?? ''),
                'duration' => (int)round($duration), 'viewCount' => (int)($info['view_count'] ?? 0),
                'videoOptions' => $videoOptions, 'audioOptions' => $audioOptions,
                'subtitles' => $subtitles, 'chapters' => $chapters,
            ],
        ];
    }

    private static function qualityLabel(int $h): string
    {
        if ($h >= 2160) return '2160p • 4K Ultra HD';
        if ($h >= 1440) return '1440p • 2K QHD';
        if ($h >= 1080) return '1080p • Full HD';
        if ($h >= 720) return '720p • HD';
        if ($h >= 480) return '480p • متوسطة';
        if ($h >= 360) return '360p • خفيفة';
        return $h . 'p • اقتصادية';
    }

    public static function startDownloadJob(array $d): array
    {
        self::cleanupOldFiles();
        $ytdlp = self::findBin('yt-dlp');
        $ffmpeg = self::findBin('ffmpeg');
        $sets = self::getSettings();

        $mode = (string)($d['mode'] ?? 'video');
        $dir = self::storageDir();
        $jobId = 'job_' . bin2hex(random_bytes(6));
        $logFile = $dir . '/jobs/' . $jobId . '.log';
        $metaFile = $dir . '/jobs/' . $jobId . '.json';
        $doneFlag = $dir . '/jobs/' . $jobId . '.done';

        $directVideoUrl = trim((string)($d['directVideoUrl'] ?? ''));
        $directAudioUrl = trim((string)($d['directAudioUrl'] ?? ''));
        $directSubUrl = trim((string)($d['directSubUrl'] ?? ''));

        $customName = trim((string)($d['customFilename'] ?? ''));
        $rawTitle = $customName !== '' ? $customName : trim((string)($d['title'] ?? 'sahb-media'));
        $safeTitle = trim(mb_substr(preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', $rawTitle) ?: 'sahb-media', 0, 90));

        // للتحميل السريع المباشر لروابط يوتيوب بدون inspect مسبق: محاولة InnerTube أولاً لو مفيش كوكيز
        $urlRaw = trim((string)($d['url'] ?? ''));
        if ($directVideoUrl === '' && $directAudioUrl === '' && $mode !== 'batch' && $mode !== 'thumbnail' && $mode !== 'subtitle' && self::isYoutubeUrl($urlRaw) && !self::cookiesInfo()['present']) {
            $vidId = self::extractYoutubeId($urlRaw);
            if ($vidId) {
                $it = self::innerTubeInspect($vidId, $urlRaw);
                if ($it && !empty($it['media'])) {
                    if ($safeTitle === 'sahb-media') {
                        $safeTitle = trim(mb_substr(preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', (string)$it['media']['title']) ?: 'sahb-media', 0, 90));
                    }
                    if ($mode === 'audio' || $mode === 'ringtone') {
                        $directAudioUrl = (string)($it['media']['audioOptions'][0]['directAudioUrl'] ?? '');
                    } else {
                        $targetH = (int)($d['height'] ?? 720);
                        $picked = null;
                        foreach ($it['media']['videoOptions'] as $vo) {
                            if ((int)$vo['height'] <= $targetH) { $picked = $vo; break; }
                        }
                        if (!$picked && !empty($it['media']['videoOptions'])) $picked = $it['media']['videoOptions'][0];
                        if ($picked) {
                            $directVideoUrl = (string)($picked['directVideoUrl'] ?? '');
                            $directAudioUrl = (string)($picked['directAudioUrl'] ?? '');
                        }
                    }
                }
            }
        }

        $audioBoostDb = max(0, min(12, (int)($d['audioBoostDb'] ?? 0)));
        $speed = (float)($d['speed'] ?? 1.0);
        if ($speed < 0.75 || $speed > 1.75) $speed = 1.0;
        $muteVideo = !empty($d['muteVideo']);
        $voiceClean = !empty($d['voiceClean']);

        $af = [];
        if ($voiceClean) $af[] = 'highpass=f=80,lowpass=f=12000,loudnorm';
        if ($audioBoostDb > 0) $af[] = 'volume=' . $audioBoostDb . 'dB';
        if (abs($speed - 1.0) > 0.01) $af[] = 'atempo=' . number_format($speed, 2, '.', '');
        $afExpr = implode(',', $af);

        if ($mode === 'subtitle' && $directSubUrl !== '') {
            $ext = in_array(($d['subFormat'] ?? 'srt'), ['srt', 'vtt'], true) ? (string)$d['subFormat'] : 'vtt';
            $outSub = $dir . '/downloads/' . $jobId . '.' . $ext;
            file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle, 'mode' => 'subtitle', 'ext' => $ext, 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
            exec('(curl -fsSL -L ' . escapeshellarg($directSubUrl) . ' -o ' . escapeshellarg($outSub) . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        if (($directVideoUrl !== '' || $directAudioUrl !== '') && $ffmpeg && ($mode === 'video' || $mode === 'audio' || $mode === 'gif' || $mode === 'ringtone')) {
            $startTime = trim((string)($d['startTime'] ?? ''));
            $endTime = trim((string)($d['endTime'] ?? ''));
            $trimFlags = '';
            if ($mode === 'ringtone') {
                $trimFlags = ' -ss ' . escapeshellarg(preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime) ? $startTime : '00:00') . ' -t 30';
            } else {
                if (preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime)) $trimFlags .= ' -ss ' . escapeshellarg($startTime);
                if (preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $endTime)) $trimFlags .= ' -to ' . escapeshellarg($endTime);
            }
            $afFlag = $afExpr !== '' ? (' -af ' . escapeshellarg($afExpr)) : '';

            if ($mode === 'audio' || $mode === 'ringtone') {
                $audioFormat = $mode === 'ringtone' ? 'mp3' : (in_array(($d['audioFormat'] ?? 'mp3'), ['mp3', 'm4a', 'wav'], true) ? (string)$d['audioFormat'] : 'mp3');
                $bitrate = in_array((int)($d['audioBitrate'] ?? 192), [128, 192, 320], true) ? (int)$d['audioBitrate'] : 192;
                $outFile = $dir . '/downloads/' . $jobId . '.' . $audioFormat;
                file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle . ($mode === 'ringtone' ? ' - ringtone' : ''), 'mode' => $mode, 'ext' => $audioFormat, 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
                $src = $directAudioUrl !== '' ? $directAudioUrl : $directVideoUrl;
                $codecFlags = $audioFormat === 'mp3' ? ('-vn -b:a ' . $bitrate . 'k') : ($audioFormat === 'wav' ? '-vn' : '-vn -c:a aac -b:a ' . $bitrate . 'k');
                $cmd = escapeshellcmd($ffmpeg) . ' -y' . $trimFlags . ' -i ' . escapeshellarg($src) . ' ' . $codecFlags . $afFlag . ' ' . escapeshellarg($outFile);
            } elseif ($mode === 'gif') {
                $outFile = $dir . '/downloads/' . $jobId . '.gif';
                file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle, 'mode' => 'gif', 'ext' => 'gif', 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
                $gifTrim = $trimFlags !== '' ? $trimFlags : ' -ss 00:00 -t 6';
                $cmd = escapeshellcmd($ffmpeg) . ' -y' . $gifTrim . ' -i ' . escapeshellarg($directVideoUrl) . ' -vf "fps=12,scale=480:-1:flags=lanczos" ' . escapeshellarg($outFile);
            } else {
                $outFile = $dir . '/downloads/' . $jobId . '.mp4';
                file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle, 'mode' => 'video', 'ext' => 'mp4', 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
                if ($directAudioUrl !== '' && !$muteVideo) {
                    $aCodec = $afFlag !== '' ? ('-c:a aac -b:a 192k' . $afFlag) : '-c:a aac';
                    $cmd = escapeshellcmd($ffmpeg) . ' -y' . $trimFlags . ' -i ' . escapeshellarg($directVideoUrl) . $trimFlags . ' -i ' . escapeshellarg($directAudioUrl) . ' -c:v copy ' . $aCodec . ' -movflags +faststart ' . escapeshellarg($outFile);
                } else {
                    $audioFlag = $muteVideo ? ' -an' : ($afFlag !== '' ? (' -c:a aac' . $afFlag) : ' -c:a copy');
                    $cmd = escapeshellcmd($ffmpeg) . ' -y' . $trimFlags . ' -i ' . escapeshellarg($directVideoUrl) . ' -c:v copy' . $audioFlag . ' -movflags +faststart ' . escapeshellarg($outFile);
                }
            }
            exec('(echo "[download] 50.0%" > ' . escapeshellarg($logFile) . '; ' . $cmd . ' >> ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        if (!$ytdlp) Response::error('أداة yt-dlp غير مثبتة.', 500);

        if ($mode === 'batch') {
            $urls = array_values(array_filter(array_map('trim', (array)($d['urls'] ?? [])), static fn(string $u): bool => (bool)preg_match('#^https?://#i', $u)));
            if (!$urls) Response::error('اختر رابطاً واحداً على الأقل.', 422);
            $urls = array_slice($urls, 0, 25);

            $batchType = ($d['batchType'] ?? 'video') === 'audio' ? 'audio' : 'video';
            $height = (int)($d['height'] ?? 720);
            $batchTitle = trim(mb_substr(preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', trim((string)($d['title'] ?? 'sahb-playlist'))) ?: 'sahb-playlist', 0, 80));
            $workDir = $dir . '/downloads/' . $jobId . '_pack';
            mkdir($workDir, 0775, true);
            $zipOut = $dir . '/downloads/' . $jobId . '.zip';

            file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $batchTitle, 'mode' => 'batch', 'ext' => 'zip', 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
            $urlsFile = $dir . '/jobs/' . $jobId . '.urls';
            file_put_contents($urlsFile, implode("\n", $urls) . "\n");

            $args = self::buildArgs($urls[0], 'android_vr', false);
            $args[] = '--ignore-errors'; $args[] = '--newline'; $args[] = '--progress';
            $args[] = '-a'; $args[] = $urlsFile;
            $args[] = '-o'; $args[] = $workDir . '/%(autonumber)02d - %(title).60s.%(ext)s';
            if ($ffmpeg) { $args[] = '--ffmpeg-location'; $args[] = dirname($ffmpeg); }
            if ($batchType === 'audio') {
                $args[] = '-f'; $args[] = 'bestaudio/best'; $args[] = '-x';
                $args[] = '--audio-format'; $args[] = 'mp3'; $args[] = '--audio-quality'; $args[] = '192K';
            } else {
                $args[] = '-f'; $args[] = 'bestvideo[height<=' . $height . '][ext=mp4]+bestaudio[ext=m4a]/best[height<=' . $height . ']/best';
                $args[] = '--merge-output-format'; $args[] = 'mp4';
            }

            $dlCmd = escapeshellcmd($ytdlp) . ' ' . implode(' ', array_map('escapeshellarg', $args));
            $zipCmd = class_exists('ZipArchive')
                ? ('php -r ' . escapeshellarg('$z=new ZipArchive();if($z->open($argv[1],ZipArchive::CREATE|ZipArchive::OVERWRITE)!==true)exit(2);foreach(glob($argv[2]."/*") as $f){if(is_file($f))$z->addFile($f,basename($f));}$z->close();') . ' ' . escapeshellarg($zipOut) . ' ' . escapeshellarg($workDir))
                : ('(cd ' . escapeshellarg($workDir) . ' && zip -q -r ' . escapeshellarg($zipOut) . ' .)');
            exec('(' . $dlCmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo "[Packaging]" >> ' . escapeshellarg($logFile) . '; ' . $zipCmd . ' >> ' . escapeshellarg($logFile) . ' 2>&1; EC=$?; rm -rf ' . escapeshellarg($workDir) . '; echo $EC > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        $url = self::validateUrl($urlRaw);
        $outTpl = $dir . '/downloads/' . $jobId . '.%(ext)s';

        if ($mode === 'thumbnail') {
            $thumbUrl = trim((string)($d['thumbnail'] ?? ''));
            if ($thumbUrl === '') Response::error('لا توجد صورة مصغرة.', 422);
            $outImg = $dir . '/downloads/' . $jobId . '.jpg';
            file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle . ' - cover', 'mode' => 'thumbnail', 'ext' => 'jpg', 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
            exec('(curl -fsSL -L ' . escapeshellarg($thumbUrl) . ' -o ' . escapeshellarg($outImg) . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        $preferredClient = self::isYoutubeUrl($url) ? (string)($d['clientUsed'] ?? 'android_vr') : null;
        if (str_contains((string)$preferredClient, 'bridge') || str_contains((string)$preferredClient, 'innertube') || $preferredClient === 'oembed_only') {
            $preferredClient = 'android_vr';
        }
        $args = self::buildArgs($url, $preferredClient, false);
        $args[] = '--newline'; $args[] = '--progress'; $args[] = '-o'; $args[] = $outTpl;
        if ($ffmpeg) { $args[] = '--ffmpeg-location'; $args[] = dirname($ffmpeg); }

        $extHint = 'mp4';
        if ($mode === 'subtitle') {
            $subLang = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($d['subLang'] ?? 'ar')) ?: 'ar';
            $subFmt = in_array(($d['subFormat'] ?? 'srt'), ['srt', 'vtt'], true) ? (string)$d['subFormat'] : 'srt';
            $extHint = $subFmt;
            $args[] = '--skip-download'; $args[] = '--write-sub'; $args[] = '--write-auto-sub';
            $args[] = '--sub-lang'; $args[] = $subLang; $args[] = '--convert-subs'; $args[] = $subFmt;
        } elseif ($mode === 'audio' || $mode === 'ringtone') {
            $audioFormat = $mode === 'ringtone' ? 'mp3' : (in_array(($d['audioFormat'] ?? 'mp3'), ['mp3', 'm4a', 'wav'], true) ? (string)$d['audioFormat'] : 'mp3');
            $audioBitrate = in_array((int)($d['audioBitrate'] ?? 192), [128, 192, 320], true) ? (int)$d['audioBitrate'] : 192;
            $extHint = $audioFormat;
            $args[] = '-f'; $args[] = 'bestaudio/best'; $args[] = '-x';
            $args[] = '--audio-format'; $args[] = $audioFormat;
            if ($audioFormat === 'mp3') {
                $args[] = '--audio-quality'; $args[] = $audioBitrate . 'K';
                if (!empty($sets['embedMeta'])) { $args[] = '--embed-thumbnail'; $args[] = '--add-metadata'; }
            }
            if ($afExpr !== '') { $args[] = '--postprocessor-args'; $args[] = 'ExtractAudio:-af ' . $afExpr; }
            if ($mode === 'ringtone') {
                $st = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['startTime'] ?? ''))) ? trim((string)$d['startTime']) : '00:00';
                $args[] = '--download-sections'; $args[] = '*' . $st . '-' . self::addSecondsToClock($st, 30);
                $args[] = '--force-keyframes-at-cuts';
            }
        } elseif ($mode === 'gif') {
            $extHint = 'gif';
            $st = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['startTime'] ?? ''))) ? trim((string)$d['startTime']) : '00:00';
            $en = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['endTime'] ?? ''))) ? trim((string)$d['endTime']) : self::addSecondsToClock($st, 6);
            $args[] = '-f'; $args[] = 'bestvideo[height<=480]/best[height<=480]/best';
            $args[] = '--download-sections'; $args[] = '*' . $st . '-' . $en;
            $args[] = '--force-keyframes-at-cuts'; $args[] = '--recode-video'; $args[] = 'gif';
        } else {
            $height = (int)($d['height'] ?? 720);
            $formatId = preg_replace('/[^a-zA-Z0-9_+-]/', '', (string)($d['formatId'] ?? ''));
            $whatsappReady = !empty($d['whatsappReady']);
            $embedSubLang = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($d['embedSubLang'] ?? ''));

            if ($muteVideo) {
                $args[] = '-f'; $args[] = 'bestvideo[height<=' . $height . '][ext=mp4]/bestvideo[height<=' . $height . ']/best';
                $args[] = '--postprocessor-args'; $args[] = 'Merger:-an';
            } elseif ($whatsappReady) {
                $args[] = '-f'; $args[] = 'bestvideo[height<=720][vcodec^=avc]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best[height<=720]/best';
            } elseif ($formatId !== '' && $formatId !== 'best') {
                $args[] = '-f'; $args[] = $formatId . '+bestaudio[ext=m4a]/' . $formatId . '+bestaudio/' . $formatId . '/bestvideo[height<=' . $height . ']+bestaudio/best[height<=' . $height . ']/best';
            } else {
                $args[] = '-f'; $args[] = 'bestvideo[height<=' . $height . '][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=' . $height . ']+bestaudio/best[height<=' . $height . ']/best';
            }
            $args[] = '--merge-output-format'; $args[] = 'mp4';

            if ($embedSubLang !== '') {
                $args[] = '--write-sub'; $args[] = '--write-auto-sub';
                $args[] = '--sub-lang'; $args[] = $embedSubLang; $args[] = '--embed-subs';
            }
            if (!empty($sets['embedMeta'])) $args[] = '--add-metadata';
        }

        $startTime = trim((string)($d['startTime'] ?? ''));
        $endTime = trim((string)($d['endTime'] ?? ''));
        if ($mode !== 'gif' && $mode !== 'subtitle' && $mode !== 'ringtone' && ($startTime !== '' || $endTime !== '')) {
            $s = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime) ? $startTime : '00:00';
            $e = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $endTime) ? $endTime : 'inf';
            $args[] = '--download-sections'; $args[] = '*' . $s . '-' . $e; $args[] = '--force-keyframes-at-cuts';
        }

        $args[] = $url;
        file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle . ($mode === 'ringtone' ? ' - ringtone' : ''), 'mode' => $mode, 'ext' => $extHint, 'createdAt' => time()], JSON_UNESCAPED_UNICODE));

        $cmd = escapeshellcmd($ytdlp) . ' ' . implode(' ', array_map('escapeshellarg', $args));
        exec('(' . $cmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
        return ['ok' => true, 'jobId' => $jobId];
    }

    private static function addSecondsToClock(string $clock, int $add): string
    {
        $p = array_map('intval', explode(':', $clock));
        $sec = count($p) === 3 ? ($p[0] * 3600 + $p[1] * 60 + $p[2]) : (count($p) === 2 ? ($p[0] * 60 + $p[1]) : 0);
        $tot = $sec + $add;
        $h = intdiv($tot, 3600); $m = intdiv($tot % 3600, 60); $s = $tot % 60;
        return $h > 0 ? sprintf('%d:%02d:%02d', $h, $m, $s) : sprintf('%02d:%02d', $m, $s);
    }

    public static function getJobStatus(string $jobId): array
    {
        $cleanId = preg_replace('/[^a-zA-Z0-9_]/', '', $jobId);
        $dir = self::storageDir();
        $metaFile = $dir . '/jobs/' . $cleanId . '.json';
        $logFile = $dir . '/jobs/' . $cleanId . '.log';
        $doneFlag = $dir . '/jobs/' . $cleanId . '.done';

        if (!is_file($metaFile)) Response::error('مهمة التحميل غير موجودة أو انتهت صلاحيتها.', 404);

        $log = is_file($logFile) ? (string)file_get_contents($logFile) : '';
        $logLines = array_filter(explode("\n", trim($log)));
        $tailLog = implode("\n", array_slice($logLines, -8));

        $percent = 0.0; $speed = ''; $eta = '';
        $stage = '⏳ جاري الاتصال بالسيرفر وتجهيز الملف...';

        if (preg_match_all('/\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+[^\s]+)?(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/', $log, $matches, PREG_SET_ORDER)) {
            $last = end($matches);
            $percent = min(99.0, (float)$last[1]);
            $speed = (string)($last[2] ?? '');
            $eta = (string)($last[3] ?? '');
            $stage = '⬇️ جاري التحميل...';
        }
        if (str_contains($log, '[Merger]') || str_contains($log, '[ExtractAudio]') || str_contains($log, '[EmbedSubtitle]') || str_contains($log, 'Post-process') || str_contains($log, 'ffmpeg version')) {
            $percent = max($percent, 88.0);
            $stage = '🎬 جاري المعالجة والدمج عبر FFmpeg...';
        }
        if (str_contains($log, '[Packaging]')) {
            $percent = 98.0;
            $stage = '📦 جاري ضغط الملفات في أرشيف ZIP واحد...';
        }

        if (is_file($doneFlag)) {
            $exitCode = (int)trim((string)file_get_contents($doneFlag));
            $files = glob($dir . '/downloads/' . $cleanId . '.*') ?: [];
            $files = array_values(array_filter($files, static fn(string $f): bool => !str_ends_with($f, '.part') && !str_ends_with($f, '.ytdl') && is_file($f)));

            if (!empty($files) && ($exitCode === 0 || filesize($files[0]) > 500)) {
                $sz = filesize($files[0]) ?: 0;
                return [
                    'ok' => true, 'status' => 'done', 'percent' => 100,
                    'stage' => '✅ تم التجهيز! جاري الحفظ على جهازك...',
                    'sizeMB' => round($sz / (1024 * 1024), 2),
                    'downloadUrl' => '/api/files/' . $cleanId, 'logTail' => $tailLog,
                ];
            }
            $errLine = 'تعذر إكمال التحميل من هذا السيرفر — افتح الفيديو على يوتيوب أو أضف cookies.txt.';
            if (preg_match('/ERROR:\s*(.+)/', $log, $em)) $errLine = trim($em[1]);
            return ['ok' => false, 'status' => 'error', 'percent' => 0, 'error' => mb_substr($errLine, 0, 240), 'logTail' => $tailLog];
        }

        return ['ok' => true, 'status' => 'running', 'percent' => round($percent, 1), 'speed' => $speed, 'eta' => $eta, 'stage' => $stage, 'logTail' => $tailLog];
    }

    public static function streamJobFile(string $jobId): never
    {
        $cleanId = preg_replace('/[^a-zA-Z0-9_]/', '', $jobId);
        $dir = self::storageDir();
        $metaFile = $dir . '/jobs/' . $cleanId . '.json';
        $files = glob($dir . '/downloads/' . $cleanId . '.*') ?: [];
        $files = array_values(array_filter($files, static fn(string $f): bool => !str_ends_with($f, '.part') && !str_ends_with($f, '.ytdl') && is_file($f)));

        if (empty($files) || !is_file($files[0])) Response::error('الملف غير موجود أو تم تنظيفه.', 404);

        $filePath = $files[0];
        $ext = pathinfo($filePath, PATHINFO_EXTENSION) ?: 'mp4';
        $meta = is_file($metaFile) ? (json_decode((string)file_get_contents($metaFile), true) ?: []) : [];
        $baseTitle = (string)($meta['title'] ?? $cleanId);
        $downloadName = $baseTitle . '.' . $ext;

        $mimeMap = [
            'mp4' => 'video/mp4', 'webm' => 'video/webm', 'mkv' => 'video/x-matroska',
            'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'wav' => 'audio/wav',
            'srt' => 'application/x-subrip', 'vtt' => 'text/vtt; charset=utf-8',
            'jpg' => 'image/jpeg', 'webp' => 'image/webp', 'gif' => 'image/gif', 'zip' => 'application/zip',
        ];
        header('Content-Type: ' . ($mimeMap[strtolower($ext)] ?? 'application/octet-stream'));
        header('Content-Length: ' . (string)filesize($filePath));
        header("Content-Disposition: attachment; filename=\"sahb.$ext\"; filename*=UTF-8''" . rawurlencode($downloadName));
        header('Cache-Control: no-store');
        if (ob_get_level() > 0) ob_end_clean();
        readfile($filePath);
        exit;
    }
}
`);

// ============================================================================
// 3. واجهة v5 المطوّرة للموبايل (Bottom Nav + PWA + Quick Actions + Favorites + Open on YouTube)
// ============================================================================
write("public/app.html", `<!DOCTYPE html>
<html lang="ar" dir="rtl" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#0b1714" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <link rel="manifest" href="/manifest.json" />
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <title>سَحب Pro — استوديو التحميل الشامل</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark">⚡</span>
      <div>
        <strong>سَحب Pro</strong>
        <small>استوديو التحميل الشامل</small>
      </div>
    </div>
    <div class="top-right">
      <span id="engineStatusBadge" class="status-pill">جاري الفحص...</span>
      <button type="button" class="icon-pill" id="btnToggleTheme" title="تبديل المظهر الفاتح/الداكن">☀️</button>
      <button type="button" class="btn-ghost desktop-only" id="btnToggleFavsTop">⭐ المفضلة</button>
      <button type="button" class="btn-ghost desktop-only" id="btnToggleBatchBox">📋 متعدد</button>
      <button type="button" class="btn-ghost desktop-only" id="btnOpenCookiesModal">⚙️ يوتيوب والمحرك</button>
    </div>
  </header>

  <main class="shell">
    <!-- Hero + شريط البحث والتحميل السريع بضغطة واحدة -->
    <section class="card hero-card">
      <div class="hero-pills">
        <span class="plat-pill" data-plat="youtube">▶️ يوتيوب</span>
        <span class="plat-pill" data-plat="facebook">📘 فيسبوك</span>
        <span class="plat-pill" data-plat="tiktok">🎵 تيك توك</span>
        <span class="plat-pill" data-plat="instagram">📸 إنستجرام</span>
        <span class="plat-pill" data-plat="x">✖️ X</span>
        <span class="plat-pill" data-plat="soundcloud">☁️ ساوند كلاود</span>
      </div>
      <h1>حمّل أي فيديو أو صوت بضغطة واحدة</h1>
      <p class="muted">الصق أي رابط — أو اكتب اسم فيديو للبحث في يوتيوب مباشرةً، مع تحميل فوري أو قص بصري ومؤثرات صوتية.</p>

      <form id="inspectForm" class="url-bar">
        <div class="url-input-wrap">
          <span id="detectedPlatformTag" class="detected-tag hidden"></span>
          <input type="text" id="inpUrl" placeholder="الصق رابطاً (https://...) أو ابحث في يوتيوب..." required autocomplete="off" />
          <button type="button" class="clear-input-btn hidden" id="btnClearInput" title="مسح">✕</button>
        </div>
        <div class="url-bar-btns">
          <button type="button" class="btn-ghost" id="btnPasteUrl">📋 لصق</button>
          <button type="submit" class="btn-primary" id="btnInspect">تحليل / بحث 🔍</button>
        </div>
      </form>

      <!-- أزرار التحميل الفوري بضغطة واحدة (تظهر عند لصق رابط) -->
      <div id="quickOneTapBar" class="quick-onetap-bar hidden">
        <span class="muted" style="font-size:0.76rem;">⚡ تحميل فوري بدون انتظار التحليل:</span>
        <div class="quick-onetap-btns">
          <button type="button" class="qot-btn" data-qot="mp4_720">🎬 سريع 720p</button>
          <button type="button" class="qot-btn audio" data-qot="mp3_192">🎵 MP3 فوري</button>
          <button type="button" class="qot-btn" data-qot="whatsapp">📱 واتساب</button>
          <a id="qotOpenOrigLink" class="qot-btn yt" href="#" target="_blank" rel="noopener">▶️ فتح الرابط ↗</a>
        </div>
      </div>

      <div id="inspectLoader" class="loader-bar hidden">
        <span class="spinner"></span>
        <span id="inspectLoaderTxt">جاري التحليل...</span>
      </div>

      <div class="mini-stats-bar">
        <span>📥 تحميلاتك: <strong id="statDlCount">0</strong></span>
        <span>💾 المحفوظ: <strong id="statDlMb">0 MB</strong></span>
        <span>⭐ المفضلة: <strong id="statFavCount">0</strong></span>
      </div>
    </section>

    <!-- نتائج البحث المباشر في يوتيوب (كل نتيجة فيها تحميل + فتح على يوتيوب ↗) -->
    <section id="searchResultsCard" class="card stack hidden">
      <div class="modal-head">
        <strong id="searchResultsTitle">🔍 نتائج البحث</strong>
        <div style="display:flex;gap:6px;align-items:center;">
          <a id="btnOpenSearchOnYoutube" class="btn-yt" href="#" target="_blank" rel="noopener">▶️ فتح البحث في يوتيوب ↗</a>
          <button type="button" class="btn-ghost" id="btnCloseSearchCard">✕</button>
        </div>
      </div>
      <div id="searchResultsGrid" class="search-grid"></div>
    </section>

    <!-- المفضلة المحفوظة -->
    <section id="favoritesCard" class="card stack hidden">
      <div class="modal-head">
        <strong>⭐ روابطك المفضلة</strong>
        <button type="button" class="btn-ghost" id="btnCloseFavsCard">✕</button>
      </div>
      <div id="favoritesGrid" class="hist-grid"></div>
    </section>

    <!-- التحميل المتعدد -->
    <section id="batchCard" class="card stack hidden">
      <div class="modal-head">
        <strong>📋 تحميل عدة روابط مرة واحدة (ZIP)</strong>
        <button type="button" class="btn-ghost" id="btnCloseBatchCard">✕</button>
      </div>
      <textarea id="inpBatchUrls" rows="4" dir="ltr" placeholder="https://youtu.be/...\nhttps://www.facebook.com/...\nhttps://www.tiktok.com/..."></textarea>
      <div class="pl-controls">
        <select id="selBatchType">
          <option value="video">🎬 فيديو (MP4)</option>
          <option value="audio">🎵 صوت فقط (MP3 192kbps)</option>
        </select>
        <select id="selBatchQuality">
          <option value="1080">1080p Full HD</option>
          <option value="720" selected>720p HD</option>
          <option value="480">480p متوسطة</option>
        </select>
        <button type="button" class="btn-primary" id="btnStartBatchUrls">📦 تحميل الكل ZIP</button>
      </div>
    </section>

    <!-- قائمة التشغيل -->
    <section id="playlistCard" class="card stack hidden">
      <div class="pl-head">
        <div>
          <h2 id="playlistTitle">—</h2>
          <p class="muted" id="playlistSub">—</p>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn-ghost" id="btnPlSelectAll">تحديد الكل</button>
          <button type="button" class="btn-ghost" id="btnPlClearAll">إلغاء</button>
        </div>
      </div>
      <div class="pl-controls">
        <select id="selPlType">
          <option value="video">🎬 فيديو (MP4)</option>
          <option value="audio">🎵 صوت فقط (MP3)</option>
        </select>
        <select id="selPlQuality">
          <option value="1080">1080p Full HD</option>
          <option value="720" selected>720p HD</option>
          <option value="480">480p متوسطة</option>
        </select>
        <button type="button" class="btn-primary" id="btnPlDownloadZip">📦 تحميل المحدد ZIP</button>
      </div>
      <div id="playlistEntries" class="pl-list"></div>
    </section>

    <!-- نتيجة تحليل الفيديو المفرد -->
    <section id="resultCard" class="card result-card hidden">
      <!-- شريط تنبيه يظهر فقط إذا كان الفيديو مقيّداً من يوتيوب مع زر فتح مباشر على يوتيوب -->
      <div id="restrictedBanner" class="restricted-banner hidden">
        <div id="restrictedText">يوتيوب قيّد هذا السيرفر السحابي مؤقتاً.</div>
        <div class="restricted-actions">
          <a id="btnRestrictedOpenYt" class="btn-yt" href="#" target="_blank" rel="noopener">▶️ فتح الفيديو على يوتيوب ↗</a>
          <button type="button" class="btn-ghost" id="btnRestrictedAddCookies">⚙️ إضافة cookies.txt</button>
        </div>
      </div>

      <div class="media-head">
        <div class="thumb-box" id="thumbBox">
          <img id="mediaThumb" class="media-thumb" src="" alt="" />
          <button type="button" class="thumb-play-btn hidden" id="btnPreviewVideo">▶ معاينة</button>
        </div>
        <div class="media-info">
          <div class="media-badges">
            <span class="badge-platform" id="mediaPlatform">YouTube</span>
            <span class="badge-dur" id="mediaDuration">00:00</span>
          </div>
          <h2 id="mediaTitle">—</h2>
          <p class="muted" id="mediaUploader">—</p>
          <div class="media-quick-links">
            <a id="btnOpenOriginalSource" class="btn-yt" href="#" target="_blank" rel="noopener">▶️ فتح على يوتيوب ↗</a>
            <button type="button" class="btn-ghost" id="btnFavCurrentMedia">☆ حفظ للمفضلة</button>
          </div>
          <div class="rename-row">
            <span>✏️</span>
            <input type="text" id="inpCustomName" placeholder="اسم الملف عند الحفظ (اختياري)..." maxlength="90" />
          </div>
        </div>
      </div>

      <div id="chaptersBar" class="chapters-bar hidden"></div>

      <!-- شريط القص البصري -->
      <div class="visual-trim-card" id="visualTrimCard">
        <div class="vt-head">
          <strong>✂️ قص جزء محدد من المقطع</strong>
          <div class="vt-quick-btns">
            <button type="button" class="chip-mini" id="btnQuick30s">أول 30ث</button>
            <button type="button" class="chip-mini" id="btnQuick60s">أول دقيقة</button>
            <button type="button" class="chip-mini" id="btnResetTrim">الكل ↺</button>
          </div>
        </div>
        <div class="dual-range-wrap" id="dualRangeWrap">
          <div class="dual-track"><div class="dual-fill" id="dualRangeFill"></div></div>
          <input type="range" id="rngTrimStart" min="0" max="100" value="0" step="1" />
          <input type="range" id="rngTrimEnd" min="0" max="100" value="100" step="1" />
        </div>
        <div class="vt-times-row">
          <label>من: <input type="text" id="inpTrimStart" placeholder="00:00" dir="ltr" /></label>
          <span class="muted" id="trimDurationBadge">المقطع بالكامل</span>
          <label>إلى: <input type="text" id="inpTrimEnd" placeholder="النهاية" dir="ltr" /></label>
        </div>
      </div>

      <!-- استوديو المؤثرات القابل للطي -->
      <div class="fx-accordion">
        <button type="button" class="fx-toggle-btn" id="btnToggleFxPanel">
          <span>🎚️ استوديو الصوت والمؤثرات (رفع الصوت • تنقية • سرعة • دمج ترجمة)</span>
          <span id="fxChevron">▾</span>
        </button>
        <div id="fxPanelBody" class="fx-panel-body hidden">
          <select id="selAudioBoost">
            <option value="0">🔊 الصوت: عادي</option>
            <option value="6">🔊 رفع الصوت +6dB</option>
            <option value="10">🔊 رفع قوي +10dB</option>
          </select>
          <select id="selAudioSpeed">
            <option value="1">⏩ السرعة: 1x</option>
            <option value="0.85">🐢 أبطأ 0.85x</option>
            <option value="1.25">⚡ أسرع 1.25x</option>
            <option value="1.5">🚀 أسرع 1.5x</option>
          </select>
          <label class="chk-line"><input type="checkbox" id="chkVoiceClean" /><span>🎙️ تنقية الصوت</span></label>
          <label class="chk-line"><input type="checkbox" id="chkMuteVideo" /><span>🔇 صامت</span></label>
          <div id="embedSubWrap" class="hidden"><select id="selEmbedSub"></select></div>
        </div>
      </div>

      <div class="mode-tabs">
        <button type="button" class="mode-tab active" data-mtab="video">🎬 فيديو</button>
        <button type="button" class="mode-tab" data-mtab="audio">🎵 صوت</button>
        <button type="button" class="mode-tab" data-mtab="subs">💬 ترجمة ونص</button>
        <button type="button" class="mode-tab" data-mtab="extras">✨ أدوات سريعة</button>
      </div>

      <div id="formatsGrid" class="formats-grid"></div>

      <div id="transcriptBox" class="transcript-box hidden">
        <div class="modal-head">
          <strong>📜 النص الكامل للفيديو</strong>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn-primary" id="btnCopyTranscript">📋 نسخ</button>
            <button type="button" class="btn-ghost" id="btnCloseTranscript">✕</button>
          </div>
        </div>
        <textarea id="txtTranscript" rows="7" readonly></textarea>
      </div>
    </section>

    <!-- شريط التقدم الحي -->
    <section id="progressBox" class="card progress-box hidden">
      <div class="prog-top">
        <strong id="progStage">جاري التجهيز...</strong>
        <span id="progPct" class="prog-pct">0%</span>
      </div>
      <div class="prog-track"><div id="progFill" class="prog-fill"></div></div>
      <div class="prog-foot">
        <span id="progMeta" class="muted"></span>
        <div style="display:flex;gap:7px;flex-wrap:wrap;">
          <button type="button" class="btn-ghost" id="btnToggleLog">📟 السجل</button>
          <a id="progOpenYtFallback" class="btn-yt hidden" href="#" target="_blank" rel="noopener">▶️ فتح على يوتيوب ↗</a>
          <button type="button" class="btn-ghost hidden" id="btnShowQrTransfer">📱 QR للموبايل</button>
          <a id="manualSaveBtn" class="btn-primary hidden" href="#" download>⬇️ حفظ الملف</a>
        </div>
      </div>
      <pre id="progLogPre" class="log-pre hidden" dir="ltr"></pre>
    </section>

    <!-- ملفاتي على السيرفر -->
    <section id="storedFilesBox" class="card stack hidden">
      <div class="modal-head">
        <h3 class="sec-title">💾 الملفات الجاهزة على السيرفر</h3>
        <button type="button" class="btn-danger" id="btnClearAllFiles">🧹 تنظيف الكل</button>
      </div>
      <div id="storedFilesList" class="stack"></div>
    </section>

    <!-- آخر الروابط -->
    <section id="historyWrap" class="stack hidden">
      <h3 class="sec-title">🕒 آخر الروابط</h3>
      <div id="historyList" class="hist-grid"></div>
    </section>
  </main>

  <!-- شريط التنقل السفلي الاحترافي للموبايل (Mobile Bottom Navigation) -->
  <nav class="mobile-bottom-nav" id="mobileBottomNav" aria-label="التنقل السريع">
    <button type="button" class="mnav-btn active" data-mnav="home"><span>🏠</span><small>الرئيسية</small></button>
    <button type="button" class="mnav-btn" data-mnav="favs"><span>⭐</span><small>المفضلة</small></button>
    <button type="button" class="mnav-btn" data-mnav="batch"><span>📋</span><small>متعدد</small></button>
    <button type="button" class="mnav-btn" data-mnav="files"><span>💾</span><small>ملفاتي</small></button>
    <button type="button" class="mnav-btn" data-mnav="settings"><span>⚙️</span><small>الإعدادات</small></button>
  </nav>

  <!-- نافذة معاينة الفيديو -->
  <div id="previewModal" class="modal-backdrop hidden">
    <div class="modal-card" style="width:min(680px,100%);">
      <div class="modal-head">
        <strong>▶️ معاينة سريعة</strong>
        <button type="button" class="btn-ghost" id="btnClosePreviewModal">✕</button>
      </div>
      <div class="preview-iframe-wrap"><iframe id="previewIframe" allowfullscreen></iframe></div>
    </div>
  </div>

  <!-- نافذة QR -->
  <div id="qrModal" class="modal-backdrop hidden">
    <div class="modal-card" style="width:min(360px,100%);text-align:center;">
      <div class="modal-head">
        <strong>📱 امسح الكود لتحميل الملف على موبايلك</strong>
        <button type="button" class="btn-ghost" id="btnCloseQrModal">✕</button>
      </div>
      <img id="qrImg" class="qr-img" src="" alt="QR Code" />
      <p class="muted" style="font-size:0.78rem;">على Codespaces تأكد أن منفذ <code>8080</code> في Ports مضبوط على <b>Public</b>.</p>
    </div>
  </div>

  <!-- نافذة إعدادات يوتيوب والمشرف -->
  <div id="cookiesModal" class="modal-backdrop hidden">
    <div class="modal-card">
      <div class="modal-head">
        <strong>⚙️ لوحة المشرف — تجاوز قيود يوتيوب</strong>
        <button type="button" class="btn-ghost" id="btnCloseCookiesModal">✕</button>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn-primary" id="btnTestYoutube">🧪 فحص اتصال يوتيوب</button>
        <button type="button" class="btn-ghost" id="btnUpdateEngine">🔄 تحديث yt-dlp</button>
      </div>
      <div id="ytTestResultBox" class="test-result hidden"></div>

      <div class="divider"></div>
      <strong style="font-size:0.9rem;">🍪 رفع ملف cookies.txt (للمشرف مرة واحدة)</strong>
      <p class="muted" id="cookiesStateHint" style="font-size:0.8rem;">—</p>
      <div class="guide-steps">
        <div><strong>1.</strong> ثبّت إضافة Chrome: <code>Get cookies.txt LOCALLY</code> وفعّلها في التصفح الخفي.</div>
        <div><strong>2.</strong> افتح نافذة خفية (<code>Ctrl+Shift+N</code>) وسجل دخول على يوتيوب بحساب فرعي.</div>
        <div><strong>3.</strong> اضغط <b>Export</b> من الإضافة ثم اقفل النافذة الخفية فوراً بدون تسجيل خروج.</div>
        <div><strong>4.</strong> ارفع الملف هنا واضغط <b>حفظ الكوكيز</b> ثم <b>🧪 فحص اتصال يوتيوب</b>.</div>
      </div>
      <input type="file" id="cookiesFileInput" accept=".txt" />
      <textarea id="inpCookiesText" rows="3" dir="ltr" placeholder="# Netscape HTTP Cookie File..."></textarea>
      <div class="modal-actions">
        <button type="button" class="btn-primary" id="btnSaveCookies">حفظ الكوكيز ✓</button>
        <button type="button" class="btn-danger" id="btnClearCookies">حذف الكوكيز</button>
      </div>

      <div class="divider"></div>
      <label class="chk-line"><input type="checkbox" id="chkPublicFallback" checked /><span>⚡ الجسر السحابي البديل ليوتيوب (Piped + Invidious)</span></label>
      <label class="chk-line"><input type="checkbox" id="chkForceIpv4" checked /><span>إجبار IPv4 (-4) لتقليل قيود السحابة</span></label>
      <label class="chk-line"><input type="checkbox" id="chkEmbedMeta" checked /><span>دمج الغلاف والبيانات داخل MP3</span></label>
      <input type="text" id="inpProxyUrl" dir="ltr" placeholder="بروكسي اختياري: http://user:pass@ip:port" />
      <button type="button" class="btn-ghost" id="btnSaveEngineSettings">💾 حفظ إعدادات المحرك</button>
    </div>
  </div>

  <div id="toast" class="toast hidden"></div>
  <script src="/app.js"></script>
</body>
</html>
`);

// ============================================================================
// 4. إضافة CSS الموبايل الفخم (Bottom Nav + Quick One-Tap + Restricted Banner + Touch Targets)
// ============================================================================
const MOBILE_V5_CSS = `
/* ================= V5 MOBILE-FIRST UX & YOUTUBE DIRECT ACTIONS ================= */
.btn-yt {
  border-radius: 11px;
  padding: 8px 13px;
  font-family: inherit;
  font-weight: 800;
  font-size: 0.82rem;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: rgba(239, 68, 68, 0.16);
  border: 1px solid rgba(239, 68, 68, 0.45);
  color: #f87171;
  transition: transform 0.14s ease, background 0.15s ease;
}
[data-theme="light"] .btn-yt { color: #dc2626; }
.btn-yt:hover { background: rgba(239, 68, 68, 0.25); }
.btn-yt:active { transform: scale(0.96); }

.url-bar-btns { display: flex; gap: 8px; }
.quick-onetap-bar {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 14px;
  background: var(--card-2);
  border: 1px dashed rgba(16, 185, 129, 0.4);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.quick-onetap-btns { display: flex; gap: 7px; flex-wrap: wrap; justify-content: center; }
.qot-btn {
  border-radius: 999px;
  padding: 7px 14px;
  font-family: inherit;
  font-size: 0.8rem;
  font-weight: 800;
  cursor: pointer;
  text-decoration: none;
  border: 1px solid rgba(16, 185, 129, 0.4);
  background: rgba(16, 185, 129, 0.14);
  color: var(--accent);
}
.qot-btn.audio { border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.14); color: var(--gold); }
.qot-btn.yt { border-color: rgba(239, 68, 68, 0.45); background: rgba(239, 68, 68, 0.14); color: #f87171; }
[data-theme="light"] .qot-btn.yt { color: #dc2626; }

.media-quick-links { display: flex; gap: 7px; flex-wrap: wrap; margin-top: 4px; }
.restricted-banner {
  margin-bottom: 14px;
  padding: 12px 14px;
  border-radius: 14px;
  background: rgba(245, 158, 11, 0.13);
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: var(--text);
  font-size: 0.85rem;
  line-height: 1.65;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.restricted-actions { display: flex; gap: 8px; flex-wrap: wrap; }

.sr-actions-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 6px;
  padding: 0 10px 10px;
}
.sr-card { cursor: default !important; }

.mobile-bottom-nav {
  display: none;
}

@media (max-width: 720px) {
  .desktop-only { display: none !important; }
  .shell { padding: 4px 10px calc(92px + env(safe-area-inset-bottom, 0px)); gap: 12px; }
  .card { padding: 15px 13px; border-radius: 18px; }
  .hero-card h1 { font-size: 1.18rem; }
  .url-bar { flex-direction: column; }
  .url-bar-btns { display: grid; grid-template-columns: auto 1fr; gap: 8px; width: 100%; }
  .btn-primary, .btn-ghost, .btn-dl, .btn-yt { min-height: 42px; }
  .thumb-box { width: 100%; }
  .formats-grid { grid-template-columns: 1fr; }
  .search-grid { grid-template-columns: 1fr; }
  .hist-grid { grid-template-columns: 1fr; }
  .toast { bottom: calc(76px + env(safe-area-inset-bottom, 0px)); width: min(92vw, 380px); text-align: center; }

  .mobile-bottom-nav {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 95;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 2px;
    padding: 6px 6px calc(8px + env(safe-area-inset-bottom, 0px));
    background: var(--card);
    border-top: 1px solid var(--border);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    box-shadow: 0 -8px 26px rgba(0, 0, 0, 0.3);
  }
  .mnav-btn {
    border: none;
    background: transparent;
    color: var(--muted);
    font-family: inherit;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 5px 2px;
    border-radius: 12px;
    cursor: pointer;
  }
  .mnav-btn span { font-size: 1.15rem; line-height: 1.1; }
  .mnav-btn small { font-size: 0.68rem; font-weight: 700; }
  .mnav-btn.active { background: rgba(16, 185, 129, 0.15); color: var(--accent); }
}
`;
const baseCss = fs.readFileSync("public/style.css", "utf8");
if (!baseCss.includes("V5 MOBILE-FIRST UX")) {
  write("public/style.css", baseCss + "\n" + MOBILE_V5_CSS);
}

// ============================================================================
// 5. ترقية public/app.js إلى v5
// ============================================================================
write("public/app.js", String.raw`(() => {
  "use strict";

  const HISTORY_KEY = "sahb_recent_links_v5";
  const FAV_KEY = "sahb_favorites_v1";
  const STATS_KEY = "sahb_user_stats_v1";
  const THEME_KEY = "sahb_theme_v1";
  const $ = (id) => document.getElementById(id);

  let currentMedia = null;
  let currentClientUsed = "default";
  let currentPlaylist = null;
  let activeTab = "video";
  let activePollTimer = null;
  let lastDownloadUrl = "";
  let lastAttemptedUrl = "";

  // --- Theme ---
  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem(THEME_KEY, t);
    $("btnToggleTheme").textContent = t === "light" ? "🌙" : "☀️";
  }
  applyTheme(localStorage.getItem(THEME_KEY) || "dark");
  $("btnToggleTheme").onclick = () => {
    applyTheme(document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light");
  };

  // --- Stats & Favorites ---
  function getFavs() {
    try { return JSON.parse(localStorage.getItem(FAV_KEY) || "[]"); } catch { return []; }
  }
  function saveFavs(list) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(list.slice(0, 40))); } catch {}
    $("statFavCount").textContent = String(list.length);
    renderFavorites();
  }
  function isFavUrl(url) { return getFavs().some((x) => x.url === url); }

  function loadStats() {
    let st = { count: 0, mb: 0 };
    try { st = JSON.parse(localStorage.getItem(STATS_KEY) || "null") || st; } catch {}
    $("statDlCount").textContent = String(st.count || 0);
    $("statDlMb").textContent = Number(st.mb || 0).toFixed(1) + " MB";
    $("statFavCount").textContent = String(getFavs().length);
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
    const isHttp = /^https?:\/\//i.test(val);
    $("btnClearInput").classList.toggle("hidden", !val);
    $("quickOneTapBar").classList.toggle("hidden", !isHttp);
    if (isHttp) $("qotOpenOrigLink").href = val;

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
        : "لا يوجد cookies.txt حالياً — يعمل محرك InnerTube المباشر والجسر السحابي تلقائياً.";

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
      fill.style.left = ((s / totalDur) * 100) + "%";
      fill.style.right = (100 - (e / totalDur) * 100) + "%";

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
    iStart.onchange = () => { rStart.value = String(Math.max(0, Math.min(totalDur - 2, parseSec(iStart.value)))); refreshFill(false); };
    iEnd.onchange = () => { rEnd.value = String(iEnd.value.trim() ? Math.max(2, Math.min(totalDur, parseSec(iEnd.value))) : totalDur); refreshFill(false); };

    $("btnQuick30s").onclick = () => { rStart.value = "0"; rEnd.value = String(Math.min(30, totalDur)); refreshFill(true); };
    $("btnQuick60s").onclick = () => { rStart.value = "0"; rEnd.value = String(Math.min(60, totalDur)); refreshFill(true); };
    $("btnResetTrim").onclick = () => { rStart.value = "0"; rEnd.value = String(totalDur); refreshFill(true); };
    refreshFill(true);
    card.classList.remove("hidden");
  }

  function renderFavorites() {
    const grid = $("favoritesGrid");
    const list = getFavs();
    if (!list.length) {
      grid.innerHTML = '<div class="empty-note">لا توجد روابط مفضلة بعد — اضغط «☆ حفظ للمفضلة» على أي فيديو.</div>';
      return;
    }
    grid.innerHTML = list.map((item, idx) =>
      '<div class="hist-item" style="justify-content:space-between;">' +
        '<div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;cursor:pointer;" data-fav-open="' + idx + '">' +
          (item.thumbnail ? '<img src="' + esc(item.thumbnail) + '" alt="" />' : '<div class="hist-ph">⭐</div>') +
          '<div class="hist-info"><strong>' + esc(item.title) + '</strong><span>' + esc(item.platform) + '</span></div>' +
        '</div>' +
        '<div style="display:flex;gap:5px;flex-shrink:0;">' +
          '<a class="btn-yt" href="' + esc(item.url) + '" target="_blank" rel="noopener" style="padding:6px 9px;">↗</a>' +
          '<button type="button" class="btn-danger" data-fav-del="' + idx + '" style="padding:6px 9px;">✕</button>' +
        '</div>' +
      '</div>'
    ).join("");

    grid.querySelectorAll("[data-fav-open]").forEach((el) => {
      el.onclick = () => {
        const it = list[Number(el.dataset.favOpen)];
        if (it?.url) {
          $("inpUrl").value = it.url;
          syncUrlInputBadge();
          $("favoritesCard").classList.add("hidden");
          handleUrlOrSearch(it.url);
        }
      };
    });
    grid.querySelectorAll("[data-fav-del]").forEach((btn) => {
      btn.onclick = () => {
        const cur = getFavs();
        cur.splice(Number(btn.dataset.favDel), 1);
        saveFavs(cur);
        showToast("تم الحذف من المفضلة");
      };
    });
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
      if (!opts.length) {
        grid.innerHTML =
          '<div class="empty-note">' +
            'التحميل المباشر مقيّد مؤقتاً من يوتيوب على هذا السيرفر — يمكنك فتح الفيديو على يوتيوب أو حفظ الغلاف من تبويب «✨ أدوات سريعة».' +
          '</div>';
        return;
      }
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

      grid.innerHTML = cards + waCard;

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
      if (!opts.length) {
        grid.innerHTML = '<div class="empty-note">لا توجد صيغ صوتية متاحة حالياً — أضف cookies.txt في الإعدادات لتفعيل التحميل من يوتيوب.</div>';
        return;
      }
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
      const hasStreams = (currentMedia.videoOptions || []).length > 0 || (currentMedia.audioOptions || []).length > 0;
      grid.innerHTML =
        '<div class="fmt-card">' +
          '<div class="fmt-meta"><strong>🖼️ صورة الغلاف بأعلى دقة (Thumbnail HD)</strong><div class="fmt-tags"><span class="tag-ext">JPG</span><span class="tag-size">تعمل دائماً</span></div></div>' +
          '<button type="button" class="btn-dl" id="btnDlThumb">⬇ حفظ الغلاف</button>' +
        '</div>' +
        (hasStreams ? (
          '<div class="fmt-card special">' +
            '<div class="fmt-meta"><strong>🔔 صنع نغمة رنين (30 ثانية MP3)</strong><div class="fmt-tags"><span class="tag-ext">MP3</span><span class="tag-size">تبدأ من وقت «من»</span></div></div>' +
            '<button type="button" class="btn-dl audio" id="btnDlRingtone">⬇ نغمة 30ث</button>' +
          '</div>' +
          '<div class="fmt-card">' +
            '<div class="fmt-meta"><strong>🎞️ تحويل جزء من الفيديو إلى GIF متحرك</strong><div class="fmt-tags"><span class="tag-ext">GIF</span><span class="tag-size">افتراضي 6 ثوانٍ</span></div></div>' +
            '<button type="button" class="btn-dl audio" id="btnDlGif">⬇ إنشاء GIF</button>' +
          '</div>'
        ) : '');

      $("btnDlThumb").onclick = () => startDownload({ customFilename: $("inpCustomName")?.value.trim() || "", url: currentMedia.url, title: currentMedia.title, mode: "thumbnail", thumbnail: currentMedia.thumbnail });
      $("btnDlRingtone")?.addEventListener("click", () => startDownload({ ...getFxPayload(), url: currentMedia.url, title: currentMedia.title, mode: "ringtone", audioBitrate: 192, directAudioUrl: firstAud.directAudioUrl || "", clientUsed: currentClientUsed }));
      $("btnDlGif")?.addEventListener("click", () => startDownload({ customFilename: $("inpCustomName")?.value.trim() || "", url: currentMedia.url, title: currentMedia.title, mode: "gif", directVideoUrl: firstVid.directVideoUrl || "", clientUsed: currentClientUsed }));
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
        '<a class="btn-yt" href="' + esc(e.url) + '" target="_blank" rel="noopener" style="padding:5px 8px;">↗</a>' +
        '<button type="button" class="btn-ghost" data-pl-single="' + idx + '" style="padding:5px 9px;">تفاصيل</button>' +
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
    $("btnOpenSearchOnYoutube").href = "https://www.youtube.com/results?search_query=" + encodeURIComponent(query);

    try {
      const res = await api("/search", { method: "POST", body: { query } });
      const items = res.results || [];
      $("searchResultsTitle").textContent = "🔍 نتائج البحث عن: «" + query + "» (" + items.length + ")";
      const grid = $("searchResultsGrid");
      grid.innerHTML = items.map((it, idx) =>
        '<article class="sr-card">' +
          '<div class="sr-thumb-wrap" data-sr-pick="' + idx + '" style="cursor:pointer;">' +
            (it.thumbnail ? '<img src="' + esc(it.thumbnail) + '" alt="" loading="lazy" />' : '') +
            (it.duration ? '<span class="sr-dur">' + fmtDuration(it.duration) + '</span>' : '') +
          '</div>' +
          '<div class="sr-body">' +
            '<strong>' + esc(it.title) + '</strong>' +
            '<span>👤 ' + esc(it.uploader) + '</span>' +
          '</div>' +
          '<div class="sr-actions-row">' +
            '<button type="button" class="btn-dl" data-sr-pick="' + idx + '">⬇ تحليل وتحميل</button>' +
            '<a class="btn-yt" href="' + esc(it.url) + '" target="_blank" rel="noopener">▶️ يوتيوب ↗</a>' +
          '</div>' +
        '</article>'
      ).join("");
      grid.querySelectorAll("[data-sr-pick]").forEach((el) => {
        el.onclick = () => {
          const chosen = items[Number(el.dataset.srPick)];
          if (chosen?.url) {
            $("inpUrl").value = chosen.url;
            syncUrlInputBadge();
            $("searchResultsCard").classList.add("hidden");
            handleUrlOrSearch(chosen.url, true);
          }
        };
      });
      $("searchResultsCard").classList.remove("hidden");
      $("searchResultsCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showToast(err.message, true);
      $("searchResultsTitle").textContent = "🔍 تعذر جلب النتائج داخلياً — افتح البحث على يوتيوب مباشرة";
      $("searchResultsGrid").innerHTML =
        '<div class="empty-note"><a class="btn-yt" href="https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '" target="_blank" rel="noopener">▶️ افتح البحث «' + esc(query) + '» على يوتيوب ↗</a></div>';
      $("searchResultsCard").classList.remove("hidden");
    } finally {
      btn.disabled = false; btn.textContent = "تحليل / بحث 🔍";
      $("inspectLoader").classList.add("hidden");
    }
  }

  function syncFavBtnText() {
    if (!currentMedia) return;
    $("btnFavCurrentMedia").textContent = isFavUrl(currentMedia.url) ? "⭐ في المفضلة" : "☆ حفظ للمفضلة";
  }

  async function handleUrlOrSearch(rawInput, forceSingle = false) {
    const val = String(rawInput || "").trim();
    if (!val) { showToast("اكتب اسم فيديو أو الصق رابطاً أولاً", true); return; }
    if (!/^https?:\/\//i.test(val)) return runYoutubeSearch(val);

    lastAttemptedUrl = val;
    const btn = $("btnInspect");
    btn.disabled = true; btn.textContent = "⏳ جاري التحليل...";
    $("inspectLoaderTxt").textContent = "⚡ جاري التحليل عبر محرك السحب متعدد الطبقات...";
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

      // إظهار شريط التقييد مع زر فتح يوتيوب إذا رجعت الطبقة الاحتياطية فقط
      const isRestricted = Boolean(res.restricted);
      $("restrictedBanner").classList.toggle("hidden", !isRestricted);
      if (isRestricted) {
        $("restrictedText").textContent = res.restrictedMessage || "هذا الفيديو مقيّد مؤقتاً من السيرفر السحابي.";
        $("btnRestrictedOpenYt").href = currentMedia.url;
      }

      $("mediaThumb").src = currentMedia.thumbnail || "";
      $("thumbBox").classList.toggle("hidden", !currentMedia.thumbnail);
      $("btnPreviewVideo").classList.toggle("hidden", !currentMedia.videoId);
      $("mediaPlatform").textContent = currentMedia.platform || "Media";
      $("mediaDuration").textContent = currentMedia.duration > 0 ? ("⏱ " + fmtDuration(currentMedia.duration)) : "مباشر / غير محدد";
      $("mediaTitle").textContent = currentMedia.title;
      $("mediaUploader").textContent = currentMedia.uploader ? ("👤 " + currentMedia.uploader) : "";
      $("inpCustomName").value = currentMedia.title;
      $("btnOpenOriginalSource").href = currentMedia.url;
      $("btnOpenOriginalSource").textContent = /youtube\.com|youtu\.be/i.test(currentMedia.url) ? "▶️ فتح على يوتيوب ↗" : "🌐 فتح الرابط الأصلي ↗";
      syncFavBtnText();

      setupVisualTrimmer(currentMedia.duration || 0);

      const subSel = $("selEmbedSub");
      const subs = currentMedia.subtitles || [];
      subSel.innerHTML = '<option value="">💬 بدون دمج ترجمة</option>' +
        subs.map((s) => '<option value="' + esc(s.lang) + '">💬 دمج: ' + esc(s.label) + '</option>').join("");
      $("embedSubWrap").classList.toggle("hidden", !subs.length || currentClientUsed.includes("bridge") || currentClientUsed.includes("innertube"));

      const chWrap = $("chaptersBar");
      const chs = currentMedia.chapters || [];
      if (chs.length) {
        chWrap.classList.remove("hidden");
        chWrap.innerHTML = '<span class="muted">📑 الفصول:</span>' +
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

      activeTab = isRestricted ? "extras" : ((currentMedia.videoOptions && currentMedia.videoOptions.length) ? "video" : "audio");
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b.dataset.mtab === activeTab));
      renderSingleOptions();
      $("resultCard").classList.remove("hidden");
      $("resultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false; btn.textContent = "تحليل / بحث 🔍";
      $("inspectLoader").classList.add("hidden");
    }
  }

  async function startDownload(payload) {
    clearInterval(activePollTimer);
    if (payload.url) lastAttemptedUrl = payload.url;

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
    $("progOpenYtFallback").classList.add("hidden");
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
            if (lastAttemptedUrl) {
              $("progOpenYtFallback").href = lastAttemptedUrl;
              $("progOpenYtFallback").classList.remove("hidden");
            }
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
      if (lastAttemptedUrl) {
        $("progOpenYtFallback").href = lastAttemptedUrl;
        $("progOpenYtFallback").classList.remove("hidden");
      }
      showToast(err.message, true);
    }
  }

  // --- Quick One-Tap Download Buttons ---
  document.querySelectorAll("[data-qot]").forEach((btn) => {
    btn.onclick = () => {
      const url = $("inpUrl").value.trim();
      if (!/^https?:\/\//i.test(url)) { showToast("الصق رابطاً أولاً", true); return; }
      const kind = btn.dataset.qot;
      if (kind === "mp3_192") {
        startDownload({ url, mode: "audio", audioFormat: "mp3", audioBitrate: 192 });
      } else if (kind === "whatsapp") {
        startDownload({ url, mode: "video", whatsappReady: true });
      } else {
        startDownload({ url, mode: "video", height: 720 });
      }
    };
  });

  // --- Mobile Bottom Navigation ---
  document.querySelectorAll("[data-mnav]").forEach((btn) => {
    btn.onclick = () => {
      const tab = btn.dataset.mnav;
      document.querySelectorAll("[data-mnav]").forEach((b) => b.classList.toggle("active", b === btn));
      if (tab === "home") {
        $("favoritesCard").classList.add("hidden");
        $("batchCard").classList.add("hidden");
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else if (tab === "favs") {
        renderFavorites();
        $("favoritesCard").classList.remove("hidden");
        $("favoritesCard").scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (tab === "batch") {
        $("batchCard").classList.remove("hidden");
        $("batchCard").scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (tab === "files") {
        loadStoredFiles().then(() => {
          if ($("storedFilesBox").classList.contains("hidden")) showToast("لا توجد ملفات محفوظة على السيرفر حالياً");
          else $("storedFilesBox").scrollIntoView({ behavior: "smooth", block: "start" });
        });
      } else if (tab === "settings") {
        $("ytTestResultBox").classList.add("hidden");
        $("cookiesModal").classList.remove("hidden");
      }
    };
  });

  // General Events
  $("inspectForm").addEventListener("submit", (e) => { e.preventDefault(); handleUrlOrSearch($("inpUrl").value); });
  $("btnPasteUrl").addEventListener("click", async () => {
    try { const txt = await navigator.clipboard.readText(); if (txt) { $("inpUrl").value = txt.trim(); syncUrlInputBadge(); handleUrlOrSearch(txt.trim()); } }
    catch { showToast("استخدم Ctrl+V للصق الرابط"); $("inpUrl").focus(); }
  });
  $("btnFavCurrentMedia").onclick = () => {
    if (!currentMedia) return;
    let list = getFavs();
    if (isFavUrl(currentMedia.url)) {
      list = list.filter((x) => x.url !== currentMedia.url);
      saveFavs(list);
      showToast("تمت الإزالة من المفضلة");
    } else {
      list.unshift({ url: currentMedia.url, title: currentMedia.title, platform: currentMedia.platform, thumbnail: currentMedia.thumbnail || "", duration: currentMedia.duration || 0 });
      saveFavs(list);
      showToast("⭐ تم الحفظ في المفضلة ✓");
    }
    syncFavBtnText();
  };
  $("btnToggleFavsTop").onclick = () => { renderFavorites(); $("favoritesCard").classList.toggle("hidden"); };
  $("btnCloseFavsCard").onclick = () => $("favoritesCard").classList.add("hidden");
  $("btnToggleBatchBox").onclick = () => $("batchCard").classList.toggle("hidden");
  $("btnCloseBatchCard").onclick = () => $("batchCard").classList.add("hidden");
  $("btnRestrictedAddCookies").onclick = () => { $("ytTestResultBox").classList.add("hidden"); $("cookiesModal").classList.remove("hidden"); };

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
  renderFavorites();
  loadStoredFiles();
})();
`);

console.log("\n🎉 تم ترقية «سَحب Pro v5» (محرك InnerTube المباشر + oEmbed + واجهة الموبايل + PWA + المفضلة + التحميل الفوري) بنجاح 100%!");