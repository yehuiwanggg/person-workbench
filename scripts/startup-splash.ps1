# 启动器在需要重新构建时显示的小提示窗：构建期间给用户明确反馈，
# 主窗口出现（或超过 2 分钟）后自动关闭。由 scripts/start-app.mjs 后台拉起。
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$script:splashForm = New-Object System.Windows.Forms.Form
$script:splashForm.Text = 'Person Workbench'
$script:splashForm.ClientSize = New-Object System.Drawing.Size(360, 96)
$script:splashForm.StartPosition = 'CenterScreen'
$script:splashForm.FormBorderStyle = 'None'
$script:splashForm.ShowInTaskbar = $false
$script:splashForm.TopMost = $true
$script:splashForm.BackColor = [System.Drawing.Color]::FromArgb(246, 247, 246)

$title = New-Object System.Windows.Forms.Label
$title.Text = 'Person Workbench'
$title.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 11, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::FromArgb(38, 48, 43)
$title.AutoSize = $false
$title.SetBounds(22, 18, 316, 24)
$title.TextAlign = 'MiddleLeft'

$message = New-Object System.Windows.Forms.Label
$message.Text = '正在构建并启动，请稍候…'
$message.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$message.ForeColor = [System.Drawing.Color]::FromArgb(102, 115, 108)
$message.AutoSize = $false
$message.SetBounds(22, 44, 316, 20)
$message.TextAlign = 'MiddleLeft'

$bar = New-Object System.Windows.Forms.ProgressBar
$bar.Style = 'Marquee'
$bar.MarqueeAnimationSpeed = 30
$bar.SetBounds(22, 72, 316, 6)

$script:splashForm.Controls.Add($title)
$script:splashForm.Controls.Add($message)
$script:splashForm.Controls.Add($bar)

$script:splashTimer = New-Object System.Windows.Forms.Timer
$script:splashTimer.Interval = 300
$script:splashTicks = 0
$script:splashTimer.Add_Tick({
  $script:splashTicks += 1
  $window = Get-Process electron -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq 'Person Workbench' } |
    Select-Object -First 1
  if ($window -or $script:splashTicks -ge 400) {
    $script:splashTimer.Stop()
    $script:splashForm.Close()
  }
})
$script:splashForm.Add_Shown({
  $script:splashForm.Activate()
  $script:splashTimer.Start()
})

[void]$script:splashForm.ShowDialog()
$script:splashTimer.Dispose()
