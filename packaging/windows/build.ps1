# Строи MSI-то на местния вариант. Пуска се на Windows (GitHub Actions: .github/workflows/windows.yml):
#   pwsh packaging/windows/build.ps1 -Version 1.0.7
# Преди това: pnpm --filter @qr/web build
param([Parameter(Mandatory)][string]$Version, [string]$Out = 'dist-msi')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$root = Resolve-Path "$here\..\.."
$work = "$root\$Out"
$stage = "$work\stage"
$cache = "$work\cache"
Remove-Item $stage -Recurse -Force -ErrorAction Ignore
New-Item $stage, $cache -ItemType Directory -Force | Out-Null

# Точни версии с проверка на съдържанието. Смяна: нов адрес + нов SHA-256.
$deps = @{
  node = @{ url = 'https://nodejs.org/dist/v24.24.0/win-x64/node.exe'; sha = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e' }
  pg   = @{ url = 'https://get.enterprisedb.com/postgresql/postgresql-18.7-1-windows-x64-binaries.zip'; sha = 'ead0bbc27fb678fa24dcf86b738981323042abd073c744103bf7f3aed23f9a33' }
}
function Get-Dep($name) {
  $d = $deps[$name]; $file = "$cache\$(Split-Path $d.url -Leaf)"
  if (-not (Test-Path $file)) { Invoke-WebRequest $d.url -OutFile $file }
  $got = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
  Write-Host "$name SHA-256: $got"
  if ($d.sha -and $d.sha -ne $got) { throw "${name}: файлът не е този, който очакваме ($got)" }
  if (-not $d.sha) { Write-Warning "${name}: няма записан SHA-256" }
  $file
}

# 1. Сървърът като един файл, екраните и миграциите
Push-Location $root
node apps/api/scripts/build-local.mjs $Version $stage
if ($LASTEXITCODE) { throw 'build-local' }
Pop-Location
Copy-Item (Get-Dep node) "$stage\node.exe"

# 2. PostgreSQL: само каквото трябва на сървъра
$zip = Get-Dep pg
if (-not (Test-Path "$cache\pgsql")) { Expand-Archive $zip $cache }
$pg = "$stage\pgsql"
New-Item "$pg\bin", "$pg\lib", "$pg\share" -ItemType Directory -Force | Out-Null
foreach ($e in 'postgres', 'initdb', 'pg_ctl', 'pg_dump', 'pg_restore') { Copy-Item "$cache\pgsql\bin\$e.exe" "$pg\bin" }
Copy-Item "$cache\pgsql\bin\*.dll" "$pg\bin"
# Без езиците Perl/Python/Tcl и чуждите добавки: те искат програми, които ги няма на чист Windows.
Copy-Item "$cache\pgsql\lib\*.dll" "$pg\lib" -Exclude 'llvmjit*', '*plperl*', '*plpython*', '*pltcl*', 'system_stats*'
Copy-Item "$cache\pgsql\share\*" "$pg\share" -Recurse -Exclude 'locale', 'doc', 'man'
Get-ChildItem "$cache\pgsql" -Filter '*license*' | Copy-Item -Destination $pg
Remove-Item "$pg\bin\wx*.dll" -ErrorAction Ignore

# 3. C++ библиотеките стоят до базата: на чист Windows ги няма, а инсталаторът трябва да е един файл.
$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath
$crt = Get-ChildItem "$vs\VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT" -Directory | Sort-Object FullName | Select-Object -Last 1
Copy-Item "$($crt.FullName)\*.dll" "$pg\bin"
# Проверка: всяка нужна библиотека е или в папката, или част от самия Windows.
$dumpbin = Get-ChildItem "$vs\VC\Tools\MSVC\*\bin\Hostx64\x64\dumpbin.exe" | Select-Object -Last 1
$os = '^(api-ms-win-|ext-ms-|kernel32|advapi32|ws2_32|user32|gdi32|shell32|ole32|oleaut32|secur32|crypt32|bcrypt|ncrypt|wldap32|netapi32|psapi|dbghelp|rpcrt4|shlwapi|version|winmm|iphlpapi|userenv|ntdll|msvcrt|normaliz|dnsapi|comctl32|comdlg32|winspool|bcryptprimitives|mswsock|powrprof|setupapi|cfgmgr32|wintrust|dwmapi|uxtheme|imm32|msimg32|ucrtbase|dhcpcsvc|wtsapi32|synchronization|combase|dcomp|dxgi|d3d11|propsys|crypt32|credui|avrt|winhttp|wininet)'
$missing = foreach ($f in Get-ChildItem "$pg\bin\*.exe", "$pg\bin\*.dll", "$pg\lib\*.dll", "$stage\node.exe") {
  & $dumpbin.FullName /nologo /dependents $f.FullName | Where-Object { $_ -match '^\s+(\S+\.dll)\s*$' } | ForEach-Object {
    $n = $Matches[1]
    if ($n -notmatch $os -and -not (Test-Path "$pg\bin\$n")) { "$($f.Name) → $n" }
  }
}
$needed = $missing | Sort-Object -Unique
if ($needed) { $needed | Write-Host; throw 'Липсват библиотеки, които ги няма на чист Windows' }

# 4. Помощната програма — с компилатора, който е част от Windows
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$v = "$Version.0"
Set-Content "$work\version.cs" "[assembly: System.Reflection.AssemblyVersion(`"$v`")][assembly: System.Reflection.AssemblyFileVersion(`"$v`")]" -Encoding utf8
& $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/win32icon:$here\qr.ico" "/win32manifest:$here\app.manifest" `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.ServiceProcess.dll "/out:$stage\QrOrders.exe" "$here\QrOrders.cs" "$work\version.cs"
if ($LASTEXITCODE) { throw 'csc' }

# 5. MSI
$wix = '5.0.2'
dotnet tool update --global wix --version $wix | Out-Host
foreach ($x in 'UI', 'Util', 'Firewall') { wix extension add -g "WixToolset.$x.wixext/$wix" }
Push-Location $here
wix build Package.wxs -arch x64 -culture bg-BG -culture en-US -d "Version=$Version" -d "Stage=$stage" `
  -ext WixToolset.UI.wixext -ext WixToolset.Util.wixext -ext WixToolset.Firewall.wixext -o "$work\QR-Orders-$Version.msi"
$code = $LASTEXITCODE
Pop-Location
if ($code) { throw 'wix build' }
$size = [math]::Round((Get-Item "$work\QR-Orders-$Version.msi").Length / 1MB, 1)
Write-Host "Готово: QR-Orders-$Version.msi ($size MB)"
