param([ValidateSet('Check','Install','Remove')][string]$Mode = 'Check')
$ErrorActionPreference = 'Stop'
Import-Module AppLocker
# IDs are reserved by Locklane. Each deny matches the signed application's
# package, product or original binary name, independently of the install path.
$registry = @(
    @('Appx','0001','*','*','Allow'),
    @('Appx','0002','Claude','*','Deny'),
    @('Appx','0003','Anthropic.Claude','*','Deny'),
    @('Appx','0004','ClaudeDesktop','*','Deny'),
    @('Exe', '0005','*','*','Allow'),
    @('Exe', '0006','Claude','*','Deny'),
    @('Exe', '0007','*','Claude.exe','Deny'),
    @('Exe', '0008','Claude Desktop','*','Deny')
)
function RuleId($row) { '8176b897-b0d7-4096-951d-03c87adb' + $row[1] }
function ReadPolicy($effective) {
    if ($effective) { return [xml](Get-AppLockerPolicy -Effective -Xml) }
    return [xml](Get-AppLockerPolicy -Local -Xml)
}
function RulesMatch($policy) {
    foreach ($row in $registry) {
        $id = RuleId $row
        $collection = $policy.SelectSingleNode("/AppLockerPolicy/RuleCollection[@Type='$($row[0])' and @EnforcementMode='Enabled']")
        if (!$collection) { return $false }
        $r = $collection.SelectSingleNode("*[@Id='$id' and @UserOrGroupSid='S-1-1-0' and @Action='$($row[4])']")
        if (!$r -or $r.SelectSingleNode('Exceptions')) { return $false }
        if ($row[0] -eq 'Exe' -and $row[4] -eq 'Allow') {
            if (!$r.SelectSingleNode("Conditions/FilePathCondition[@Path='*']")) { return $false }
        } elseif (!$r.SelectSingleNode("Conditions/FilePublisherCondition[@PublisherName='*' and @ProductName='$($row[2])' and @BinaryName='$($row[3])']/BinaryVersionRange[@LowSection='*' and @HighSection='*']")) { return $false }
    }
    return $true
}
function New-GuardPolicy($local) {
    [xml]$new = $local.OuterXml
    foreach ($type in @('Exe','Appx')) {
        $collection = $new.SelectSingleNode("//RuleCollection[@Type='$type']")
        if (!$collection) {
            $collection = $new.CreateElement('RuleCollection')
            $collection.SetAttribute('Type',$type)
            [void]$new.DocumentElement.AppendChild($collection)
        }
        $collection.SetAttribute('EnforcementMode','Enabled')
    }
    foreach ($row in $registry) {
        $id = RuleId $row
        $attrs = "Id='$id' Name='Locklane $($row[1])' Description='Locklane Managed' UserOrGroupSid='S-1-1-0' Action='$($row[4])'"
        if ($row[0] -eq 'Exe' -and $row[4] -eq 'Allow') {
            [xml]$rule = "<FilePathRule $attrs><Conditions><FilePathCondition Path='*'/></Conditions></FilePathRule>"
        } else {
            [xml]$rule = "<FilePublisherRule $attrs><Conditions><FilePublisherCondition PublisherName='*' ProductName='$($row[2])' BinaryName='$($row[3])'><BinaryVersionRange LowSection='*' HighSection='*'/></FilePublisherCondition></Conditions></FilePublisherRule>"
        }
        $collection = $new.SelectSingleNode("//RuleCollection[@Type='$($row[0])']")
        [void]$collection.AppendChild($new.ImportNode($rule.DocumentElement,$true))
    }
    return $new
}
function WritePolicy($xml, $merge) {
    $file = [IO.Path]::GetTempFileName()
    try {
        $xml.Save($file)
        if ($merge) { Set-AppLockerPolicy -XmlPolicy $file -Merge }
        else { Set-AppLockerPolicy -XmlPolicy $file }
    } finally { Remove-Item -LiteralPath $file }
}
$backup = Join-Path $env:ProgramFiles 'Locklane Policy'
if ($Mode -eq 'Remove') {
    if (!(Test-Path "$backup\before.xml")) { return }
    $local = ReadPolicy $false
    if (!(Test-Path "$backup\after.xml") -and $local.OuterXml -eq ([xml](Get-Content "$backup\before.xml" -Raw)).OuterXml) {
        Remove-Item -LiteralPath "$backup\before.xml"
        return
    }
    if (!(Test-Path "$backup\after.xml") -or $local.OuterXml -ne ([xml](Get-Content "$backup\after.xml" -Raw)).OuterXml) { throw 'Политика изменилась. Для снятия только правил Locklane нужен администратор.' }
    Set-AppLockerPolicy -XmlPolicy "$backup\before.xml"
    Remove-Item "$backup\before.xml","$backup\after.xml"
    return
}
if ($Mode -eq 'Install' -and !(RulesMatch (ReadPolicy $true))) {
    $local = ReadPolicy $false
    $effective = ReadPolicy $true
    if ($effective.SelectNodes('//RuleCollection/*').Count -or $local.SelectNodes('//RuleCollection/*').Count -or
        $effective.SelectNodes("//RuleCollection[@EnforcementMode!='NotConfigured']").Count -or
        (Get-CimInstance Win32_ComputerSystem).PartOfDomain) { throw 'Обнаружена управляемая политика. Передай правила администратору. Существующая политика сохранена.' }
    if ((Test-Path "$backup\before.xml") -and $local.OuterXml -ne ([xml](Get-Content "$backup\before.xml" -Raw)).OuterXml) {
        throw 'Резервная копия отличается от действующей политики. Нужен администратор.'
    }
    New-Item -ItemType Directory -Force $backup | Out-Null
    if (!(Test-Path "$backup\before.xml")) { $local.Save("$backup\before.xml") }
    $new = New-GuardPolicy $local
    & "$env:SystemRoot\System32\sc.exe" config AppIDSvc start= auto | Out-Null
    if ($LASTEXITCODE) { throw 'Не удалось настроить запуск Application Identity.' }
    Start-Service AppIDSvc
    if ((ReadPolicy $false).OuterXml -ne $local.OuterXml) { throw 'Политика изменилась во время настройки. Остановлено.' }
    WritePolicy $new $false
    (ReadPolicy $false).Save("$backup\after.xml")
}
if ($Mode -eq 'Install' -and (Test-Path "$backup\before.xml") -and !(Test-Path "$backup\after.xml")) {
    $local = ReadPolicy $false
    if ((RulesMatch $local) -and $local.SelectNodes('//*[@Id]').Count -eq $registry.Count) { $local.Save("$backup\after.xml") }
}
if ((Get-Service AppIDSvc).Status -ne 'Running' -or !(RulesMatch (ReadPolicy $true))) { throw 'Windows не подтвердила действующую политику AppLocker.' }
$packages = @(Get-AppxPackage | Where-Object { $_.Name -match 'claude' -or ($_.Publisher -match 'Anthropic' -and $_.Name -match 'desktop') })
foreach ($pkg in $packages) {
    if ($pkg.Name -notin @('Claude','Anthropic.Claude','ClaudeDesktop')) { throw 'Для установленного пакета Claude требуется обновить правило AppLocker.' }
}
if (Get-Process -Name Claude -ErrorAction SilentlyContinue) { throw 'Сохрани работу и закрой обычный Claude Desktop.' }
Write-Output 'Системная блокировка Claude Desktop подтверждена.'
