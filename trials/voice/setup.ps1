param([string]$Downloads = (Join-Path $PSScriptRoot 'downloads'))

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$release = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'
$files = @(
    @{ Tag = 'asr-models'; Name = 'silero_vad.onnx'; Hash = '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' },
    @{ Tag = 'tts-models'; Name = 'lexicon-en-us.txt'; Hash = '8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a' },
    @{ Tag = 'tts-models'; Name = 'vits-piper-en_US-lessac-medium.tar.bz2'; Hash = '9e3febfacf0abf4270172d2958bcec246032b7e88efc2720840cc80c93de334e' },
    @{ Tag = 'asr-models'; Name = 'sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06.tar.bz2'; Hash = 'c8676e5ff9ac2a85296e53ee0fd4d5fb1db6770e7a7647166eeafe349ade6834' },
    @{ Tag = 'asr-models'; Name = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2'; Hash = '32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775' }
)

New-Item -ItemType Directory -Force $Downloads | Out-Null
foreach ($file in $files) {
    $path = Join-Path $Downloads $file.Name
    if (-not (Test-Path $path)) {
        Write-Host "Downloading $($file.Name)"
        & "$env:SystemRoot\System32\curl.exe" -fL --progress-bar -o $path "$release/$($file.Tag)/$($file.Name)"
        if ($LASTEXITCODE -ne 0) { throw "Download failed: $($file.Name)" }
    }
    if ((Get-FileHash $path -Algorithm SHA256).Hash -ne $file.Hash) { throw "Wrong checksum, delete it and run again: $path" }
    if ($file.Name.EndsWith('.tar.bz2')) {
        Write-Host "Unpacking $($file.Name)"
        & "$env:SystemRoot\System32\tar.exe" -xjf $path -C $PSScriptRoot
        if ($LASTEXITCODE -ne 0) { throw "Unpacking failed: $($file.Name)" }
    } else {
        Copy-Item $path (Join-Path $PSScriptRoot $file.Name) -Force
    }
}

$call = Join-Path $PSScriptRoot 'call'
$lexicon = [IO.File]::ReadAllBytes((Join-Path $call 'extra-lexicon.txt')) + [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'lexicon-en-us.txt'))
[IO.File]::WriteAllBytes((Join-Path $call 'lexicon.txt'), $lexicon)

dotnet build -c Release $call
if ($LASTEXITCODE -ne 0) { throw 'Build failed. It needs the .NET 10 SDK.' }
Write-Host "Ready: $call\bin\Release\net10.0-windows\win-x64\call.exe" -ForegroundColor Green
