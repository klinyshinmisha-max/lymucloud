; LymuCloud Launcher — NSIS hooks
; После тихой установки (в т.ч. из автообновления старой версии без --force-run)
; запускаем установленный лаунчер, чтобы после обновления окно открывалось само.
!macro customInstall
  ${if} ${Silent}
    ${StdUtils.GetParameter} $R9 "force-run" ""
    ${if} $R9 == ""
      ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--updated"
    ${endif}
  ${endif}
!macroend
