; GeekHub NSIS 安装脚本：覆盖安装时保留用户数据，并提示关闭正在运行的程序

!macro preInit
  ; 安装前：尝试关闭正在运行的 GeekHub，避免文件被占用导致覆盖失败
  ; 用 taskkill 按进程名结束（不删任何数据）
  ExecWait 'taskkill /F /IM GeekHub.exe /T' $0
!macroend

!macro customInstall
  ; 用户数据（%APPDATA%\GeekHub）不删——deleteAppDataOnUninstall=false 已保证
  ; 这里什么都不做，确保覆盖安装是"纯升级"
!macroend

!macro customUnInstall
  ; 卸载时不删用户数据，方便重装后恢复设置/速查本/待办
!macroend
