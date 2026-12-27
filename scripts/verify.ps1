# Unified Verification Gate for CicaTavern 3.1.0 Custom (PowerShell 5.1 compatible)
# Registered in package.json as `verify:fast` and `verify:full`.
param(
    [ValidateSet('fast', 'full')]
    [string]$Mode = 'fast',
    [switch]$StrictHygiene
)

$ErrorActionPreference = 'Continue'
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $repoRoot

$failures = [System.Collections.Generic.List[string]]::new()
$warnings = [System.Collections.Generic.List[string]]::new()

function Write-Step([string]$title) {
    Write-Host ""
    Write-Host "=== $title ===" -ForegroundColor Cyan
}

function Invoke-Gate([string]$title, [scriptblock]$action, [string]$failLabel) {
    Write-Step $title
    $global:LASTEXITCODE = 0
    & $action
    if ($LASTEXITCODE -ne 0) {
        $failures.Add($failLabel)
        Write-Host "[FAIL] $failLabel (exit=$LASTEXITCODE)" -ForegroundColor Red
    } else {
        Write-Host "[PASS] $title" -ForegroundColor Green
    }
}

function Invoke-SyntaxCheck {
    $targets = @(
        'bin\start.mjs',
        'server\http.mjs',
        'server\engine.mjs',
        'server\store.mjs',
        'server\providers.mjs',
        'server\coc7.mjs',
        'server\learning.mjs',
        'server\voice\index.mjs',
        'scripts\check-boundaries.mjs',
        'scripts\ui-audit.mjs'
    )
    foreach ($rel in $targets) {
        if (Test-Path -LiteralPath $rel) {
            node --check $rel
            if ($LASTEXITCODE -ne 0) { return }
        }
    }
    $global:LASTEXITCODE = 0
}

function Invoke-HygieneCheck {
    Write-Step 'Repository Root Hygiene Check'
    $patterns = @('tmp*', 'scratch_*', 'pytest-of-*')
    $found = [System.Collections.Generic.List[string]]::new()
    foreach ($pat in $patterns) {
        Get-ChildItem -LiteralPath $repoRoot -Filter $pat -Force -ErrorAction SilentlyContinue | ForEach-Object {
            $found.Add($_.Name)
        }
    }
    if ($found.Count -gt 0) {
        $msg = "Root clutter detected ($($found.Count) item(s)): $($found -join ', ')"
        if ($StrictHygiene) {
            $failures.Add($msg)
            Write-Host "[FAIL] $msg" -ForegroundColor Red
        } else {
            $warnings.Add($msg)
            Write-Host "[WARN] $msg" -ForegroundColor Yellow
        }
    } else {
        Write-Host '[PASS] Repo root hygiene clean' -ForegroundColor Green
    }
}

try {
    # 0. Architecture boundaries (no node:*/server imports in web/, no live data/cica in test/)
    Invoke-Gate '0. Architecture Boundaries' { node scripts/check-boundaries.mjs } 'boundary check failed'

    # 1. Core JS/MJS syntax check
    Invoke-Gate '1. Core Syntax Check' { Invoke-SyntaxCheck } 'syntax check failed'

    # 2. Fast core contract tests (<30s on 3.1.0 baseline)
    Invoke-Gate '2. Fast Core Contract Tests' {
        node --test test/core.test.mjs test/schema.test.mjs test/data-safety.test.mjs test/backup.test.mjs
    } 'fast contract tests failed'

    if ($Mode -eq 'full') {
        # 3. i18n parity check
        Invoke-Gate '3. i18n Check' { node scripts/i18n-check.mjs } 'i18n check failed'

        # 4. Full unit & integration test suite
        Invoke-Gate '4. Full Test Suite' { npm test } 'full test suite failed'

        # 5. Real headless browser E2E UI audit
        Invoke-Gate '5. Headless Browser UI Audit' { node scripts/ui-audit.mjs } 'ui audit failed'

        Invoke-HygieneCheck
    } else {
        Invoke-HygieneCheck
    }

    Write-Host ""
    Write-Host "================ VERIFY SUMMARY ($Mode) ================" -ForegroundColor Cyan
    if ($warnings.Count -gt 0) {
        Write-Host "Warnings ($($warnings.Count)):" -ForegroundColor Yellow
        foreach ($w in $warnings) { Write-Host "  - $w" -ForegroundColor Yellow }
    }
    if ($failures.Count -gt 0) {
        Write-Host "Failures ($($failures.Count)):" -ForegroundColor Red
        foreach ($f in $failures) { Write-Host "  - $f" -ForegroundColor Red }
        exit 1
    }
    Write-Host "ALL GATES PASSED ($Mode)" -ForegroundColor Green
    exit 0
} finally {
    Pop-Location
}
