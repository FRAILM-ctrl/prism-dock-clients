; Release-only adaptation. Leave the original DSH runtime intact.
; Prefer the generated extraction fragment; standard install/uninstall templates stay intact.
!include "${__FILEDIR__}\nsis-direct\template-paths.nsh"
!cd "${__FILEDIR__}\nsis-direct"
!macro customHeader
  ShowInstDetails show
!macroend

!macro customInit
  SetDetailsView show
!macroend

; A successful decompression must contain the required runtime entry points.
!macro myarthubRequiredFile RELATIVE_PATH
  ${IfNot} ${FileExists} "$INSTDIR\${RELATIVE_PATH}"
    DetailPrint "Missing required file: ${RELATIVE_PATH}"
    MessageBox MB_OK|MB_ICONSTOP "Prism Dock installation is incomplete: ${RELATIVE_PATH}" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

!macro customFiles_x64
  !ifndef MYARTHUB_DIRECT_FRAGMENT_LOADED
    !error "Prism Dock direct extraction fragment was not applied"
  !endif
  !insertmacro myarthubRequiredFile "Prism Dock.exe"
  !insertmacro myarthubRequiredFile "resources\app.asar"
  !insertmacro myarthubRequiredFile "resources\dsh-runtime\node_modules\@deepseek-ai\dsh-desktop-host\lib\index.js"
  !insertmacro myarthubRequiredFile "resources\dsh-runtime\node_modules\@myarthub\desktop-plugin\lib\plugin.mjs"
  !insertmacro myarthubRequiredFile "resources\runtime\primary-runtime\dependencies\python\python.exe"
  !insertmacro myarthubRequiredFile "resources\runtime\primary-runtime\dependencies\python\Lib\site-packages\pip\_vendor\distlib\t64-arm.exe"
  DetailPrint "Prism Dock runtime extraction completed."
!macroend
