# Generates a custom "pi" icon and a desktop shortcut for the Pi Web UI launcher.
# ASCII-only on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI without a BOM.

$ErrorActionPreference = "Stop"

try {
    Add-Type -AssemblyName System.Drawing

    $desktop = [Environment]::GetFolderPath("Desktop")

    # Locate the launcher .bat on the Desktop (its filename contains "Pi").
    $bat = Get-ChildItem -Path $desktop -Filter "*Pi*.bat" | Select-Object -First 1
    if (-not $bat) {
        Write-Host "ERROR: launcher .bat not found on the Desktop." -ForegroundColor Red
        exit 1
    }

    $icoPath = [System.IO.Path]::ChangeExtension($bat.FullName, ".ico")
    $lnkPath = [System.IO.Path]::ChangeExtension($bat.FullName, ".lnk")

    function New-IconBitmap {
        param([int]$size)
        $bmp = New-Object System.Drawing.Bitmap($size, $size)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $g.Clear([System.Drawing.Color]::Transparent)

        $radius = [float]($size * 0.14)
        $d = $radius * 2.0
        $path = New-Object System.Drawing.Drawing2D.GraphicsPath
        $path.AddArc(0, 0, $d, $d, 180, 90)
        $path.AddArc($size - $d, 0, $d, $d, 270, 90)
        $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
        $path.AddArc(0, $size - $d, $d, $d, 90, 90)
        $path.CloseFigure()

        $c1 = [System.Drawing.Color]::FromArgb(255, 79, 124, 255)
        $c2 = [System.Drawing.Color]::FromArgb(255, 139, 92, 246)
        $p1 = New-Object System.Drawing.PointF(0, 0)
        $p2 = New-Object System.Drawing.PointF($size, $size)
        $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($p1, $p2, $c1, $c2)
        $g.FillPath($brush, $path)

        $fontSize = [float]($size * 0.6)
        $font = New-Object System.Drawing.Font("Segoe UI", $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
        $sf = New-Object System.Drawing.StringFormat
        $sf.Alignment = [System.Drawing.StringAlignment]::Center
        $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
        $rect = New-Object System.Drawing.RectangleF(0, 0, $size, $size)
        $g.DrawString([string][char]0x03C0, $font, [System.Drawing.Brushes]::White, $rect, $sf)

        $font.Dispose()
        $brush.Dispose()
        $path.Dispose()
        $sf.Dispose()
        $g.Dispose()
        return $bmp
    }

    # Render PNG frames at common icon sizes.
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $pngs = @()
    foreach ($s in $sizes) {
        $bmp = New-IconBitmap -size $s
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        $pngs += ,$ms.ToArray()
        $ms.Dispose()
    }

    # Assemble a PNG-compressed ICO container (little-endian).
    function Add-UInt16 {
        param([System.Collections.Generic.List[byte]]$list, [int]$value)
        $list.AddRange([System.BitConverter]::GetBytes([UInt16]$value))
    }
    function Add-UInt32 {
        param([System.Collections.Generic.List[byte]]$list, [int]$value)
        $list.AddRange([System.BitConverter]::GetBytes([UInt32]$value))
    }

    $count = $sizes.Count
    $bytes = New-Object 'System.Collections.Generic.List[byte]'

    Add-UInt16 $bytes 0     # reserved
    Add-UInt16 $bytes 1     # type: icon
    Add-UInt16 $bytes $count

    $offset = 6 + (16 * $count)
    for ($i = 0; $i -lt $count; $i++) {
        $s = $sizes[$i]
        $png = $pngs[$i]
        if ($s -ge 256) { $dim = 0 } else { $dim = $s }
        $bytes.Add([byte]$dim)   # width (0 = 256)
        $bytes.Add([byte]$dim)   # height
        $bytes.Add([byte]0)      # color count
        $bytes.Add([byte]0)      # reserved
        Add-UInt16 $bytes 1      # planes
        Add-UInt16 $bytes 32     # bit count
        Add-UInt32 $bytes $png.Length
        Add-UInt32 $bytes $offset
        $offset += $png.Length
    }
    foreach ($png in $pngs) {
        $bytes.AddRange($png)
    }

    [System.IO.File]::WriteAllBytes($icoPath, $bytes.ToArray())
    Write-Host ("Icon created: " + $icoPath) -ForegroundColor Green

    # Create the desktop shortcut pointing to the .bat, with the custom icon.
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnkPath)
    $sc.TargetPath = $bat.FullName
    $sc.WorkingDirectory = $desktop
    $sc.IconLocation = ($icoPath + ",0")
    $sc.Description = "Launch Pi Web UI"
    $sc.Save()

    Write-Host ("Shortcut created: " + $lnkPath) -ForegroundColor Green
    Write-Host "Done. Double-click the new shortcut on the Desktop to launch." -ForegroundColor Cyan
}
catch {
    Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
