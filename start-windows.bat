@echo off
title Sahb Pro - Local PHP Server
echo Starting Sahb Pro on http://localhost:8080 ...
start "" "http://localhost:8080"
php -S 127.0.0.1:8080 -t public public/index.php
pause
