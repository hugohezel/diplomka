const form = document.getElementById("record-form");
const referenceInput = document.getElementById("record-reference");
const submitButton = document.getElementById("submit-button");
const statusOutput = document.getElementById("status");
const repositoryOutputLabel = document.getElementById("repository-output-label");
const repositoryOutput = document.getElementById("repository-output");
const recordOutput = document.getElementById("record-checks-output");
const aggregatorOutput = document.getElementById("aggregator-checks-output");
const scoresOutput = document.getElementById("scores-output");
let previewCatalogue;
let currentChecks = [];
let currentGroups = [];
let currentAggregators = [];
let rawFields = [];
const rawPointers = new Map();
const mappedMatches = new Map();
let highlightedFields = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusBadge(status) {
  if (!status) return document.createTextNode("");
  if (status === "RUNNING") {
    const spinner = element("span", "check-spinner");
    spinner.setAttribute("role", "status");
    spinner.setAttribute("aria-label", "Check in progress");
    spinner.title = "Check in progress";
    return spinner;
  }
  return element("span", `check-${status.toLowerCase()}`, `[${status}]`);
}

function hasFujiOverlap(check) {
  return Boolean(check.fujiOverlap || check.duplicateOf?.length);
}

function renderScores(checks, evaluated = false) {
  scoresOutput.replaceChildren();
  const buckets = [
    ["Own checks", checks.filter((check) => !hasFujiOverlap(check))],
    ["F-UJI overlap", checks.filter(hasFujiOverlap)],
    ["All checks", checks],
  ];
  buckets.forEach(([label, items]) => {
    const applicable = items.filter((check) => check.status !== "NOT_APPLICABLE");
    const passed = applicable.filter((check) => check.status === "PASS").length;
    const score = evaluated ? `${passed} / ${applicable.length} PASS` : `— / ${items.length} PASS`;
    const card = element("article", "score-card");
    card.append(element("h3", "score-label", label), element("p", "score-value", score));
    scoresOutput.append(card);
  });
}

function fact(list, label, content) {
  list.append(element("dt", null, label), content);
}

function fieldLink(path, pointer = false) {
  const entry = pointer && rawPointers.get(path);
  const label = entry ? entry.path.map((key, index) => {
    if (typeof key === "number") return `[${key}]`;
    if (!key || /[.\[\]]/.test(key)) return `[${JSON.stringify(key)}]`;
    return index ? "." + key : key;
  }).join("") : path;
  const button = element("button", "mapped-field-link", label || "Whole record");
  button.type = "button";
  button.dataset.path = path;
  if (pointer) button.dataset.pointer = "true";
  button.setAttribute("aria-controls", "repository-output");
  setFieldAvailability(button);
  button.addEventListener("click", () => highlightMappedField(path, pointer));
  return button;
}

function renderMappedFields(check) {
  const description = element("dd");
  if (!check.mappedFields) {
    description.textContent = "Load a record to see its repository fields.";
    return description;
  }
  const bindings = new Map();
  const addPaths = (binding, paths) => {
    if (!bindings.has(binding)) bindings.set(binding, new Set());
    paths.forEach((path) => bindings.get(binding).add(path));
  };
  check.mappedFields.forEach(({binding, paths, slots}) => {
    if (check.testId === "G1.1") {
      if (!slots) addPaths("Values", paths);
      else if (slots.value !== undefined) addPaths("Values", [slots.value]);
      if (slots?.scheme !== undefined) addPaths("Declared namespace", [slots.scheme]);
    } else {
      addPaths(binding.replaceAll("_", " "), paths);
    }
  });
  if (!bindings.size) description.textContent = "No native fields are mapped.";
  bindings.forEach((paths, binding) => {
    const line = element("span", "mapped-field");
    if (bindings.size > 1) line.append(element("span", "binding-name", binding), " ");
    [...paths].forEach((path, index) => {
      if (index) line.append(", ");
      line.append(fieldLink(path));
    });
    description.append(line);
  });
  return description;
}

function renderFinding(finding) {
  const item = element("li", "check-finding");
  const heading = element("div", "finding-heading");
  heading.append(statusBadge(finding.status));
  if (finding.value) heading.append(element("strong", "finding-value", finding.value));
  if (rawPointers.has(finding.path)) heading.append(fieldLink(finding.path, true));
  item.append(heading);
  const facts = element("dl", "finding-facts");
  finding.facts.forEach(({label, text, rule, path}) => {
    const description = element("dd", null, text);
    if (rule) description.append(" Expected format ", element("code", null, rule));
    if (path !== finding.path && rawPointers.has(path)) description.append(" ", fieldLink(path, true));
    fact(facts, label, description);
  });
  item.append(facts);
  (finding.quotes || []).forEach(({path, quote}) => {
    if (finding.value === quote && finding.path === path) return;
    const evidence = element("p", "finding-quote");
    evidence.append(element("q", null, quote));
    if (rawPointers.has(path)) evidence.append(" ", fieldLink(path, true));
    item.append(evidence);
  });
  return item;
}

function renderCheck(check) {
  const article = element("article", "individual-check");
  article.dataset.checkId = check.testId;
  article.setAttribute("aria-busy", String(check.status === "RUNNING"));
  const heading = element("h4", "check-title");
  const title = element("span", "check-question");
  title.append(statusBadge(check.status), ` ${check.testId} ${check.question || check.label}`);
  heading.append(title);
  if (hasFujiOverlap(check)) {
    const badge = element("span", "fuji-badge", "F-UJI");
    badge.title = check.fujiOverlap || `Equivalent to ${check.duplicateOf.join(", ")}`;
    heading.append(badge);
  }
  const facts = element("dl", "check-facts");
  fact(facts, check.testId === "G1.1" ? "Identifier fields" : "Mapped fields", renderMappedFields(check));
  article.append(heading, facts);
  const summary = check.explanation?.summary || check.message;
  const items = check.explanation?.items || [];
  if (summary && !(items.length === 1 && items[0].facts.some((fact) => fact.text === summary))) {
    article.append(element("p", check.status === "ERROR" ? "error" : "check-reason", summary));
  }
  if (items.length) {
    const list = element("ul", "check-findings");
    items.forEach((item) => list.append(renderFinding(item)));
    article.append(list);
  }
  return article;
}

function groupStatus(checks) {
  if (checks.some((check) => check.status === "RUNNING")) return "RUNNING";
  if (checks.some((check) => check.status === "ERROR")) return "ERROR";
  if (!checks.length || checks.some((check) => !check.status)) return undefined;
  const active = checks.filter((check) => check.status !== "NOT_APPLICABLE");
  if (!active.length) return "NOT_APPLICABLE";
  if (active.some((check) => check.status === "FAIL")) return "FAIL";
  return active.every((check) => check.status === "PASS") ? "PASS" : "UNSURE";
}

function renderGroupSummary(group, checks) {
  const summary = element("summary");
  summary.append(statusBadge(group.status ?? groupStatus(checks)),
    element("span", null, `${group.group || group.id} ${group.label || group.title}`),
    element("span", "group-count", `${checks.length} checks · ${checks.filter((check) => check.status === "PASS").length} PASS`));
  return summary;
}

function renderGroups(output, checks, groups) {
  const openGroups = new Map([...output.querySelectorAll(".check-group")].map((group) => [group.dataset.group, group.open]));
  output.replaceChildren();
  const controls = element("div", "check-controls");
  [["Expand groups", true], ["Collapse groups", false]].forEach(([label, open]) => {
    const button = element("button", null, label);
    button.type = "button";
    button.addEventListener("click", () => output.querySelectorAll(".check-group").forEach((group) => { group.open = open; }));
    controls.append(button);
  });
  output.append(controls);
  groups.forEach((group) => {
    const id = group.group || group.id;
    const items = checks.filter((check) => check.group === id);
    const section = element("details", "check-group");
    section.dataset.group = id;
    section.open = openGroups.get(id) ?? false;
    const summary = renderGroupSummary(group, items);
    const body = element("div", "group-checks");
    items.forEach((check) => body.append(renderCheck(check)));
    section.append(summary, body);
    output.append(section);
  });
}

function renderAggregators(checks) {
  aggregatorOutput.replaceChildren();
  checks.forEach((check) => {
    const article = element("article", "individual-check");
    article.setAttribute("aria-busy", String(check.status === "RUNNING"));
    const title = element("h4", "check-title");
    title.append(statusBadge(check.status), ` ${check.label}`);
    article.append(title);
    if (check.message) article.append(element("p", null, check.message));
    article.append(element("p", null, `DOI: ${check.doi || "Unavailable"}`));
    if (check.sourceUrl) {
      try {
        const url = new URL(check.sourceUrl);
        if (["http:", "https:"].includes(url.protocol)) {
          const link = element("a", null, "Lookup source");
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          article.append(link);
        }
      } catch { /* A malformed source is displayed through the result, never executed. */ }
    }
    aggregatorOutput.append(article);
  });
}

function pendingChecks(catalogue) {
  currentChecks = catalogue?.checks.map((check) => ({...check})) || [];
  currentGroups = catalogue?.groups || [];
  if (!catalogue) {
    scoresOutput.replaceChildren();
    recordOutput.replaceChildren();
    return;
  }
  renderScores(currentChecks);
  renderGroups(recordOutput, currentChecks, currentGroups);
}

function updateGroupSummaries() {
  recordOutput.querySelectorAll(".check-group").forEach((section) => {
    const group = currentGroups.find((item) => (item.group || item.id) === section.dataset.group);
    const checks = currentChecks.filter((check) => check.group === section.dataset.group);
    const summary = section.querySelector("summary");
    summary.replaceChildren(...renderGroupSummary(group, checks).childNodes);
  });
}

function updateCheck(check) {
  const index = currentChecks.findIndex((item) => item.testId === check.testId);
  if (index < 0) throw new Error("The stream returned a check outside the loaded catalogue.");
  currentChecks[index] = {...currentChecks[index], ...check};
  const article = [...recordOutput.querySelectorAll(".individual-check")].find((node) => node.dataset.checkId === check.testId);
  article.replaceWith(renderCheck(currentChecks[index]));
  updateGroupSummaries();
  renderScores(currentChecks, currentChecks.some((item) => item.status && item.status !== "RUNNING"));
}

function updateAggregator(check) {
  const index = currentAggregators.findIndex((item) => item.label === check.label);
  if (index < 0) currentAggregators.push(check);
  else currentAggregators[index] = check;
  renderAggregators(currentAggregators);
}

function clearRepositoryResponse() {
  rawFields = [];
  rawPointers.clear();
  mappedMatches.clear();
  highlightedFields = [];
  repositoryOutputLabel.textContent = "Raw response";
  repositoryOutput.textContent = "";
  updateMappedFieldLinks();
}

function renderResponseValue(value, path = [], depth = 0, pointer = "") {
  const node = element("span");
  const field = {path, node};
  rawFields.push(field);
  rawPointers.set(pointer, field);
  if (value !== null && typeof value === "object") {
    const array = Array.isArray(value);
    const entries = Object.entries(value);
    node.append(array ? "[" : "{");
    entries.forEach(([key, item], index) => {
      node.append("\n" + "  ".repeat(depth + 1));
      const childPointer = pointer + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1");
      const child = renderResponseValue(item, [...path, array ? Number(key) : key], depth + 1, childPointer);
      if (!array) child.prepend(`${JSON.stringify(key)}: `);
      if (index < entries.length - 1) child.append(",");
      node.append(child);
    });
    if (entries.length) node.append("\n" + "  ".repeat(depth));
    node.append(array ? "]" : "}");
  } else {
    node.textContent = JSON.stringify(value);
  }
  return node;
}

function showRepositoryResponse(response, repository) {
  clearRepositoryResponse();
  repositoryOutputLabel.textContent = `Raw response · ${repository}`;
  repositoryOutput.replaceChildren(renderResponseValue(response));
  repositoryOutput.scrollTop = 0;
  repositoryOutput.scrollLeft = 0;
  updateMappedFieldLinks();
}

function findRawFields(path, pointer) {
  if (!rawFields.length) return [];
  if (pointer) return rawPointers.has(path) ? [rawPointers.get(path).node] : [];
  if (mappedMatches.has(path)) return mappedMatches.get(path);
  const parts = [...path.matchAll(/([^.[\]]+)|\[(\d*)\]/g)]
    .map(([, key, index]) => key ?? (index === "" ? null : Number(index)));
  const matches = rawFields.filter((field) => field.path.length === parts.length && parts.every((part, index) =>
    part === null ? typeof field.path[index] === "number" : part === field.path[index])).map((field) => field.node);
  mappedMatches.set(path, matches);
  return matches;
}

function setFieldAvailability(button) {
  button.disabled = !findRawFields(button.dataset.path, button.dataset.pointer === "true").length;
  button.title = button.disabled ? "Field is absent from this response" : "Highlight in Raw response";
}

function updateMappedFieldLinks() {
  recordOutput.querySelectorAll(".mapped-field-link").forEach(setFieldAvailability);
}

function highlightMappedField(path, pointer) {
  highlightedFields.forEach((node) => node.classList.remove("raw-field-highlight"));
  highlightedFields = findRawFields(path, pointer);
  highlightedFields.forEach((node) => node.classList.add("raw-field-highlight"));
  if (!highlightedFields.length) return;
  repositoryOutput.focus({preventScroll: true});
  repositoryOutput.scrollTop += highlightedFields[0].getBoundingClientRect().top
    - repositoryOutput.getBoundingClientRect().top - repositoryOutput.clientHeight / 3;
  repositoryOutput.scrollLeft = 0;
  repositoryOutput.scrollIntoView({block: "nearest", inline: "nearest"});
}

function finishEvaluation(result) {
  if (!currentChecks.length) throw new Error("The check catalogue could not be loaded.");
  result.checks.recordLevel.forEach((check) => {
    const existing = currentChecks.find((item) => item.testId === check.testId);
    if (!existing?.status || existing.status === "RUNNING" || existing.status !== check.status) updateCheck(check);
  });
  currentGroups = result.summary.groups;
  updateGroupSummaries();
  renderScores(result.checks.recordLevel, true);
  currentAggregators = result.checks.aggregators;
  renderAggregators(currentAggregators);
  repositoryOutputLabel.textContent = `Raw response · ${result.repositoryName}`;
  statusOutput.textContent = result.metadataProvider ? `${result.metadataProvider} · ${result.resolvedDoi}` : "Evaluation complete.";
}

function applyEvaluationEvent(update) {
  switch (update.event) {
    case "record_loaded":
      pendingChecks(update.catalogue);
      showRepositoryResponse(update.repositoryResponse, update.catalogue.repository);
      break;
    case "check_started": {
      updateCheck({testId: update.testId, status: "RUNNING"});
      const check = currentChecks.find((item) => item.testId === update.testId);
      statusOutput.textContent = `Checking ${check.testId} — ${check.label}`;
      break;
    }
    case "check_finished":
      updateCheck(update.check);
      statusOutput.textContent = `${currentChecks.filter((check) => check.status && check.status !== "RUNNING").length} / ${currentChecks.length} checks complete`;
      break;
    case "aggregator_started":
      updateAggregator({label: update.label, doi: update.doi, status: "RUNNING"});
      statusOutput.textContent = "Checking aggregators…";
      break;
    case "aggregator_finished":
      updateAggregator(update.check);
      break;
    case "evaluation_finished":
      finishEvaluation(update.result);
      break;
    case "evaluation_error":
      throw new Error(update.error || "Evaluation failed.");
  }
}

async function readEvaluationStream(response, onEvent) {
  if (!response.body) throw new Error("Streaming responses are unavailable in this browser.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const consume = (line) => {
    if (!line.trim()) return;
    const update = JSON.parse(line);
    onEvent(update);
    if (update.event === "evaluation_finished") finished = true;
  };
  try {
    while (!finished) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value, {stream: !done});
      let newline;
      while (!finished && (newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        consume(line);
      }
      if (done) {
        if (!finished && buffer.trim()) consume(buffer);
        break;
      }
    }
    if (!finished) throw new Error("The evaluation connection ended before all results arrived. Please retry.");
  } finally {
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

function interruptEvaluation(message) {
  currentChecks.filter((check) => check.status === "RUNNING").forEach((check) => updateCheck({...check, status: "ERROR", message}));
  currentAggregators.filter((check) => check.status === "RUNNING").forEach((check) => updateAggregator({...check, status: "ERROR", message}));
}

async function loadDefinitions() {
  try {
    const response = await fetch("/catalogue?repository=auto");
    if (!response.ok) throw new Error("The fixed check catalogue could not be loaded.");
    previewCatalogue = await response.json();
    if (!currentChecks.length) pendingChecks(previewCatalogue);
  } catch (error) {
    if (!statusOutput.textContent) statusOutput.textContent = error.message;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitButton.disabled) return;
  submitButton.disabled = true;
  statusOutput.classList.remove("error");
  statusOutput.textContent = "Identifying the repository and loading the record…";
  clearRepositoryResponse();
  currentAggregators = [];
  aggregatorOutput.replaceChildren();
  pendingChecks(previewCatalogue);
  let recordLoaded = false;
  try {
    const response = await fetch("/evaluate", {method: "POST", headers: {"Content-Type": "application/json", "Accept": "application/x-ndjson"},
      body: JSON.stringify({reference: referenceInput.value.trim()})});
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "Evaluation failed.");
    }
    await readEvaluationStream(response, (update) => {
      if (update.event === "record_loaded") recordLoaded = true;
      applyEvaluationEvent(update);
    });
  } catch (error) {
    statusOutput.classList.add("error");
    statusOutput.textContent = error.message || "Evaluation failed.";
    interruptEvaluation(statusOutput.textContent);
    if (!recordLoaded) clearRepositoryResponse();
  } finally {
    submitButton.disabled = false;
  }
});

loadDefinitions();
