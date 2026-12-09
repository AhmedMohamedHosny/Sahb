const fs = require("fs");
const path = require("path");

function write(relPath, content) {
  const dir = path.dirname(relPath);
  if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(relPath, content, "utf8");
  console.log("✅ تم إنشاء:", relPath);
}

write(".gitignore", `storage/downloads/*
storage/jobs/*
storage/cookies.txt
!storage/downloads/.gitkeep
!storage/jobs/.gitkeep
bin/
`);

write("storage/downloads/.gitkeep", "");
write("storage/jobs/.gitkeep", "");

write("Dockerfile", `FROM php:8.3-apache

RUN apt-get update && apt-get install -y --no-install-recommends \\
    ffmpeg python3 curl ca-certificates \\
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

write("public/.htaccess", `<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteCond %{REQUEST_FILENAME} !-d
  RewriteRule ^ index.php [QSA,L]
</IfModule>
`);

write("src/Response.php", String.raw`<?php
declare(strict_types=1);

class Response
{
    public static function cors(): void
    {
        header('Access-Control-Allow-Origin: *');
        header('Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Authorization');
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
            http_response_code(204);
            exit;
        }
    }

    public static function json(mixed $data, int $status = 200): never
    {
        header('Content-Type: application/json; charset=utf-8');
        http_response_code($status);
        echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    public static function error(string $msg, int $status = 400): never
    {
        self::json(['ok' => false, 'error' => $msg], $status);
    }

    public static function body(): array
    {
        $raw = file_get_contents('php://input');
        if (!is_string($raw) || trim($raw) === '') return [];
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : [];
    }
}
`);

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
        $ytVer = $ytdlp ? trim((string)shell_exec(escapeshellcmd($ytdlp) . ' --version 2>/dev/null')) : null;
        return [
            'ok' => true,
            'ytDlpReady' => $ytdlp !== null,
            'ytDlpVersion' => $ytVer ?: '',
            'ffmpegReady' => $ffmpeg !== null,
            'hasCookies' => is_file(self::cookiesPath()) && filesize(self::cookiesPath()) > 20,
        ];
    }

    public static function cleanupOldFiles(): void
    {
        $now = time();
        $ttl = 1800; // تنظيف الملفات الأقدم من 30 دقيقة تلقائياً
        foreach ([self::storageDir() . '/downloads', self::storageDir() . '/jobs'] as $dir) {
            foreach (glob($dir . '/*') ?: [] as $file) {
                if (basename($file) === '.gitkeep') continue;
                if (is_file($file) && ($now - filemtime($file)) > $ttl) {
                    @unlink($file);
                }
            }
        }
    }

    private static function buildCommonArgs(string $url, bool $useExtraClients = true): array
    {
        $args = [
            '--no-playlist',
            '--no-warnings',
            '--geo-bypass',
            '--socket-timeout', '20',
            '--retries', '3',
            '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ];

        $cookies = self::cookiesPath();
        if (is_file($cookies) && filesize($cookies) > 20) {
            $args[] = '--cookies';
            $args[] = $cookies;
        } elseif ($useExtraClients && preg_match('/youtube\.com|youtu\.be/i', $url)) {
            $args[] = '--extractor-args';
            $args[] = 'youtube:player_client=android,tv_embedded,web';
        }
        return $args;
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

    public static function inspect(string $rawUrl): array
    {
        self::cleanupOldFiles();
        $url = self::validateUrl($rawUrl);
        $ytdlp = self::findBin('yt-dlp');
        if (!$ytdlp) {
            Response::error('أداة yt-dlp غير مثبتة على السيرفر بعد — نفّذ أمر التثبيت في الطرفية.', 500);
        }

        $args = array_merge(self::buildCommonArgs($url, true), ['-J', $url]);
        $res = self::runCmd($ytdlp, $args);

        if ($res['code'] !== 0 && preg_match('/youtube\.com|youtu\.be/i', $url)) {
            $fallbackArgs = array_merge(
                self::buildCommonArgs($url, false),
                ['--extractor-args', 'youtube:player_client=ios,mweb', '-J', $url]
            );
            $res = self::runCmd($ytdlp, $fallbackArgs);
        }

        if ($res['code'] !== 0 || trim($res['out']) === '') {
            $errText = trim($res['err']);
            if (stripos($errText, 'Sign in to confirm') !== false || stripos($errText, 'cookies') !== false) {
                Response::error('يوتيوب طلب تأكيد حساب من سيرفر الاستضافة — افتح «⚙️ إعدادات يوتيوب» بالأعلى وأضف cookies.txt وسيتجاوزه فوراً.', 403);
            }
            Response::error('تعذر قراءة الرابط: ' . mb_substr($errText ?: 'تأكد أن الفيديو عام وليس خاصاً.', 0, 220), 422);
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
            ['key' => 'mp3_320', 'format' => 'mp3', 'bitrate' => 320, 'label' => 'MP3 — 320 kbps (أعلى نقاء)', 'sizeMB' => $calcAudioMB(320)],
            ['key' => 'mp3_192', 'format' => 'mp3', 'bitrate' => 192, 'label' => 'MP3 — 192 kbps (جودة ممتازة)', 'sizeMB' => $calcAudioMB(192)],
            ['key' => 'mp3_128', 'format' => 'mp3', 'bitrate' => 128, 'label' => 'MP3 — 128 kbps (حجم اقتصادي)', 'sizeMB' => $calcAudioMB(128)],
            ['key' => 'm4a_best', 'format' => 'm4a', 'bitrate' => (int)round($bestAudioAbr), 'label' => 'M4A — الصوت الأصلي السريع', 'sizeMB' => $bestAudioSize > 0 ? round($bestAudioSize / (1024 * 1024), 1) : $calcAudioMB(128)],
        ];

        return [
            'ok' => true,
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
        $url = self::validateUrl((string)($d['url'] ?? ''));
        $ytdlp = self::findBin('yt-dlp');
        if (!$ytdlp) {
            Response::error('أداة yt-dlp غير مثبتة على السيرفر.', 500);
        }

        $mode = ($d['mode'] ?? 'video') === 'audio' ? 'audio' : 'video';
        $height = (int)($d['height'] ?? 720);
        $formatId = preg_replace('/[^a-zA-Z0-9_+-]/', '', (string)($d['formatId'] ?? ''));
        $audioFormat = in_array(($d['audioFormat'] ?? 'mp3'), ['mp3', 'm4a', 'wav'], true) ? (string)$d['audioFormat'] : 'mp3';
        $audioBitrate = in_array((int)($d['audioBitrate'] ?? 192), [128, 192, 320], true) ? (int)$d['audioBitrate'] : 192;
        $title = trim((string)($d['title'] ?? 'sahb-media'));
        $startTime = trim((string)($d['startTime'] ?? ''));
        $endTime = trim((string)($d['endTime'] ?? ''));

        $jobId = 'job_' . bin2hex(random_bytes(6));
        $dir = self::storageDir();
        $outTpl = $dir . '/downloads/' . $jobId . '.%(ext)s';
        $logFile = $dir . '/jobs/' . $jobId . '.log';
        $metaFile = $dir . '/jobs/' . $jobId . '.json';
        $doneFlag = $dir . '/jobs/' . $jobId . '.done';

        $args = self::buildCommonArgs($url, true);
        $args[] = '--newline';
        $args[] = '--progress';
        $args[] = '-o';
        $args[] = $outTpl;

        $ffmpeg = self::findBin('ffmpeg');
        if ($ffmpeg) {
            $args[] = '--ffmpeg-location';
            $args[] = dirname($ffmpeg);
        }

        if ($mode === 'audio') {
            $args[] = '-f';
            $args[] = 'bestaudio/best';
            $args[] = '-x';
            $args[] = '--audio-format';
            $args[] = $audioFormat;
            if ($audioFormat === 'mp3') {
                $args[] = '--audio-quality';
                $args[] = $audioBitrate . 'K';
            }
        } else {
            if ($formatId !== '' && $formatId !== 'best') {
                $args[] = '-f';
                $args[] = $formatId . '+bestaudio[ext=m4a]/' . $formatId . '+bestaudio/' . $formatId . '/bestvideo[height<=' . $height . ']+bestaudio/best[height<=' . $height . ']/best';
            } else {
                $args[] = '-f';
                $args[] = 'bestvideo[height<=' . $height . '][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=' . $height . ']+bestaudio/best[height<=' . $height . ']/best';
            }
            $args[] = '--merge-output-format';
            $args[] = 'mp4';
        }

        if ($startTime !== '' || $endTime !== '') {
            $s = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $startTime) ? $startTime : '00:00';
            $e = preg_match('/^\d{1,2}:\d{2}(:\d{2})?$/', $endTime) ? $endTime : 'inf';
            $args[] = '--download-sections';
            $args[] = '*' . $s . '-' . $e;
            $args[] = '--force-keyframes-at-cuts';
        }

        $args[] = $url;

        $safeTitle = preg_replace('/[\\\\\/:*?"<>|\r\n]+/', ' ', $title) ?: 'sahb-media';
        $safeTitle = trim(mb_substr($safeTitle, 0, 90));

        file_put_contents($metaFile, json_encode([
            'id' => $jobId,
            'title' => $safeTitle,
            'mode' => $mode,
            'ext' => $mode === 'audio' ? $audioFormat : 'mp4',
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
        if (str_contains($log, '[Merger]') || str_contains($log, '[ExtractAudio]') || str_contains($log, 'Post-process')) {
            $percent = max($percent, 95.0);
            $stage = '🎬 جاري دمج ومعالجة الملف بـ FFmpeg...';
        }

        if (is_file($doneFlag)) {
            $exitCode = (int)trim((string)file_get_contents($doneFlag));
            $files = glob($dir . '/downloads/' . $cleanId . '.*') ?: [];
            $files = array_values(array_filter($files, static fn(string $f): bool => !str_ends_with($f, '.part') && !str_ends_with($f, '.ytdl')));

            if ($exitCode === 0 && !empty($files)) {
                $fPath = $files[0];
                $sz = filesize($fPath) ?: 0;
                return [
                    'ok' => true,
                    'status' => 'done',
                    'percent' => 100,
                    'stage' => '✅ تم التجهيز! جاري حفظ الملف على جهازك...',
                    'sizeMB' => round($sz / (1024 * 1024), 2),
                    'downloadUrl' => '/api/files/' . $cleanId,
                ];
            }

            $errLine = 'تعذر إكمال التحميل — جرّب جودة أخرى أو أضف cookies.txt ليوتيوب.';
            if (preg_match('/ERROR:\s*(.+)/', $log, $em)) {
                $errLine = trim($em[1]);
            }
            return [
                'ok' => false,
                'status' => 'error',
                'percent' => 0,
                'error' => mb_substr($errLine, 0, 220),
            ];
        }

        return [
            'ok' => true,
            'status' => 'running',
            'percent' => round($percent, 1),
            'speed' => $speed,
            'eta' => $eta,
            'stage' => $stage,
        ];
    }

    public static function streamJobFile(string $jobId): never
    {
        $cleanId = preg_replace('/[^a-zA-Z0-9_]/', '', $jobId);
        $dir = self::storageDir();
        $metaFile = $dir . '/jobs/' . $cleanId . '.json';
        $files = glob($dir . '/downloads/' . $cleanId . '.*') ?: [];
        $files = array_values(array_filter($files, static fn(string $f): bool => !str_ends_with($f, '.part') && !str_ends_with($f, '.ytdl')));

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

    if ($path === '/inspect' && $method === 'POST') {
        $d = Response::body();
        Response::json(MediaService::inspect((string)($d['url'] ?? '')));
    }

    if ($path === '/download' && $method === 'POST') {
        Response::json(MediaService::startDownloadJob(Response::body()), 202);
    }

    if (preg_match('#^/jobs/([a-zA-Z0-9_]+)$#', $path, $m) && $method === 'GET') {
        Response::json(MediaService::getJobStatus($m[1]));
    }

    if (preg_match('#^/files/([a-zA-Z0-9_]+)$#', $path, $m) && $method === 'GET') {
        MediaService::streamJobFile($m[1]);
    }

    if ($path === '/cookies' && $method === 'POST') {
        $d = Response::body();
        $txt = trim((string)($d['cookies'] ?? ''));
        if ($txt === '') {
            @unlink(MediaService::cookiesPath());
            Response::json(['ok' => true, 'saved' => false, 'message' => 'تم حذف ملف الكوكيز ✓']);
        }
        file_put_contents(MediaService::cookiesPath(), $txt . "\n");
        Response::json(['ok' => true, 'saved' => true, 'message' => 'تم حفظ cookies.txt بنجاح — سيُستخدم تلقائياً لتجاوز قيود يوتيوب ✓']);
    }

    Response::error('المسار غير موجود: ' . $path, 404);
} catch (Throwable $e) {
    Response::error('خطأ في الخادم: ' . $e->getMessage(), 500);
}
`);

write("public/app.html", `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>سَحب — تحميل الفيديو والصوت من أي منصة</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header class="topbar">
    <div class="brand">⚡ <span>سَحب</span> <small>Universal Downloader</small></div>
    <div class="top-right">
      <span id="engineStatusBadge" class="status-pill">جاري الفحص...</span>
      <button type="button" class="btn-ghost" id="btnOpenCookiesModal">⚙️ إعدادات يوتيوب</button>
    </div>
  </header>

  <main class="shell">
    <!-- صندوق لصق الرابط -->
    <section class="card hero-card">
      <h1>حمّل أي فيديو أو صوت بأعلى جودة من 1000+ منصة</h1>
      <p class="muted">يوتيوب • فيسبوك • تيك توك • إنستجرام • X • ساوند كلاود — اختر الدقة أو اسحب الصوت فقط مع عرض الحجم بالميجا.</p>

      <form id="inspectForm" class="url-bar">
        <input type="url" id="inpUrl" placeholder="الصق رابط الفيديو أو المقطع هنا (https://...)" required dir="ltr" />
        <button type="button" class="btn-ghost" id="btnPasteUrl" title="لصق من الحافظة">📋 لصق</button>
        <button type="submit" class="btn-primary" id="btnInspect">تحليل الرابط 🔍</button>
      </form>

      <div id="inspectLoader" class="loader-bar hidden">
        <span class="spinner"></span>
        <span>جاري جلب بيانات الفيديو وحساب أحجام كل الجودات...</span>
      </div>
    </section>

    <!-- نتيجة التحليل واختيار الجودة -->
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

      <!-- قص اختياري -->
      <div class="trim-bar">
        <span class="trim-label">✂️ قص مقطع محدد (اختياري):</span>
        <input type="text" id="inpTrimStart" placeholder="من 00:00" dir="ltr" />
        <span>إلى</span>
        <input type="text" id="inpTrimEnd" placeholder="إلى 01:30" dir="ltr" />
      </div>

      <!-- تبويب فيديو / صوت فقط -->
      <div class="mode-tabs">
        <button type="button" class="mode-tab active" data-mtab="video">🎬 فيديو (MP4)</button>
        <button type="button" class="mode-tab" data-mtab="audio">🎵 صوت فقط (MP3 / M4A)</button>
      </div>

      <div id="formatsGrid" class="formats-grid"></div>

      <!-- شريط التقدّم الحي -->
      <div id="progressBox" class="progress-box hidden">
        <div class="prog-top">
          <strong id="progStage">جاري التجهيز...</strong>
          <span id="progPct" class="prog-pct">0%</span>
        </div>
        <div class="prog-track"><div id="progFill" class="prog-fill"></div></div>
        <div class="prog-foot">
          <span id="progMeta" class="muted"></span>
          <a id="manualSaveBtn" class="btn-primary hidden" href="#" download>⬇️ حفظ الملف يدوياً</a>
        </div>
      </div>
    </section>

    <!-- آخر الروابط المحللة -->
    <section id="historyWrap" class="stack hidden">
      <h3 class="sec-title">🕒 آخر الروابط</h3>
      <div id="historyList" class="hist-grid"></div>
    </section>
  </main>

  <!-- نافذة إعدادات كوكيز يوتيوب -->
  <div id="cookiesModal" class="modal-backdrop hidden">
    <div class="modal-card">
      <div class="modal-head">
        <strong>🍪 إعدادات تجاوز قيود يوتيوب (cookies.txt)</strong>
        <button type="button" class="btn-ghost" id="btnCloseCookiesModal">✕</button>
      </div>
      <p class="muted" id="cookiesStateHint">—</p>
      <p class="muted" style="font-size:0.8rem;">
        إذا ظهر خطأ «Sign in to confirm you're not a bot» على سيرفر سحابي، صدّر ملف <code>cookies.txt</code> من إضافة <strong>Get cookies.txt LOCALLY</strong> على متصفحك وارفعه أو الصقه هنا.
      </p>
      <input type="file" id="cookiesFileInput" accept=".txt" />
      <textarea id="inpCookiesText" rows="5" dir="ltr" placeholder="# Netscape HTTP Cookie File..."></textarea>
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
  max-width: 880px;
  margin: 0 auto;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.brand { font-size: 1.35rem; font-weight: 800; display: flex; align-items: center; gap: 7px; }
.brand small { font-size: 0.72rem; color: var(--muted); font-weight: 600; }
.top-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.status-pill {
  font-size: 0.76rem;
  font-weight: 700;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--muted);
}
.status-pill.ok { background: rgba(16, 185, 129, 0.16); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.35); }
.status-pill.warn { background: rgba(245, 158, 11, 0.16); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.35); }

.shell { max-width: 880px; margin: 0 auto; padding: 6px 16px 70px; display: flex; flex-direction: column; gap: 16px; }
.stack { display: flex; flex-direction: column; gap: 12px; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 20px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.35);
}
.hero-card { text-align: center; }
.hero-card h1 { font-size: 1.48rem; margin-bottom: 6px; }
.muted { color: var(--muted); font-size: 0.88rem; line-height: 1.6; }

.url-bar {
  margin-top: 16px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.url-bar input {
  flex: 1;
  min-width: 220px;
  padding: 13px 15px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.3);
  color: var(--text);
  font-family: inherit;
  font-size: 0.95rem;
  outline: none;
}
.url-bar input:focus { border-color: var(--accent); }

.btn-primary, .btn-ghost, .btn-danger, .btn-dl {
  border-radius: 12px;
  padding: 10px 16px;
  font-family: inherit;
  font-weight: 700;
  font-size: 0.88rem;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
  transition: transform 0.14s ease, opacity 0.14s ease;
}
.btn-primary:active, .btn-dl:active { transform: scale(0.96); }
.btn-primary { background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: #052e16; }
.btn-ghost { background: rgba(255, 255, 255, 0.06); border-color: var(--border); color: var(--text); }
.btn-danger { background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.35); color: #fca5a5; }
.btn-dl { background: rgba(16, 185, 129, 0.18); border-color: rgba(16, 185, 129, 0.45); color: #6ee7b7; padding: 8px 14px; font-size: 0.84rem; }
.btn-dl.audio { background: rgba(245, 158, 11, 0.18); border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; }

.loader-bar {
  margin-top: 14px;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: #6ee7b7;
  font-size: 0.9rem;
  font-weight: 700;
}
.spinner {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2.5px solid rgba(16, 185, 129, 0.25);
  border-top-color: var(--accent);
  animation: spin 0.75s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.media-head { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
.media-thumb { width: 210px; max-width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 14px; border: 1px solid var(--border); }
.media-info { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 6px; }
.media-info h2 { font-size: 1.12rem; line-height: 1.5; }
.media-badges { display: flex; gap: 7px; flex-wrap: wrap; }
.badge-platform { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; padding: 2px 10px; border-radius: 999px; font-size: 0.76rem; font-weight: 800; }
.badge-dur { background: rgba(255, 255, 255, 0.08); color: var(--text); padding: 2px 10px; border-radius: 999px; font-size: 0.76rem; font-weight: 700; }

.trim-bar {
  margin-top: 14px;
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
.trim-bar input {
  width: 100px;
  padding: 6px 9px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--text);
  font-family: inherit;
  text-align: center;
  outline: none;
}

.mode-tabs {
  margin: 16px 0 12px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  background: rgba(0, 0, 0, 0.28);
  padding: 5px;
  border-radius: 13px;
}
.mode-tab {
  border: none;
  background: transparent;
  color: var(--muted);
  padding: 10px;
  border-radius: 10px;
  font-family: inherit;
  font-weight: 800;
  cursor: pointer;
}
.mode-tab.active { background: var(--accent); color: #052e16; }

.formats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}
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
.fmt-meta { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.fmt-meta strong { font-size: 0.92rem; }
.fmt-tags { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; font-size: 0.74rem; }
.tag-ext { background: rgba(255, 255, 255, 0.09); padding: 1px 7px; border-radius: 6px; font-weight: 800; }
.tag-fps { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; padding: 1px 7px; border-radius: 6px; font-weight: 800; }
.tag-size { color: #6ee7b7; font-weight: 700; }
.empty-note { grid-column: 1 / -1; text-align: center; padding: 20px; color: var(--muted); }

.progress-box {
  margin-top: 16px;
  padding: 14px 16px;
  border-radius: 14px;
  background: rgba(16, 185, 129, 0.08);
  border: 1px solid rgba(16, 185, 129, 0.35);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.prog-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 0.9rem; }
.prog-pct { font-weight: 800; color: #6ee7b7; }
.prog-track { width: 100%; height: 9px; border-radius: 999px; background: rgba(0, 0, 0, 0.35); overflow: hidden; }
.prog-fill { width: 0%; height: 100%; background: linear-gradient(90deg, var(--accent), #34d399); transition: width 0.25s ease; }
.prog-foot { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }

.sec-title { font-size: 1rem; color: var(--muted); }
.hist-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
.hist-item {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 8px;
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: right;
  color: var(--text);
  font-family: inherit;
  cursor: pointer;
}
.hist-item img, .hist-ph { width: 64px; height: 42px; border-radius: 8px; object-fit: cover; flex-shrink: 0; background: #1e293b; display: grid; place-items: center; }
.hist-info { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.hist-info strong { font-size: 0.82rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hist-info span { font-size: 0.72rem; color: var(--muted); }

.modal-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.78); z-index: 100; display: grid; place-items: center; padding: 16px; }
.modal-card { width: min(460px, 100%); background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 18px; display: flex; flex-direction: column; gap: 10px; }
.modal-head { display: flex; justify-content: space-between; align-items: center; }
.modal-card textarea { width: 100%; padding: 10px; border-radius: 10px; border: 1px solid var(--border); background: rgba(0,0,0,0.3); color: var(--text); font-family: monospace; font-size: 0.78rem; }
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
`);

write("README.md", `# ⚡ سَحب (Sahb) — محمّل الفيديو والصوت الشامل بـ PHP 8

يدعم يوتيوب، فيسبوك، تيك توك، إنستجرام، X، ساوند كلاود وأكثر من 1000 منصة باستخدام **PHP 8 + yt-dlp + FFmpeg**.

## التشغيل
\`\`\`bash
XDEBUG_MODE=off php -S 0.0.0.0:8080 -t public public/index.php
\`\`\`
`);

console.log("\n🎉 تم بناء مشروع «سَحب» (PHP 8 + yt-dlp + FFmpeg) بالكامل!");