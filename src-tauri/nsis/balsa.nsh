; Balsa Windows Explorer integration (context menu + file associations)

!include nsDialogs.nsh
!include LogicLib.nsh

!define BALSA_PROGID "Balsa.Document"
!define BALSA_APP_EXE "balsa.exe"

Var BalsaDialog
Var BalsaContextMenuCheckbox
Var BalsaAssocCheckbox
Var BalsaContextMenu
Var BalsaAssoc
Var BalsaRegTmp
Var BalsaRegBackup

Function BalsaOptionsPage
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "$(balsaOptionsTitle)" "$(balsaOptionsSubtitle)"

  nsDialogs::Create 1018
  Pop $BalsaDialog
  ${If} $BalsaDialog == error
    Abort
  ${EndIf}

  ${NSD_CreateCheckbox} 0 0u 100% 12u "$(balsaContextMenuOption)"
  Pop $BalsaContextMenuCheckbox
  ${If} $BalsaContextMenu == "0"
    ${NSD_Uncheck} $BalsaContextMenuCheckbox
  ${Else}
    ${NSD_Check} $BalsaContextMenuCheckbox
  ${EndIf}

  ${NSD_CreateCheckbox} 0 20u 100% 12u "$(balsaAssocOption)"
  Pop $BalsaAssocCheckbox
  ${If} $BalsaAssoc == "0"
    ${NSD_Uncheck} $BalsaAssocCheckbox
  ${Else}
    ${NSD_Check} $BalsaAssocCheckbox
  ${EndIf}

  ${NSD_CreateLabel} 0 44u 100% 40u "$(balsaOptionsNote)"
  Pop $0

  nsDialogs::Show
FunctionEnd

Function BalsaOptionsPageLeave
  ${NSD_GetState} $BalsaContextMenuCheckbox $BalsaContextMenu
  ${NSD_GetState} $BalsaAssocCheckbox $BalsaAssoc
FunctionEnd

!macro BalsaInstallContextMenu
  WriteRegStr HKCU "Software\Classes\Directory\shell\Balsa" "" "$(balsaMenuLabel)"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Balsa" "Icon" "$\"$INSTDIR\${BALSA_APP_EXE}$\",0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Balsa\command" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\" $\"%1$\""

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Balsa" "" "$(balsaMenuLabel)"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Balsa" "Icon" "$\"$INSTDIR\${BALSA_APP_EXE}$\",0"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Balsa\command" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\" $\"%V$\""

  WriteRegStr HKCU "Software\Classes\*\shell\Balsa" "" "$(balsaMenuLabel)"
  WriteRegStr HKCU "Software\Classes\*\shell\Balsa" "Icon" "$\"$INSTDIR\${BALSA_APP_EXE}$\",0"
  WriteRegStr HKCU "Software\Classes\*\shell\Balsa\command" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\" $\"%1$\""

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro BalsaRemoveContextMenu
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Balsa"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Balsa"
  DeleteRegKey HKCU "Software\Classes\*\shell\Balsa"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro BalsaSetAssoc EXT
  ReadRegStr $BalsaRegTmp HKCU "Software\Classes\.${EXT}" ""
  ${If} $BalsaRegTmp != "${BALSA_PROGID}"
    ReadRegStr $BalsaRegBackup HKCU "Software\Balsa\AssocBackup" ".${EXT}"
    ${If} $BalsaRegBackup == ""
      WriteRegStr HKCU "Software\Balsa\AssocBackup" ".${EXT}" "$BalsaRegTmp"
    ${EndIf}
  ${EndIf}
  WriteRegStr HKCU "Software\Classes\.${EXT}" "" "${BALSA_PROGID}"
  WriteRegStr HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${BALSA_PROGID}" ""
  WriteRegStr HKCU "Software\Classes\Applications\${BALSA_APP_EXE}\SupportedTypes" ".${EXT}" ""
  WriteRegStr HKCU "Software\Balsa\Capabilities\FileAssociations" ".${EXT}" "${BALSA_PROGID}"
!macroend

!macro BalsaRemoveAssoc EXT
  ReadRegStr $BalsaRegTmp HKCU "Software\Classes\.${EXT}" ""
  ${If} $BalsaRegTmp == "${BALSA_PROGID}"
    ReadRegStr $BalsaRegBackup HKCU "Software\Balsa\AssocBackup" ".${EXT}"
    ${If} $BalsaRegBackup == ""
      DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
    ${Else}
      WriteRegStr HKCU "Software\Classes\.${EXT}" "" "$BalsaRegBackup"
    ${EndIf}
  ${EndIf}
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${BALSA_PROGID}"
  DeleteRegValue HKCU "Software\Classes\Applications\${BALSA_APP_EXE}\SupportedTypes" ".${EXT}"
  DeleteRegValue HKCU "Software\Balsa\Capabilities\FileAssociations" ".${EXT}"
!macroend

!macro BalsaInstallAssociations
  WriteRegStr HKCU "Software\Classes\${BALSA_PROGID}" "" "$(balsaDocumentType)"
  WriteRegStr HKCU "Software\Classes\${BALSA_PROGID}" "FriendlyTypeName" "$(balsaDocumentType)"
  WriteRegStr HKCU "Software\Classes\${BALSA_PROGID}\DefaultIcon" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\",0"
  WriteRegStr HKCU "Software\Classes\${BALSA_PROGID}\shell\open\command" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\" $\"%1$\""

  WriteRegStr HKCU "Software\Classes\Applications\${BALSA_APP_EXE}" "FriendlyAppName" "Balsa"
  WriteRegStr HKCU "Software\Classes\Applications\${BALSA_APP_EXE}\DefaultIcon" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\",0"
  WriteRegStr HKCU "Software\Classes\Applications\${BALSA_APP_EXE}\shell\open\command" "" "$\"$INSTDIR\${BALSA_APP_EXE}$\" $\"%1$\""

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${BALSA_APP_EXE}" "" "$INSTDIR\${BALSA_APP_EXE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${BALSA_APP_EXE}" "Path" "$INSTDIR"

  WriteRegStr HKCU "Software\Balsa\Capabilities" "ApplicationName" "Balsa"
  WriteRegStr HKCU "Software\Balsa\Capabilities" "ApplicationDescription" "$(balsaAppDescription)"
  WriteRegStr HKCU "Software\Balsa\Capabilities" "ApplicationIcon" "$\"$INSTDIR\${BALSA_APP_EXE}$\",0"
  WriteRegStr HKCU "Software\RegisteredApplications" "Balsa" "Software\Balsa\Capabilities"

  !insertmacro BalsaSetAssoc "txt"
  !insertmacro BalsaSetAssoc "json"
  !insertmacro BalsaSetAssoc "md"
  !insertmacro BalsaSetAssoc "markdown"
  !insertmacro BalsaSetAssoc "log"
  !insertmacro BalsaSetAssoc "ini"
  !insertmacro BalsaSetAssoc "yml"
  !insertmacro BalsaSetAssoc "yaml"
  !insertmacro BalsaSetAssoc "toml"
  !insertmacro BalsaSetAssoc "xml"
  !insertmacro BalsaSetAssoc "csv"
  !insertmacro BalsaSetAssoc "js"
  !insertmacro BalsaSetAssoc "jsx"
  !insertmacro BalsaSetAssoc "ts"
  !insertmacro BalsaSetAssoc "tsx"
  !insertmacro BalsaSetAssoc "css"
  !insertmacro BalsaSetAssoc "scss"
  !insertmacro BalsaSetAssoc "less"
  !insertmacro BalsaSetAssoc "html"
  !insertmacro BalsaSetAssoc "htm"
  !insertmacro BalsaSetAssoc "vue"

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro BalsaUninstallAssociations
  !insertmacro BalsaRemoveAssoc "txt"
  !insertmacro BalsaRemoveAssoc "json"
  !insertmacro BalsaRemoveAssoc "md"
  !insertmacro BalsaRemoveAssoc "markdown"
  !insertmacro BalsaRemoveAssoc "log"
  !insertmacro BalsaRemoveAssoc "ini"
  !insertmacro BalsaRemoveAssoc "yml"
  !insertmacro BalsaRemoveAssoc "yaml"
  !insertmacro BalsaRemoveAssoc "toml"
  !insertmacro BalsaRemoveAssoc "xml"
  !insertmacro BalsaRemoveAssoc "csv"
  !insertmacro BalsaRemoveAssoc "js"
  !insertmacro BalsaRemoveAssoc "jsx"
  !insertmacro BalsaRemoveAssoc "ts"
  !insertmacro BalsaRemoveAssoc "tsx"
  !insertmacro BalsaRemoveAssoc "css"
  !insertmacro BalsaRemoveAssoc "scss"
  !insertmacro BalsaRemoveAssoc "less"
  !insertmacro BalsaRemoveAssoc "html"
  !insertmacro BalsaRemoveAssoc "htm"
  !insertmacro BalsaRemoveAssoc "vue"

  DeleteRegKey HKCU "Software\Classes\${BALSA_PROGID}"
  DeleteRegKey HKCU "Software\Classes\Applications\${BALSA_APP_EXE}"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Balsa"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${BALSA_APP_EXE}"
  DeleteRegKey HKCU "Software\Balsa"

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $BalsaContextMenu == "0"
    !insertmacro BalsaRemoveContextMenu
  ${Else}
    !insertmacro BalsaInstallContextMenu
  ${EndIf}
  ${If} $BalsaAssoc == "0"
    !insertmacro BalsaUninstallAssociations
  ${Else}
    !insertmacro BalsaInstallAssociations
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro BalsaRemoveContextMenu
    !insertmacro BalsaUninstallAssociations
  ${EndIf}
!macroend
