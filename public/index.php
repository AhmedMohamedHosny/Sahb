<?php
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
