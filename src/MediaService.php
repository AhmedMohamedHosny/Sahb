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
