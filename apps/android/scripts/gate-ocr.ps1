# Reads the grown-up gate's sum ("What is 7 x 6?") from a Bob OS screenshot with Windows' own OCR (WinRT
# Windows.Media.Ocr, no install), for os-shots.mjs's walk `gate` step. It crops the sum's band of the 1280x800 screen
# (x 400-880, y 170-235 by default), greys and doubles it (the OCR misses the glass card's small figures at 1x), and
# prints the text it read. os-shots.mjs parses it (gateSum); this script never guesses.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File gate-ocr.ps1 <png> [x y width height]
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [int]$X = 400, [int]$Y = 170, [int]$Width = 480, [int]$Height = 65, [int]$Scale = 2
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]

# The crop, grey and doubled, as a PNG beside the system's temp files (deleted after the read).
$crop = Join-Path ([System.IO.Path]::GetTempPath()) "gate-ocr-$PID.png"
$src = [System.Drawing.Bitmap]::FromFile((Resolve-Path $Path).Path)
try {
  $out = New-Object System.Drawing.Bitmap ($Width * $Scale), ($Height * $Scale)
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $grey = New-Object System.Drawing.Imaging.ColorMatrix (, [single[][]]@(
      [single[]]@(0.299, 0.299, 0.299, 0, 0), [single[]]@(0.587, 0.587, 0.587, 0, 0), [single[]]@(0.114, 0.114, 0.114, 0, 0),
      [single[]]@(0, 0, 0, 1, 0), [single[]]@(0, 0, 0, 0, 1)))
  $attrs = New-Object System.Drawing.Imaging.ImageAttributes
  $attrs.SetColorMatrix($grey)
  $g.DrawImage($src, (New-Object System.Drawing.Rectangle 0, 0, ($Width * $Scale), ($Height * $Scale)), $X, $Y, $Width, $Height,
    [System.Drawing.GraphicsUnit]::Pixel, $attrs)
  $g.Dispose()
  $out.Save($crop, [System.Drawing.Imaging.ImageFormat]::Png)
  $out.Dispose()
} finally {
  $src.Dispose()
}

$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait() | Out-Null; $task.Result }
try {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($crop)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if ($null -eq $engine) { throw 'no Windows OCR language is installed for this user' }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $stream.Dispose()
  $result.Text
} finally {
  Remove-Item -LiteralPath $crop -ErrorAction SilentlyContinue
}
