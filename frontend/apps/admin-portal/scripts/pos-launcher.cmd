@echo off
rem AAHAR POS launcher. Opens the POS in its own window and passes this computer's name, so the
rem till sets itself up without typing (lib/pos-launch.ts). Copy it to each till - by Group
rem Policy, say - and pin a shortcut to it. The name is only a convenience: anyone can edit it,
rem just as anyone can type another name in the POS gate.
rem
rem   pos-launcher.cmd                              - the F&B portal on AWS (double-click it)
rem   pos-launcher.cmd http://localhost:3000/fandb  - another portal, e.g. this PC's dev server
rem
rem To open the POS at every Windows sign-in, copy this file into the Startup folder (Win+R,
rem shell:startup).

set "AAHAR_URL=https://k8s-devexternal-e58b3c8396-903158879.ap-south-1.elb.amazonaws.com/fandb"
if not "%~1"=="" set "AAHAR_URL=%~1"

rem Chrome where installed, else Edge (on every Windows). Both register with Windows, so neither
rem needs a full path.
set "BROWSER=msedge"
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>&1 && set "BROWSER=chrome"
reg query "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>&1 && set "BROWSER=chrome"

rem Its own browser profile, so --kiosk-printing (bills straight to the Windows default printer,
rem no print dialog) applies even while an ordinary browser window is open; the till's key and
rem sign-in live in this profile.
start "" %BROWSER% --user-data-dir="%LOCALAPPDATA%\FnB-POS" --kiosk-printing --app="%AAHAR_URL%/pos/billing?pc=%COMPUTERNAME%"
