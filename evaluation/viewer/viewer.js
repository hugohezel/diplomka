import { analyze, label, number, rate, reviewCsv } from "./report.js";
import { barChart, element, scatterPlot } from "./charts.js";

const byId = id => document.getElementById(id);
const repository = byId("repository");
const dialog = byId("inspector");
let catalogue = [], repositories = [];
let report, loading, detailRequest;
let activeCheck, caseRows = [], selectedRow;

function api(path, params) {
  return `/api/${path}?${new URLSearchParams(params)}`;
}

async function readJson(url, signal) {
  const response = await fetch(url, { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function renderReport() {
  const { checks, records, totals, statuses } = report;
  const passed = totals.get("PASS") || 0;
  const decided = passed + (totals.get("FAIL") || 0);
  const total = records.length * checks.length;
  byId("record-count").textContent = number.format(records.length);
  byId("check-count").textContent = `${checks.length} kontrol na záznam`;
  byId("pass-rate").textContent = rate(passed, decided);
  byId("pass-base").textContent = `${number.format(passed)} PASS z ${number.format(decided)} jednoznačných`;
  byId("decision-rate").textContent = rate(decided, total);
  byId("decision-base").textContent = `${number.format(decided)} PASS alebo FAIL z ${number.format(total)} výsledkov`;
  byId("other-counts").textContent = statuses.filter(s => s !== "PASS" && s !== "FAIL")
    .map(s => `${label(s)} ${number.format(totals.get(s))}`).join("  ·  ");
  byId("bars").replaceChildren(barChart(report, openCases));
  byId("plots").replaceChildren(...checks.map(check => scatterPlot(check, report, openCases)));
  byId("no-score-note").hidden = !report.hasUnscored;
  byId("jump").replaceChildren(new Option("Vybrať kontrolu", ""),
    ...checks.map(check => new Option(`${check.id} · ${check.title}`, check.id)));
}

async function loadResults(discover = false) {
  loading?.abort();
  loading = new AbortController();
  const { signal } = loading;
  if (dialog.open) dialog.close();
  report = null;
  byId("dashboard").hidden = true;
  byId("warnings").hidden = true;
  byId("export").hidden = true;
  byId("export").open = false;
  const state = byId("load-state");
  state.hidden = false;
  state.textContent = "Načítavam výsledky…";
  try {
    if (discover) {
      const index = await readJson("/api/repositories", signal);
      const previous = repository.value;
      catalogue = index.checks;
      repositories = index.repositories;
      repository.replaceChildren(...repositories.map(repo => new Option(repo.name, repo.id)));
      if (repositories.some(repo => repo.id === previous)) repository.value = previous;
      repository.disabled = !repositories.length;
    }
    const repo = repositories.find(item => item.id === repository.value);
    byId("path").textContent = repo?.path || "";
    if (!repo) {
      state.textContent = "Nenašiel sa žiadny repozitár s výsledkami. Po uložení výsledkov použi Obnoviť.";
      return;
    }
    const { records, skipped, audit } = await readJson(api("results", { repository: repo.id }), signal);
    if (skipped.length) {
      const warnings = byId("warnings");
      warnings.querySelector("summary").textContent = `Preskočené súbory (${skipped.length})`;
      warnings.querySelector("ul").replaceChildren(...skipped.map(item => element("li", `${item.file} · ${item.reason}`)));
      warnings.hidden = false;
    }
    if (!records.length) {
      state.textContent = "V tomto repozitári nie sú žiadne čitateľné výsledky evaluácie.";
      return;
    }
    report = { ...analyze(catalogue, records), repo, records, audit };
    renderReport();
    byId("dashboard").hidden = false;
    byId("export").hidden = false;
    state.hidden = true;
  } catch (error) {
    if (!signal.aborted) state.textContent = `Výsledky sa nepodarilo načítať. ${error.message}`;
  }
}

function openCases(check, rows = check.rows, caption = "Všetky výsledky kontroly") {
  activeCheck = check;
  caseRows = rows;
  selectedRow = null;
  byId("case-code").textContent = check.id;
  byId("case-title").textContent = check.title;
  byId("case-question").textContent = check.question;
  byId("case-scope").textContent = caption;
  byId("show-all").hidden = rows === check.rows;
  byId("search").value = "";
  if (!dialog.open) dialog.showModal();
  renderCaseList();
}

function renderCaseList() {
  const search = byId("search").value.trim().toLowerCase();
  const rows = caseRows.filter(row => row.record.identifier.toLowerCase().includes(search));
  byId("case-count").textContent = number.format(rows.length);
  const list = byId("case-list");
  const buttons = rows.map(row => {
    const button = element("button", null, "case-row");
    button.append(element("span", row.record.identifier, "case-id"),
      element("small", `${label(row.status)} · ${rate(row.otherPassed, row.otherDecided)}`));
    button.setAttribute("aria-pressed", String(row === selectedRow));
    button.addEventListener("click", () => inspectRow(row, button));
    return button;
  });
  list.replaceChildren(...buttons);
  list.scrollTop = 0;
  if (!rows.length) {
    selectedRow = null;
    detailRequest?.abort();
    byId("record-detail").textContent = "Žiadny záznam nezodpovedá vyhľadávaniu.";
  } else if (!rows.includes(selectedRow)) {
    inspectRow(rows[0], buttons[0]);
  }
}

function link(text, href) {
  const a = element("a", text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function disclosure(title, content) {
  const details = element("details", null, "disclosure");
  details.append(element("summary", title), content);
  return details;
}

async function inspectRow(row, button) {
  detailRequest?.abort();
  detailRequest = new AbortController();
  const { signal } = detailRequest;
  selectedRow = row;
  byId("case-list").querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-pressed", "true");
  const { record, status, otherPassed, otherDecided } = row;
  const params = { repository: report.repo.id, file: record.file };
  const pane = byId("record-detail");
  const badge = element("span", label(status), "verdict");
  badge.dataset.status = status;
  const links = element("div", null, "record-links");
  if (/^https?:\/\//i.test(record.sourceUrl)) links.append(link("Zdrojové metadáta ↗", record.sourceUrl));
  links.append(link("Úplný JSON ↗", api("file", params)));
  const score = element("p", otherDecided
    ? `V ostatných rozhodnutých kontrolách má záznam ${otherPassed}/${otherDecided} PASS (${rate(otherPassed, otherDecided)}).`
    : "V ostatných kontrolách chýba jednoznačný verdikt.");
  const content = element("div", "Načítavam dôkazy…");
  pane.replaceChildren(badge, element("h3", record.identifier), score, links, content);
  pane.scrollTop = 0;
  try {
    const detail = await readJson(api("check", { ...params, check: activeCheck.id }), signal);
    const summary = element("p", detail.summary || "V súbore nie je uložené vysvetlenie tejto kontroly.", "explanation");
    content.replaceChildren(summary);
    const first = detail.evidence[0];
    const reason = first?.reason || first?.message;
    if (first?.status === status && reason && reason !== detail.summary) {
      content.append(element("blockquote", reason));
    }
    if (detail.passRule) content.append(disclosure("Pravidlo kontroly", element("p", detail.passRule)));
    if (detail.evidenceCount) {
      const count = detail.evidence.length === detail.evidenceCount ? detail.evidenceCount : `${detail.evidence.length} z ${detail.evidenceCount}`;
      const evidence = element("pre", JSON.stringify(detail.evidence, null, 2));
      content.append(disclosure(`Dôkazy (${count})`, evidence));
    }
    if (detail.steps.length) {
      const steps = element("ol");
      steps.append(...detail.steps.map(step => element("li", step)));
      content.append(disclosure(`Kroky kontroly (${detail.steps.length})`, steps));
    }
    const provenance = [detail.version, detail.evaluatedAt, record.file].filter(Boolean).join(" · ");
    content.append(element("p", provenance, "provenance"));
  } catch (error) {
    if (!signal.aborted) content.textContent = `Dôkazy sa nepodarilo načítať. ${error.message}`;
  }
}

function downloadCsv(blind) {
  const csv = reviewCsv(report, blind);
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv, "\r\n"], { type: "text/csv;charset=utf-8" }));
  const download = element("a");
  download.href = url;
  download.download = `${report.repo.id.split("/").at(-1)}-${blind ? "manual-audit" : "results"}.csv`;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId("export").open = false;
}

repository.addEventListener("change", () => loadResults());
byId("refresh").addEventListener("click", () => loadResults(true));
byId("jump").addEventListener("change", event => {
  const card = byId(`plot-${event.target.value}`);
  if (card) card.querySelector("button").focus();
  event.target.value = "";
});
byId("export-all").addEventListener("click", () => downloadCsv(false));
byId("export-audit").addEventListener("click", () => downloadCsv(true));
byId("show-all").addEventListener("click", () => openCases(activeCheck));
byId("search").addEventListener("input", renderCaseList);
byId("close").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", () => detailRequest?.abort());
loadResults(true);
