@echo off
cd /d "%~dp0"
echo [%date% %time%] starting server>> server.log
C:\Python314\python.exe -B server.py >> server.log 2>&1
echo [%date% %time%] server stopped with exit code %ERRORLEVEL%>> server.log
