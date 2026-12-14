$ErrorActionPreference = 'Stop'

[array]$keys = Get-UninstallRegistryKey -SoftwareName 'API Spector*'
foreach ($key in $keys) {
  if (-not $key.UninstallString) { continue }

  # Split the quoted exe path from any trailing args, then add /S.
  if ($key.UninstallString -match '^\s*"([^"]+)"\s*(.*)$') {
    $file = $Matches[1]
    $existingArgs = $Matches[2].Trim()
  } else {
    $file = $key.UninstallString.Trim()
    $existingArgs = ''
  }
  $silentArgs = if ($existingArgs) { "$existingArgs /S" } else { '/S' }

  Uninstall-ChocolateyPackage -PackageName 'api-spector' `
    -FileType 'exe' `
    -SilentArgs $silentArgs `
    -File $file `
    -ValidExitCodes @(0)
}
