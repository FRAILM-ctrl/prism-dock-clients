; Distribution settings only; all installation and UI behavior remains upstream-owned.
!define DSH_INSTALLER_PRESERVE_USER_DATA
!define INSTALLER_BUILD_DIR "${BUILD_RESOURCES_DIR}\installer-ui"
; Preserve the registered directory on upgrade and honor explicit /D destinations.
!macro customInstallerInitialDirectory
  StrCpy $InstallerExpanded 1
  ${If} $perUserInstallationFolder == ""
    !insertmacro GetDParameter $R0
    ${If} $R0 == ""
      ; Retain the system-resolved per-user Programs root, including redirections.
      ${GetParent} "$INSTDIR" $0
      StrCpy $INSTDIR "$0\Prism Dock Harness"
    ${EndIf}
  ${EndIf}
!macroend

!include "${__FILEDIR__}\..\..\desktop\scripts\installer.nsh"
