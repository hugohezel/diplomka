# Evaluácia vyhľadateľnosti metadát

V priečinku `data/` je pre každý podporovaný repozitár pevná vzorka identifikátorov, jeden na riadok. Skript pri každom spustení použije rovnaké vstupy. Spúšťa sa z koreňa projektu `diplomka` a používa len štandardnú knižnicu Pythonu.

```sh
python3 evaluation/run.py
```

Skript volá priamo funkciu `src.server.evaluate_reference`, ktorú používa aj webové rozhranie. Na beh so sémantickými kontrolami nastav rovnaké `LLM_URL` a prípadne `LLM_MODEL`, `LLM_API_KEY` a `LLM_RESPONSE_FORMAT` ako v backende. Bez `LLM_URL` vracajú volania modelu `UNSURE`. Na porovnanie rôznych konfigurácií použi samostatné cieľové priečinky.

Skript spracúva repozitáre postupne, predvolene v abecednom poradí. Pri použití `--repository` dodrží zadané poradie. V rámci jedného repozitára hodnotí predvolene štyri záznamy súbežne. Nasledujúci príkaz spracuje najprv tri záznamy z GBIF a potom tri z OpenML.

```sh
python3 evaluation/run.py --repository gbif openml --limit 3 --workers 2 --results-dir /tmp/evaluation-pilot
```

### Súbežné volania LLM

Počet spracúvaných záznamov určuje `--workers`. Aj pri väčšom počte záznamov klient predvolene odošle najviac dve súbežné požiadavky na LLM za celý proces. Hodnotu nastavíš premennou `LLM_MAX_CONCURRENCY`. Ak ten istý účet používa evaluácia aj webová aplikácia, ich súbežné volania sa sčítavajú. Pre `llm.ai.e-infra.cz` klient uplatňuje strop štyroch požiadaviek aj pri vyššom nastavení. [Limit e-INFRA CZ](https://docs.cerit-sc.cz/en/docs/ai-as-a-service/ai-api#concurrent-request-limit)

Keď sa požiadavka dokončí, uvoľní miesto pre ďalšiu. Pri HTTP 429 klient odloží ďalšie volania v procese a zopakuje príslušnú kontrolu. Medzi pokusmi čaká postupne dlhšie, s malým náhodným odstupom, a rešpektuje čas určený hlavičkou `Retry-After`. Ak aj piaty pokus dostane HTTP 429, chyba sa uloží do kroku `LLM`. Pri opätovnom hodnotení už uložených výsledkov s touto chybou použi nový `--results-dir`.

## Výstup a pokračovanie po prerušení

Každý dokončený záznam má jeden súbor `results/<repozitár>/id_<identifikátor>.json`. Obsahuje identifikátor, zdroj, čas evaluácie, súhrn a úplné výsledky kontrol v `checks.recordLevel` a `checks.aggregators` vrátane dôkazov a krokov, ktoré backend vrátil. Špeciálne znaky v názve súboru sú percentovo zakódované. Pôvodný identifikátor je vždy v poli `identifier`.

Skript zhromažďuje výsledky kontrol v pamäti. Hneď po dokončení každého záznamu zapíše celý výsledok do dočasného súboru a atomicky ho premenuje na výsledný JSON. Po prerušení dávky sa pri ďalšom spustení hotové záznamy preskočia a rozpracované sa vyhodnotia od začiatku.

Metadata Checker pri dočasnej chybe načítania, napríklad HTTP 429, skúsi záznam načítať najviac trikrát. Ak hodnotenie záznamu zlyhá, skript vypíše jeho identifikátor a dôvod chyby, pokračuje ďalšími záznamami a na konci dávky vráti kód 1. Stav konkrétnej kontroly, napríklad `FAIL`, `UNSURE` alebo `ERROR`, sa uchová ako výsledok aj v dokončenom zázname.

## Hodnotenie vo F-UJI

Prepínač `--tool fuji` hodnotí rovnakú vzorku 2 400 záznamov s metrikami FAIRsFAIR 0.8. Každý riadok zo súboru `data/<repozitár>_fuji.txt` odošle priamo do API F-UJI ako `object_identifier`. Pri párovaní s Metadata Checkerom použije pôvodné ID z rovnakého riadku súboru `data/<repozitár>.txt`. Pri úpravách zoznamov zachovaj rovnaké poradie záznamov v oboch súboroch. [Rozhranie F-UJI](https://github.com/pangaea-data-publisher/fuji/blob/master/fuji_server/yaml/openapi.yaml)

Z koreňa projektu `diplomka` zostav a spusti lokálny F-UJI 4.0.1. Súbor `Containerfile.fuji` dopĺňa do oficiálneho obrazu Chromium, ktoré F-UJI potrebuje pri štarte. Rovnaké príkazy fungujú aj s `docker`.

```sh
podman build -f evaluation/Containerfile.fuji -t localhost/diplomka-fuji:4.0.1 .
podman run --rm -d --name diplomka-fuji -p 127.0.0.1:1071:1071 localhost/diplomka-fuji:4.0.1
```

Keď je dostupné lokálne API, nastav prihlasovacie údaje predvoleného účtu v obraze. Prvý príkaz evaluácie spracuje tri záznamy z PANGAEA a druhý pokračuje celou vzorkou. [Lokálne API](http://127.0.0.1:1071/fuji/api/v1/ui/) · [Konfigurácia účtu F-UJI](https://github.com/pangaea-data-publisher/fuji/blob/master/fuji_server/config/users.py)

```sh
export FUJI_USERNAME=marvel FUJI_PASSWORD=wonderwoman
python3 evaluation/run.py --tool fuji --repository pangaea --limit 3
python3 evaluation/run.py --tool fuji
```

Pre inú inštanciu nastav jej prihlasovacie údaje a celú adresu koncového bodu `/evaluate` cez `FUJI_URL` alebo `--fuji-url`. Voľby `--repository`, `--limit`, `--workers`, `--data-dir` a `--results-dir` fungujú pre oba nástroje. Pri vlastnej vzorke ulož súbory `*_fuji.txt` do rovnakého `--data-dir` ako pôvodné zoznamy. Pri priamych odkazoch na stránky OpenNeuro skript zapne vykresľovanie JavaScriptu. Voľba `--fuji-headless` ho zapne pre celý beh. Predvolený časový limit požiadavky je 180 sekúnd a dá sa nastaviť cez `--fuji-timeout`.

Každý dokončený záznam sa uloží do `evaluation/results-fuji-inputs/<repozitár>/id_<identifikátor>.json`. Ďalšie spustenie ho preskočí a zopakuje chýbajúce záznamy. `sourceUrl` obsahuje presnú hodnotu odoslanú do F-UJI a pole `fuji` obsahuje úplnú odpoveď API vrátane `resolved_url`, `software_version`, `metric_version`, `summary` a `results`. Pri zmene zoznamu, inštancie F-UJI alebo voľby `--fuji-headless` použi vlastný `--results-dir`, aby boli nastavenia každého behu konzistentné.

Na porovnanie s Metadata Checkerom spoj výstupy podľa dvojice `repository` a `identifier`. Skóre nájditeľnosti F-UJI je v `fuji.summary.score_percent.F`. Pri porovnaní jednotlivých kritérií použi `metric_identifier` a `test_status` v `fuji.results`. `fuji.resolved_url` a `fuji.harvested_metadata` ukazujú, kam F-UJI dospel a aké zdroje metadát našiel.

### Opakované hodnotenie GBIF a OpenNeuro

V `data/gbif_fuji.txt` je 117 DOI s verejnými metadátami v DataCite, ktoré vedú na rovnaké UUID v GBIF. V `data/openneuro_fuji.txt` je 12 stránok presných verzií snapshotov. Zvyšok zoznamov vychádza z adries použitých v pôvodnom behu. Súbor `fuji-inputs-gbif-openneuro.json` zaznamenáva zmeny overené 9. decembra 2026. [Verejné API DataCite](https://support.datacite.org/docs/rest-api) · [Verzie datasetov OpenNeuro](https://docs.openneuro.org/user_guide.html#dataset-versions)

Z koreňa projektu spusti oba repozitáre s vlastným výstupným priečinkom.

```sh
FUJI_USERNAME=marvel FUJI_PASSWORD=wonderwoman \
  python3 evaluation/run.py --tool fuji --repository gbif openneuro \
  --results-dir evaluation/results-fuji-gbif-openneuro
```

Na doplnenie chýbajúcich hodnotení v pôvodnom priečinku použi `--results-dir evaluation/results-fuji`. Existujúce súbory v ňom dávka preskočí podľa pôvodného identifikátora.

### Tempo požiadaviek a HTTP 429

Konfigurácia F-UJI 4.0.1 uvádza 100 požiadaviek za minútu. Zapojenie serverového limitu je v tejto verzii zakomentované. Repozitáre a služby, ktoré F-UJI kontaktuje, uplatňujú vlastné limity. [Konfigurácia F-UJI](https://github.com/pangaea-data-publisher/fuji/blob/v4.0.1/fuji_server/config/server.ini#L16) · [Štart F-UJI](https://github.com/pangaea-data-publisher/fuji/blob/v4.0.1/fuji_server/__main__.py#L42-L54) · [Limity DataCite](https://support.datacite.org/docs/rate-limit)

Dávka predvolene začína najviac **10 hodnotení za minútu**, s odstupom aspoň šesť sekúnd medzi požiadavkami. `--fuji-requests-per-minute` mení tempo celej dávky. `--workers` určuje maximálny počet rozpracovaných záznamov. Pri predvolenom tempe zaberie odoslanie 2 400 požiadaviek približne štyri hodiny, ku ktorým sa môže pridať čakanie na odpovede a opakovania.

Pri HTTP 429 počkajú všetky vlákna pred začatím ďalšej požiadavky. Čakanie sa pri opakovanej chybe predlžuje od 30 sekúnd a rešpektuje dlhší čas z hlavičky `Retry-After`, ak ju API vráti. Skript reaguje aj na 429 od zdroja metadát, ak ho F-UJI uvedie v diagnostike konkrétneho hodnotenia. Ak záznam nedokončí ani piaty pokus, skript vypíše chybu a záznam ostane na spracovanie pri ďalšom spustení.

## Lokálny prehliadač výsledkov

Z koreňa projektu `diplomka` spusti prehliadač a otvor jeho [lokálnu adresu](http://127.0.0.1:8765/).

```sh
python3 evaluation/visualize.py
```

Prehliadač automaticky načíta výsledky všetkých repozitárov. Pre Metadata Checker vyhľadáva `evaluation/results/<repozitár>/` aj `evaluation/<repozitár>/`. Pre F-UJI použije `evaluation/results-fuji-inputs/`, ak obsahuje uložené výsledky, inak použije `evaluation/results-fuji/`. Vlastné priečinky môžeš zadať cez `--results-dir` a `--fuji-results-dir`. Tlačidlo **Obnoviť** načíta aj výsledky dokončené počas prezerania. Preskočené nečitateľné súbory majú pri prehľade uvedený dôvod.

Každý nástroj má spoločný súhrn a pod ním grafy za jednotlivé repozitáre. Prvý graf Metadata Checkera zobrazuje počty PASS, FAIL, UNSURE a N/A (`NOT_APPLICABLE`) pre každú kontrolu z `checks.recordLevel`. Prvý graf F-UJI počíta verdikty PASS a FAIL z poľa `test_status` každej metriky v `fuji.results`. Druhý graf počíta všetky verdikty v danom súhrne vrátane kategórie **Chýba** pre chýbajúce kontroly či metriky. Podiel PASS sa počíta z verdiktov PASS a FAIL. Ukazovateľ **Jednoznačné výsledky** udáva ich podiel zo všetkých výsledkov.

Kliknutím na kontrolu alebo metriku v skupinovom grafe otvoríš zoznam záznamov a detail vybraného výsledku s odkazom na úplný JSON.

Sekcia **Porovnanie s F-UJI** spája záznamy oboch nástrojov podľa dvojice `repository` a `identifier`. Priradenia ku kontrolám číta z `fujiCounterparts` v katalógu Metadata Checkera. Každú priradenú metriku dostupnú vo výsledkoch F-UJI zobrazuje ako samostatnú dvojicu s kontrolou. Pri duplicitnej kombinácii repozitára a ID v jednom z nástrojov sa záznam z porovnania vynechá.

Prvý porovnávací graf ukazuje počty jednotlivých verdiktov oboch nástrojov na spoločnej vzorke. Druhý počíta kombinácie verdiktov po záznamoch. Kombinácie PASS a FAIL sa zobrazujú v poradí Metadata Checker / F-UJI. **Iná kombinácia** zahŕňa prípady, kde aspoň jeden nástroj vrátil iný stav alebo kde kontrola či metrika v zázname chýba. Kontroly a priradené metriky môžu mať odlišné pravidlá hodnotenia.

### Ručné overenie pre diplomovú prácu

V ponuke **Export CSV** v súhrne Metadata Checkera alebo pri konkrétnom repozitári stiahni z toho istého načítania oba súbory. **Vzorka na slepé hodnotenie** vyberie pre každú kontrolu a repozitár najviac 10 náhodných záznamov bez opakovania. Výber je pri rovnakých vstupných súboroch reprodukovateľný. Podľa zdrojových metadát a pravidla vyplň `manual_status`, prípadné zdôvodnenie ulož do `note`. Potom spoj vzorku s exportom **Všetky verdikty** cez `repository`, `file` a `check_id`. Pre každú kontrolu uveď počet posúdených prípadov a tabuľku ručných a automatických verdiktov. Pri rozbore nezhôd rozlíš nesprávny PASS, nesprávny FAIL a nerozhodnuté prípady.

## Výber vzorky

Výber prebehol 1. decembra 2026 samostatne pre každý repozitár, bez opakovania identifikátorov. Vstupom pre opakovanie experimentu sú uložené súbory v `data/`. Skripty v `sampling/` dokumentujú žrebovanie. Ich opätovné spustenie môže zmeniť vzorku, keďže verejné katalógy sa priebežne menia.

| Repozitár | Z čoho sa žrebovalo | Zdroj |
|---|---|---|
| CERN Open Data | Záznamy z celého indexu 66 100 datasetov. Náhodné číselné ID sa prijalo, iba ak index potvrdil typ Dataset. | [CERN Open Data API](https://opendata.cern.ch/api/records) |
| ENA | Náhodné pozície v dennom indexe ENA Study s 1 114 352 štúdiami. Štvrťroky zverejnenia umožnili načítať vyžrebované pozície. Súčet veľkostí skupín sa zhodoval s celkovým počtom a všetkých 200 identifikátorov potvrdilo natívne ENA Portal API. | [EBI Search – ENA Study](https://www.ebi.ac.uk/ebisearch/ws/rest/project), [ENA Portal API](https://www.ebi.ac.uk/ena/portal/api/) |
| GBIF | Náhodné pozície v registri 125 743 datasetov. | [GBIF Registry API](https://api.gbif.org/v1/dataset?limit=1) |
| MAST | Náhodné celé čísla od 1 po najvyššie pridelené `obsid` (455 690 224). Prijali sa identifikátory s práve jedným pozorovaním v tabuľke `dbo.obspointing`. | [MAST CAOM TAP](https://mast.stsci.edu/vo-tap/api/v0.1/caom/) |
| MDposit | Všetkých 15 330 publikovaných projektov v globálnom katalógu. | [MDposit API](https://mdposit.mddbr.eu/api/rest/v2/projects?limit=1) |
| MetaboLights | Zoznam 3 750 verejných štúdií. | [MetaboLights Studies API](https://www.ebi.ac.uk/metabolights/ws/studies) |
| NOMAD Central | Náhodné pozície medzi 19 426 003 verejnými položkami. Časové intervaly a stránkovanie umožnili dohľadať pozície v indexe. | [NOMAD API](https://nomad-lab.eu/prod/v1/api/v1/entries?owner=public&page_size=1) |
| Open Context | Náhodné pozície medzi 2 167 581 archeologickými záznamami typu `subjects`. | [Open Context Search API](https://opencontext.org/query/.json?type=subjects&rows=1) |
| OpenML | 7 129 aktívnych verzií datasetov s vlastným `data_id`. | [OpenML Data API](https://openml.org/api/v1/json/data/list/status/active/limit/1) |
| OpenNeuro | 1 893 verejných datasetov s dostupnou najnovšou publikovanou verziou podporovanou adaptérom. ID obsahuje aj verziu snapshotu použitého pri žrebovaní. | [OpenNeuro GraphQL](https://openneuro.org/crn/graphql) |
| PANGAEA | 438 263 rôznych identifikátorov datasetov zo všetkých 15 máp lokality PANGAEA. | [PANGAEA sitemap](https://doi.pangaea.de/sitemap.xml) |
| Zenodo | Náhodné čísla od 1 do 25 000 000, prijaté po overení vo verejnom indexe s `allversions=true`. Výber zahŕňa všetky typy záznamov aj staršie verzie. | [Zenodo Records API](https://zenodo.org/api/records?size=1&allversions=true) |

Generátor používa pevný seed odvodený z dátumu a názvu repozitára. Nové žrebovanie aj jeho výstupy možno uložiť oddelene od pôvodného experimentu.

```sh
python3 evaluation/sample.py --data-dir /tmp/evaluation-new-sample
python3 evaluation/run.py --data-dir /tmp/evaluation-new-sample --results-dir /tmp/evaluation-new-results
```
