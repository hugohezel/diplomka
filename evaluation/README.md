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

Pri dočasnej chybe načítania, napríklad HTTP 429, skript skúsi záznam načítať najviac trikrát. Ak hodnotenie záznamu zlyhá, skript vypíše jeho identifikátor a dôvod chyby, pokračuje ďalšími záznamami a na konci dávky vráti kód 1. Stav konkrétnej kontroly, napríklad `FAIL`, `UNSURE` alebo `ERROR`, sa uchová ako výsledok aj v dokončenom zázname.

## Lokálny prehliadač výsledkov

Z koreňa projektu `diplomka` spusti prehliadač a otvor jeho [lokálnu adresu](http://127.0.0.1:8765/).

```sh
python3 evaluation/visualize.py
```

Po výbere repozitára prehliadač načíta uložené JSON súbory. Vyhľadáva priečinky `evaluation/results/<repozitár>/` aj `evaluation/<repozitár>/`. Iný beh môžeš otvoriť cez `--results-dir /cesta/k/vysledkom`. Tlačidlo **Obnoviť** pridá výsledky dokončené počas prezerania. Preskočené nečitateľné súbory majú pri prehľade uvedený dôvod.

Stĺpce porovnávajú absolútne počty PASS a FAIL pre 26 kontrol z `checks.recordLevel`. Podiel PASS sa počíta medzi jednoznačnými verdiktmi. Ukazovateľ **Jednoznačné výsledky** udáva ich podiel zo všetkých kombinácií záznamu a kontroly. Chýbajúca kontrola má vlastný stav.

Každá kontrola má aj vlastný bodový graf. Jej verdikt určuje riadok. Vodorovná poloha vyjadruje podiel PASS medzi ostatnými jednoznačnými verdiktmi toho istého záznamu. Body spájajú záznamy v pásmach po 10 percentuálnych bodoch, posledné pásmo zahŕňa aj 100 %. Stĺpec ∅ sa zobrazí, keď sa podiel nedá vypočítať. Klikni napríklad na FAIL v pravom okraji grafu. V detaile nájdeš presný zlomok, vysvetlenie, ukážku dôkazov, kroky a úplný pôvodný JSON.

### Ručné overenie pre diplomovú prácu

V ponuke **Export CSV** stiahni z toho istého načítania oba súbory. **Vzorka na slepé hodnotenie** vyberie pre každú kontrolu najviac 10 náhodných záznamov bez opakovania. Výber je pri rovnakých vstupných súboroch reprodukovateľný. Podľa zdrojových metadát a pravidla vyplň `manual_status`, prípadné zdôvodnenie ulož do `note`. Potom spoj vzorku s exportom **Všetky verdikty** cez `repository`, `file` a `check_id`. Pre každú kontrolu uveď počet posúdených prípadov a tabuľku ručných a automatických verdiktov. Pri rozbore nezhôd rozlíš nesprávny PASS, nesprávny FAIL a nerozhodnuté prípady. Odľahlé body z grafu sa hodia na doplňujúci kvalitatívny rozbor.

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
