# Void Code's part of the Windows installer, put into apps/desktop/resources/installer.nsh (void/installer-source.mjs).
#
# Until 0.1.16-void.8 Void Code installed itself as T3 Code: same app id, so the same Windows entry, and the folder
# Programs\t3code. Under its own app id the setup lands next to that old copy and has to take it away. An old version
# always updates straight to the newest release, so this has to stay in every release.
#
# The data is not touched here. ~\.t3, ~\.void and the profiles belong to the app (void/desktop/move.cjs); the setup
# only leaves the mark ReplacedInstall. It is not kept under the app's own key, which every update deletes.

# The Windows entry of T3 Code (uuid v5 of com.t3tools.t3code), which the old Void Code shared.
!define VOID_OLD_GUID "e9197887-efb3-55e0-985e-d6d3b5dd594a"
!define VOID_OLD_INSTALL_KEY "Software\${VOID_OLD_GUID}"
!define VOID_OLD_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${VOID_OLD_GUID}"
!define VOID_KEY "Software\Void Code"
!define VOID_EXE "Void Code.exe"

!ifndef BUILD_UNINSTALLER
  Var voidOldDir # the old Void Code's folder, empty when there is none
  Var voidOldDesktopLink # "1": it had its icon on the desktop
  Var voidFirstInstall # "1": nothing is installed under the own app id yet
!endif

# Before anything is written: is there an old Void Code? A real T3 Code has the same entry, but not our name in it.
!macro customInit
  StrCpy $voidOldDir ""
  StrCpy $voidOldDesktopLink "0"
  StrCpy $voidFirstInstall "0"
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == ""
    StrCpy $voidFirstInstall "1"
  ${EndIf}

  ReadRegStr $0 HKCU "${VOID_OLD_INSTALL_KEY}" InstallLocation
  ReadRegStr $1 HKCU "${VOID_OLD_UNINSTALL_KEY}" DisplayName
  StrCpy $1 $1 9
  ${If} $0 != ""
  ${AndIf} $0 != $INSTDIR
  ${AndIf} $1 == "Void Code"
  ${AndIfNot} ${FileExists} "$0\T3 Code*.exe"
    StrCpy $voidOldDir $0
    ${If} ${FileExists} "$DESKTOP\Void Code.lnk"
      StrCpy $voidOldDesktopLink "1"
    ${EndIf}

    # The template asks before it closes a running app, but only looks into the new folder. Removing the old copy
    # closes it too, so somebody who starts the setup by hand is asked here.
    ${IfNot} ${Silent}
      nsProcess::_FindProcess /NOUNLOAD "${VOID_EXE}"
      Pop $0
      ${If} $0 == 0
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDOK +2
        Quit
      ${EndIf}
    ${ElseIfNot} ${isUpdated}
      # A silent setup by hand or by WinGet: T3 Code's part starts the app again if it was open, but it also looks only
      # into the new folder. Not for the updater: it says itself (--force-run) whether the app comes back.
      nsProcess::_FindProcess /NOUNLOAD "${VOID_EXE}"
      Pop $0
      ${If} $0 == 0
        StrCpy $t3AppWasRunning 1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend

# After the new files, entry and links are in place, before the new app starts.
!macro voidLeaveOldIdentity
  ${If} $voidOldDir != ""
    # The template's last resort unpacks over errors and still registers the app, so a full disk can leave half of it.
    # Only a whole copy may cost the old one: both sizes are in KB, the uninstaller adds a little to ours.
    ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
    IntOp $0 $0 + 1024
    ${If} $0 >= ${APP_64_UNPACKED_SIZE}
    ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
      # Tells the app that ~\.t3 was Void Code's. Written first: the app also removes an old copy this setup could not.
      WriteRegStr HKCU "${VOID_KEY}" ReplacedInstall "$voidOldDir"

      # The template always gives a new app a desktop icon. Who had none keeps none.
      ${If} $voidOldDesktopLink != "1"
        WinShell::UninstShortcut "$newDesktopLink"
        Delete "$newDesktopLink"
      ${EndIf}

      # Up to three times: a scanner may hold a file for a moment. Also without its exe, which the app renames when it
      # could not remove the old copy either.
      ${If} ${FileExists} "$voidOldDir\Uninstall ${VOID_EXE}"
        CopyFiles /SILENT "$voidOldDir\Uninstall ${VOID_EXE}" "$PLUGINSDIR\void-old-uninstaller.exe"
        StrCpy $1 0
        ${Do}
          # Its exit code says little; what counts is that its entry is gone. And without its own entry it would fall
          # back to Programs\t3code, where a real T3 Code may live, so it never runs again after that.
          ReadRegStr $0 HKCU "${VOID_OLD_INSTALL_KEY}" InstallLocation
          ${If} $0 != $voidOldDir
            ${Break}
          ${EndIf}
          ${If} $1 > 0
            Sleep 1000
          ${EndIf}
          IntOp $1 $1 + 1
          ClearErrors
          # --keep-shortcuts: both apps' links have the same name, the ones there now are the new app's.
          # --updated: a file in use brings the old copy back whole. _?= makes it wait, so it goes last and unquoted.
          ExecWait '"$PLUGINSDIR\void-old-uninstaller.exe" /S /KEEP_APP_DATA /currentuser --keep-shortcuts --updated _?=$voidOldDir' $0
        ${LoopUntil} $1 >= 3
      ${EndIf}

      ${IfNot} ${FileExists} "$voidOldDir\${VOID_EXE}"
      ${AndIfNot} ${FileExists} "$voidOldDir\Uninstall ${VOID_EXE}"
        # What is still there now was left by an earlier removal that was cut off.
        DeleteRegKey HKCU "${VOID_OLD_UNINSTALL_KEY}"
        DeleteRegKey HKCU "${VOID_OLD_INSTALL_KEY}"
        StrCpy $0 $voidOldDir "" -7
        ${If} $0 == "\t3code"
          RMDir /r "$voidOldDir"
        ${EndIf}
        ReadRegStr $0 HKCU "Software\Classes\t3code\shell\open\command" ""
        ${If} $0 == '"$voidOldDir\${VOID_EXE}" "%1"'
          DeleteRegKey HKCU "Software\Classes\t3code"
        ${EndIf}
      ${EndIf}
    ${ElseIf} $voidFirstInstall == "1"
    ${AndIf} ${FileExists} "$voidOldDir\${VOID_EXE}"
      # Half a copy: take it back, the old app stays the only one and starts again. Not on a later update: by then the
      # data has moved, and the old app would come up empty.
      CreateShortCut "$newStartMenuLink" "$voidOldDir\${VOID_EXE}" "" "$voidOldDir\${VOID_EXE}" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newStartMenuLink" "com.t3tools.t3code"
      ${If} $voidOldDesktopLink == "1"
        CreateShortCut "$newDesktopLink" "$voidOldDir\${VOID_EXE}" "" "$voidOldDir\${VOID_EXE}" 0 "" "" "${APP_DESCRIPTION}"
        WinShell::SetLnkAUMI "$newDesktopLink" "com.t3tools.t3code"
      ${Else}
        WinShell::UninstShortcut "$newDesktopLink"
        Delete "$newDesktopLink"
      ${EndIf}
      StrCpy $launchLink "$voidOldDir\${VOID_EXE}"
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
      DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
      # Only the folder the setup chose itself; one given with /D= may hold other things.
      StrCpy $0 $INSTDIR "" -10
      ${If} $0 == "\void-code"
        SetOutPath $PLUGINSDIR
        RMDir /r "$INSTDIR"
      ${EndIf}
      Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend

# Runs inside every update as well, so everything here waits for a real uninstall. ~\.void and the profile stay.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Classes\voidcode\shell\open\command" ""
    ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegKey HKCU "Software\Classes\voidcode"
    ${EndIf}
    DeleteRegValue HKCU "${VOID_KEY}" ReplacedInstall
    DeleteRegKey /ifempty HKCU "${VOID_KEY}"

    # The folder of the "void" command leaves PATH if the app put it there (it notes that in cli-command-path-entry).
    # In PowerShell, because NSIS cuts a long PATH off and would lose the kind of the value.
    ${If} $IsPowerShellAvailable == 0
      nsExec::Exec /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "$$ErrorActionPreference = 'Stop'; $$h = $$env:VOIDCODE_HOME; if (-not $$h) { $$h = Join-Path $$env:USERPROFILE '.void' }; if (Test-Path -LiteralPath (Join-Path $$h 'userdata\cli-command-path-entry')) { $$b = (Join-Path $$h 'bin').TrimEnd('\'); $$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $$true); $$v = $$k.GetValue('Path', $$null, 'DoNotExpandEnvironmentNames'); if ($$v -is [string]) { $$n = @($$v -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($$_).TrimEnd('\') -ne $$b }) -join ';'; if ($$n -ne $$v) { $$k.SetValue('Path', $$n, $$k.GetValueKind('Path')) } } }"`
      Pop $0
      SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend

