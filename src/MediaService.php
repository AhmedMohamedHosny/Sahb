<?php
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
