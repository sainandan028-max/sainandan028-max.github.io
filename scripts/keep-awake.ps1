Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class SleepPreventer {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);
}
"@

# ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001)
$ES_CONTINUOUS = [uint32]::Parse("80000000", [System.Globalization.NumberStyles]::HexNumber)
$ES_SYSTEM_REQUIRED = [uint32]::Parse("00000001", [System.Globalization.NumberStyles]::HexNumber)
$flags = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED

Write-Host "Keep-Awake active: preventing Windows system sleep while server runs..."
try {
    while ($true) {
        [void][SleepPreventer]::SetThreadExecutionState($flags)
        Start-Sleep -Seconds 30
    }
} finally {
    [void][SleepPreventer]::SetThreadExecutionState($ES_CONTINUOUS)
}
