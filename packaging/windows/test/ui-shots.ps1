# Снимки на прозорците на инсталатора (кирилица, подредба) и на „Помощник“ след него.
param([Parameter(Mandatory)][string]$Msi, [string]$Out = 'win-shots')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
New-Item $Out -ItemType Directory -Force | Out-Null
$ws = New-Object -ComObject WScript.Shell
function Shot($name) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $i.Size); $i.Save("$pwd\$Out\$name.png"); $g.Dispose(); $i.Dispose()
}
$p = Start-Process msiexec -ArgumentList '/i', "`"$((Resolve-Path $Msi).Path)`"" -PassThru
Start-Sleep 8; Shot '1-dobre-doshli'
$ws.AppActivate($p.Id) | Out-Null; $ws.SendKeys('{ENTER}'); Start-Sleep 3; Shot '2-instalirai'
$ws.SendKeys('{ENTER}'); Start-Sleep 12; Shot '3-hod'
for ($n = 0; $n -lt 30 -and -not (Get-Service QrOrders -ErrorAction Ignore); $n++) { Start-Sleep 2 }
Start-Sleep 15; Shot '4-gotovo'
$ws.AppActivate($p.Id) | Out-Null; $ws.SendKeys('{ENTER}'); Start-Sleep 25; Shot '5-pomoshtnik'
Get-Process | Where-Object MainWindowTitle | Select-Object ProcessName, MainWindowTitle | Format-Table | Out-String | Write-Host
