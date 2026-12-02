# Metadata Checker User Manual

Metadata Checker helps you assess whether a researcher can find your dataset and tell what it contains. Enter a dataset identifier to check its repository record, inspect the metadata behind each result, and see whether OpenAIRE and OpenAlex can find the dataset by DOI.

## Check your first dataset

1. With the local server running, open [Metadata Checker](http://localhost:8080/).
2. Enter `MD-A00C4E` in the **Enter a DOI, record URL or accession** field and select **Check** or press **Enter**. The MDposit record appears in **Raw response**, and the results appear below the input as the checks finish.
3. When **G2 Identifying title** becomes available, select it and open **G2.1**.
4. Under **Mapped fields**, select `metadata.NAME`. The **Raw response** panel highlights the project title, which ends with `Control lipid bilayer with no protein embedded`. This record passes **G2.1** because its title contains more than a placeholder such as `Untitled`. The next check, **G2.2**, asks whether the title gives readers a detail that helps them identify the dataset. [View the MDposit source record](https://mdposit.mddbr.eu/api/rest/v2/projects/MD-A00C4E).

## Use your own dataset

Enter one record at a time. Metadata Checker identifies the repository from the reference you provide.

| Input | Example |
|---|---|
| Dataset DOI | `10.5281/zenodo.1319069` |
| DOI link | `https://doi.org/10.5281/zenodo.1319069` |
| Repository record URL | `https://zenodo.org/records/1319069` |
| Repository accession | `MD-A00C4E` for an MDposit project or `MTBLS1` for a MetaboLights study |
| Numeric ID with a repository prefix | `openml:61` for OpenML dataset 61 |

Use a prefix or a full record URL for numeric IDs. For example, several repositories recognize `61`, while `openml:61` identifies a single record.

Metadata Checker supports CERN Open Data, ENA, GBIF, MAST, MDposit, MetaboLights, NOMAD Central, Open Context, OpenML, OpenNeuro, PANGAEA, and Zenodo.

## Read the score

**All checks** shows how many applicable record-level checks passed. For example, `18 / 24 PASS` means that 18 of the 24 applicable checks passed. The other two checks in the catalogue of 26 did not apply. The count updates during evaluation, so wait for the run to finish before using the total.

| Status | Meaning |
|---|---|
| `PASS` | The record meets the condition stated in the check. |
| `FAIL` | The record does not meet the condition. Open the finding to see which value is missing or why a supplied value failed. |
| `UNSURE` | The checker could not reach a decision. The evidence may be incomplete or ambiguous, or a required lookup or large language model (LLM) may be unavailable. |
| `NOT_APPLICABLE` | The check is excluded from the score. For example, a complete metadata record with no contributor identifiers has no such identifiers to verify. |
| `ERROR` | A technical problem interrupted the check. Read the message before retrying. |

## Find the check you need

| Group | What you can find out |
|---|---|
| **G1 — Dataset identity and metadata binding** | Is the identifier valid, and does the returned record match the dataset or version you requested? |
| **G2 — Identifying title** | Does the title give readers a way to distinguish this dataset from others? |
| **G3 — Informative description** | Does the description explain what the data contain and add a fact beyond the title? |
| **G4 — Subject terms and vocabularies** | Are the subject terms relevant and searchable? Do controlled terms match their vocabulary entries? |
| **G5 — Scientific content and data representation** | Can readers identify the kind of data, how they are represented, and the file formats? |
| **G6 — Actors, institutional origin and dates** | Who contributed, in what role, and through which institution? When was the record published or updated? |
| **G7 — Entities, variables and coverage** | What was studied or measured? Which places and time periods do the data cover? |
| **G8 — How the data were produced** | Which methods produced the data, and which parts of the dataset do they apply to? |
| **G9 — Relationships to other research objects** | Which objects does the record link to, what do the relationships mean, and can the links be resolved? |

## Inspect a finding and act on it

Each group button becomes available when its checks finish. Select a group and open a question to read its findings. Under **Mapped fields**, select a field to highlight its value in **Raw response**. A greyed-out field means the repository did not return that field for this record.

An **LLM** badge marks a check that can use a language model to interpret text. When **Supporting evidence** appears, it quotes the passage used for the finding.

For example, if **G3.2** fails because your description repeats the title, add a fact about the data to the description in the source repository. For a measurement dataset, a sentence such as “The table records sepal and petal lengths and widths in centimetres” tells readers which quantities they can analyse and in what units. Once the repository shows your edit, enter the same identifier and select **Check** again.

## Check whether the dataset is indexed

Select **Aggregators**, then open **Discoverable in OpenAIRE** or **Discoverable in OpenAlex**. **Lookup input** shows the DOI used for the lookup.

| Status | Meaning for this lookup |
|---|---|
| `PASS` | The service returned a matching record for the DOI. |
| `FAIL` | The service found no match, or the dataset had no DOI to look up. The message identifies which case applies. |
| `ERROR` | The checker could not complete the lookup. |

Select **Lookup source**, when available, to inspect the service response. The two aggregator results are reported separately from the **All checks** score.

## Troubleshooting

| What you see | What to do |
|---|---|
| The reference matches several repositories. | Add the repository prefix or paste the full record URL. |
| The checker cannot identify the repository. | Open the dataset’s page in a supported repository and copy its record URL or DOI. |
| The connection ends before all results arrive. | Select **Check** again to start a complete evaluation. |
| A repository or DOI service is temporarily unavailable. | Retry the same reference when the service is available again. |
