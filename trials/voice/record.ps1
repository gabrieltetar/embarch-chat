param([int]$Seconds = 50)

Add-Type -Namespace Win -Name Mci -MemberDefinition '[DllImport("winmm.dll", CharSet=CharSet.Unicode)] public static extern int mciSendString(string command, System.Text.StringBuilder result, int length, System.IntPtr callback);'

function Send-Mci([string]$Command) {
    $code = [Win.Mci]::mciSendString($Command, $null, 0, [IntPtr]::Zero)
    if ($code -ne 0) { throw "Recording failed at '$Command' (code $code)" }
}

$script = @"
I want to scope a new feature for EmbArch chat.
When I'm working on a Zephyr driver, I sometimes get an idea for the desk, and I don't want to stop what I'm doing.
So I press one button, I talk for five minutes, and it drafts a Linear issue.

For example, the dev bench flashes an nRF54 board, and EmbArch Core holds the lease.
The devicetree binding is wrong, the build fails, and I want Outpost to show me the trace.

Um, wait, let me think about that for a second.

Actually, no. Let's start with Promptu and Atlas, and leave the firmware for later.
What do you think, is that a good plan ?
"@

$file = Join-Path $PSScriptRoot 'voice.wav'
Write-Host "`n$script`n" -ForegroundColor Cyan
Read-Host "Read the text above aloud at your normal pace. Press Enter to start" | Out-Null

Send-Mci 'open new type waveaudio alias rec'
try {
    Send-Mci 'set rec time format ms bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2'
    Send-Mci 'record rec'
    Write-Host "Recording for $Seconds seconds. Press Ctrl+C to cancel." -ForegroundColor Red
    Start-Sleep -Seconds $Seconds
    Send-Mci 'stop rec'
    Send-Mci "save rec `"$file`""
} finally {
    [Win.Mci]::mciSendString('close rec', $null, 0, [IntPtr]::Zero) | Out-Null
}
Write-Host "Saved $file" -ForegroundColor Green
