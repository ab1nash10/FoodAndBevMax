@echo off
rem F&B POS launcher (local). Opens this PC's dev server (pnpm dev) POS in its own window with
rem this computer's name, so the till sets itself up without typing. Double-click it.
rem From another computer on the network, change localhost to this PC's IP address.

set "AAHAR_URL=http://localhost:3000/fandb"

rem Chrome where installed, else Edge.
set "BROWSER=msedge"
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>&1 && set "BROWSER=chrome"
reg query "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>&1 && set "BROWSER=chrome"

rem Its own browser profile, so bills print straight to the default printer (--kiosk-printing)
rem and this till's sign-in stays apart from the AWS launcher's.
start "" %BROWSER% --user-data-dir="%LOCALAPPDATA%\FnB-POS-Local" --kiosk-printing --app="%AAHAR_URL%/pos/billing?pc=%COMPUTERNAME%"
