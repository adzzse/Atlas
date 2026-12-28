!define ATLAS_FORK_NSIS_UPDATES
!include "getProcessInfo.nsh"
Var pid
!ifndef BUILD_UNINSTALLER
  Var atlasRequestedDirectory
!endif

; The template uninstalls both machine and current-user registrations. Permit
; activation only when the exact machine registration is the explicit target.
!macro verifyAtlasUpdateTarget
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $1 HKLM "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ReadRegStr $2 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $4 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ${If} $INSTDIR == ""
  ${OrIf} $atlasRequestedDirectory != $INSTDIR
  ${OrIf} $0 != $INSTDIR
  ${OrIf} $1 != '"$INSTDIR\${UNINSTALL_FILENAME}" /allusers'
  ${OrIf} $2 != ""
  ${OrIf} $4 != ""
  ${OrIf} ${FileExists} "$INSTDIR\portable.txt"
  ${OrIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${OrIfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
    MessageBox MB_OK|MB_ICONSTOP "This Atlas update requires the matching registered installation. Download the Windows ZIP from the GitHub release and follow the manual update instructions." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ClearErrors
!macroend

!macro customPageAfterChangeDir
  !ifdef allowToChangeInstallationDirectory
    ; The assisted installer's default hook can append "Atlas" to an existing
    ; custom directory. Keep the explicit update target from customInit.
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
    !define MUI_PAGE_CUSTOMFUNCTION_PRE atlasInstallFilesPre
    Function atlasInstallFilesPre
      ${IfNot} ${isUpdated}
        Call instFilesPre
      ${EndIf}
    FunctionEnd
  !endif
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
  !else
    ${If} ${isUpdated}
      ; Give the client time to exit. The default taskkill fallback matches
      ; only the executable name and could close a second copy of Atlas.
      StrCpy $R1 20
      ${Do}
        ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
        ${If} $R0 == 603
          ${Break}
        ${EndIf}
        Sleep 250
        IntOp $R1 $R1 - 1
      ${LoopUntil} $R1 == 0
      ${If} $R0 != 603
        MessageBox MB_OK|MB_ICONSTOP "Close all Atlas windows before retrying the update." /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      ; Recheck after the setup pages and immediately before uninstall.
      !insertmacro verifyAtlasUpdateTarget
    ${Else}
      !insertmacro IS_POWERSHELL_AVAILABLE
      !insertmacro _CHECK_APP_RUNNING
    ${EndIf}
  !endif
!macroend

!include "${BUILD_RESOURCES_DIR}\installer.nsh"
