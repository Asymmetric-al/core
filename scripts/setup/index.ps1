[CmdletBinding()]
param(
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

& (Join-Path $PSScriptRoot '../setup.ps1') @PSBoundParameters
exit $LASTEXITCODE
