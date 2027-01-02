; Aurostrand - custom NSIS bits.
;
; Goal: do not force everything onto C:. On a first install, if a fixed
; drive other than C: exists (D:, E:, F:), default the install directory
; there. Upgrades keep the previously recorded location.
;
; How it works: multiUser.nsh reads HKCU\Software\${APP_GUID}\InstallLocation
; and uses it as $INSTDIR. preInit runs before that lookup, so writing a
; default value here only affects fresh installs.

!include LogicLib.nsh
!include nsDialogs.nsh
!include MUI2.nsh

; ---------------------------------------------------------------------------
; 升级前把旧版放在安装目录里的用户数据搬出去。
;
; 旧版的数据根默认就是 exe 旁边（安装目录）。electron-builder 的 NSIS 升级会先
; 运行旧卸载器，而旧卸载器会把整个 $INSTDIR 移走并删掉——等新版应用第一次启动
; 再迁移已经来不及。所以必须在安装器一开始（旧卸载器运行之前）就把
; .minecraft / instances / data / servers / backups 搬到与新版一致的
; <安装目录同级>\AurostrandData。
;
; 搬不动（例如旧启动器/游戏还在运行、文件被占用，或目标已存在同名目录）时中止
; 安装，而不是继续让旧卸载器清空数据。
; ---------------------------------------------------------------------------
!ifndef BUILD_UNINSTALLER
  Var /GLOBAL AurostrandSafeRoot
  Var /GLOBAL AurostrandSrcDir
  Var /GLOBAL AurostrandDstDir
  Var /GLOBAL AurostrandDirName
  Var /GLOBAL AurostrandRetry
  Var /GLOBAL AurostrandFailed
  Var /GLOBAL AurostrandFailedName

  Function AurostrandMoveUserDir
    ${IfNot} ${FileExists} "$AurostrandSrcDir\*.*"
      Return
    ${EndIf}
    CreateDirectory "$AurostrandSafeRoot"
    ${If} ${FileExists} "$AurostrandDstDir\*.*"
      StrCpy $AurostrandFailed 1
      StrCpy $AurostrandFailedName $AurostrandDirName
      Return
    ${EndIf}
    StrCpy $AurostrandRetry 0
    AurostrandMoveRetry:
      ClearErrors
      Rename "$AurostrandSrcDir" "$AurostrandDstDir"
      IfErrors 0 AurostrandMoveDone
      Sleep 500
      IntOp $AurostrandRetry $AurostrandRetry + 1
      IntCmp $AurostrandRetry 30 AurostrandMoveFail AurostrandMoveRetry AurostrandMoveFail
    AurostrandMoveFail:
      StrCpy $AurostrandFailed 1
      StrCpy $AurostrandFailedName $AurostrandDirName
      Return
    AurostrandMoveDone:
      Return
  FunctionEnd
!endif

!macro preInit
  ReadRegStr $0 HKCU "Software\${APP_GUID}" InstallLocation
  ${If} $0 == ""
    ReadRegStr $0 HKLM "Software\${APP_GUID}" InstallLocation
  ${EndIf}

  ${If} $0 == ""
    ; Pick the first fixed drive after C: (DRIVE_FIXED == 3).
    StrCpy $1 ""
    System::Call 'KERNEL32::GetDriveTypeW(w "D:\") i.r2'
    ${If} $2 == 3
      StrCpy $1 "D:\"
    ${Else}
      System::Call 'KERNEL32::GetDriveTypeW(w "E:\") i.r2'
      ${If} $2 == 3
        StrCpy $1 "E:\"
      ${Else}
        System::Call 'KERNEL32::GetDriveTypeW(w "F:\") i.r2'
        ${If} $2 == 3
          StrCpy $1 "F:\"
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${If} $1 != ""
      WriteRegStr HKCU "Software\${APP_GUID}" InstallLocation "$1${PRODUCT_FILENAME}"
    ${EndIf}
  ${EndIf}
!macroend

!macro customInit
  !ifndef BUILD_UNINSTALLER
    InitPluginsDir
    File /oname=$PLUGINSDIR\aurostrand-read-paths.ps1 "${BUILD_RESOURCES_DIR}\aurostrand-read-paths.ps1"
    File /oname=$PLUGINSDIR\aurostrand-apply-paths.ps1 "${BUILD_RESOURCES_DIR}\aurostrand-apply-paths.ps1"
    File /oname=$PLUGINSDIR\aurostrand-move-custom.ps1 "${BUILD_RESOURCES_DIR}\aurostrand-move-custom.ps1"
    StrCpy $AurostrandFailed 0
    StrCpy $AurostrandFailedName ""
    StrCpy $R0 ""
    ${StdUtils.GetParentPath} $R0 "$INSTDIR"
    StrCpy $AurostrandSafeRoot "$R0\AurostrandData"
    ${If} "$INSTDIR" == "$AurostrandSafeRoot"
      StrCpy $AurostrandSafeRoot "$R0\AurostrandUserData"
    ${EndIf}

    ; 旧版把数据放在安装目录内的【自定义子目录】时（按旧 config/boot 里的路径），先搬这些；
    ; 搬不动（被占用 / 目标已存在）就中止安装，不让旧卸载器清掉。
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\aurostrand-move-custom.ps1" -InstallDir "$INSTDIR" -SafeRoot "$AurostrandSafeRoot"'
    Pop $0
    Pop $1
    ${If} $0 != "0"
      MessageBox MB_OK|MB_ICONSTOP "检测到旧版把数据放在安装目录里的自定义位置，但升级前无法把它搬到安全位置（目标已存在，或仍被占用）。为避免覆盖/清空，安装已中止，现有数据没有被删除。请先完全退出Aurostrand和游戏，确认 $AurostrandSafeRoot 可写后再运行安装包。" /SD IDOK
      Quit
    ${EndIf}

    StrCpy $AurostrandDirName ".minecraft"
    StrCpy $AurostrandSrcDir "$INSTDIR\.minecraft"
    StrCpy $AurostrandDstDir "$AurostrandSafeRoot\.minecraft"
    Call AurostrandMoveUserDir

    StrCpy $AurostrandDirName "instances"
    StrCpy $AurostrandSrcDir "$INSTDIR\instances"
    StrCpy $AurostrandDstDir "$AurostrandSafeRoot\instances"
    Call AurostrandMoveUserDir

    StrCpy $AurostrandDirName "data"
    StrCpy $AurostrandSrcDir "$INSTDIR\data"
    StrCpy $AurostrandDstDir "$AurostrandSafeRoot\data"
    Call AurostrandMoveUserDir

    StrCpy $AurostrandDirName "servers"
    StrCpy $AurostrandSrcDir "$INSTDIR\servers"
    StrCpy $AurostrandDstDir "$AurostrandSafeRoot\servers"
    Call AurostrandMoveUserDir

    StrCpy $AurostrandDirName "backups"
    StrCpy $AurostrandSrcDir "$INSTDIR\backups"
    StrCpy $AurostrandDstDir "$AurostrandSafeRoot\backups"
    Call AurostrandMoveUserDir

    ${If} $AurostrandFailed == "1"
      MessageBox MB_OK|MB_ICONSTOP "检测到安装目录里还有用户数据，但升级前无法把它搬到安全位置（$AurostrandFailedName 目录目标已存在，或仍被占用）。为避免覆盖/清空，安装已中止，现有数据没有被删除。请先完全退出Aurostrand和游戏，确认 $AurostrandSafeRoot 可写后再运行安装包。" /SD IDOK
      Quit
    ${EndIf}
  !endif
!macroend

; ---------------------------------------------------------------------------
; 首次安装：分别询问四类数据的存放位置；更新：读取旧配置并预填（可修改）。
; 四个目录可以相同，也可以分开放；程序安装目录仍由上一页的目录页决定。
; ---------------------------------------------------------------------------
!ifndef BUILD_UNINSTALLER
  Var /GLOBAL AurostrandPage
  Var /GLOBAL AurostrandGameInput
  Var /GLOBAL AurostrandInstancesInput
  Var /GLOBAL AurostrandDataInput
  Var /GLOBAL AurostrandServersInput
  Var /GLOBAL AurostrandGamePath
  Var /GLOBAL AurostrandInstancesPath
  Var /GLOBAL AurostrandDataPath
  Var /GLOBAL AurostrandServersPath
  Var /GLOBAL AurostrandFound
  Var /GLOBAL AurostrandStatus

  Function AurostrandPathsPageCreate
    !insertmacro MUI_HEADER_TEXT "选择数据存放位置" "首次安装可分别选择；更新会读取旧配置并预填，可修改。"
    nsDialogs::Create 1018
    Pop $AurostrandPage
    ${If} $AurostrandPage == error
      Abort
    ${EndIf}

    ; 搜索旧配置/旧数据（PowerShell 读取 config.json/bootstrap.json 并写入 HKCU 临时值）
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\aurostrand-read-paths.ps1" -InstallDir "$INSTDIR" -SafeRoot "$AurostrandSafeRoot"'
    Pop $0
    Pop $1

    ReadRegStr $AurostrandFound HKCU "Software\Aurostrand\InstallPaths" "Found"
    ReadRegStr $AurostrandGamePath HKCU "Software\Aurostrand\InstallPaths" "Game"
    ReadRegStr $AurostrandInstancesPath HKCU "Software\Aurostrand\InstallPaths" "Instances"
    ReadRegStr $AurostrandDataPath HKCU "Software\Aurostrand\InstallPaths" "Data"
    ReadRegStr $AurostrandServersPath HKCU "Software\Aurostrand\InstallPaths" "Servers"

    ${If} $AurostrandGamePath == ""
      StrCpy $AurostrandGamePath "$AurostrandSafeRoot\.minecraft"
    ${EndIf}
    ${If} $AurostrandInstancesPath == ""
      StrCpy $AurostrandInstancesPath "$AurostrandSafeRoot\instances"
    ${EndIf}
    ${If} $AurostrandDataPath == ""
      StrCpy $AurostrandDataPath "$AurostrandSafeRoot\data"
    ${EndIf}
    ${If} $AurostrandServersPath == ""
      StrCpy $AurostrandServersPath "$AurostrandSafeRoot\servers"
    ${EndIf}

    ${If} $AurostrandFound == "1"
      StrCpy $AurostrandStatus "已找到旧配置/旧数据，已预填；可直接下一步或修改。"
    ${Else}
      StrCpy $AurostrandStatus "首次安装：默认放在安装目录外的 AurostrandData。"
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 10u "游戏版本 / 依赖库 / 资源（.minecraft）"
    Pop $0
    ${NSD_CreateText} 0 12u 77% 12u "$AurostrandGamePath"
    Pop $AurostrandGameInput
    ${NSD_CreateBrowseButton} 79% 12u 21% 12u "浏览..."
    Pop $0
    ${NSD_OnClick} $0 AurostrandBrowseGame

    ${NSD_CreateLabel} 0 26u 100% 10u "整合包 / 实例 / Mod / 存档"
    Pop $0
    ${NSD_CreateText} 0 38u 77% 12u "$AurostrandInstancesPath"
    Pop $AurostrandInstancesInput
    ${NSD_CreateBrowseButton} 79% 38u 21% 12u "浏览..."
    Pop $0
    ${NSD_OnClick} $0 AurostrandBrowseInstances

    ${NSD_CreateLabel} 0 52u 100% 10u "日志 / 记录 / 缓存 / Java 运行时"
    Pop $0
    ${NSD_CreateText} 0 64u 77% 12u "$AurostrandDataPath"
    Pop $AurostrandDataInput
    ${NSD_CreateBrowseButton} 79% 64u 21% 12u "浏览..."
    Pop $0
    ${NSD_OnClick} $0 AurostrandBrowseData

    ${NSD_CreateLabel} 0 78u 100% 10u "服务器（本机开服）"
    Pop $0
    ${NSD_CreateText} 0 90u 77% 12u "$AurostrandServersPath"
    Pop $AurostrandServersInput
    ${NSD_CreateBrowseButton} 79% 90u 21% 12u "浏览..."
    Pop $0
    ${NSD_OnClick} $0 AurostrandBrowseServers

    ${NSD_CreateLabel} 0 112u 100% 18u "$AurostrandStatus"
    Pop $0
    ${NSD_CreateLabel} 0 130u 100% 14u "四处可相同或分开放到不同盘；程序仍装在上一页选择的安装目录。"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function AurostrandPathsPageLeave
    ${NSD_GetText} $AurostrandGameInput $AurostrandGamePath
    ${NSD_GetText} $AurostrandInstancesInput $AurostrandInstancesPath
    ${NSD_GetText} $AurostrandDataInput $AurostrandDataPath
    ${NSD_GetText} $AurostrandServersInput $AurostrandServersPath

    StrCpy $R0 "$AurostrandGamePath" 1 1
    ${If} $R0 != ":"
      MessageBox MB_OK|MB_ICONEXCLAMATION "游戏版本目录必须是绝对路径（例如 D:\AurostrandData\.minecraft）。" /SD IDOK
      Abort
    ${EndIf}
    StrCpy $R0 "$AurostrandInstancesPath" 1 1
    ${If} $R0 != ":"
      MessageBox MB_OK|MB_ICONEXCLAMATION "整合包/实例目录必须是绝对路径（例如 D:\AurostrandData\instances）。" /SD IDOK
      Abort
    ${EndIf}
    StrCpy $R0 "$AurostrandDataPath" 1 1
    ${If} $R0 != ":"
      MessageBox MB_OK|MB_ICONEXCLAMATION "日志/缓存/Java 目录必须是绝对路径（例如 D:\AurostrandData\data）。" /SD IDOK
      Abort
    ${EndIf}
    StrCpy $R0 "$AurostrandServersPath" 1 1
    ${If} $R0 != ":"
      MessageBox MB_OK|MB_ICONEXCLAMATION "服务器目录必须是绝对路径（例如 D:\AurostrandData\servers）。" /SD IDOK
      Abort
    ${EndIf}

    WriteRegStr HKCU "Software\Aurostrand\InstallPaths" "Game" "$AurostrandGamePath"
    WriteRegStr HKCU "Software\Aurostrand\InstallPaths" "Instances" "$AurostrandInstancesPath"
    WriteRegStr HKCU "Software\Aurostrand\InstallPaths" "Data" "$AurostrandDataPath"
    WriteRegStr HKCU "Software\Aurostrand\InstallPaths" "Servers" "$AurostrandServersPath"

    ; 应用路径：若修改了路径，把旧数据复制到新位置；写入 bootstrap.json / config.json。
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\aurostrand-apply-paths.ps1"'
    Pop $0
    Pop $1
    ${If} $0 != 0
      MessageBox MB_OK|MB_ICONSTOP "无法应用数据目录：$1$\r$\n$\r$\n可能原因：目标目录已有内容、路径在安装目录内，或旧数据被占用。旧数据没有被删除；请修改路径或关闭占用后重试。详情见 %TEMP%\aurostrand-apply-paths.log。" /SD IDOK
      Abort
    ${EndIf}
  FunctionEnd

  Function AurostrandBrowseGame
    Pop $0
    ${NSD_GetText} $AurostrandGameInput $AurostrandGamePath
    nsDialogs::SelectFolderDialog "选择游戏版本 / 依赖库 / 资源目录" "$AurostrandGamePath"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $AurostrandGameInput "$0"
      StrCpy $AurostrandGamePath $0
    ${EndIf}
  FunctionEnd

  Function AurostrandBrowseInstances
    Pop $0
    ${NSD_GetText} $AurostrandInstancesInput $AurostrandInstancesPath
    nsDialogs::SelectFolderDialog "选择整合包 / 实例 / Mod / 存档目录" "$AurostrandInstancesPath"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $AurostrandInstancesInput "$0"
      StrCpy $AurostrandInstancesPath $0
    ${EndIf}
  FunctionEnd

  Function AurostrandBrowseData
    Pop $0
    ${NSD_GetText} $AurostrandDataInput $AurostrandDataPath
    nsDialogs::SelectFolderDialog "选择日志 / 记录 / 缓存 / Java 运行时目录" "$AurostrandDataPath"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $AurostrandDataInput "$0"
      StrCpy $AurostrandDataPath $0
    ${EndIf}
  FunctionEnd

  Function AurostrandBrowseServers
    Pop $0
    ${NSD_GetText} $AurostrandServersInput $AurostrandServersPath
    nsDialogs::SelectFolderDialog "选择服务器目录" "$AurostrandServersPath"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $AurostrandServersInput "$0"
      StrCpy $AurostrandServersPath $0
    ${EndIf}
  FunctionEnd
!endif

!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Page custom AurostrandPathsPageCreate AurostrandPathsPageLeave
  !endif
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    ShowInstDetails show
  !endif
!macroend

!macro customInstall
  !ifndef BUILD_UNINSTALLER
    SetDetailsPrint both
    DetailPrint "—— 安装详细信息 ——"
    DetailPrint "程序安装目录：$INSTDIR"
    DetailPrint "游戏版本 / 依赖 / 资源：$AurostrandGamePath"
    DetailPrint "整合包 / 实例 / Mod / 存档：$AurostrandInstancesPath"
    DetailPrint "日志 / 记录 / 缓存 / Java：$AurostrandDataPath"
    DetailPrint "服务器：$AurostrandServersPath"
    DetailPrint "旧配置搜索：$AurostrandStatus"
    DetailPrint "数据路径已写入 bootstrap.json 和 config.json；以后升级会读取这些配置。"
  !endif
!macroend

; 欢迎页：使用 installerSidebar 图片（MUI_WELCOMEFINISHPAGE_BITMAP）
!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
!macroend
