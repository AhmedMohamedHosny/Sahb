const fs = require("fs");
const path = require("path");

function write(relPath, content) {
  const dir = path.dirname(relPath);
  if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(relPath, content, "utf8");
  console.log("✅ تم تحديث:", relPath);
}

// 1) تحديث Dockerfile لإضافة Node.js (JS Runtime لـ yt-dlp)
write("Dockerfile", `FROM php:8.3-apache

RUN apt-get update && apt-get install -y --no-install-recommends \\
    ffmpeg python3 nodejs curl ca-certificates libzip-dev zip unzip \\
    && docker-php-ext-install zip \\
    && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \\
    && chmod a+rx /usr/local/bin/yt-dlp \\
    && a2enmod rewrite \\
    && rm -rf /var/lib/apt/lists/*

ENV APACHE_DOCUMENT_ROOT=/var/www/html/public
RUN sed -ri -e 's!/var/www/html!\${APACHE_DOCUMENT_ROOT}!g' /etc/apache2/sites-available/*.conf \\
    && sed -ri -e 's!/var/www/!\${APACHE_DOCUMENT_ROOT}!g' /etc/apache2/apache2.conf /etc/apache2/conf-available/*.conf \\
    && sed -i 's/AllowOverride None/AllowOverride All/g' /etc/apache2/apache2.conf

WORKDIR /var/www/html
COPY . /var/www/html
RUN mkdir -p /var/www/html/storage/downloads /var/www/html/storage/jobs \\
    && chown -R www-data:www-data /var/www/html/storage

EXPOSE 80
CMD ["apache2-foreground"]
`);

// ملف تشغيل سريع على جهازك الويندوز (IP منزلي = صفر قيود يوتيوب)
write("start-windows.bat", `@echo off
title Sahb Pro - Local PHP Server
echo Starting Sahb Pro on http://localhost:8080 ...
start "" "http://localhost:8080"
php -S 127.0.0.1:8080 -t public public/index.php
pause
`);

// 2) ترقية src/MediaService.php إلى الإصدار v3 (yt-dlp EJS + جسر Piped السحابي + بحث يوتيوب + Transcript + FFmpeg FX)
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

        return [
            'ok' => true,
            'ytDlpReady' => $ytdlp !== null,
            'ytDlpVersion' => $ytVer ?: '',
            'ffmpegReady' => $ffmpeg !== null,
            'jsRuntime' => $deno ? 'deno' : ($node ? 'node' : 'none'),
            'hasCookies' => is_file(self::cookiesPath()) && filesize(self::cookiesPath()) > 20,
            'hasProxy' => trim((string)$sets['proxy']) !== '',
            'settings' => $sets,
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
        if (preg_match('/[?&]v=([a-zA-Z0-9_-]{11})/', $url, $m)) {
            return $m[1];
        }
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
            $args[] = '--js-runtimes';
            $args[] = 'deno:' . $deno;
            $args[] = '--remote-components';
            $args[] = 'ejs:github';
        } elseif ($node) {
            $args[] = '--js-runtimes';
            $args[] = 'node:' . $node;
            $args[] = '--remote-components';
            $args[] = 'ejs:github';
        }

        if (!empty($sets['forceIpv4'])) $args[] = '-4';
        if (!empty($sets['proxy'])) {
            $args[] = '--proxy';
            $args[] = (string)$sets['proxy'];
        }

        $cookies = self::cookiesPath();
        if (is_file($cookies) && filesize($cookies) > 20) {
            $args[] = '--cookies';
            $args[] = $cookies;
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

    private static function httpGetJson(string $url, int $timeout = 8): ?array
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

    private static function fallbackYoutubeInspect(string $videoId, string $origUrl): ?array
    {
        $pipedMirrors = [
            'https://api.piped.private.coffee',
            'https://pipedapi.kavin.rocks',
            'https://pipedapi.adminforge.de',
            'https://api.piped.projectsegfau.lt',
        ];
        foreach ($pipedMirrors as $base) {
            $data = self::httpGetJson($base . '/streams/' . rawurlencode($videoId), 7);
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
                        '_s' => $score,
                        'formatId' => 'direct',
                        'directVideoUrl' => (string)$vs['url'],
                        'directAudioUrl' => $videoOnly ? $bestAudioUrl : '',
                        'height' => $h,
                        'label' => self::qualityLabel($h),
                        'fps' => (int)($vs['fps'] ?? 30),
                        'ext' => 'mp4',
                        'hasAudio' => !$videoOnly,
                        'sizeBytes' => $total,
                        'sizeMB' => $total > 0 ? round($total / (1024 * 1024), 1) : null,
                        'sizeExact' => false,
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

            $subtitles = [];
            foreach (array_slice((array)($data['subtitles'] ?? []), 0, 14) as $sub) {
                if (empty($sub['code']) || empty($sub['url'])) continue;
                $subtitles[] = [
                    'lang' => (string)$sub['code'],
                    'label' => (string)($sub['name'] ?? $sub['code']) . (!empty($sub['autoGenerated']) ? ' (تلقائية)' : ' (رسمية ✓)'),
                    'auto' => !empty($sub['autoGenerated']),
                    'directSubUrl' => (string)$sub['url'],
                ];
            }

            $chapters = [];
            foreach (array_slice((array)($data['chapters'] ?? []), 0, 25) as $idx => $ch) {
                $nextStart = isset($data['chapters'][$idx + 1]['start']) ? (int)$data['chapters'][$idx + 1]['start'] : $duration;
                $chapters[] = ['title' => (string)($ch['title'] ?? ''), 'start' => (int)($ch['start'] ?? 0), 'end' => $nextStart];
            }

            return [
                'ok' => true,
                'type' => 'single',
                'clientUsed' => 'piped_bridge',
                'media' => [
                    'url' => $origUrl,
                    'title' => (string)$data['title'],
                    'uploader' => (string)($data['uploader'] ?? ''),
                    'platform' => 'YouTube (جسر سحابي ⚡)',
                    'thumbnail' => (string)($data['thumbnailUrl'] ?? ('https://i.ytimg.com/vi/' . $videoId . '/hqdefault.jpg')),
                    'duration' => $duration,
                    'viewCount' => (int)($data['views'] ?? 0),
                    'videoOptions' => $videoOptions,
                    'audioOptions' => $audioOptions,
                    'subtitles' => $subtitles,
                    'chapters' => $chapters,
                ],
            ];
        }
        return null;
    }

    public static function searchYoutube(string $query): array
    {
        $q = trim($query);
        if (mb_strlen($q) < 2) Response::error('اكتب كلمة بحث واضحة (حرفين على الأقل).', 422);

        $pipedMirrors = [
            'https://api.piped.private.coffee',
            'https://pipedapi.kavin.rocks',
            'https://pipedapi.adminforge.de',
        ];
        foreach ($pipedMirrors as $base) {
            $data = self::httpGetJson($base . '/search?q=' . rawurlencode($q) . '&filter=videos', 6);
            if ($data && !empty($data['items'])) {
                $results = [];
                foreach (array_slice($data['items'], 0, 12) as $it) {
                    if (($it['type'] ?? '') !== 'stream' || empty($it['url'])) continue;
                    $vidUrl = str_starts_with((string)$it['url'], 'http')
                        ? (string)$it['url']
                        : ('https://www.youtube.com' . (string)$it['url']);
                    $results[] = [
                        'title' => (string)($it['title'] ?? ''),
                        'uploader' => (string)($it['uploaderName'] ?? ''),
                        'duration' => (int)($it['duration'] ?? 0),
                        'thumbnail' => (string)($it['thumbnail'] ?? ''),
                        'url' => $vidUrl,
                    ];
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
                    $results[] = [
                        'title' => (string)($e['title'] ?? ''),
                        'uploader' => (string)($e['uploader'] ?? $e['channel'] ?? ''),
                        'duration' => (int)round((float)($e['duration'] ?? 0)),
                        'thumbnail' => (string)($e['thumbnails'][0]['url'] ?? ('https://i.ytimg.com/vi/' . $id . '/hqdefault.jpg')),
                        'url' => 'https://www.youtube.com/watch?v=' . $id,
                    ];
                }
                if ($results) return ['ok' => true, 'results' => $results];
            }
        }
        Response::error('تعذر البحث في يوتيوب حالياً — جرّب لصق رابط الفيديو مباشرة.', 503);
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
            $args = array_merge(self::buildArgs($url, 'default', false), [
                '--skip-download', '--write-sub', '--write-auto-sub',
                '--sub-lang', $lang, '--convert-subs', 'srt', '-o', $tpl, $url,
            ]);
            self::runCmd($ytdlp, $args);
            $files = glob(self::storageDir() . '/jobs/' . $tmpId . '.*') ?: [];
            if (!empty($files)) {
                $rawText = (string)file_get_contents($files[0]);
                foreach ($files as $f) @unlink($f);
            }
        }

        if (trim($rawText) === '') Response::error('تعذر استخراج النص لهذه اللغة.', 404);

        $lines = preg_split('/\r?\n/', $rawText) ?: [];
        $clean = [];
        $prev = '';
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
        if (!$ytdlp) Response::error('أداة yt-dlp غير مثبتة — اضغط «🔄 تحديث yt-dlp» في الإعدادات.', 500);

        if (!$forceSingle && self::isPlaylistUrl($url)) {
            $plArgs = array_merge(self::buildArgs($url, 'default', true), ['--flat-playlist', '-J', $url]);
            $plRes = self::runCmd($ytdlp, $plArgs);
            if ($plRes['code'] === 0 && trim($plRes['out']) !== '') {
                $plJson = json_decode($plRes['out'], true);
                if (is_array($plJson) && !empty($plJson['entries']) && count($plJson['entries']) > 1) {
                    $entries = [];
                    foreach (array_slice($plJson['entries'], 0, 50) as $idx => $e) {
                        if (!is_array($e)) continue;
                        $eUrl = (string)($e['url'] ?? $e['webpage_url'] ?? '');
                        if ($eUrl !== '' && !preg_match('#^https?://#i', $eUrl) && !empty($e['id'])) {
                            $eUrl = 'https://www.youtube.com/watch?v=' . $e['id'];
                        }
                        if ($eUrl === '') continue;
                        $entries[] = [
                            'index' => $idx + 1,
                            'id' => (string)($e['id'] ?? $idx),
                            'title' => (string)($e['title'] ?? ('فيديو #' . ($idx + 1))),
                            'url' => $eUrl,
                            'duration' => (int)round((float)($e['duration'] ?? 0)),
                            'thumbnail' => (string)($e['thumbnails'][0]['url'] ?? $e['thumbnail'] ?? ''),
                        ];
                    }
                    if (count($entries) > 1) {
                        return [
                            'ok' => true,
                            'type' => 'playlist',
                            'playlist' => [
                                'url' => $url,
                                'title' => (string)($plJson['title'] ?? 'قائمة تشغيل'),
                                'uploader' => (string)($plJson['uploader'] ?? $plJson['channel'] ?? ''),
                                'platform' => (string)($plJson['extractor_key'] ?? 'Playlist'),
                                'count' => count($entries),
                                'entries' => $entries,
                            ],
                        ];
                    }
                }
            }
        }

        $isYt = self::isYoutubeUrl($url);
        $clients = $isYt ? ['default', 'tv_embedded,mweb', 'ios,android_vr'] : [null];
        $res = ['code' => 1, 'out' => '', 'err' => ''];
        $usedClient = 'default';

        foreach ($clients as $cl) {
            $args = array_merge(self::buildArgs($url, $cl, false), ['-J', $url]);
            $res = self::runCmd($ytdlp, $args);
            if ($res['code'] === 0 && trim($res['out']) !== '') {
                $usedClient = $cl ?: 'default';
                break;
            }
        }

        if (($res['code'] !== 0 || trim($res['out']) === '') && $isYt) {
            $sets = self::getSettings();
            $vidId = self::extractYoutubeId($url);
            if ($vidId && !empty($sets['usePublicFallback'])) {
                $fallback = self::fallbackYoutubeInspect($vidId, $url);
                if ($fallback !== null) return $fallback;
            }
            $errText = trim($res['err']);
            if (stripos($errText, 'not a bot') !== false || stripos($errText, 'Sign in to confirm') !== false) {
                Response::error('يوتيوب حظر IP سيرفر Codespaces مؤقتاً — الحل: شغّل start-windows.bat على جهازك (بدون كوكيز) أو أضف cookies.txt مرة واحدة من زر «⚙️ إعدادات يوتيوب».', 403);
            }
            Response::error('تعذر قراءة رابط يوتيوب: ' . mb_substr($errText, 0, 220), 422);
        }

        if ($res['code'] !== 0 || trim($res['out']) === '') {
            Response::error('تعذر قراءة الرابط: ' . mb_substr(trim($res['err']) ?: 'تأكد أن الفيديو عام.', 0, 220), 422);
        }

        $info = json_decode($res['out'], true);
        if (!is_array($info)) Response::error('استجابة غير متوقعة من محرك التحليل.', 500);
        if (isset($info['entries'][0]) && is_array($info['entries'][0])) $info = $info['entries'][0];

        $duration = (float)($info['duration'] ?? 0);
        $formats = is_array($info['formats'] ?? null) ? $info['formats'] : [];

        $bestAudioSize = 0;
        $bestAudioAbr = 128.0;
        foreach ($formats as $f) {
            $vcodec = (string)($f['vcodec'] ?? 'none');
            $acodec = (string)($f['acodec'] ?? 'none');
            if ($vcodec === 'none' && $acodec !== 'none') {
                $sz = (int)($f['filesize'] ?? $f['filesize_approx'] ?? 0);
                $abr = (float)($f['abr'] ?? $f['tbr'] ?? 0);
                if ($sz === 0 && $duration > 0 && $abr > 0) $sz = (int)(($abr * 1000 / 8) * $duration);
                if ($abr >= $bestAudioAbr || $bestAudioSize === 0) {
                    $bestAudioAbr = $abr > 0 ? $abr : 128.0;
                    $bestAudioSize = $sz;
                }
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
            $acodec = (string)($f['acodec'] ?? 'none');
            $hasAudio = $acodec !== 'none';
            $fps = (int)round((float)($f['fps'] ?? 30));
            $sz = (int)($f['filesize'] ?? $f['filesize_approx'] ?? 0);
            $vbr = (float)($f['vbr'] ?? $f['tbr'] ?? 0);
            $isExact = !empty($f['filesize']);

            if ($sz === 0 && $duration > 0 && $vbr > 0) $sz = (int)(($vbr * 1000 / 8) * $duration);
            $totalBytes = $hasAudio ? $sz : ($sz > 0 ? ($sz + $bestAudioSize) : 0);
            $score = ($ext === 'mp4' ? 30 : 0) + (str_starts_with($vcodec, 'avc') ? 20 : 0) + ($hasAudio ? 15 : 0) + ($fps >= 50 ? 5 : 0);

            if (!isset($byHeight[$h]) || $score > $byHeight[$h]['_score']) {
                $byHeight[$h] = [
                    '_score' => $score,
                    'formatId' => (string)($f['format_id'] ?? ''),
                    'height' => $h,
                    'label' => self::qualityLabel($h),
                    'fps' => $fps,
                    'ext' => 'mp4',
                    'hasAudio' => $hasAudio,
                    'sizeBytes' => $totalBytes,
                    'sizeMB' => $totalBytes > 0 ? round($totalBytes / (1024 * 1024), 1) : null,
                    'sizeExact' => $isExact && $hasAudio,
                ];
            }
        }
        krsort($byHeight);

        $videoOptions = [];
        foreach ($byHeight as $opt) { unset($opt['_score']); $videoOptions[] = $opt; }
        if (!$videoOptions && !empty($info['url'])) {
            $sz = (int)($info['filesize'] ?? $info['filesize_approx'] ?? 0);
            $videoOptions[] = [
                'formatId' => 'best', 'height' => (int)($info['height'] ?? 720), 'label' => 'أفضل جودة متاحة',
                'fps' => (int)round((float)($info['fps'] ?? 30)), 'ext' => 'mp4', 'hasAudio' => true,
                'sizeBytes' => $sz, 'sizeMB' => $sz > 0 ? round($sz / (1024 * 1024), 1) : null, 'sizeExact' => !empty($info['filesize']),
            ];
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
        usort($subtitles, static function (array $a, array $b): int {
            $rank = static fn(string $l): int => str_starts_with($l, 'ar') ? 0 : (str_starts_with($l, 'en') ? 1 : 2);
            return $rank($a['lang']) <=> $rank($b['lang']);
        });

        $chapters = [];
        foreach (array_slice((array)($info['chapters'] ?? []), 0, 25) as $ch) {
            if (!is_array($ch)) continue;
            $chapters[] = ['title' => (string)($ch['title'] ?? ''), 'start' => (int)round((float)($ch['start_time'] ?? 0)), 'end' => (int)round((float)($ch['end_time'] ?? 0))];
        }

        return [
            'ok' => true,
            'type' => 'single',
            'clientUsed' => $usedClient,
            'media' => [
                'url' => $url,
                'title' => (string)($info['title'] ?? 'ملف ميديا'),
                'uploader' => (string)($info['uploader'] ?? $info['channel'] ?? ''),
                'platform' => (string)($info['extractor_key'] ?? $info['extractor'] ?? 'Web'),
                'thumbnail' => (string)($info['thumbnail'] ?? ''),
                'duration' => (int)round($duration),
                'viewCount' => (int)($info['view_count'] ?? 0),
                'videoOptions' => $videoOptions,
                'audioOptions' => $audioOptions,
                'subtitles' => $subtitles,
                'chapters' => $chapters,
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

        $title = trim((string)($d['title'] ?? 'sahb-media'));
        $safeTitle = trim(mb_substr(preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', $title) ?: 'sahb-media', 0, 90));

        if ($mode === 'subtitle' && $directSubUrl !== '') {
            $ext = in_array(($d['subFormat'] ?? 'srt'), ['srt', 'vtt'], true) ? (string)$d['subFormat'] : 'vtt';
            $outSub = $dir . '/downloads/' . $jobId . '.' . $ext;
            file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle, 'mode' => 'subtitle', 'ext' => $ext, 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
            $cmd = 'curl -fsSL -L ' . escapeshellarg($directSubUrl) . ' -o ' . escapeshellarg($outSub);
            exec('(' . $cmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        if (($directVideoUrl !== '' || $directAudioUrl !== '') && $ffmpeg && ($mode === 'video' || $mode === 'audio' || $mode === 'gif')) {
            $audioBoostDb = max(0, min(12, (int)($d['audioBoostDb'] ?? 0)));
            $speed = (float)($d['speed'] ?? 1.0);
            if ($speed < 0.75 || $speed > 1.75) $speed = 1.0;
            $muteVideo = !empty($d['muteVideo']);
            $startTime = trim((string)($d['startTime'] ?? ''));
            $endTime = trim((string)($d['endTime'] ?? ''));
            $trimFlags = '';
            if (preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime)) $trimFlags .= ' -ss ' . escapeshellarg($startTime);
            if (preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $endTime)) $trimFlags .= ' -to ' . escapeshellarg($endTime);

            $af = [];
            if ($audioBoostDb > 0) $af[] = 'volume=' . $audioBoostDb . 'dB';
            if (abs($speed - 1.0) > 0.01) $af[] = 'atempo=' . number_format($speed, 2, '.', '');
            $afFlag = $af ? (' -af ' . escapeshellarg(implode(',', $af))) : '';

            if ($mode === 'audio') {
                $audioFormat = in_array(($d['audioFormat'] ?? 'mp3'), ['mp3', 'm4a', 'wav'], true) ? (string)$d['audioFormat'] : 'mp3';
                $bitrate = in_array((int)($d['audioBitrate'] ?? 192), [128, 192, 320], true) ? (int)$d['audioBitrate'] : 192;
                $outFile = $dir . '/downloads/' . $jobId . '.' . $audioFormat;
                file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle, 'mode' => 'audio', 'ext' => $audioFormat, 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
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
            $bg = '(echo "[download] 50.0%" > ' . escapeshellarg($logFile) . '; ' . $cmd . ' >> ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &';
            exec($bg);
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

            $args = self::buildArgs($urls[0], 'default', false);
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

        $url = self::validateUrl((string)($d['url'] ?? ''));
        $outTpl = $dir . '/downloads/' . $jobId . '.%(ext)s';

        if ($mode === 'thumbnail') {
            $thumbUrl = trim((string)($d['thumbnail'] ?? ''));
            if ($thumbUrl === '') Response::error('لا توجد صورة مصغرة.', 422);
            $outImg = $dir . '/downloads/' . $jobId . '.jpg';
            file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle . ' - cover', 'mode' => 'thumbnail', 'ext' => 'jpg', 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
            exec('(curl -fsSL -L ' . escapeshellarg($thumbUrl) . ' -o ' . escapeshellarg($outImg) . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        $preferredClient = self::isYoutubeUrl($url) ? (string)($d['clientUsed'] ?? 'default') : null;
        $args = self::buildArgs($url, $preferredClient, false);
        $args[] = '--newline'; $args[] = '--progress'; $args[] = '-o'; $args[] = $outTpl;
        if ($ffmpeg) { $args[] = '--ffmpeg-location'; $args[] = dirname($ffmpeg); }

        $audioBoostDb = max(0, min(12, (int)($d['audioBoostDb'] ?? 0)));
        $speed = (float)($d['speed'] ?? 1.0);
        if ($speed < 0.75 || $speed > 1.75) $speed = 1.0;
        $muteVideo = !empty($d['muteVideo']);

        $extHint = 'mp4';
        if ($mode === 'subtitle') {
            $subLang = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($d['subLang'] ?? 'ar')) ?: 'ar';
            $subFmt = in_array(($d['subFormat'] ?? 'srt'), ['srt', 'vtt'], true) ? (string)$d['subFormat'] : 'srt';
            $extHint = $subFmt;
            $args[] = '--skip-download'; $args[] = '--write-sub'; $args[] = '--write-auto-sub';
            $args[] = '--sub-lang'; $args[] = $subLang; $args[] = '--convert-subs'; $args[] = $subFmt;
        } elseif ($mode === 'audio') {
            $audioFormat = in_array(($d['audioFormat'] ?? 'mp3'), ['mp3', 'm4a', 'wav'], true) ? (string)$d['audioFormat'] : 'mp3';
            $audioBitrate = in_array((int)($d['audioBitrate'] ?? 192), [128, 192, 320], true) ? (int)$d['audioBitrate'] : 192;
            $extHint = $audioFormat;
            $args[] = '-f'; $args[] = 'bestaudio/best'; $args[] = '-x';
            $args[] = '--audio-format'; $args[] = $audioFormat;
            if ($audioFormat === 'mp3') {
                $args[] = '--audio-quality'; $args[] = $audioBitrate . 'K';
                if (!empty($sets['embedMeta'])) { $args[] = '--embed-thumbnail'; $args[] = '--add-metadata'; }
            }
            $af = [];
            if ($audioBoostDb > 0) $af[] = 'volume=' . $audioBoostDb . 'dB';
            if (abs($speed - 1.0) > 0.01) $af[] = 'atempo=' . number_format($speed, 2, '.', '');
            if ($af) { $args[] = '--postprocessor-args'; $args[] = 'ExtractAudio:-af ' . implode(',', $af); }
        } elseif ($mode === 'gif') {
            $extHint = 'gif';
            $st = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['startTime'] ?? ''))) ? trim((string)$d['startTime']) : '00:00';
            $en = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['endTime'] ?? ''))) ? trim((string)$d['endTime']) : '00:06';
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
        if ($mode !== 'gif' && $mode !== 'subtitle' && ($startTime !== '' || $endTime !== '')) {
            $s = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime) ? $startTime : '00:00';
            $e = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $endTime) ? $endTime : 'inf';
            $args[] = '--download-sections'; $args[] = '*' . $s . '-' . $e; $args[] = '--force-keyframes-at-cuts';
        }

        $args[] = $url;
        file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle, 'mode' => $mode, 'ext' => $extHint, 'createdAt' => time()], JSON_UNESCAPED_UNICODE));

        $cmd = escapeshellcmd($ytdlp) . ' ' . implode(' ', array_map('escapeshellarg', $args));
        exec('(' . $cmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
        return ['ok' => true, 'jobId' => $jobId];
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
            $errLine = 'تعذر إكمال التحميل — جرّب جودة أخرى أو أضف cookies.txt.';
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

// 3) ترقية public/index.php لإضافة مسارات البحث + Transcript + تنظيف الكل
write("public/index.php", String.raw`<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/src/Response.php';
require_once dirname(__DIR__) . '/src/MediaService.php';

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

if ($uriPath !== '/' && is_file(__DIR__ . $uriPath)) return false;

if (!str_starts_with($uriPath, '/api')) {
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . '/app.html');
    exit;
}

Response::cors();
$path = '/' . trim(substr($uriPath, 4), '/');

try {
    if ($path === '/health' && $method === 'GET') Response::json(MediaService::health());
    if ($path === '/update-engine' && $method === 'POST') Response::json(MediaService::updateYtDlp());
    if ($path === '/settings' && $method === 'GET') Response::json(['ok' => true, 'settings' => MediaService::getSettings()]);
    if ($path === '/settings' && $method === 'POST') Response::json(['ok' => true, 'settings' => MediaService::saveSettings(Response::body()), 'message' => 'تم حفظ إعدادات المحرك ✓']);
    if ($path === '/search' && $method === 'POST') Response::json(MediaService::searchYoutube((string)(Response::body()['query'] ?? '')));
    if ($path === '/transcript' && $method === 'POST') Response::json(MediaService::fetchTranscript(Response::body()));
    if ($path === '/inspect' && $method === 'POST') {
        $d = Response::body();
        Response::json(MediaService::inspect((string)($d['url'] ?? ''), !empty($d['forceSingle'])));
    }
    if ($path === '/download' && $method === 'POST') Response::json(MediaService::startDownloadJob(Response::body()), 202);
    if (preg_match('#^/jobs/([a-zA-Z0-9_]+)$#', $path, $m) && $method === 'GET') Response::json(MediaService::getJobStatus($m[1]));
    if ($path === '/files' && $method === 'GET') Response::json(MediaService::listStoredFiles());
    if ($path === '/files' && $method === 'DELETE') Response::json(MediaService::clearAllStoredFiles());
    if (preg_match('#^/files/([a-zA-Z0-9_]+)$#', $path, $m)) {
        if ($method === 'GET') MediaService::streamJobFile($m[1]);
        if ($method === 'DELETE') Response::json(MediaService::deleteStoredFile($m[1]));
    }
    if ($path === '/cookies' && $method === 'POST') {
        $txt = trim((string)(Response::body()['cookies'] ?? ''));
        if ($txt === '') {
            @unlink(MediaService::cookiesPath());
            Response::json(['ok' => true, 'saved' => false, 'message' => 'تم حذف ملف الكوكيز ✓']);
        }
        file_put_contents(MediaService::cookiesPath(), $txt . "\n");
        Response::json(['ok' => true, 'saved' => true, 'message' => 'تم حفظ cookies.txt بنجاح — مفعّل تلقائياً ✓']);
    }

    Response::error('المسار غير موجود: ' . $path, 404);
} catch (Throwable $e) {
    Response::error('خطأ في الخادم: ' . $e->getMessage(), 500);
}
`);

// 4) ترقية public/app.html (خانة رابط أو بحث مباشر + استوديو FFmpeg FX + قارئ النص Transcript + دليل الكوكيز)
write("public/app.html", `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>سَحب Pro v3 — تحميل وبحث يوتيوب وفيسبوك وتيك توك</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header class="topbar">
    <div class="brand">⚡ <span>سَحب Pro</span> <small>v3</small></div>
    <div class="top-right">
      <span id="engineStatusBadge" class="status-pill">جاري الفحص...</span>
      <button type="button" class="btn-ghost" id="btnToggleBatchBox">📋 تحميل متعدد</button>
      <button type="button" class="btn-ghost" id="btnOpenCookiesModal">⚙️ إعدادات يوتيوب</button>
    </div>
  </header>

  <main class="shell">
    <!-- صندوق الرابط أو البحث المباشر -->
    <section class="card hero-card">
      <h1>الصق أي رابط — أو ابحث في يوتيوب مباشرة وحمّل فوراً</h1>
      <p class="muted">يدعم يوتيوب (بمحرك 2026 + جسر سحابي بديل)، فيسبوك، تيك توك، إنستجرام، X، ساوند كلاود + قص + مؤثرات صوتية + ترجمات.</p>

      <form id="inspectForm" class="url-bar">
        <input type="text" id="inpUrl" placeholder="الصق رابطاً (https://...) أو اكتب اسم فيديو للبحث في يوتيوب..." required />
        <button type="button" class="btn-ghost" id="btnPasteUrl">📋 لصق</button>
        <button type="submit" class="btn-primary" id="btnInspect">بحث / تحليل 🔍</button>
      </form>

      <div id="inspectLoader" class="loader-bar hidden">
        <span class="spinner"></span>
        <span id="inspectLoaderTxt">جاري التحليل...</span>
      </div>
    </section>

    <!-- نتائج البحث المباشر في يوتيوب -->
    <section id="searchResultsCard" class="card stack hidden">
      <div class="modal-head">
        <strong id="searchResultsTitle">🔍 نتائج البحث في يوتيوب</strong>
        <button type="button" class="btn-ghost" id="btnCloseSearchCard">✕</button>
      </div>
      <div id="searchResultsGrid" class="search-grid"></div>
    </section>

    <!-- صندوق التحميل الجماعي -->
    <section id="batchCard" class="card stack hidden">
      <div class="modal-head">
        <strong>📋 تحميل عدة روابط مرة واحدة في ملف ZIP</strong>
        <span class="muted">ضع رابطاً في كل سطر (حتى 25 رابطاً)</span>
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

    <!-- كارت قائمة التشغيل -->
    <section id="playlistCard" class="card stack hidden">
      <div class="pl-head">
        <div>
          <h2 id="playlistTitle">—</h2>
          <p class="muted" id="playlistSub">—</p>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn-ghost" id="btnPlSelectAll">تحديد الكل</button>
          <button type="button" class="btn-ghost" id="btnPlClearAll">إلغاء الكل</button>
        </div>
      </div>
      <div class="pl-controls">
        <select id="selPlType">
          <option value="video">🎬 تحميل القائمة فيديو (MP4)</option>
          <option value="audio">🎵 تحميل القائمة صوت فقط (MP3)</option>
        </select>
        <select id="selPlQuality">
          <option value="1080">1080p Full HD</option>
          <option value="720" selected>720p HD</option>
          <option value="480">480p متوسطة</option>
        </select>
        <button type="button" class="btn-primary" id="btnPlDownloadZip">📦 تحميل المحدد (ZIP)</button>
      </div>
      <div id="playlistEntries" class="pl-list"></div>
    </section>

    <!-- نتيجة تحليل الفيديو المفرد -->
    <section id="resultCard" class="card result-card hidden">
      <div class="media-head">
        <img id="mediaThumb" class="media-thumb" src="" alt="" />
        <div class="media-info">
          <div class="media-badges">
            <span class="badge-platform" id="mediaPlatform">YouTube</span>
            <span class="badge-dur" id="mediaDuration">00:00</span>
          </div>
          <h2 id="mediaTitle">—</h2>
          <p class="muted" id="mediaUploader">—</p>
        </div>
      </div>

      <div id="chaptersBar" class="chapters-bar hidden"></div>

      <!-- شريط القص + استوديو المؤثرات (FFmpeg FX) -->
      <div class="trim-bar">
        <span class="trim-label">✂️ قص:</span>
        <input type="text" id="inpTrimStart" placeholder="00:00" dir="ltr" />
        <span>إلى</span>
        <input type="text" id="inpTrimEnd" placeholder="01:30" dir="ltr" />
        <select id="selAudioBoost" title="رفع مستوى الصوت">
          <option value="0">🔊 الصوت: عادي</option>
          <option value="6">🔊 رفع الصوت +6dB</option>
          <option value="10">🔊 رفع قوي +10dB</option>
        </select>
        <select id="selAudioSpeed" title="سرعة الصوت">
          <option value="1">⏩ السرعة: 1x</option>
          <option value="0.85">🐢 أبطأ 0.85x</option>
          <option value="1.25">⚡ أسرع 1.25x</option>
          <option value="1.5">🚀 أسرع 1.5x</option>
        </select>
        <label class="chk-line" style="font-size:0.78rem;"><input type="checkbox" id="chkMuteVideo" /><span>🔇 صامت</span></label>
        <div id="embedSubWrap" class="embed-sub-wrap hidden">
          <select id="selEmbedSub"></select>
        </div>
      </div>

      <div class="mode-tabs">
        <button type="button" class="mode-tab active" data-mtab="video">🎬 فيديو (MP4)</button>
        <button type="button" class="mode-tab" data-mtab="audio">🎵 صوت (MP3/WAV)</button>
        <button type="button" class="mode-tab" data-mtab="subs">💬 ترجمة ونص</button>
        <button type="button" class="mode-tab" data-mtab="extras">✨ GIF وغلاف</button>
      </div>

      <div id="formatsGrid" class="formats-grid"></div>

      <!-- صندوق عرض النص الكامل للفيديو (Transcript) -->
      <div id="transcriptBox" class="transcript-box hidden">
        <div class="modal-head">
          <strong>📜 النص الكامل للفيديو</strong>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn-primary" id="btnCopyTranscript">📋 نسخ النص</button>
            <button type="button" class="btn-ghost" id="btnCloseTranscript">✕</button>
          </div>
        </div>
        <textarea id="txtTranscript" rows="7" readonly></textarea>
      </div>
    </section>

    <!-- شريط التقدّم الحي -->
    <section id="progressBox" class="card progress-box hidden">
      <div class="prog-top">
        <strong id="progStage">جاري التجهيز...</strong>
        <span id="progPct" class="prog-pct">0%</span>
      </div>
      <div class="prog-track"><div id="progFill" class="prog-fill"></div></div>
      <div class="prog-foot">
        <span id="progMeta" class="muted"></span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-ghost" id="btnToggleLog">📟 سجل المحرك</button>
          <a id="manualSaveBtn" class="btn-primary hidden" href="#" download>⬇️ حفظ الملف</a>
        </div>
      </div>
      <pre id="progLogPre" class="log-pre hidden" dir="ltr"></pre>
    </section>

    <!-- الملفات الجاهزة على السيرفر -->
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

  <!-- نافذة إعدادات المحرك وتجاوز قيود يوتيوب -->
  <div id="cookiesModal" class="modal-backdrop hidden">
    <div class="modal-card">
      <div class="modal-head">
        <strong>⚙️ إعدادات المحرك وتجاوز قيود يوتيوب</strong>
        <button type="button" class="btn-ghost" id="btnCloseCookiesModal">✕</button>
      </div>

      <button type="button" class="btn-primary" id="btnUpdateEngine">🔄 تحديث yt-dlp لآخر إصدار</button>

      <div class="divider"></div>
      <label class="chk-line"><input type="checkbox" id="chkPublicFallback" checked /><span>⚡ تفعيل الجسر السحابي البديل ليوتيوب (يعمل بدون كوكيز)</span></label>
      <label class="chk-line"><input type="checkbox" id="chkForceIpv4" checked /><span>إجبار IPv4 (-4) لمنع حظر يوتيوب السحابي</span></label>
      <label class="chk-line"><input type="checkbox" id="chkEmbedMeta" checked /><span>دمج الغلاف والبيانات تلقائياً داخل ملفات MP3</span></label>
      <label class="muted">🌐 بروكسي اختياري (HTTP / SOCKS5)</label>
      <input type="text" id="inpProxyUrl" dir="ltr" placeholder="http://user:pass@ip:port أو socks5://..." />
      <button type="button" class="btn-ghost" id="btnSaveEngineSettings">💾 حفظ إعدادات المحرك</button>

      <div class="divider"></div>
      <strong style="font-size:0.9rem;">🍪 ما هو ملف cookies.txt؟ (للمشرف فقط عند الحاجة)</strong>
      <p class="muted" id="cookiesStateHint" style="font-size:0.78rem;">—</p>
      <p class="muted" style="font-size:0.76rem;background:rgba(255,255,255,0.04);padding:8px;border-radius:10px;">
        1) ثبت إضافة Chrome: <b>Get cookies.txt LOCALLY</b><br/>
        2) افتح نافذة تصفح خفي وسجل دخول في YouTube بحساب فرعي<br/>
        3) اضغط Export من الإضافة وارفع الملف هنا مرة واحدة (الزوار لا يحتاجونه أبداً).
      </p>
      <input type="file" id="cookiesFileInput" accept=".txt" />
      <textarea id="inpCookiesText" rows="3" dir="ltr" placeholder="# Netscape HTTP Cookie File..."></textarea>
      <div class="modal-actions">
        <button type="button" class="btn-primary" id="btnSaveCookies">حفظ الكوكيز ✓</button>
        <button type="button" class="btn-danger" id="btnClearCookies">حذف الكوكيز</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast hidden"></div>
  <script src="/app.js"></script>
</body>
</html>
`);

// إضافة تنسيقات نتائج البحث وصندوق Transcript إلى style.css
const EXTRA_CSS_V3 = `
.search-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 10px; }
.sr-card {
  background: var(--card-2);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  text-align: right;
  color: var(--text);
  font-family: inherit;
  transition: transform 0.14s ease, border-color 0.14s ease;
}
.sr-card:hover { transform: translateY(-2px); border-color: var(--accent); }
.sr-thumb-wrap { position: relative; width: 100%; aspect-ratio: 16/9; background: #0b131b; }
.sr-thumb-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
.sr-dur { position: absolute; bottom: 6px; left: 6px; background: rgba(0,0,0,0.82); color: #fff; font-size: 0.72rem; font-weight: 700; padding: 1px 6px; border-radius: 6px; }
.sr-body { padding: 10px; display: flex; flex-direction: column; gap: 4px; }
.sr-body strong { font-size: 0.85rem; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sr-body span { font-size: 0.74rem; color: var(--muted); }
.transcript-box { margin-top: 14px; padding: 12px; border-radius: 14px; background: rgba(0,0,0,0.28); border: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
.transcript-box textarea { width: 100%; line-height: 1.8; font-size: 0.9rem; }
`;
const curCss = fs.readFileSync("public/style.css", "utf8");
if (!curCss.includes(".search-grid")) {
  write("public/style.css", curCss + "\n" + EXTRA_CSS_V3);
}

// 5) ترقية public/app.js لدعم البحث المباشر + الجسر السحابي + FFmpeg FX + قارئ Transcript
write("public/app.js", String.raw`(() => {
  "use strict";

  const HISTORY_KEY = "sahb_recent_links_v3";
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
    window._sahbToast = setTimeout(() => t.classList.add("hidden"), 4000);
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
        badge.textContent = "● جاهز (" + (h.ytDlpVersion || "yt-dlp") + " + " + (h.jsRuntime || "js") + ")" + (h.hasCookies ? " • 🍪" : "");
        badge.className = "status-pill ok";
      } else {
        const miss = [!h.ytDlpReady ? "yt-dlp" : "", !h.ffmpegReady ? "ffmpeg" : ""].filter(Boolean).join(" + ");
        badge.textContent = "⚠️ ينقص: " + miss;
        badge.className = "status-pill warn";
      }
      $("cookiesStateHint").textContent = h.hasCookies
        ? "✅ ملف cookies.txt محفوظ ومفعّل — يتجاوز جميع قيود يوتيوب."
        : "لا يوجد cookies.txt حالياً — الجسر السحابي البديل ومحرك Node JS مفعّلان تلقائياً.";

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
          '<div style="display:flex;gap:6px;">' +
            '<a class="btn-dl" href="' + esc(f.downloadUrl) + '" download>⬇ حفظ</a>' +
            '<button type="button" class="btn-danger" data-del-file="' + esc(f.jobId) + '">🗑</button>' +
          '</div>' +
        '</div>'
      ).join("");
      listEl.querySelectorAll("[data-del-file]").forEach((btn) => {
        btn.onclick = async () => {
          await api("/files/" + encodeURIComponent(btn.dataset.delFile), { method: "DELETE" });
          showToast("تم حذف الملف");
          loadStoredFiles();
        };
      });
    } catch {}
  }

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
        if (it?.url) { $("inpUrl").value = it.url; handleUrlOrSearch(it.url); }
      };
    });
  }

  function getFxPayload() {
    return {
      audioBoostDb: Number($("selAudioBoost")?.value || 0),
      speed: Number($("selAudioSpeed")?.value || 1),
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
            '<button type="button" class="btn-dl audio" data-read-sub="' + idx + '">📜 قراءة النص</button>' +
            '<button type="button" class="btn-dl" data-dl-sub="' + idx + '" data-sub-fmt="srt">SRT</button>' +
          '</div>' +
        '</div>'
      ).join("");

      grid.querySelectorAll("[data-read-sub]").forEach((btn) => {
        btn.onclick = async () => {
          const s = subs[Number(btn.dataset.readSub)];
          btn.disabled = true;
          btn.textContent = "⏳...";
          try {
            const res = await api("/transcript", { method: "POST", body: { url: currentMedia.url, lang: s.lang, directSubUrl: s.directSubUrl || "" } });
            $("txtTranscript").value = res.transcript || "";
            $("transcriptBox").classList.remove("hidden");
            $("transcriptBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
          } catch (err) { showToast(err.message, true); }
          finally { btn.disabled = false; btn.textContent = "📜 قراءة النص"; }
        };
      });

      grid.querySelectorAll("[data-dl-sub]").forEach((btn) => {
        btn.onclick = () => {
          const s = subs[Number(btn.dataset.dlSub)];
          startDownload({
            url: currentMedia.url, title: currentMedia.title + " - " + s.lang, mode: "subtitle",
            subLang: s.lang, subFormat: btn.dataset.subFmt, directSubUrl: s.directSubUrl || "", clientUsed: currentClientUsed
          });
        };
      });
    } else if (activeTab === "extras") {
      const firstVid = (currentMedia.videoOptions || []).find((x) => x.height <= 480) || (currentMedia.videoOptions || [])[0] || {};
      grid.innerHTML =
        '<div class="fmt-card">' +
          '<div class="fmt-meta"><strong>🖼️ الصورة المصغرة بأعلى دقة (HD)</strong><div class="fmt-tags"><span class="tag-ext">JPG</span></div></div>' +
          '<button type="button" class="btn-dl" id="btnDlThumb">⬇ حفظ الصورة</button>' +
        '</div>' +
        '<div class="fmt-card">' +
          '<div class="fmt-meta"><strong>🎞️ تحويل جزء من الفيديو إلى GIF متحرك</strong><div class="fmt-tags"><span class="tag-ext">GIF</span><span class="tag-size">حسب وقت القص (افتراضي 6ث)</span></div></div>' +
          '<button type="button" class="btn-dl audio" id="btnDlGif">⬇ إنشاء GIF</button>' +
        '</div>';

      $("btnDlThumb").onclick = () => startDownload({ url: currentMedia.url, title: currentMedia.title, mode: "thumbnail", thumbnail: currentMedia.thumbnail });
      $("btnDlGif").onclick = () => startDownload({ url: currentMedia.url, title: currentMedia.title, mode: "gif", directVideoUrl: firstVid.directVideoUrl || "", clientUsed: currentClientUsed });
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
        if (item?.url) { $("inpUrl").value = item.url; handleUrlOrSearch(item.url, true); }
      };
    });
    $("playlistCard").classList.remove("hidden");
  }

  async function runYoutubeSearch(query) {
    const btn = $("btnInspect");
    btn.disabled = true;
    btn.textContent = "⏳ جاري البحث...";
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
            $("searchResultsCard").classList.add("hidden");
            handleUrlOrSearch(chosen.url, true);
          }
        };
      });
      $("searchResultsCard").classList.remove("hidden");
    } catch (err) { showToast(err.message, true); }
    finally {
      btn.disabled = false;
      btn.textContent = "بحث / تحليل 🔍";
      $("inspectLoader").classList.add("hidden");
    }
  }

  async function handleUrlOrSearch(rawInput, forceSingle = false) {
    const val = String(rawInput || "").trim();
    if (!val) { showToast("اكتب اسم فيديو أو الصق رابطاً أولاً", true); return; }

    // لو المستخدم كتب نص بحث عادي وليس رابط، نبحث في يوتيوب مباشرة!
    if (!/^https?:\/\//i.test(val)) {
      return runYoutubeSearch(val);
    }

    const btn = $("btnInspect");
    btn.disabled = true;
    btn.textContent = "⏳ جاري التحليل...";
    $("inspectLoaderTxt").textContent = "⚡ جاري التحليل وحساب أحجام الجودات...";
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
      $("mediaThumb").classList.toggle("hidden", !currentMedia.thumbnail);
      $("mediaPlatform").textContent = currentMedia.platform || "Media";
      $("mediaDuration").textContent = currentMedia.duration > 0 ? ("⏱ " + fmtDuration(currentMedia.duration)) : "مباشر";
      $("mediaTitle").textContent = currentMedia.title;
      $("mediaUploader").textContent = currentMedia.uploader ? ("👤 " + currentMedia.uploader) : "";

      const subSel = $("selEmbedSub");
      const subs = currentMedia.subtitles || [];
      subSel.innerHTML = '<option value="">بدون دمج ترجمة</option>' +
        subs.map((s) => '<option value="' + esc(s.lang) + '">دمج: ' + esc(s.label) + '</option>').join("");
      $("embedSubWrap").classList.toggle("hidden", !subs.length || currentClientUsed === "piped_bridge");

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
            showToast("✂️ تم تحديد وقت الفصل: " + ch.title);
          };
        });
      } else { chWrap.classList.add("hidden"); }

      activeTab = (currentMedia.videoOptions && currentMedia.videoOptions.length) ? "video" : "audio";
      document.querySelectorAll("[data-mtab]").forEach((b) => b.classList.toggle("active", b.dataset.mtab === activeTab));
      renderSingleOptions();
      $("resultCard").classList.remove("hidden");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = "بحث / تحليل 🔍";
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
            $("progMeta").textContent = [st.speed ? ("السرعة: " + st.speed) : "", st.eta ? ("المتبقي: " + st.eta) : ""].filter(Boolean).join(" • ");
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

  $("inspectForm").addEventListener("submit", (e) => { e.preventDefault(); handleUrlOrSearch($("inpUrl").value); });
  $("btnPasteUrl").addEventListener("click", async () => {
    try { const txt = await navigator.clipboard.readText(); if (txt) { $("inpUrl").value = txt.trim(); handleUrlOrSearch(txt.trim()); } }
    catch { showToast("استخدم Ctrl+V للصق الرابط"); $("inpUrl").focus(); }
  });
  $("btnCloseSearchCard").onclick = () => $("searchResultsCard").classList.add("hidden");
  $("btnCloseTranscript").onclick = () => $("transcriptBox").classList.add("hidden");
  $("btnCopyTranscript").onclick = async () => {
    try { await navigator.clipboard.writeText($("txtTranscript").value); showToast("تم نسخ النص الكامل ✓"); } catch {}
  };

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

  $("btnOpenCookiesModal").onclick = () => $("cookiesModal").classList.remove("hidden");
  $("btnCloseCookiesModal").onclick = () => $("cookiesModal").classList.add("hidden");
  $("cookiesFileInput").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (f) $("inpCookiesText").value = await f.text();
  });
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
    b.disabled = true; b.textContent = "⏳ جاري تحديث yt-dlp...";
    try { const res = await api("/update-engine", { method: "POST" }); showToast(res.message || "تم التحديث ✓"); loadHealth(); }
    catch (err) { showToast(err.message, true); }
    finally { b.disabled = false; b.textContent = "🔄 تحديث yt-dlp لآخر إصدار"; }
  };

  loadHealth();
  renderHistory();
  loadStoredFiles();
})();
`);

console.log("\n🎉 تم ترقية «سَحب Pro v3» بنجاح 100%!");