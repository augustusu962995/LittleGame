@echo off
set "VS=C:/Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14.44.35207"
set "SDK=C:/Program Files (x86)\Windows Kits\10"
set "SDKV=10.0.26100.0"
set "PATH=%VS%\bin\Hostx64\x64;%USERPROFILE%\.cargo\bin;%PATH%"
set "LIB=%VS%\lib\x64;%SDK%\Lib\%SDKV%\um\x64;%SDK%\Lib\%SDKV%\ucrt\x64"
set "INCLUDE=%VS%\include;%SDK%\Include\%SDKV%\um;%SDK%\Include\%SDKV%\ucrt;%SDK%\Include\%SDKV%\shared;%SDK%\Include\%SDKV%\winrt;%SDK%\Include\%SDKV%\cppwinrt"
cd /d "C:/Users/Administrator/WorkBuddy/2026-11-08-19-39-53/dianyou/tauri-app/src-tauri"
cargo test -- --nocapture
echo TEST_EXIT=%ERRORLEVEL%
