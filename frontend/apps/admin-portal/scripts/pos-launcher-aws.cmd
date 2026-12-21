@echo off
rem F&B POS launcher (AWS). Opens the POS in its own window with this computer's name, so the
rem till sets itself up without typing. Double-click it, or pin a shortcut to it. To open the
rem POS at every Windows sign-in, copy it into the Startup folder (Win+R, shell:startup).

set "AAHAR_URL=https://k8s-devexternal-e58b3c8396-903158879.ap-south-1.elb.amazonaws.com/fandb"

rem Chrome where installed, else Edge.
set "BROWSER=msedge"
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>&1 && set "BROWSER=chrome"
reg query "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>&1 && set "BROWSER=chrome"

rem Its own browser profile, so bills print straight to the default printer (--kiosk-printing)
rem and this till's sign-in stays apart from the local launcher's.
start "" %BROWSER% --user-data-dir="%LOCALAPPDATA%\FnB-POS" --kiosk-printing --app="%AAHAR_URL%/pos/billing?pc=%COMPUTERNAME%"
