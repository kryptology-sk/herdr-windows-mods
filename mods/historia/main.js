// História — bočný panel so zoznamom minulých rozhovorov Claude Code, Codexu a agy
// pre priečinok, v ktorom sa práve pracuje (ten istý ako v paneli Files).
// Číta len súbory a nič nezapisuje. Popri tomto počítači číta aj vzdialené stroje s Linuxom,
// na ktorých je v Herdri otvorený priestor — cez spojenie Herdru, sám sieť nevolá.
// Z obsahu rozhovorov ide von len názov alebo začiatok prvej správy človeka:
// - Claude: ~/.claude/projects/<priečinok>/<id>.jsonl, názov z custom-title, inak ai-title,
//   bežiace sedenia z ~/.claude/sessions/<pid>.json so živým procesom,
// - Codex: ~/.codex/sessions/RRRR/MM/DD/rollout-*.jsonl, len interaktívne (source cli
//   alebo vscode, thread_source user), názov zo ~/.codex/session_index.jsonl,
// - agy: ~/.gemini/antigravity-cli, len rozhovory napísané v termináli (history.jsonl),
//   názov z cache/conversation_metadata.json.
// Klik otvorí rozhovor v novej karte. Bežiaci rozhovor sa neotvára, dva programy
// nad jedným rozhovorom by si prepisovali záznam.
// Pole pod hlavičkou filtruje počas písania v názve rozhovoru a programu, bez ohľadu
// na veľkosť písmen a diakritiku. Klávesnicu berie len po kliknutí doň, Esc ho zmaže.
// Prepínač „všade" ukáže rozhovory zo všetkých priečinkov okrem dočasných (%TEMP%) s názvom
// priečinka pri riadku, klik ich otvorí v ich pôvodnom priečinku.
// Prop `filter` je počiatočný text poľa, prop `vsade` počiatočný stav prepínača.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, theme, run, knownAgents, checking, props, terminals, shared, setShared } from "herdr";

const OBNOVA_MS = 60000;
const OBNOVA_VSADE_MS = 300000;
const CITANIE_MS = 30000;
// Koľko najnovších rozhovorov sa načíta (v nich sa hľadá) a koľko riadkov sa ukáže.
const NACITAT = 500;
const ZOBRAZIT = 40;
// Koreň projektov vo Windows a na vzdialenom stroji (`~` je domov na tom stroji). Rozhovor prenesený
// z Windows má v prepise cestu Windows, na stroji sa otvára v zodpovedajúcom priečinku. Pri ceste
// Windows sa hľadá táto časť, diskom a menom používateľa sa cesty môžu líšiť.
const KORENE = { windows: "\\Dokumenty\\data\\AI\\claude_code", linux: "~/claude_code" };

// Texty panela po anglicky a po slovensky, s rovnakými kľúčmi. Text s hodnotami je funkcia.
const TEXTY = {
  en: {
    nadpis: "History",
    hladat: "search titles…",
    vsade: "everywhere",
    vsadeZapnute: "Searching all folders",
    vsadeVypnute: "Search all folders",
    vsetkyPriecinky: "all folders",
    bezi: "running",
    beziTip: "The conversation is running, opening it again would overwrite its record",
    bezPriecinka: "folder no longer exists",
    teraz: "now",
    ziadnyPriecinok: "no folder",
    chyba: "history could not be loaded",
    chybaZdroja: (stroj) => `history from ${stroj ?? "this computer"} could not be loaded`,
    nacitava: "loading…",
    ziadneRozhovory: "no conversations",
    ziadneVPriecinku: "no conversations in this folder",
    nicSaNenaslo: "nothing found",
    najdenych: (k, n) => `found ${k} of ${n}`,
    zobrazenych: (k, n) => `showing ${k} of ${n}`,
    najdenychNacitanych: (k, n) => `found ${k} of ${n} loaded`,
    zobrazenychNacitanych: (k, n) => `showing ${k} of ${n} loaded`,
    najnovsich: (zaklad, n, spolu) => `${zaklad} (newest ${n} of ${spolu})`,
  },
  sk: {
    nadpis: "História",
    hladat: "hľadať v názvoch…",
    vsade: "všade",
    vsadeZapnute: "Hľadá sa vo všetkých priečinkoch",
    vsadeVypnute: "Hľadať vo všetkých priečinkoch",
    vsetkyPriecinky: "všetky priečinky",
    bezi: "beží",
    beziTip: "Rozhovor beží, druhé otvorenie by si prepisovalo záznam",
    bezPriecinka: "priečinok už neexistuje",
    teraz: "teraz",
    ziadnyPriecinok: "žiadny priečinok",
    chyba: "históriu sa nepodarilo načítať",
    chybaZdroja: (stroj) => `históriu ${stroj ? `zo stroja ${stroj}` : "z tohto počítača"} sa nepodarilo načítať`,
    nacitava: "načítava sa…",
    ziadneRozhovory: "žiadne rozhovory",
    ziadneVPriecinku: "žiadne rozhovory v tomto priečinku",
    nicSaNenaslo: "nič sa nenašlo",
    najdenych: (k, n) => `nájdených ${k} z ${n}`,
    zobrazenych: (k, n) => `zobrazených ${k} z ${n}`,
    najdenychNacitanych: (k, n) => `nájdených ${k} z ${n} načítaných`,
    zobrazenychNacitanych: (k, n) => `zobrazených ${k} z ${n} načítaných`,
    najnovsich: (zaklad, n, spolu) => `${zaklad} (najnovších ${n} z ${spolu})`,
  },
};

// Jazyk panelov je jedna zdieľaná hodnota pre všetky mody. Chýbajúca alebo iná hodnota je angličtina.
const KLUC_JAZYKA = "windows-mods.lang";
const jazyk = () => (shared(KLUC_JAZYKA) === "sk" ? "sk" : "en");

// Text v aktuálnom jazyku, číta sa pri kreslení. Funkcii odovzdá hodnoty.
function tx(kluc, ...hodnoty) {
  const text = TEXTY[jazyk()][kluc];
  return typeof text === "function" ? text(...hodnoty) : text;
}

// Prepne jazyk všetkých panelov. setShared prekreslí všetky mody.
const prepniJazyk = () => setShared(KLUC_JAZYKA, jazyk() === "sk" ? "en" : "sk");

// Jeden príkaz PowerShellu (vzor CODEX_PS v limity), argumenty priečinok a $vsade. Vráti
// {"spolu": N, "zoznam": [{id, program, nazov, zmenene, bezi}]} — najviac NACITAT
// najnovších podľa času zmeny súboru (unix sekundy), v režime „všade" aj s poľami
// priecinok (pôvodný priečinok rozhovoru) a existuje. Veľké súbory sa nečítajú celé:
// Claude posledných 64 KiB (1 MiB a 8 MiB, keď tam názov nie je), Codex prvý riadok,
// agy prvý riadok prepisu. Chyba jedného zdroja ostatné nezastaví.
// JSON sa číta cez JavaScriptSerializer, ConvertFrom-Json v PowerShell 5.1 padá na kľúčoch
// líšiacich sa veľkosťou písmen.
// Bez dvojitých úvodzoviek (úvodzovka je [char]34), aby prešiel argumentom procesu bez úprav.
const HISTORIA_PS = [
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
  "& { param($cwd, $vsade)",
  "Add-Type -AssemblyName System.Web.Extensions;",
  "$js = New-Object System.Web.Script.Serialization.JavaScriptSerializer; $js.MaxJsonLength = 67108864;",
  "$utf8 = New-Object System.Text.UTF8Encoding($false); $q = [string][char]34; $teraz = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds();",
  "$uuid = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';",
  "function Get-Unix($cas) { [DateTimeOffset]::new($cas).ToUnixTimeSeconds() };",
  // Položka výstupu s pevnými typmi (reťazec, číslo, áno/nie).
  "function Get-Polozka($id, $program, $nazov, $zmenene, $bezi) { @{ id = [string]$id; program = [string]$program; nazov = [string]$nazov; zmenene = [int64]$zmenene; bezi = [bool]$bezi } };",
  // Cesta bez predpony \\?\, s opačnými lomkami a bez koncovej lomky (porovnanie -eq je bez ohľadu na veľkosť písmen).
  "function Get-Normal($cesta) { $p = ([string]$cesta).Trim() -replace '/', '\\';",
  "if ($p.StartsWith('\\\\?\\')) { $p = $p.Substring(4) }; if ($p -match '^\\\\[A-Za-z]:') { $p = $p.Substring(1) };",
  "if ($p.Length -gt 3) { $p = $p.TrimEnd([char]92) }; $p };",
  // Prvých alebo posledných $max bajtov súboru ako text, pri konci bez načatého prvého riadku.
  "function Read-Usek($cesta, $odKonca, $max) { $fs = [IO.File]::Open($cesta, 'Open', 'Read', 'ReadWrite, Delete');",
  "try { $n = [int][Math]::Min([int64]$max, $fs.Length); $od = [int64]0; if ($odKonca) { $od = $fs.Length - $n };",
  "[void]$fs.Seek($od, 'Begin'); $b = New-Object byte[] $n; $r = 0;",
  "while ($r -lt $n) { $k = $fs.Read($b, $r, $n - $r); if ($k -le 0) { break }; $r += $k };",
  "$t = $utf8.GetString($b, 0, $r); if ($od -gt 0) { $t = $t.Substring($t.IndexOf([char]10) + 1) }; $t } finally { $fs.Dispose() } };",
  "function Get-PrvyRiadok($cesta) { $fs = [IO.File]::Open($cesta, 'Open', 'Read', 'ReadWrite, Delete'); try { (New-Object IO.StreamReader($fs, $utf8)).ReadLine() } finally { $fs.Dispose() } };",
  // Značka záznamu "type":"<typ>" (riadok JSONL ho obsahuje, text vo vnútri reťazca má úvodzovky escapované).
  "function Get-Znacka($typ) { $q + 'type' + $q + ':' + $q + $typ + $q };",
  // Celý riadok JSONL okolo pozície $i, deserializovaný. Nedopísaný riadok (bez konca) $null.
  "function Get-RiadokOkolo($text, $i) { $a = $text.LastIndexOf([char]10, $i) + 1; $b = $text.IndexOf([char]10, $i); if ($b -lt 0) { return $null };",
  "try { $js.DeserializeObject($text.Substring($a, $b - $a)) } catch { $null } };",
  // Riadky so značkou od začiatku textu (pre prvú správu).
  "function Get-Riadky($text, $typ) { $z = Get-Znacka $typ; $i = $text.IndexOf($z, [StringComparison]::Ordinal);",
  "while ($i -ge 0) { Get-RiadokOkolo $text $i; $i = $text.IndexOf($z, $i + 1, [StringComparison]::Ordinal) } };",
  // Hodnota kľúča z posledného celého záznamu daného typu (pre názov), inak $null.
  "function Find-Hodnota($text, $typ, $kluc) { $z = Get-Znacka $typ; $i = $text.LastIndexOf($z, [StringComparison]::Ordinal);",
  "while ($i -ge 0) { $o = Get-RiadokOkolo $text $i; if ($o -and $o['type'] -eq $typ -and $o[$kluc]) { return [string]$o[$kluc] };",
  "if ($i -eq 0) { break }; $i = $text.LastIndexOf($z, $i - 1, [StringComparison]::Ordinal) }; $null };",
  // Začiatok správy na jednom riadku bez značiek, najviac 60 znakov.
  "function Get-Zaciatok($t) { $t = (([string]$t -replace '<[^>]*>', ' ') -replace '\\s+', ' ').Trim(); if ($t.Length -gt 60) { $t = $t.Substring(0, 60).TrimEnd() }; $t };",
  "function Get-PrvaSpravaClaude($text) { foreach ($o in @(Get-Riadky $text 'user')) {",
  "try { if ($o['type'] -ne 'user' -or $o['isMeta'] -or $o['isSidechain']) { continue }; $c = $o['message']['content'];",
  "$t = if ($c -is [string]) { $c } else { (@($c) | Where-Object { $_ -is [Collections.IDictionary] -and $_['type'] -eq 'text' } | ForEach-Object { $_['text'] }) -join ' ' };",
  "$t = Get-Zaciatok $t; if ($t) { return $t } } catch { } } };",
  // Claude pri každom uložení pripisuje custom-title (premenovanie) a ai-title na koniec prepisu.
  // Najprv posledných 64 KiB, bez názvu 1 MiB a 8 MiB (dlhý ťah), nakoniec prvá správa človeka.
  "function Get-NazovClaude($cesta, $dlzka) { foreach ($max in 65536, 1048576, 8388608) { $text = Read-Usek $cesta $true $max;",
  "$n = Find-Hodnota $text 'custom-title' 'customTitle'; if (-not $n) { $n = Find-Hodnota $text 'ai-title' 'aiTitle' }; if ($n) { return $n };",
  "if ($dlzka -le $max) { break } }; Get-PrvaSpravaClaude (Read-Usek $cesta $false 1048576) };",
  "function Get-PrvaSpravaCodex($text) { foreach ($o in @(Get-Riadky $text 'user_message')) {",
  "try { if ($o['type'] -eq 'event_msg' -and $o['payload']['type'] -eq 'user_message') { $t = Get-Zaciatok $o['payload']['message']; if ($t) { return $t } } } catch { } } };",
  "function Get-NazovAgy($id) { $s = $null; if ($meta -and $meta.ContainsKey($id) -and $meta[$id] -is [Collections.IDictionary]) { $s = $meta[$id]['summary'] };",
  "if ($s -and $s['Title']) { return [string]$s['Title'] };",
  "$a = Join-Path $agy ('annotations/' + $id + '.pbtxt');",
  "if (Test-Path -LiteralPath $a) { $m = [regex]::Match((Read-Usek $a $false 65536), 'title:' + $q + '((?:[^' + $q + '\\\\]|\\\\.)*)' + $q);",
  "if ($m.Success -and $m.Groups[1].Value) { return ($m.Groups[1].Value -replace '\\\\(.)', '$1') } };",
  "if ($s -and $s['Preview']) { return Get-Zaciatok $s['Preview'] };",
  "$k = $js.DeserializeObject((Get-PrvyRiadok (Join-Path $agy ('brain/' + $id + '/.system_generated/logs/transcript.jsonl'))));",
  "if ($k['type'] -eq 'USER_INPUT') { return Get-Zaciatok $k['content'] }; $null };",
  // Priečinky pod systémovým dočasným priečinkom (skúšobné behy) režim „všade" vynecháva.
  "$docasne = @(@($env:TEMP, (Join-Path $env:LOCALAPPDATA 'Temp'), [IO.Path]::GetTempPath()) | Where-Object { $_ } | ForEach-Object { Get-Normal $_ } | Select-Object -Unique);",
  "function Test-Docasny($p) { $n = Get-Normal $p; foreach ($t in $docasne) { if ($n -eq $t -or $n.StartsWith($t + '\\', [StringComparison]::OrdinalIgnoreCase)) { return $true } }; $false };",
  // Či rozhovor z priečinka $p patrí do zoznamu: bežný režim len ten istý priečinok, „všade" každý okrem dočasných.
  "function Test-Patri($p) { if ($vsade) { return -not (Test-Docasny $p) }; (Get-Normal $p) -eq $ciel };",
  // Pôvodný priečinok rozhovoru Claude je prvé pole cwd v prepise (neskôr sa mení s príkazom cd).
  "function Get-CwdClaude($cesta) { foreach ($max in 65536, 1048576) { $m = [regex]::Match((Read-Usek $cesta $false $max), $q + 'cwd' + $q + ':' + $q + '((?:[^' + $q + '\\\\]|\\\\.)*)' + $q);",
  "if ($m.Success) { return Get-Normal ($js.DeserializeObject($q + $m.Groups[1].Value + $q)) } }; $null };",
  // Najprv kandidáti bez čítania názvov (súbor, čas zmeny, priečinok), názvy až pre najnovších.
  "$ciel = Get-Normal $cwd; $kand = New-Object System.Collections.ArrayList; $bezia = @{}; $mena = @{};",
  "function Add-Kandidat($program, $id, $cesta, $dlzka, $zmenene, $priecinok) { [void]$kand.Add(@{ program = $program; id = [string]$id; cesta = $cesta; dlzka = $dlzka; zmenene = [int64]$zmenene; priecinok = $priecinok }) };",
  // Claude: bežiace sedenia (živý proces s tým istým časom štartu), potom prepisy priečinka projektu,
  // v režime „všade" všetkých priečinkov okrem dočasných. Priečinok projektu je cesta, v ktorej je
  // každý znak okrem písmen a číslic pomlčka (nad 200 znakov s príponou).
  "try {",
  "foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $HOME '.claude/sessions') -Filter '*.json' -File -ErrorAction SilentlyContinue)) {",
  "try { if ($f.Name -notmatch '^[0-9]+[.]json$') { continue }; $o = $js.DeserializeObject((Read-Usek $f.FullName $false 1048576));",
  "$p = Get-Process -Id ([int]$o['pid']) -ErrorAction Stop;",
  "if ($o['procStart'] -and [string]$p.StartTime.ToFileTimeUtc() -ne [string]$o['procStart']) { continue };",
  "if ($o['sessionId']) { $bezia[[string]$o['sessionId']] = $true } } catch { } };",
  "$projekty = Join-Path $HOME '.claude/projects';",
  "if ($vsade) { $tmpNazvy = @($docasne | ForEach-Object { $_ -replace '[^a-zA-Z0-9]', '-' });",
  "$adresare = @(Get-ChildItem -LiteralPath $projekty -Directory | Where-Object { $n = $_.Name; -not ($tmpNazvy | Where-Object { $n -eq $_ -or $n.StartsWith($_ + '-', [StringComparison]::OrdinalIgnoreCase) }) } | ForEach-Object { $_.FullName }) }",
  "else { $nazov = $ciel -replace '[^a-zA-Z0-9]', '-'; $projekt = Join-Path $projekty $nazov;",
  "if (-not (Test-Path -LiteralPath $projekt) -and $nazov.Length -gt 200) { $projekt = @(Get-ChildItem -LiteralPath $projekty -Directory -Filter ($nazov.Substring(0, 200) + '*'))[0].FullName };",
  "$adresare = @($projekt | Where-Object { $_ -and (Test-Path -LiteralPath $_) }) };",
  "foreach ($d in $adresare) { foreach ($f in @(Get-ChildItem -LiteralPath $d -Filter '*.jsonl' -File)) {",
  "if ($f.BaseName -match $uuid) { Add-Kandidat 'claude' $f.BaseName $f.FullName $f.Length (Get-Unix $f.LastWriteTimeUtc) $ciel } } } } catch { };",
  // Codex: len interaktívne vlákna priečinka. Behy codex exec majú source exec (originator codex_exec),
  // pomocné vlákna thread_source subagent, guardian_review alebo agent_created_thread.
  "try { $index = Join-Path $HOME '.codex/session_index.jsonl';",
  "if (Test-Path -LiteralPath $index) { foreach ($r in (Read-Usek $index $false 67108864) -split [char]10) {",
  "try { $o = $js.DeserializeObject($r); if ($o['id'] -and $o['thread_name']) { $mena[[string]$o['id']] = [string]$o['thread_name'] } } catch { } } };",
  "foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $HOME '.codex/sessions') -Recurse -File -Filter 'rollout-*.jsonl' -ErrorAction SilentlyContinue)) {",
  "try { if (-not $f.Name.EndsWith('.jsonl')) { continue }; $m = $js.DeserializeObject((Get-PrvyRiadok $f.FullName)); $p = $m['payload'];",
  "if ($m['type'] -ne 'session_meta') { continue }; $pc = Get-Normal $p['cwd']; if (-not (Test-Patri $pc)) { continue };",
  "if (@('cli', 'vscode') -notcontains $p['source'] -or @('', 'user') -notcontains [string]$p['thread_source']) { continue };",
  "$id = [string]$p['id']; if ($id -notmatch $uuid) { continue };",
  "Add-Kandidat 'codex' $id $f.FullName $f.Length (Get-Unix $f.LastWriteTimeUtc) $pc } catch { } } } catch { };",
  // agy: len rozhovory, do ktorých sa písalo v termináli v tomto priečinku (history.jsonl, agy -p tam nepíše).
  // Prvá správa rozhovoru sa tam zapisuje bez id — rozhovor sa jej priradí podľa času prvého kroku prepisu (do 5 s).
  "try { $agy = Join-Path $HOME '.gemini/antigravity-cli'; $hist = Join-Path $agy 'history.jsonl';",
  "if (Test-Path -LiteralPath $hist) { $idy = @{}; $bezId = New-Object System.Collections.ArrayList;",
  "foreach ($r in (Read-Usek $hist $false 67108864) -split [char]10) {",
  // Rozhovor dostane priečinok, v ktorom sa do neho naposledy písalo.
  "try { $o = $js.DeserializeObject($r); $w = Get-Normal $o['workspace']; if (-not (Test-Patri $w)) { continue };",
  "if ($o['conversationId']) { $idy[[string]$o['conversationId']] = $w } elseif ($o['type'] -ne 'slash_command' -and $o['timestamp']) { [void]$bezId.Add(@(([double]$o['timestamp'] / 1000), $w)) } } catch { } };",
  "if ($bezId.Count) { foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $agy 'conversations') -Filter '*.db' -File -ErrorAction SilentlyContinue)) {",
  "try { $id = $f.BaseName; if ($id -notmatch $uuid -or $idy.ContainsKey($id)) { continue }; $vznik = Get-Unix $f.CreationTimeUtc;",
  "if (-not ($bezId | Where-Object { [Math]::Abs($_[0] - $vznik) -le 120 })) { continue };",
  "$k = $js.DeserializeObject((Get-PrvyRiadok (Join-Path $agy ('brain/' + $id + '/.system_generated/logs/transcript.jsonl'))));",
  "$cas = [DateTimeOffset]::Parse([string]$k['created_at']).ToUnixTimeSeconds();",
  "$zhoda = @($bezId | Where-Object { [Math]::Abs($_[0] - $cas) -le 5 }); if ($zhoda.Count) { $idy[$id] = $zhoda[0][1] } } catch { } } };",
  "$meta = $null; try { $meta = $js.DeserializeObject((Read-Usek (Join-Path $agy 'cache/conversation_metadata.json') $false 67108864))['conversations'] } catch { };",
  "foreach ($id in @($idy.Keys)) { try { if ($id -notmatch $uuid) { continue }; $db = Join-Path $agy ('conversations/' + $id + '.db');",
  "if (Test-Path -LiteralPath $db) { $z = Get-Unix (Get-Item -LiteralPath $db).LastWriteTimeUtc }",
  "elseif ($meta -and $meta.ContainsKey($id)) { $z = [DateTimeOffset]::Parse([string]$meta[$id]['last_modified_time']).ToUnixTimeSeconds() } else { continue };",
  "Add-Kandidat 'agy' $id $null 0 $z $idy[$id] } catch { } } } } catch { };",
  // Názvy len pre najnovších kandidátov, kým sa nenazbiera NACITAT rozhovorov so správou človeka.
  // spolu = načítané + kandidáti, ktorí sa už nečítali (pri tých sa správa človeka neoverila).
  "$vysledok = New-Object System.Collections.ArrayList; $vyriesene = 0;",
  `foreach ($kn in @($kand | Sort-Object { $_.zmenene } -Descending)) { if ($vysledok.Count -ge ${NACITAT}) { break }; $vyriesene++;`,
  "try { $pc = $kn.priecinok;",
  "if ($kn.program -eq 'claude') { $n = Get-NazovClaude $kn.cesta $kn.dlzka; if ($n -and $vsade) { $pc = Get-CwdClaude $kn.cesta; if (-not $pc -or (Test-Docasny $pc)) { continue } } }",
  "elseif ($kn.program -eq 'codex') { $n = $mena[$kn.id]; if (-not $n) { $n = Get-PrvaSpravaCodex (Read-Usek $kn.cesta $false 1048576) } }",
  "else { $n = Get-NazovAgy $kn.id };",
  "if (-not $n) { continue }; $beh = ($teraz - $kn.zmenene) -lt 120; if ($kn.program -eq 'claude') { $beh = $bezia[$kn.id] };",
  "$x = Get-Polozka $kn.id $kn.program $n $kn.zmenene $beh;",
  "if ($vsade) { $x['priecinok'] = [string]$pc; $x['existuje'] = [bool](Test-Path -LiteralPath $pc -PathType Container) };",
  "[void]$vysledok.Add($x) } catch { } };",
  "@{ spolu = [int]($vysledok.Count + $kand.Count - $vyriesene); zoznam = @($vysledok) } | ConvertTo-Json -Compress -Depth 4 }",
].join(" ");

// To isté pre vzdialený stroj s Linuxom, Python 3 bez závislostí. Zdroje, filtre, limity aj tvar
// výstupu sú ako v HISTORIA_PS. Argumenty sú priečinok (cesta Linuxu alebo Windows), 1 pre „všade"
// a dvojica KORENE. Polia priecinok a existuje posiela vždy — priecinok je miesto, kde sa má
// rozhovor na stroji otvoriť, a keď pôvodný neexistuje, je to koreň projektov, inak domov.
const HISTORIA_PY = String.raw`
import json, os, re, sys, time
from datetime import datetime

doma, teraz, MIB = os.path.expanduser("~"), time.time(), 1048576
vsade, windows, koren = sys.argv[2] == "1", sys.argv[3], os.path.expanduser(sys.argv[4])
UUID = re.compile("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")

# Cesta bez koncovej lomky. Cesta Windows pod koreňom projektov sa prevedie na cestu tohto stroja.
def normal(cesta):
    p = str(cesta or "").strip()
    if not re.match(r"[\\/?]*[A-Za-z]:[\\/]", p):
        return p.rstrip("/") or p
    p = p.replace("/", "\\").rstrip("\\")
    m = re.search(re.escape(windows) + r"(?=\\|$)", p, re.I)
    return koren + p[m.end():].replace("\\", "/") if m else p

# Prvých alebo posledných najviac bajtov súboru ako text, pri konci bez načatého prvého riadku.
def usek(cesta, od_konca, najviac):
    with open(cesta, "rb") as f:
        od = max(0, f.seek(0, 2) - najviac) if od_konca else 0
        f.seek(od)
        b = f.read(najviac)
    return (b[b.find(b"\n") + 1:] if od else b).decode("utf-8", "replace")

def prvy_riadok(cesta):
    with open(cesta, "rb") as f:
        return json.loads(f.readline())

# Súbory priečinka s danou príponou ako dvojice (názov bez prípony, os.DirEntry).
def subory(adresar, pripona):
    try:
        return [(s.name[:-len(pripona)], s) for s in os.scandir(adresar) if s.name.endswith(pripona) and s.is_file()]
    except OSError:
        return []

def znacka(typ):
    return '"type":"' + typ + '"'

# Celý riadok JSONL okolo pozície i. Nedopísaný alebo poškodený riadok je prázdny záznam.
def riadok_okolo(text, i):
    b = text.find("\n", i)
    try:
        o = json.loads(text[text.rfind("\n", 0, i) + 1:b]) if b >= 0 else {}
    except ValueError:
        o = {}
    return o if isinstance(o, dict) else {}

def riadky(text, typ):
    i = text.find(znacka(typ))
    while i >= 0:
        yield riadok_okolo(text, i)
        i = text.find(znacka(typ), i + 1)

# Hodnota kľúča z posledného celého záznamu daného typu (pre názov).
def hodnota(text, typ, kluc):
    i = text.rfind(znacka(typ))
    while i >= 0:
        o = riadok_okolo(text, i)
        if o.get("type") == typ and o.get(kluc):
            return str(o[kluc])
        i = text.rfind(znacka(typ), 0, i)

# Začiatok správy na jednom riadku bez značiek, najviac 60 znakov.
def zaciatok(t):
    return re.sub(r"\s+", " ", re.sub("<[^>]*>", " ", str(t or ""))).strip()[:60].rstrip()

def sprava_claude(o):
    if o.get("type") != "user" or o.get("isMeta") or o.get("isSidechain"):
        return ""
    c = o["message"]["content"]
    return c if isinstance(c, str) else " ".join(str(x.get("text") or "") for x in c if isinstance(x, dict) and x.get("type") == "text")

def sprava_codex(o):
    return o["payload"]["message"] if o.get("type") == "event_msg" and o["payload"]["type"] == "user_message" else ""

def prva_sprava(cesta, typ, sprava):
    for o in riadky(usek(cesta, False, MIB), typ):
        try:
            t = zaciatok(sprava(o))
        except Exception:
            continue
        if t:
            return t

def nazov_claude(cesta, dlzka):
    for najviac in (65536, MIB, 8 * MIB):
        text = usek(cesta, True, najviac)
        n = hodnota(text, "custom-title", "customTitle") or hodnota(text, "ai-title", "aiTitle")
        if n:
            return n
        if dlzka <= najviac:
            break
    return prva_sprava(cesta, "user", sprava_claude)

agy, meta = doma + "/.gemini/antigravity-cli", {}

def prepis_agy(ident):
    return prvy_riadok(agy + "/brain/" + ident + "/.system_generated/logs/transcript.jsonl")

def nazov_agy(ident):
    s = (meta.get(ident) or {}).get("summary") or {}
    if s.get("Title"):
        return str(s["Title"])
    a = agy + "/annotations/" + ident + ".pbtxt"
    m = re.search(r'title:"((?:[^"\\]|\\.)*)"', usek(a, False, 65536)) if os.path.isfile(a) else None
    if m and m.group(1):
        return re.sub(r"\\(.)", r"\1", m.group(1))
    if s.get("Preview"):
        return zaciatok(s["Preview"])
    k = prepis_agy(ident)
    return zaciatok(k["content"]) if k["type"] == "USER_INPUT" else None

# Dočasné priečinky (skúšobné behy) režim „všade" vynecháva.
docasne = {normal(os.environ.get("TMPDIR", "/tmp")), "/tmp", "/var/tmp"}

def docasny(p):
    return any(p == t or p.startswith(t + "/") for t in docasne)

ciel = normal(sys.argv[1])

def patri(p):
    return not docasny(p) if vsade else p == ciel

# Pôvodný priečinok rozhovoru Claude je prvé pole cwd v prepise (neskôr sa mení s príkazom cd).
def cwd_claude(cesta):
    for najviac in (65536, MIB):
        m = re.search(r'"cwd":("(?:[^"\\]|\\.)*")', usek(cesta, False, najviac))
        if m:
            return normal(json.loads(m.group(1)))

# Živý proces, ktorý vznikol pred zápisom o sedení — neskorší dostal len uvoľnené číslo.
def zije(pid, zapisane):
    with open("/proc/%d/stat" % pid) as f:
        tiky = int(f.read().rpartition(")")[2].split()[19])
    with open("/proc/stat") as f:
        start = int(re.search(r"btime (\d+)", f.read()).group(1)) + tiky / os.sysconf("SC_CLK_TCK")
    return not zapisane or start <= zapisane / 1000 + 5

# Najprv kandidáti bez čítania názvov (program, id, cesta, dĺžka, čas zmeny, priečinok), názvy až pre najnovších.
kand, bezia, mena = [], set(), {}

def pomlcky(p):
    return re.sub("[^a-zA-Z0-9]", "-", p)

try:
    for pid, s in subory(doma + "/.claude/sessions", ".json"):
        try:
            o = json.loads(usek(s.path, False, MIB))
            if pid.isdigit() and zije(int(o["pid"]), o.get("startedAt")):
                bezia.add(o["sessionId"])
        except Exception:
            pass
    projekty = doma + "/.claude/projects"
    adresare, n = os.listdir(projekty), pomlcky(ciel)
    if vsade:
        adresare = [a for a in adresare if not any((a + "-").startswith(pomlcky(t) + "-") for t in docasne)]
    else:
        adresare = [a for a in adresare if a == n] or [a for a in adresare if len(n) > 200 and a.startswith(n[:200])][:1]
    for a in adresare:
        for ident, s in subory(projekty + "/" + a, ".jsonl"):
            if UUID.fullmatch(ident):
                kand.append(("claude", ident, s.path, s.stat().st_size, int(s.stat().st_mtime), ciel))
except Exception:
    pass

# Codex: len interaktívne vlákna priečinka.
try:
    for r in usek(doma + "/.codex/session_index.jsonl", False, 64 * MIB).split("\n"):
        try:
            o = json.loads(r)
            if o["id"] and o["thread_name"]:
                mena[o["id"]] = str(o["thread_name"])
        except Exception:
            pass
except OSError:
    pass
for adresar, _, _ in os.walk(doma + "/.codex/sessions"):
    for nazov, s in subory(adresar, ".jsonl"):
        try:
            m = prvy_riadok(s.path) if nazov.startswith("rollout-") else {}
            p = m.get("payload") or {}
            pc = normal(p.get("cwd"))
            if m.get("type") != "session_meta" or not patri(pc) or p.get("source") not in ("cli", "vscode") or p.get("thread_source") not in (None, "", "user"):
                continue
            if UUID.fullmatch(p["id"]):
                kand.append(("codex", p["id"], s.path, s.stat().st_size, int(s.stat().st_mtime), pc))
        except Exception:
            pass

# agy: len rozhovory, do ktorých sa písalo v termináli (history.jsonl). Prvá správa sa tam zapisuje bez id,
# rozhovor sa jej priradí podľa času prvého kroku prepisu (do 5 s).
try:
    idy, bez_id = {}, []
    for r in usek(agy + "/history.jsonl", False, 64 * MIB).split("\n"):
        try:
            o = json.loads(r)
            w = normal(o.get("workspace"))
            if not patri(w):
                continue
            if o.get("conversationId"):
                idy[o["conversationId"]] = w
            elif o.get("type") != "slash_command" and o.get("timestamp"):
                bez_id.append((o["timestamp"] / 1000, w))
        except Exception:
            pass
    databazy = dict(subory(agy + "/conversations", ".db"))
    for ident in databazy if bez_id else ():
        try:
            if UUID.fullmatch(ident) and ident not in idy:
                cas = datetime.fromisoformat(prepis_agy(ident)["created_at"]).timestamp()
                idy[ident] = next(w for t, w in bez_id if abs(t - cas) <= 5)
        except Exception:
            pass
    try:
        meta = json.loads(usek(agy + "/cache/conversation_metadata.json", False, 64 * MIB))["conversations"]
    except Exception:
        pass
    for ident, w in idy.items():
        try:
            if ident in databazy:
                z = databazy[ident].stat().st_mtime
            else:
                z = datetime.fromisoformat(meta[ident]["last_modified_time"]).timestamp()
            if UUID.fullmatch(ident):
                kand.append(("agy", ident, None, 0, int(z), w))
        except Exception:
            pass
except OSError:
    pass

# Názvy len pre najnovších kandidátov, kým sa nenazbiera dosť rozhovorov so správou človeka.
zoznam, vyriesene = [], 0
for program, ident, cesta, dlzka, zmenene, pc in sorted(kand, key=lambda k: -k[4]):
    if len(zoznam) >= ${NACITAT}:
        break
    vyriesene += 1
    try:
        if program == "claude":
            n = nazov_claude(cesta, dlzka)
            if n and vsade:
                pc = cwd_claude(cesta)
        elif program == "codex":
            n = mena.get(ident) or prva_sprava(cesta, "user_message", sprava_codex)
        else:
            n = nazov_agy(ident)
        if not n or not pc or (vsade and docasny(pc)):
            continue
        kde = next((p for p in (pc, koren) if os.path.isdir(p)), doma)
        bezi = ident in bezia if program == "claude" else teraz - zmenene < 120
        zoznam.append({"id": ident, "program": program, "nazov": n, "zmenene": zmenene, "bezi": bezi, "priecinok": kde, "existuje": True})
    except Exception:
        pass
print(json.dumps({"spolu": len(zoznam) + len(kand) - vyriesene, "zoznam": zoznam}))
`;

// Kľúč programu v tabuľke programov Herdru (knownAgents) — odtiaľ ikona, ako v dodávaných modoch.
const PROGRAMY = { claude: "claude", codex: "codex", agy: "antigravity" };

// Príkaz novej karty, ktorý rozhovor obnoví. Codex bez zdieľaného démona, ako ho spúšťa Herdr.
const OBNOVENIE = {
  claude: (id) => ["claude", "--resume", id],
  codex: (id) => ["codex", "resume", "--no-daemon", id],
  agy: (id) => ["agy", "--conversation", id],
};

// Priečinok aktívneho panelu, inak priestoru — ako location() v mode files.
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const kluc = () => JSON.stringify(location());

// Cesta ako reťazec PowerShellu v jednoduchých úvodzovkách (aj typografické sa zdvojujú, vzor files).
const psRetazec = (s) => "'" + s.replace(/['‘’‚‛]/g, "$&$&") + "'";

// Text na porovnanie: malé písmená bez diakritiky („Návrh článku" → „navrh clanku").
const naPorovnanie = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Cesta na porovnanie dvoch priečinkov: rovnaké lomky, bez lomky na konci, malé písmená.
const normCesta = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

// Stroj z adresy terminálu („vps/t7"), null je tento počítač.
const strojTerminalu = (adresa) => (adresa?.includes("/") ? adresa.split("/")[0] : null);

// Vzdialené stroje, na ktorých je otvorený priestor, a stroj aktívneho terminálu.
const stroje = (on = null) => [...new Set([...spaces().map((s) => s.machine), on])].filter(Boolean).sort();

// Otvorený priestor na danom stroji, do ktorého patrí rozhovor z daného priečinka, alebo null.
// Priečinok evidovaný pri priestore (`folder`) sa na to nehodí, je to len miesto, kde priestor
// vznikol. Rozhoduje preto 1. priestor pomenovaný ako posledný priečinok cesty („web"),
// 2. priestor, v ktorom v tom priečinku práve beží najviac terminálov (štítok `herdr.space`).
// Štítok nesie id priestoru bez predpony stroja, spaces() ju má.
function priestorPre(priecinok, stroj = null) {
  const ciel = normCesta(priecinok), meno = naPorovnanie(ciel.split("/").pop());
  const miestne = spaces().filter((s) => (s.machine ?? null) === stroj);
  const podlaMena = miestne.find((s) => naPorovnanie(s.name) === meno);
  if (podlaMena) return podlaMena;
  const pocty = new Map();
  for (const t of terminals()) {
    const id = t.labels?.["herdr.space"];
    if (t.state !== "live" || !id || normCesta(t.cwd) !== ciel || strojTerminalu(t.address) !== stroj) continue;
    pocty.set(id, (pocty.get(id) ?? 0) + 1);
  }
  const najviac = [...pocty.entries()].sort((a, b) => b[1] - a[1])[0];
  return najviac ? miestne.find((s) => s.id === (stroj ? `${stroj}/` : "") + najviac[0]) ?? null : null;
}

const nazovPriecinka = (cwd) => String(cwd ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";

// Riadok zo skriptu, ktorému panel rozumie, s názvom na jednom riadku. `hladat` je názov,
// program (claude, codex, agy aj antigravity), názov vzdialeného stroja a v režime „všade" názov
// priečinka, pripravené na porovnanie s filtrom. `priecinok` a `existuje` posiela len režim
// „všade" a vzdialený stroj. `stroj` je null pre tento počítač.
function platnyRiadok(r, vsade, stroj) {
  if (typeof r?.id !== "string" || !OBNOVENIE[r.program] || typeof r.zmenene !== "number") return null;
  const nazov = String(r.nazov ?? "").replace(/\s+/g, " ").trim();
  if (!nazov) return null;
  const priecinok = typeof r.priecinok === "string" && r.priecinok ? r.priecinok : null;
  const hladat = naPorovnanie(`${nazov} ${r.program} ${PROGRAMY[r.program]} ${stroj ?? ""} ${vsade ? nazovPriecinka(priecinok) : ""}`);
  return { id: r.id, program: r.program, nazov, zmenene: r.zmenene, bezi: r.bezi === true, hladat, priecinok, existuje: r.existuje !== false, stroj };
}

// Rozhovory, v ktorých sa nájdu všetky slová filtra. Prázdny filter nechá všetky.
function zhody(zoznam, filtr) {
  const slova = naPorovnanie(filtr).split(/\s+/).filter(Boolean);
  return slova.length ? zoznam.filter((r) => slova.every((s) => r.hladat.includes(s))) : zoznam;
}

// Zoznam pre priečinok `cwd`, alebo pri `vsade` zo všetkých priečinkov, z tohto počítača alebo
// zo vzdialeného stroja. Python beží s -I, aby nenačítal moduly z domovského priečinka stroja.
async function citajHistoriu(cwd, vsade = false, stroj = null) {
  const argumenty = `${psRetazec(vsade ? "" : cwd)} ${vsade ? "$true" : "$false"}`;
  const r = stroj
    ? await exec("python3", ["-I", "-c", HISTORIA_PY, vsade ? "" : cwd, vsade ? "1" : "0", KORENE.windows, KORENE.linux], { on: stroj, timeout: CITANIE_MS })
    : await exec("powershell", ["-NoProfile", "-Command", `${HISTORIA_PS} ${argumenty}`], { timeout: CITANIE_MS });
  if (r.code !== 0) throw new Error(r.stderr || `kód ${r.code}`);
  const data = JSON.parse(r.stdout.trim());
  const zoznam = (Array.isArray(data?.zoznam) ? data.zoznam : []).map((r) => platnyRiadok(r, vsade, stroj)).filter(Boolean);
  return { zoznam, spolu: typeof data?.spolu === "number" ? data.spolu : zoznam.length };
}

// Prázdny kontext čítania. Zdroj je null (tento počítač) alebo názov stroja, `casti` drží posledný
// načítaný zoznam zdroja, `zlyhali` zdroje, ktorých posledné čítanie sa nepodarilo.
const novyKontext = () => ({ data: null, chyba: false, nacitava: false, zdroje: [], casti: new Map(), zlyhali: new Set() });

// Zloží zoznamy zdrojov do jedného podľa času zmeny. Chyba je, až keď zlyhajú všetky zdroje.
function spojZdroje(kontext) {
  const casti = kontext.zdroje.map((z) => kontext.casti.get(z)).filter(Boolean);
  if (casti.length) kontext.data = {
    zoznam: casti.flatMap((c) => c.zoznam).sort((a, b) => b.zmenene - a.zmenene),
    spolu: casti.reduce((n, c) => n + c.spolu, 0),
  };
  kontext.chyba = kontext.zdroje.every((z) => kontext.zlyhali.has(z));
}

// „teraz", „12 min", „3 h", „2 d" — ako zoznam rozhovorov Claude Code vo VS Code.
function vek(zmenene) {
  const s = Math.max(0, Date.now() / 1000 - zmenene);
  if (s < 60) return tx("teraz");
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

// Ikona programu: jednofarebný znak v farbe textu, inak obrázok (vzor icon() v agents).
function ikona(p, velkost, farba) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(velkost).flex_none().text_color(farba) : image(p.icon).w(velkost).h(velkost).flex_none();
}

const maly = (text, farba) => div().text_size(11).text_color(farba).child(text);

export default class Historia extends View {
  init(_props, cx) {
    this.programy = [];
    const pociatocny = props()?.filter;
    this.filtr = typeof pociatocny === "string" ? pociatocny : "";
    this.vytvorPole();
    // Prepínač „všade" je pri každom načítaní vypnutý, prop `vsade` ho zapne (napr. pre snímku).
    this.vsade = props()?.vsade === true;
    this.vsadeKontext = novyKontext();
    // Pri `herdr-app check` nič nečítať a nespúšťať.
    if (checking()) return;
    this.obnov(cx);
    if (this.vsade) this.obnovVsade(cx);
    // Bežný režim každú minútu, „všade" každých 5 minút (medzitým sa len prekreslí vek).
    cx.timer.every(OBNOVA_MS, (cx) => { if (this.vsade) cx.notify(); else this.obnov(cx); });
    cx.timer.every(OBNOVA_VSADE_MS, (cx) => { if (this.vsade) this.obnovVsade(cx); });
    cx.spawn(async (cx) => {
      try { this.programy = await knownAgents(); cx.notify(); } catch { /* ostane záložná ikona */ }
    });
  }

  // Pole hľadania. Klávesnicu nikdy neberie samo (žiadne focus()), len po kliknutí doň.
  // Vstavaný zástupný text sa dá dať len pri vzniku poľa a po zmene jazyka by ostal starý,
  // preto ho kreslí pole() samo.
  vytvorPole() {
    this.vPoli = false;
    this.input = InputState.new({ value: this.filtr });
    this.input.on("change", (_e, cx) => { this.filtr = this.input.value(); cx.notify(); });
    // Kým je kurzor v poli, priečinok zoznamu sa nemení — klik do panela nesmie prepnúť zoznam.
    this.input.on("focus", () => { this.vPoli = true; });
    this.input.on("blur", (_e, cx) => { this.vPoli = false; cx.notify(); });
  }

  // Pri zmene priečinka nový kontext (zoznam sa načíta znova, filter sa vyprázdni, okrem návratu
  // z režimu „všade"), inak len obnova toho istého. Text poľa ani kurzor obnova nemení.
  obnov(cx, zachovajFilter = false) {
    if (checking()) return;
    const { cwd, on, space } = location(), novy = kluc();
    if (!this.kontext || (novy !== this.kontext.kluc && !this.vPoli)) {
      if (this.kontext && !zachovajFilter) this.vycistiFilter(cx);
      this.kontext = { kluc: novy, cwd, on, space, ...novyKontext() };
    }
    const kontext = this.kontext;
    if (!kontext.cwd || kontext.nacitava) return;
    // K priečinku na vzdialenom stroji sa náprotivok na tomto počítači nehľadá, čítajú sa len stroje.
    this.nacitaj(kontext, [...(kontext.on ? [] : [null]), ...stroje(kontext.on)], (stroj) => citajHistoriu(kontext.cwd, false, stroj), cx);
  }

  // Číta všetky zdroje naraz a každý ukáže hneď, ako príde, takže nedostupný stroj nezdrží ostatné.
  // Zdroj, ktorý zlyhal, si nechá predošlý zoznam.
  nacitaj(kontext, zdroje, citaj, cx) {
    kontext.nacitava = true;
    kontext.zdroje = zdroje;
    let zostava = zdroje.length;
    for (const zdroj of zdroje) cx.spawn(async (cx) => {
      try { kontext.casti.set(zdroj, await citaj(zdroj)); kontext.zlyhali.delete(zdroj); }
      catch { kontext.zlyhali.add(zdroj); }
      finally { zostava -= 1; kontext.nacitava = zostava > 0; spojZdroje(kontext); cx.notify(); }
    });
  }

  // Zoznam zo všetkých priečinkov. Pokým sa číta, ostáva predošlý.
  obnovVsade(cx) {
    const kontext = this.vsadeKontext;
    if (checking() || kontext.nacitava) return;
    this.nacitaj(kontext, [null, ...stroje()], (stroj) => citajHistoriu(null, true, stroj), cx);
  }

  // Zapnutie načíta všetky priečinky, vypnutie sa vráti na aktuálny priečinok. Text poľa ostáva.
  prepniVsade(cx) {
    this.vsade = !this.vsade;
    if (this.vsade) this.obnovVsade(cx);
    else this.obnov(cx, true);
    cx.notify();
  }

  aktivny() {
    return this.vsade ? this.vsadeKontext : this.kontext;
  }

  // Filter sa hneď prestane uplatňovať, text poľa sa zmaže až mimo vykresľovania.
  vycistiFilter(cx) {
    if (!this.filtr) return;
    this.filtr = "";
    cx.spawn(async (cx) => { this.input.set_value(""); cx.notify(); });
  }

  program(nastroj) {
    const kluc = PROGRAMY[nastroj];
    return this.programy.find((a) => a.key === kluc) ?? { icon: `icons/${kluc}.svg`, tint: false };
  }

  // Nová karta, ktorá rozhovor obnoví. V bežnom režime v aktuálnom priestore a priečinku.
  // V režime „všade" v priestore, ktorý patrí pôvodnému priečinku rozhovoru — ak taký priestor
  // je otvorený, karta pribudne doň a Herdr sa naň prepne, inak sa pre priečinok založí nový.
  // Rozhovor zo vzdialeného stroja sa otvára vždy na tom stroji, v aktuálnom priestore, ak je na ňom.
  otvor(r) {
    const argv = OBNOVENIE[r.program](r.id);
    if (!this.vsade && !r.stroj) {
      run("tab.new", { space: this.kontext.space, folder: this.kontext.cwd, argv });
      return;
    }
    const tu = this.vsade ? null : spaces().find((s) => s.id === this.kontext.space && s.machine === r.stroj);
    const ciel = tu ?? priestorPre(r.priecinok, r.stroj);
    if (!ciel) {
      run("space.new", { folder: r.priecinok, machine: r.stroj ?? "", argv });
      return;
    }
    run("tab.new", { space: ciel.id, folder: r.priecinok, argv });
    run("space.select", { id: ciel.id });
  }

  // Riadok rozhovoru. Bežiaci ani rozhovor, ktorého priečinok už neexistuje, sa neotvára.
  riadok(r, t) {
    const pic = ikona(this.program(r.program), 16, t.foreground);
    const bezPriecinka = this.vsade && !r.bezi && !r.existuje;
    const tlmeny = r.bezi || bezPriecinka;
    const kluc = `${r.stroj ? `${r.stroj}-` : ""}${r.program}-${r.id}`;
    return h_flex().id(`hist-${kluc}`).px(8).h(30).flex_none().rounded(8).items_center().gap(9)
      .when(!tlmeny, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.otvor(r)))
      .when(r.bezi, (el) => el.tooltip(tx("beziTip")))
      .when(bezPriecinka, (el) => el.tooltip(tx("bezPriecinka")))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_1().min_w(0).truncate().text_color(tlmeny ? t.muted : t.foreground).child(r.nazov))
      .when(this.vsade && Boolean(r.priecinok), (el) => el.child(div().id(`hist-p-${kluc}`).flex_none().max_w(110).truncate()
        .text_size(11).text_color(t.dim).tooltip(r.priecinok).child(nazovPriecinka(r.priecinok))))
      .when(Boolean(r.stroj), (el) => el.child(div().flex_none().max_w(90).truncate().px(5).rounded(4).bg(t.raised)
        .text_size(10).text_color(t.muted).child(r.stroj)))
      .child(div().flex_none().text_size(11).text_color(r.bezi ? t.working : t.dim).child(r.bezi ? tx("bezi") : vek(r.zmenene)));
  }

  // Text namiesto zoznamu: bez priečinka (len bežný režim), načítavanie, chyba, prázdny zoznam.
  stav() {
    if (!this.vsade && !this.kontext?.cwd) return tx("ziadnyPriecinok");
    const kontext = this.aktivny();
    if (!kontext.data) return kontext.chyba ? tx("chyba") : tx("nacitava");
    if (kontext.data.zoznam.length) return null;
    // Prázdny zoznam platí, až keď odpovedali všetky zdroje.
    if (kontext.zdroje.some((z) => !kontext.casti.has(z) && !kontext.zlyhali.has(z))) return tx("nacitava");
    return this.vsade ? tx("ziadneRozhovory") : tx("ziadneVPriecinku");
  }

  // Poznámky pri strojoch, z ktorých sa históriu nepodarilo načítať. Pri tomto počítači len vtedy,
  // keď zoznam tvoria iba vzdialené stroje, inak ostáva predošlý zoznam alebo text chyby.
  poznamky() {
    const kontext = this.aktivny();
    return (kontext?.zdroje ?? []).filter((z) => kontext.zlyhali.has(z) && (z || (kontext.data && !kontext.casti.has(z))))
      .map((z) => tx("chybaZdroja", z));
  }

  // Pätička: s filtrom počet zhôd medzi načítanými alebo „nič sa nenašlo", bez filtra koľko z koľkých.
  // V režime „všade" aj koľko rozhovorov je na disku, keď ich je viac než načítaných.
  pata(data, najdene) {
    const filter = Boolean(this.filtr.trim()), n = data.zoznam.length;
    if (filter && !najdene.length) return tx("nicSaNenaslo");
    if (!this.vsade) {
      if (filter) return tx("najdenych", najdene.length, n);
      const ukazanych = Math.min(ZOBRAZIT, n);
      return data.spolu > ukazanych ? tx("zobrazenych", ukazanych, data.spolu) : null;
    }
    const zaklad = filter ? tx("najdenychNacitanych", najdene.length, n) : tx("zobrazenychNacitanych", Math.min(ZOBRAZIT, n), n);
    return data.spolu > n ? tx("najnovsich", zaklad, n, data.spolu) : zaklad;
  }

  // Pole hľadania pod hlavičkou (vzor picker), vedľa neho prepínač „všade" a prepínač jazyka
  // panelov (kód aktuálneho jazyka, klik prepne na druhý). Esc v poli zmaže text.
  pole(t) {
    const vsade = this.vsade;
    const pole = h_flex().id("historia-hladat").h(30).flex_1().min_w(0).px(8).gap(6).items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        this.input.set_value("");
        this.filtr = "";
        cx.stop_propagation();
        cx.notify();
      })
      .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
      // Zástupný text v jazyku panela, kreslený cez prázdne pole (klik prejde na pole pod ním).
      .child(div().flex_1().min_w(0).h_full()
        .child(Input.new(this.input).size_full().text_size(12.5).text_color(t.foreground))
        .when(!this.filtr, (el) => el.child(div().absolute().left(0).top(0).h_full().flex().items_center()
          .text_size(12.5).text_color(t.muted).child(tx("hladat")))));
    const prepinac = div().id("historia-vsade").flex_none().h(24).px(8).flex().items_center().rounded(6).text_size(11).cursor_pointer()
      .border_1().border_color(vsade ? t.accent : t.input).bg(vsade ? t.accent : t.background).text_color(vsade ? t.accent_foreground : t.muted)
      .when(!vsade, (el) => el.hover((s) => s.bg(t.hover)))
      .tooltip(vsade ? tx("vsadeZapnute") : tx("vsadeVypnute"))
      .on_click((_e, cx) => this.prepniVsade(cx))
      .child(tx("vsade"));
    const jazykPanelov = div().id("historia-jazyk").flex_none().h(24).px(8).flex().items_center().rounded(6).text_size(11).cursor_pointer()
      .border_1().border_color(t.input).bg(t.background).text_color(t.muted)
      .hover((s) => s.bg(t.hover))
      .on_click(() => prepniJazyk())
      .child(jazyk().toUpperCase());
    return h_flex().flex_none().mx(6).mt(6).gap(6).items_center().child(pole).child(prepinac).child(jazykPanelov);
  }

  render(cx) {
    if (!this.vsade && !this.vPoli && kluc() !== this.kontext?.kluc) this.obnov(cx);
    const t = theme(), stav = this.stav(), data = this.aktivny()?.data;
    const najdene = stav ? [] : zhody(data.zoznam, this.filtr), pata = stav ? null : this.pata(data, najdene);
    const podnadpis = this.vsade ? tx("vsetkyPriecinky") : nazovPriecinka(this.kontext?.cwd);
    return v_flex().id("historia").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).items_center().border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0)
          .child(div().font_semibold().child(tx("nadpis")))
          .when(Boolean(podnadpis), (el) => el.child(maly(podnadpis, t.dim).truncate()))))
      .child(this.pole(t))
      .children(this.poznamky().map((text) => maly(text, t.dim).flex_none().px(14).pt(6)))
      .child(v_flex().id("historia-zoznam").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .children(najdene.slice(0, ZOBRAZIT).map((r) => this.riadok(r, t)))
        .when(Boolean(stav), (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(stav)))
        .when(Boolean(pata), (el) => el.child(maly(pata, t.dim).p(8))));
  }
}
