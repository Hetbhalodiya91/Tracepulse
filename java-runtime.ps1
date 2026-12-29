function Get-JavaMajorVersion {
    param([string]$JavaExe)
    try {
        $out = & cmd /c "`"$JavaExe`" -version 2>&1"
        if ($LASTEXITCODE -ne 0) { return 0 }
        $first = ($out | Select-Object -First 1) -as [string]
        if ($first -match '"(\d+)(?:\.(\d+))?') {
            $major = [int]$Matches[1]
            if ($major -eq 1 -and $Matches[2]) { return [int]$Matches[2] }
            return $major
        }
    } catch {}
    return 0
}

function Find-Java21Plus {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:JAVA_HOME) {
        $candidates.Add((Join-Path $env:JAVA_HOME 'bin\java.exe'))
    }
    $pathJava = Get-Command java -ErrorAction SilentlyContinue
    if ($pathJava) { $candidates.Add($pathJava.Source) }

    $searchRoots = @(
        'C:\Program Files\JetBrains',
        'C:\Program Files\Java',
        'C:\Program Files\Eclipse Adoptium',
        'C:\Program Files\Microsoft',
        (Join-Path $env:USERPROFILE '.jdks'),
        (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft')
    )
    foreach ($root in $searchRoots) {
        if (Test-Path $root) {
            Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                $candidates.Add((Join-Path $_.FullName 'bin\java.exe'))
                $candidates.Add((Join-Path $_.FullName 'jbr\bin\java.exe'))
                Get-ChildItem -Path $_.FullName -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                    $candidates.Add((Join-Path $_.FullName 'bin\java.exe'))
                }
            }
        }
    }

    foreach ($exe in ($candidates | Select-Object -Unique)) {
        if ($exe -and (Test-Path $exe)) {
            $ver = Get-JavaMajorVersion $exe
            if ($ver -ge 21) {
                return @{
                    Exe = $exe
                    Home = Split-Path (Split-Path $exe -Parent) -Parent
                    Version = $ver
                }
            }
        }
    }
    throw 'No Java 21+ JDK found. Install JDK 21+ or set JAVA_HOME.'
}
