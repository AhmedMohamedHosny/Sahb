const fs = require("fs");
const path = require("path");

function write(relPath, content) {
  const dir = path.dirname(relPath);
  if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(relPath, content, "utf8");
  console.log("✅ تم تحديث:", relPath);
}

// ============================================================================
// 1. ترقية Dockerfile لتضمين إضافة php-zip + python3 + ffmpeg + أحدث yt-dlp
// ============================================================================
write("Dockerfile", `FROM php:8.3-apache

RUN apt-get update && apt-get install -y --no-install-recommends \\
    ffmpeg python3 curl ca-certificates libzip-dev zip unzip \\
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

// ============================================================================
// 2. ترقية src/MediaService.php (المحرك الخماسي + قوائم التشغيل ZIP + الترجمات + الفصول + GIF + الغلاف)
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
            'clientOrder' => 'tv_embedded,android_vr,ios,mweb,android,web',
        ];
        if (!is_file($p)) return $defaults;
        $d = json_decode((string)file_get_contents($p), true);
        return is_array($d) ? array_merge($defaults, $d) : $defaults;
    }

    public static function saveSettings(array $input): array
    {
        $cur = self::getSettings();
        if (array_key_exists('proxy', $input)) {
            $cur['proxy'] = trim((string)$input['proxy']);
        }
        if (array_key_exists('forceIpv4', $input)) {
            $cur['forceIpv4'] = (bool)$input['forceIpv4'];
        }
        if (array_key_exists('embedMeta', $input)) {
            $cur['embedMeta'] = (bool)$input['embedMeta'];
        }
        if (array_key_exists('clientOrder', $input)) {
            $clean = preg_replace('/[^a-z0-9_,]/i', '', (string)$input['clientOrder']) ?: $cur['clientOrder'];
            $cur['clientOrder'] = $clean;
        }
        file_put_contents(self::settingsPath(), json_encode($cur, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
        return $cur;
    }

    public static function findBin(string $name): ?string
    {
        $candidates = [
            dirname(__DIR__) . '/bin/' . $name,
            '/usr/local/bin/' . $name,
            '/usr/bin/' . $name,
            (getenv('HOME') ?: '') . '/.local/bin/' . $name,
        ];
        foreach ($candidates as $bin) {
            if ($bin === '' || str_starts_with($bin, '/.local')) continue;
            if (is_file($bin) && is_executable($bin)) return $bin;
        }
        $which = trim((string)shell_exec('command -v ' . escapeshellarg($name) . ' 2>/dev/null'));
        return $which !== '' ? $which : null;
    }

    public static function health(): array
    {
        $ytdlp = self::findBin('yt-dlp');
        $ffmpeg = self::findBin('ffmpeg');
        $node = self::findBin('node');
        $zipOk = class_exists('ZipArchive') || self::findBin('zip') !== null;
        $ytVer = $ytdlp ? trim((string)shell_exec(escapeshellcmd($ytdlp) . ' --version 2>/dev/null')) : null;
        $sets = self::getSettings();

        return [
            'ok' => true,
            'ytDlpReady' => $ytdlp !== null,
            'ytDlpVersion' => $ytVer ?: '',
            'ffmpegReady' => $ffmpeg !== null,
            'nodeReady' => $node !== null,
            'zipReady' => $zipOk,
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
                if (is_file($file) && ($now - filemtime($file)) > $ttl) {
                    @unlink($file);
                }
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

    public static function isYoutubeUrl(string $url): bool
    {
        return (bool)preg_match('/youtube\.com|youtu\.be/i', $url);
    }

    private static function buildArgsForClient(string $url, ?string $ytClient = null, bool $allowPlaylist = false): array
    {
        $sets = self::getSettings();
        $args = [
            $allowPlaylist ? '--yes-playlist' : '--no-playlist',
            '--no-warnings',
            '--geo-bypass',
            '--ignore-errors',
            '--socket-timeout', '20',
            '--retries', '3',
            '--fragment-retries', '3',
            '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        ];

        if (!empty($sets['forceIpv4'])) {
            $args[] = '-4';
        }
        if (!empty($sets['proxy'])) {
            $args[] = '--proxy';
            $args[] = (string)$sets['proxy'];
        }

        $cookies = self::cookiesPath();
        $hasCookies = is_file($cookies) && filesize($cookies) > 20;
        if ($hasCookies) {
            $args[] = '--cookies';
            $args[] = $cookies;
        }

        if (self::isYoutubeUrl($url) && $ytClient !== null && $ytClient !== '') {
            $args[] = '--extractor-args';
            $args[] = 'youtube:player_client=' . $ytClient;
        }

        return $args;
    }

    private static function getYoutubeClientCascade(): array
    {
        $hasCookies = is_file(self::cookiesPath()) && filesize(self::cookiesPath()) > 20;
        if ($hasCookies) {
            return ['web,mweb,tv_embedded', 'android_vr,ios', 'default'];
        }
        return ['android_vr,tv_embedded', 'ios,mweb', 'android,web_safari', 'default'];
    }

    private static function runCmd(string $bin, array $args): array
    {
        $escaped = escapeshellcmd($bin) . ' ' . implode(' ', array_map('escapeshellarg', $args));
        $proc = proc_open($escaped, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($proc)) {
            return ['code' => 1, 'out' => '', 'err' => 'تعذر تشغيل محرك التحميل.'];
        }
        $out = stream_get_contents($pipes[1]) ?: '';
        $err = stream_get_contents($pipes[2]) ?: '';
        fclose($pipes[1]);
        fclose($pipes[2]);
        $code = proc_close($proc);
        return ['code' => $code, 'out' => $out, 'err' => $err];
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
        if (!$ytdlp) {
            Response::error('أداة yt-dlp غير مثبتة على السيرفر — اضغط «🔄 تحديث المحرك» في الإعدادات.', 500);
        }

        // 1) اكتشاف قوائم التشغيل (Playlists) وجلب عناصرها بسرعة عبر --flat-playlist
        if (!$forceSingle && self::isPlaylistUrl($url)) {
            $plArgs = array_merge(self::buildArgsForClient($url, 'android_vr,tv_embedded', true), ['--flat-playlist', '-J', $url]);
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
                        $thumb = '';
                        if (!empty($e['thumbnails'][0]['url'])) {
                            $thumb = (string)$e['thumbnails'][0]['url'];
                        } elseif (!empty($e['thumbnail'])) {
                            $thumb = (string)$e['thumbnail'];
                        }
                        $entries[] = [
                            'index' => $idx + 1,
                            'id' => (string)($e['id'] ?? $idx),
                            'title' => (string)($e['title'] ?? ('فيديو #' . ($idx + 1))),
                            'url' => $eUrl,
                            'duration' => (int)round((float)($e['duration'] ?? 0)),
                            'thumbnail' => $thumb,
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

        // 2) تحليل الفيديو المفرد بتدوير عملاء يوتيوب تلقائياً لتجاوز القيود
        $clients = self::isYoutubeUrl($url) ? self::getYoutubeClientCascade() : [null];
        $res = ['code' => 1, 'out' => '', 'err' => ''];
        $usedClient = 'default';

        foreach ($clients as $cl) {
            $args = array_merge(self::buildArgsForClient($url, $cl, false), ['-J', $url]);
            $res = self::runCmd($ytdlp, $args);
            if ($res['code'] === 0 && trim($res['out']) !== '') {
                $usedClient = $cl ?: 'default';
                break;
            }
        }

        if ($res['code'] !== 0 || trim($res['out']) === '') {
            $errText = trim($res['err']);
            if (stripos($errText, 'Sign in to confirm') !== false || stripos($errText, 'bot') !== false || stripos($errText, 'cookies') !== false) {
                Response::error('يوتيوب قيّد عنوان IP السحابي الحالي — افتح «⚙️ إعدادات يوتيوب» بالأعلى وأضف cookies.txt أو بروكسي، أو اضغط «تحديث yt-dlp» وسيتجاوزه فوراً.', 403);
            }
            Response::error('تعذر قراءة الرابط: ' . mb_substr($errText ?: 'تأكد أن الفيديو عام وليس خاصاً.', 0, 240), 422);
        }

        $info = json_decode($res['out'], true);
        if (!is_array($info)) {
            Response::error('استجابة غير متوقعة من محرك التحليل.', 500);
        }
        if (isset($info['entries'][0]) && is_array($info['entries'][0])) {
            $info = $info['entries'][0];
        }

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
                if ($sz === 0 && $duration > 0 && $abr > 0) {
                    $sz = (int)(($abr * 1000 / 8) * $duration);
                }
                if ($abr >= $bestAudioAbr || $bestAudioSize === 0) {
                    $bestAudioAbr = $abr > 0 ? $abr : 128.0;
                    $bestAudioSize = $sz;
                }
            }
        }
        if ($bestAudioSize === 0 && $duration > 0) {
            $bestAudioSize = (int)((128000 / 8) * $duration);
        }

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

            if ($sz === 0 && $duration > 0 && $vbr > 0) {
                $sz = (int)(($vbr * 1000 / 8) * $duration);
            }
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
        foreach ($byHeight as $opt) {
            unset($opt['_score']);
            $videoOptions[] = $opt;
        }
        if (!$videoOptions && !empty($info['url'])) {
            $sz = (int)($info['filesize'] ?? $info['filesize_approx'] ?? 0);
            $videoOptions[] = [
                'formatId' => 'best',
                'height' => (int)($info['height'] ?? 720),
                'label' => 'أفضل جودة متاحة',
                'fps' => (int)round((float)($info['fps'] ?? 30)),
                'ext' => 'mp4',
                'hasAudio' => true,
                'sizeBytes' => $sz,
                'sizeMB' => $sz > 0 ? round($sz / (1024 * 1024), 1) : null,
                'sizeExact' => !empty($info['filesize']),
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
        $langNames = [
            'ar' => 'العربية', 'en' => 'الإنجليزية', 'fr' => 'الفرنسية',
            'tr' => 'التركية', 'es' => 'الإسبانية', 'de' => 'الألمانية',
            'ur' => 'الأردية', 'id' => 'الإندونيسية', 'ru' => 'الروسية',
        ];
        $seenLang = [];
        foreach (['subtitles' => false, 'automatic_captions' => true] as $key => $isAuto) {
            if (!is_array($info[$key] ?? null)) continue;
            foreach ($info[$key] as $langCode => $tracks) {
                $lc = (string)$langCode;
                if (isset($seenLang[$lc])) continue;
                $shortCode = explode('-', $lc)[0];
                if ($isAuto && !isset($langNames[$shortCode])) continue;
                $seenLang[$lc] = true;
                $label = ($langNames[$shortCode] ?? strtoupper($lc)) . ($isAuto ? ' (ترجمة تلقائية)' : ' (رسمية ✓)');
                $subtitles[] = ['lang' => $lc, 'label' => $label, 'auto' => $isAuto];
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
            $chapters[] = [
                'title' => (string)($ch['title'] ?? ''),
                'start' => (int)round((float)($ch['start_time'] ?? 0)),
                'end' => (int)round((float)($ch['end_time'] ?? 0)),
            ];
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
        if (!$ytdlp) Response::error('أداة yt-dlp غير مثبتة.', 500);

        $mode = (string)($d['mode'] ?? 'video');
        $dir = self::storageDir();
        $jobId = 'job_' . bin2hex(random_bytes(6));
        $logFile = $dir . '/jobs/' . $jobId . '.log';
        $metaFile = $dir . '/jobs/' . $jobId . '.json';
        $doneFlag = $dir . '/jobs/' . $jobId . '.done';
        $ffmpeg = self::findBin('ffmpeg');
        $sets = self::getSettings();

        if ($mode === 'batch') {
            $urls = array_values(array_filter(array_map('trim', (array)($d['urls'] ?? [])), static fn(string $u): bool => (bool)preg_match('#^https?://#i', $u)));
            if (!$urls) Response::error('اختر رابطاً واحداً على الأقل للتحميل الجماعي.', 422);
            $urls = array_slice($urls, 0, 25);

            $batchType = ($d['batchType'] ?? 'video') === 'audio' ? 'audio' : 'video';
            $height = (int)($d['height'] ?? 720);
            $batchTitle = preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', trim((string)($d['title'] ?? 'sahb-playlist'))) ?: 'sahb-playlist';
            $workDir = $dir . '/downloads/' . $jobId . '_pack';
            mkdir($workDir, 0775, true);
            $zipOut = $dir . '/downloads/' . $jobId . '.zip';

            file_put_contents($metaFile, json_encode([
                'id' => $jobId,
                'title' => trim(mb_substr($batchTitle, 0, 80)),
                'mode' => 'batch',
                'ext' => 'zip',
                'totalItems' => count($urls),
                'createdAt' => time(),
            ], JSON_UNESCAPED_UNICODE));

            $urlsFile = $dir . '/jobs/' . $jobId . '.urls';
            file_put_contents($urlsFile, implode("\n", $urls) . "\n");

            $args = self::buildArgsForClient($urls[0], 'android_vr,tv_embedded', false);
            $args[] = '--newline';
            $args[] = '--progress';
            $args[] = '-a';
            $args[] = $urlsFile;
            $args[] = '-o';
            $args[] = $workDir . '/%(autonumber)02d - %(title).60s.%(ext)s';
            if ($ffmpeg) {
                $args[] = '--ffmpeg-location';
                $args[] = dirname($ffmpeg);
            }
            if ($batchType === 'audio') {
                $args[] = '-f';
                $args[] = 'bestaudio/best';
                $args[] = '-x';
                $args[] = '--audio-format';
                $args[] = 'mp3';
                $args[] = '--audio-quality';
                $args[] = '192K';
                if (!empty($sets['embedMeta'])) {
                    $args[] = '--embed-thumbnail';
                    $args[] = '--add-metadata';
                }
            } else {
                $args[] = '-f';
                $args[] = 'bestvideo[height<=' . $height . '][ext=mp4]+bestaudio[ext=m4a]/best[height<=' . $height . ']/best';
                $args[] = '--merge-output-format';
                $args[] = 'mp4';
            }

            $dlCmd = escapeshellcmd($ytdlp) . ' ' . implode(' ', array_map('escapeshellarg', $args));
            $zipCmd = class_exists('ZipArchive')
                ? ('php -r ' . escapeshellarg('$z=new ZipArchive();if($z->open($argv[1],ZipArchive::CREATE|ZipArchive::OVERWRITE)!==true)exit(2);foreach(glob($argv[2]."/*") as $f){if(is_file($f))$z->addFile($f,basename($f));}$z->close();') . ' ' . escapeshellarg($zipOut) . ' ' . escapeshellarg($workDir))
                : ('(cd ' . escapeshellarg($workDir) . ' && zip -q -r ' . escapeshellarg($zipOut) . ' .)');
            $bgCmd = '(' . $dlCmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; '
                . 'echo "[Packaging] Creating ZIP..." >> ' . escapeshellarg($logFile) . '; '
                . $zipCmd . ' >> ' . escapeshellarg($logFile) . ' 2>&1; EC=$?; rm -rf ' . escapeshellarg($workDir) . '; echo $EC > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &';
            exec($bgCmd);
            return ['ok' => true, 'jobId' => $jobId];
        }

        $url = self::validateUrl((string)($d['url'] ?? ''));
        $title = trim((string)($d['title'] ?? 'sahb-media'));
        $safeTitle = trim(mb_substr(preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', $title) ?: 'sahb-media', 0, 90));
        $outTpl = $dir . '/downloads/' . $jobId . '.%(ext)s';

        if ($mode === 'thumbnail') {
            $thumbUrl = trim((string)($d['thumbnail'] ?? ''));
            if ($thumbUrl === '') Response::error('لا توجد صورة مصغرة لهذا الرابط.', 422);
            $outImg = $dir . '/downloads/' . $jobId . '.jpg';
            file_put_contents($metaFile, json_encode(['id' => $jobId, 'title' => $safeTitle . ' - cover', 'mode' => 'thumbnail', 'ext' => 'jpg', 'createdAt' => time()], JSON_UNESCAPED_UNICODE));
            $cmd = 'curl -fsSL -L ' . escapeshellarg($thumbUrl) . ' -o ' . escapeshellarg($outImg);
            exec('(' . $cmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &');
            return ['ok' => true, 'jobId' => $jobId];
        }

        $preferredClient = self::isYoutubeUrl($url) ? (string)($d['clientUsed'] ?? 'android_vr,tv_embedded') : null;
        if ($preferredClient === 'default') $preferredClient = null;
        $args = self::buildArgsForClient($url, $preferredClient, false);
        $args[] = '--newline';
        $args[] = '--progress';
        $args[] = '-o';
        $args[] = $outTpl;
        if ($ffmpeg) {
            $args[] = '--ffmpeg-location';
            $args[] = dirname($ffmpeg);
        }

        $extHint = 'mp4';

        if ($mode === 'subtitle') {
            $subLang = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($d['subLang'] ?? 'ar')) ?: 'ar';
            $subFmt = in_array(($d['subFormat'] ?? 'srt'), ['srt', 'vtt'], true) ? (string)$d['subFormat'] : 'srt';
            $extHint = $subFmt;
            $args[] = '--skip-download';
            $args[] = '--write-sub';
            $args[] = '--write-auto-sub';
            $args[] = '--sub-lang';
            $args[] = $subLang;
            $args[] = '--convert-subs';
            $args[] = $subFmt;
        } elseif ($mode === 'audio') {
            $audioFormat = in_array(($d['audioFormat'] ?? 'mp3'), ['mp3', 'm4a', 'wav'], true) ? (string)$d['audioFormat'] : 'mp3';
            $audioBitrate = in_array((int)($d['audioBitrate'] ?? 192), [128, 192, 320], true) ? (int)$d['audioBitrate'] : 192;
            $extHint = $audioFormat;
            $args[] = '-f';
            $args[] = 'bestaudio/best';
            $args[] = '-x';
            $args[] = '--audio-format';
            $args[] = $audioFormat;
            if ($audioFormat === 'mp3') {
                $args[] = '--audio-quality';
                $args[] = $audioBitrate . 'K';
                if (!empty($sets['embedMeta'])) {
                    $args[] = '--embed-thumbnail';
                    $args[] = '--add-metadata';
                }
            }
        } elseif ($mode === 'gif') {
            $extHint = 'gif';
            $startTime = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['startTime'] ?? ''))) ? trim((string)$d['startTime']) : '00:00';
            $endTime = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', trim((string)($d['endTime'] ?? ''))) ? trim((string)$d['endTime']) : '00:06';
            $args[] = '-f';
            $args[] = 'bestvideo[height<=480]/best[height<=480]/best';
            $args[] = '--download-sections';
            $args[] = '*' . $startTime . '-' . $endTime;
            $args[] = '--force-keyframes-at-cuts';
            $args[] = '--recode-video';
            $args[] = 'gif';
        } else {
            $height = (int)($d['height'] ?? 720);
            $formatId = preg_replace('/[^a-zA-Z0-9_+-]/', '', (string)($d['formatId'] ?? ''));
            $whatsappReady = !empty($d['whatsappReady']);
            $embedSubLang = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($d['embedSubLang'] ?? ''));

            if ($whatsappReady) {
                $args[] = '-f';
                $args[] = 'bestvideo[height<=720][vcodec^=avc]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best[height<=720]/best';
            } elseif ($formatId !== '' && $formatId !== 'best') {
                $args[] = '-f';
                $args[] = $formatId . '+bestaudio[ext=m4a]/' . $formatId . '+bestaudio/' . $formatId . '/bestvideo[height<=' . $height . ']+bestaudio/best[height<=' . $height . ']/best';
            } else {
                $args[] = '-f';
                $args[] = 'bestvideo[height<=' . $height . '][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=' . $height . ']+bestaudio/best[height<=' . $height . ']/best';
            }
            $args[] = '--merge-output-format';
            $args[] = 'mp4';

            if ($embedSubLang !== '') {
                $args[] = '--write-sub';
                $args[] = '--write-auto-sub';
                $args[] = '--sub-lang';
                $args[] = $embedSubLang;
                $args[] = '--embed-subs';
            }
            if (!empty($sets['embedMeta'])) {
                $args[] = '--add-metadata';
            }
        }

        $startTime = trim((string)($d['startTime'] ?? ''));
        $endTime = trim((string)($d['endTime'] ?? ''));
        if ($mode !== 'gif' && $mode !== 'subtitle' && ($startTime !== '' || $endTime !== '')) {
            $s = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime) ? $startTime : '00:00';
            $e = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $endTime) ? $endTime : 'inf';
            $args[] = '--download-sections';
            $args[] = '*' . $s . '-' . $e;
            $args[] = '--force-keyframes-at-cuts';
        }

        $args[] = $url;

        file_put_contents($metaFile, json_encode([
            'id' => $jobId,
            'title' => $safeTitle,
            'mode' => $mode,
            'ext' => $extHint,
            'createdAt' => time(),
        ], JSON_UNESCAPED_UNICODE));

        $cmd = escapeshellcmd($ytdlp) . ' ' . implode(' ', array_map('escapeshellarg', $args));
        $bgCmd = '(' . $cmd . ' > ' . escapeshellarg($logFile) . ' 2>&1; echo $? > ' . escapeshellarg($doneFlag) . ') > /dev/null 2>&1 &';
        exec($bgCmd);

        return ['ok' => true, 'jobId' => $jobId];
    }

    public static function getJobStatus(string $jobId): array
    {
        $cleanId = preg_replace('/[^a-zA-Z0-9_]/', '', $jobId);
        $dir = self::storageDir();
        $metaFile = $dir . '/jobs/' . $cleanId . '.json';
        $logFile = $dir . '/jobs/' . $cleanId . '.log';
        $doneFlag = $dir . '/jobs/' . $cleanId . '.done';

        if (!is_file($metaFile)) {
            Response::error('مهمة التحميل غير موجودة أو انتهت صلاحيتها.', 404);
        }

        $log = is_file($logFile) ? (string)file_get_contents($logFile) : '';
        $logLines = array_filter(explode("\n", trim($log)));
        $tailLog = implode("\n", array_slice($logLines, -8));

        $percent = 0.0;
        $speed = '';
        $eta = '';
        $stage = '⏳ جاري الاتصال بالسيرفر وتجهيز الملف...';

        if (preg_match_all('/\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+[^\s]+)?(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/', $log, $matches, PREG_SET_ORDER)) {
            $last = end($matches);
            $percent = min(99.0, (float)$last[1]);
            $speed = (string)($last[2] ?? '');
            $eta = (string)($last[3] ?? '');
            $stage = '⬇️ جاري التحميل...';
        }
        if (str_contains($log, '[Merger]') || str_contains($log, '[ExtractAudio]') || str_contains($log, '[EmbedSubtitle]') || str_contains($log, 'Post-process')) {
            $percent = max($percent, 94.0);
            $stage = '🎬 جاري الدمج والمعالجة عبر FFmpeg...';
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
                $fPath = $files[0];
                $sz = filesize($fPath) ?: 0;
                return [
                    'ok' => true,
                    'status' => 'done',
                    'percent' => 100,
                    'stage' => '✅ تم التجهيز! جاري الحفظ على جهازك...',
                    'sizeMB' => round($sz / (1024 * 1024), 2),
                    'downloadUrl' => '/api/files/' . $cleanId,
                    'logTail' => $tailLog,
                ];
            }

            $errLine = 'تعذر إكمال التحميل — جرّب تحديث yt-dlp أو إضافة cookies.txt من الإعدادات.';
            if (preg_match('/ERROR:\s*(.+)/', $log, $em)) {
                $errLine = trim($em[1]);
            }
            return [
                'ok' => false,
                'status' => 'error',
                'percent' => 0,
                'error' => mb_substr($errLine, 0, 240),
                'logTail' => $tailLog,
            ];
        }

        return [
            'ok' => true,
            'status' => 'running',
            'percent' => round($percent, 1),
            'speed' => $speed,
            'eta' => $eta,
            'stage' => $stage,
            'logTail' => $tailLog,
        ];
    }

    public static function streamJobFile(string $jobId): never
    {
        $cleanId = preg_replace('/[^a-zA-Z0-9_]/', '', $jobId);
        $dir = self::storageDir();
        $metaFile = $dir . '/jobs/' . $cleanId . '.json';
        $files = glob($dir . '/downloads/' . $cleanId . '.*') ?: [];
        $files = array_values(array_filter($files, static fn(string $f): bool => !str_ends_with($f, '.part') && !str_ends_with($f, '.ytdl') && is_file($f)));

        if (empty($files) || !is_file($files[0])) {
            Response::error('الملف غير موجود أو تم تنظيفه.', 404);
        }

        $filePath = $files[0];
        $ext = pathinfo($filePath, PATHINFO_EXTENSION) ?: 'mp4';
        $meta = is_file($metaFile) ? (json_decode((string)file_get_contents($metaFile), true) ?: []) : [];
        $baseTitle = (string)($meta['title'] ?? $cleanId);
        $downloadName = $baseTitle . '.' . $ext;

        $mimeMap = [
            'mp4' => 'video/mp4',
            'webm' => 'video/webm',
            'mkv' => 'video/x-matroska',
            'mp3' => 'audio/mpeg',
            'm4a' => 'audio/mp4',
            'wav' => 'audio/wav',
            'srt' => 'application/x-subrip',
            'vtt' => 'text/vtt; charset=utf-8',
            'jpg' => 'image/jpeg',
            'webp' => 'image/webp',
            'gif' => 'image/gif',
            'zip' => 'application/zip',
        ];
        $mime = $mimeMap[strtolower($ext)] ?? 'application/octet-stream';

        header('Content-Type: ' . $mime);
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
// 3. ترقية public/index.php
// ============================================================================
write("public/index.php", String.raw`<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/src/Response.php';
require_once dirname(__DIR__) . '/src/MediaService.php';

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

if ($uriPath !== '/' && is_file(__DIR__ . $uriPath)) {
    return false;
}

if (!str_starts_with($uriPath, '/api')) {
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . '/app.html');
    exit;
}

Response::cors();
$path = '/' . trim(substr($uriPath, 4), '/');

try {
    if ($path === '/health' && $method === 'GET') {
        Response::json(MediaService::health());
    }
    if ($path === '/update-engine' && $method === 'POST') {
        Response::json(MediaService::updateYtDlp());
    }
    if ($path === '/settings' && $method === 'GET') {
        Response::json(['ok' => true, 'settings' => MediaService::getSettings()]);
    }
    if ($path === '/settings' && $method === 'POST') {
        Response::json(['ok' => true, 'settings' => MediaService::saveSettings(Response::body()), 'message' => 'تم حفظ إعدادات المحرك ✓']);
    }
    if ($path === '/inspect' && $method === 'POST') {
        $d = Response::body();
        Response::json(MediaService::inspect((string)($d['url'] ?? ''), !empty($d['forceSingle'])));
    }
    if ($path === '/download' && $method === 'POST') {
        Response::json(MediaService::startDownloadJob(Response::body()), 202);
    }
    if (preg_match('#^/jobs/([a-zA-Z0-9_]+)$#', $path, $m) && $method === 'GET') {
        Response::json(MediaService::getJobStatus($m[1]));
    }
    if ($path === '/files' && $method === 'GET') {
        Response::json(MediaService::listStoredFiles());
    }
    if (preg_match('#^/files/([a-zA-Z0-9_]+)$#', $path, $m)) {
        if ($method === 'GET') MediaService::streamJobFile($m[1]);
        if ($method === 'DELETE') Response::json(MediaService::deleteStoredFile($m[1]));
    }
    if ($path === '/cookies' && $method === 'POST') {
        $d = Response::body();
        $txt = trim((string)($d['cookies'] ?? ''));
        if ($txt === '') {
            @unlink(MediaService::cookiesPath());
            Response::json(['ok' => true, 'saved' => false, 'message' => 'تم حذف ملف الكوكيز ✓']);
        }
        file_put_contents(MediaService::cookiesPath(), $txt . "\n");
        Response::json(['ok' => true, 'saved' => true, 'message' => 'تم حفظ cookies.txt بنجاح — مفعّل تلقائياً لتجاوز قيود يوتيوب ✓']);
    }

    Response::error('المسار غير موجود: ' . $path, 404);
} catch (Throwable $e) {
    Response::error('خطأ في الخادم: ' . $e->getMessage(), 500);
}
`);

// ============================================================================
// 4. ترقية الواجهة الأمامية (public/app.html + style.css + app.js)
// ============================================================================
write("public/app.html", `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>سَحب Pro — تحميل الفيديو والصوت والقوائم والترجمات من أي منصة</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header class="topbar">
    <div class="brand">⚡ <span>سَحب Pro</span> <small>v2</small></div>
    <div class="top-right">
      <span id="engineStatusBadge" class="status-pill">جاري الفحص...</span>
      <button type="button" class="btn-ghost" id="btnToggleBatchBox">📋 تحميل متعدد</button>
      <button type="button" class="btn-ghost" id="btnOpenCookiesModal">⚙️ إعدادات يوتيوب</button>
    </div>
  </header>

  <main class="shell">
    <!-- صندوق لصق الرابط -->
    <section class="card hero-card">
      <h1>حمّل أي فيديو أو قائمة تشغيل أو صوت أو ترجمة من 1000+ منصة</h1>
      <p class="muted">يوتيوب (متجاوز للقيود) • فيسبوك • تيك توك • إنستجرام • X • ساوند كلاود — مع عرض الحجم بالميجا وقص الفصول وملفات ZIP.</p>

      <form id="inspectForm" class="url-bar">
        <input type="url" id="inpUrl" placeholder="الصق رابط فيديو أو قائمة تشغيل هنا (https://...)" required dir="ltr" />
        <button type="button" class="btn-ghost" id="btnPasteUrl">📋 لصق</button>
        <button type="submit" class="btn-primary" id="btnInspect">تحليل الرابط 🔍</button>
      </form>

      <div id="inspectLoader" class="loader-bar hidden">
        <span class="spinner"></span>
        <span>جاري تحليل الرابط عبر محرك yt-dlp وتدوير العملاء الذكي...</span>
      </div>
    </section>

    <!-- صندوق التحميل الجماعي لعدة روابط -->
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

    <!-- كارت قائمة التشغيل (Playlist) -->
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

      <!-- فصول الفيديو (Chapters) -->
      <div id="chaptersBar" class="chapters-bar hidden"></div>

      <!-- شريط القص + دمج الترجمة -->
      <div class="trim-bar">
        <span class="trim-label">✂️ قص (اختياري):</span>
        <input type="text" id="inpTrimStart" placeholder="00:00" dir="ltr" />
        <span>إلى</span>
        <input type="text" id="inpTrimEnd" placeholder="01:30" dir="ltr" />
        <div id="embedSubWrap" class="embed-sub-wrap hidden">
          <span>💬</span>
          <select id="selEmbedSub"></select>
        </div>
      </div>

      <!-- تبويبات التحميل الأربعة -->
      <div class="mode-tabs">
        <button type="button" class="mode-tab active" data-mtab="video">🎬 فيديو (MP4)</button>
        <button type="button" class="mode-tab" data-mtab="audio">🎵 صوت (MP3/WAV)</button>
        <button type="button" class="mode-tab" data-mtab="subs">💬 الترجمات</button>
        <button type="button" class="mode-tab" data-mtab="extras">✨ أدوات (GIF/غلاف)</button>
      </div>

      <div id="formatsGrid" class="formats-grid"></div>
    </section>

    <!-- شريط التقدّم الحي + سجل الباك إند -->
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
      <h3 class="sec-title">💾 الملفات الجاهزة حالياً على السيرفر (تُمسح تلقائياً بعد 45 دقيقة)</h3>
      <div id="storedFilesList" class="stack"></div>
    </section>

    <!-- آخر الروابط المحللة -->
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
      <label class="muted">🌐 بروكسي اختياري (HTTP / SOCKS5 — لتجاوز حظر IP السحابي)</label>
      <input type="text" id="inpProxyUrl" dir="ltr" placeholder="http://user:pass@ip:port أو socks5://..." />
      <label class="chk-line"><input type="checkbox" id="chkForceIpv4" checked /><span>إجبار IPv4 (-4) لمنع حظر يوتيوب السحابي</span></label>
      <label class="chk-line"><input type="checkbox" id="chkEmbedMeta" checked /><span>دمج الغلاف والبيانات تلقائياً داخل ملفات MP3</span></label>
      <button type="button" class="btn-ghost" id="btnSaveEngineSettings">💾 حفظ إعدادات المحرك</button>

      <div class="divider"></div>
      <strong style="font-size:0.9rem;">🍪 ملف cookies.txt (لتجاوز قيود يوتيوب 100%)</strong>
      <p class="muted" id="cookiesStateHint" style="font-size:0.8rem;">—</p>
      <input type="file" id="cookiesFileInput" accept=".txt" />
      <textarea id="inpCookiesText" rows="4" dir="ltr" placeholder="# Netscape HTTP Cookie File..."></textarea>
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

write("public/style.css", `:root {
  --bg: #070d12;
  --card: #101922;
  --card-2: #16222e;
  --border: rgba(255, 255, 255, 0.09);
  --text: #f1f5f9;
  --muted: #94a3b8;
  --accent: #10b981;
  --accent-2: #059669;
  --gold: #f59e0b;
  --danger: #ef4444;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: "Cairo", system-ui, sans-serif;
  background: radial-gradient(circle at top right, #0e2e26, var(--bg) 52%);
  color: var(--text);
  min-height: 100vh;
}
.hidden { display: none !important; }
.topbar {
  max-width: 920px;
  margin: 0 auto;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.brand { font-size: 1.35rem; font-weight: 800; display: flex; align-items: center; gap: 7px; }
.brand small { font-size: 0.72rem; background: rgba(16, 185, 129, 0.2); color: #6ee7b7; padding: 1px 7px; border-radius: 999px; }
.top-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.status-pill {
  font-size: 0.75rem;
  font-weight: 700;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--muted);
}
.status-pill.ok { background: rgba(16, 185, 129, 0.16); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.35); }
.status-pill.warn { background: rgba(245, 158, 11, 0.16); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.35); }

.shell { max-width: 920px; margin: 0 auto; padding: 6px 16px 75px; display: flex; flex-direction: column; gap: 16px; }
.stack { display: flex; flex-direction: column; gap: 12px; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 20px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
}
.hero-card { text-align: center; }
.hero-card h1 { font-size: 1.42rem; margin-bottom: 6px; }
.muted { color: var(--muted); font-size: 0.87rem; line-height: 1.6; }

input, textarea, select {
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.3);
  color: var(--text);
  font-family: inherit;
  font-size: 0.9rem;
  outline: none;
}
input:focus, textarea:focus, select:focus { border-color: var(--accent); }
select option { background: #101922; color: #f1f5f9; }

.url-bar { margin-top: 16px; display: flex; gap: 8px; flex-wrap: wrap; }
.url-bar input { flex: 1; min-width: 220px; padding: 13px 15px; }

.btn-primary, .btn-ghost, .btn-danger, .btn-dl {
  border-radius: 12px;
  padding: 9px 15px;
  font-family: inherit;
  font-weight: 700;
  font-size: 0.85rem;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
  transition: transform 0.14s ease;
}
.btn-primary:active, .btn-dl:active { transform: scale(0.96); }
.btn-primary { background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: #052e16; }
.btn-ghost { background: rgba(255, 255, 255, 0.06); border-color: var(--border); color: var(--text); }
.btn-danger { background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.35); color: #fca5a5; }
.btn-dl { background: rgba(16, 185, 129, 0.18); border-color: rgba(16, 185, 129, 0.45); color: #6ee7b7; padding: 8px 13px; font-size: 0.82rem; }
.btn-dl.audio { background: rgba(245, 158, 11, 0.18); border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; }

.loader-bar { margin-top: 14px; display: inline-flex; align-items: center; gap: 10px; color: #6ee7b7; font-size: 0.9rem; font-weight: 700; }
.spinner { width: 18px; height: 18px; border-radius: 50%; border: 2.5px solid rgba(16, 185, 129, 0.25); border-top-color: var(--accent); animation: spin 0.75s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

.media-head { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
.media-thumb { width: 215px; max-width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 14px; border: 1px solid var(--border); }
.media-info { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 6px; }
.media-info h2 { font-size: 1.1rem; line-height: 1.5; }
.media-badges { display: flex; gap: 7px; flex-wrap: wrap; }
.badge-platform { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; padding: 2px 10px; border-radius: 999px; font-size: 0.76rem; font-weight: 800; }
.badge-dur { background: rgba(255, 255, 255, 0.08); color: var(--text); padding: 2px 10px; border-radius: 999px; font-size: 0.76rem; font-weight: 700; }

.chapters-bar {
  margin-top: 12px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.ch-chip {
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.05);
  color: var(--text);
  border-radius: 999px;
  padding: 4px 10px;
  font-family: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.ch-chip:hover { border-color: var(--accent); color: #6ee7b7; }

.trim-bar {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 13px;
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.84rem;
}
.trim-bar input { width: 92px; padding: 6px 8px; text-align: center; }
.embed-sub-wrap { display: inline-flex; align-items: center; gap: 6px; margin-right: auto; }
.embed-sub-wrap select { padding: 6px 10px; font-size: 0.8rem; }

.mode-tabs {
  margin: 16px 0 12px;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
  background: rgba(0, 0, 0, 0.28);
  padding: 5px;
  border-radius: 13px;
}
@media (max-width: 600px) { .mode-tabs { grid-template-columns: repeat(2, 1fr); } }
.mode-tab {
  border: none;
  background: transparent;
  color: var(--muted);
  padding: 9px 6px;
  border-radius: 10px;
  font-family: inherit;
  font-weight: 800;
  font-size: 0.82rem;
  cursor: pointer;
}
.mode-tab.active { background: var(--accent); color: #052e16; }

.formats-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.fmt-card {
  background: var(--card-2);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 12px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.fmt-card.special { border-color: rgba(16, 185, 129, 0.45); background: rgba(16, 185, 129, 0.08); }
.fmt-meta { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.fmt-meta strong { font-size: 0.9rem; }
.fmt-tags { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; font-size: 0.74rem; }
.tag-ext { background: rgba(255, 255, 255, 0.09); padding: 1px 7px; border-radius: 6px; font-weight: 800; }
.tag-fps { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; padding: 1px 7px; border-radius: 6px; font-weight: 800; }
.tag-size { color: #6ee7b7; font-weight: 700; }
.empty-note { grid-column: 1 / -1; text-align: center; padding: 20px; color: var(--muted); }

/* Playlist & Batch */
.pl-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
.pl-controls { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.pl-controls select { flex: 1; min-width: 150px; }
.pl-list { max-height: 360px; overflow-y: auto; display: flex; flex-direction: column; gap: 7px; }
.pl-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 12px;
  background: var(--card-2);
  border: 1px solid var(--border);
  cursor: pointer;
}
.pl-row input { width: 17px; height: 17px; accent-color: var(--accent); flex-shrink: 0; }
.pl-idx { font-size: 0.78rem; color: var(--muted); min-width: 22px; text-align: center; }
.pl-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.pl-info strong { font-size: 0.86rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-info span { font-size: 0.74rem; color: var(--muted); }

.progress-box { background: rgba(16, 185, 129, 0.08); border-color: rgba(16, 185, 129, 0.35); display: flex; flex-direction: column; gap: 9px; }
.prog-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 0.9rem; }
.prog-pct { font-weight: 800; color: #6ee7b7; }
.prog-track { width: 100%; height: 9px; border-radius: 999px; background: rgba(0, 0, 0, 0.35); overflow: hidden; }
.prog-fill { width: 0%; height: 100%; background: linear-gradient(90deg, var(--accent), #34d399); transition: width 0.25s ease; }
.prog-foot { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.log-pre {
  background: #04080c;
  color: #86efac;
  padding: 10px;
  border-radius: 10px;
  font-size: 0.72rem;
  overflow-x: auto;
  max-height: 150px;
  border: 1px solid var(--border);
}

.stored-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--card-2);
  border: 1px solid var(--border);
}
.stored-info { min-width: 0; display: flex; flex-direction: column; }
.stored-info strong { font-size: 0.86rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stored-info span { font-size: 0.75rem; color: #6ee7b7; }

.sec-title { font-size: 0.96rem; color: var(--muted); }
.hist-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
.hist-item { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 8px; display: flex; align-items: center; gap: 10px; text-align: right; color: var(--text); font-family: inherit; cursor: pointer; }
.hist-item img, .hist-ph { width: 64px; height: 42px; border-radius: 8px; object-fit: cover; flex-shrink: 0; background: #1e293b; display: grid; place-items: center; }
.hist-info { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.hist-info strong { font-size: 0.82rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hist-info span { font-size: 0.72rem; color: var(--muted); }

.modal-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.78); z-index: 100; display: grid; place-items: center; padding: 16px; }
.modal-card { width: min(490px, 100%); max-height: 90vh; overflow-y: auto; background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 18px; display: flex; flex-direction: column; gap: 10px; }
.modal-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.divider { height: 1px; background: var(--border); margin: 4px 0; }
.chk-line { display: flex; align-items: center; gap: 8px; font-size: 0.84rem; cursor: pointer; }
.chk-line input { width: 17px; height: 17px; accent-color: var(--accent); }
.modal-card textarea { width: 100%; font-family: monospace; font-size: 0.76rem; }
.modal-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }

.toast {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--accent);
  color: #052e16;
  padding: 10px 18px;
  border-radius: 999px;
  font-weight: 800;
  font-size: 0.88rem;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.45);
  z-index: 150;
}
.toast.err { background: var(--danger); color: #fff; }
`);

write("public/app.js", String.raw`(() => {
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
`);

console.log("\n🎉 تم ترقية «سَحب Pro v2» بنجاح 100%!");