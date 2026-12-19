; 墨阅 uninstall extras: remove app-level registry entries and optionally
; delete the local library/notes/cache directory.

!ifdef BUILD_UNINSTALLER
  Var /GLOBAL MoyueDeleteData
!endif

!macro customUnInit
  StrCpy $MoyueDeleteData "0"

  ; Silent uninstall: keep data unless the caller explicitly asks for deletion.
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
    StrCpy $MoyueDeleteData "1"
  ${Else}
    ${IfNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION \
        "是否同时删除墨阅的书架、阅读进度、标注、笔记和缓存？$\r$\n$\r$\n选择「否」会保留这些数据，以后重新安装墨阅仍可继续使用。" \
        IDYES +2
        Goto moyueKeepData
        StrCpy $MoyueDeleteData "1"
      moyueKeepData:
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ; Remove app-level entries that electron-builder's association macro does
  ; not know about.
  DeleteRegValue HKCU "Software\RegisteredApplications" "Moyue"
  DeleteRegKey HKCU "Software\MoyueReader"
  DeleteRegKey HKCU "Software\Classes\Applications\墨阅.exe"

  ; Remove the extension defaults written by APP_ASSOCIATE, but only when they
  ; still point to this app. Never overwrite a later user choice.
  ReadRegStr $R0 HKCU "Software\Classes\.epub" ""
  ${If} $R0 == "Moyue.EPUB"
    DeleteRegValue HKCU "Software\Classes\.epub" ""
  ${EndIf}
  ReadRegStr $R0 HKCU "Software\Classes\.mobi" ""
  ${If} $R0 == "Moyue.MOBI"
    DeleteRegValue HKCU "Software\Classes\.mobi" ""
  ${EndIf}
  ReadRegStr $R0 HKCU "Software\Classes\.azw" ""
  ${If} $R0 == "Moyue.AZW"
    DeleteRegValue HKCU "Software\Classes\.azw" ""
  ${EndIf}
  ReadRegStr $R0 HKCU "Software\Classes\.azw3" ""
  ${If} $R0 == "Moyue.AZW3"
    DeleteRegValue HKCU "Software\Classes\.azw3" ""
  ${EndIf}
  ReadRegStr $R0 HKCU "Software\Classes\.pdf" ""
  ${If} $R0 == "Moyue.PDF"
    DeleteRegValue HKCU "Software\Classes\.pdf" ""
  ${EndIf}

  ${If} $MoyueDeleteData == "1"
    ; The app uses a custom userData directory; clean both it and the
    ; conventional electron-builder locations for robustness.
    RMDir /r "$APPDATA\MoyueReader"
    RMDir /r "$LOCALAPPDATA\MoyueReader"
    RMDir /r "$APPDATA\moyue-reader"
    RMDir /r "$LOCALAPPDATA\moyue-reader"
  ${EndIf}
!macroend
