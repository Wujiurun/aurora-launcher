; Aurora Launcher - custom NSIS bits.
;
; Goal: do not force everything onto C:. On a first install, if a fixed
; drive other than C: exists (D:, E:, F:), default the install directory
; there. Upgrades keep the previously recorded location.
;
; How it works: multiUser.nsh reads HKCU\Software\${APP_GUID}\InstallLocation
; and uses it as $INSTDIR. preInit runs before that lookup, so writing a
; default value here only affects fresh installs.

!include LogicLib.nsh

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
