const form = document.getElementById("record-form");
const referenceInput = document.getElementById("record-reference");
const submitButton = document.getElementById("submit-button");
const statusOutput = document.getElementById("status");
const repositoryDetails = document.getElementById("repository-details");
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
let highlightedFields = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusBadge(status) {
  if (!status) return document.createTextNode("");
  const labels = {PASS: "Passed", FAIL: "Failed", UNSURE: "Inconclusive", NOT_APPLICABLE: "Not applicable",
    RUNNING: "Checking", ERROR: "Could not check", SKIPPED: "Skipped"};
  const badge = element("span", `status-badge check-${status.toLowerCase()}`, labels[status] || status);
  if (status === "RUNNING") {
    const spinner = element("span", "check-spinner");
    spinner.setAttribute("aria-hidden", "true");
    badge.prepend(spinner);
  }
  return badge;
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
    const score = evaluated ? `${passed} / ${applicable.length}` : `— / ${items.length}`;
    const card = element("article", "score-card");
    const value = element("p", "score-value", score);
    value.append(" ", element("span", "score-unit", "passed"));
    card.append(element("h3", "score-label", label), value);
    scoresOutput.append(card);
  });
}

function fact(list, label, content) {
  list.append(element("dt", null, label), content);
}

function renderMappedFields(fields = []) {
  const description = element("dd");
  if (!fields.length) description.textContent = "No native fields are mapped.";
  fields.forEach(({binding, paths}) => {
    const line = element("span", "mapped-field");
    line.append(`${binding}: `);
    paths.forEach((path, index) => {
      if (index) line.append(", ");
      const button = element("button", "mapped-field-link", path);
      button.type = "button";
      button.disabled = !findRawFields(path).length;
      button.title = button.disabled ? "" : "Highlight in Raw response";
      button.setAttribute("aria-controls", "repository-output");
      button.addEventListener("click", () => highlightMappedField(path));
      line.append(button);
    });
    description.append(line);
  });
  return description;
}

function renderStep(step) {
  const details = element("details", "check-step");
  const summary = element("summary");
  const label = step.operation === "REDUCE" ? "Apply the fixed pass rule" : step.label;
  summary.append(statusBadge(step.status), ` ${step.number}. ${step.operation} — ${label}`,
    element("span", "step-method", step.method));
  details.append(summary);
  details.addEventListener("toggle", () => {
    if (!details.open || details.childElementCount > 1) return;
    const body = element("div", "step-body");
    body.append(element("p", null, step.message));
    if (step.executed !== false) {
      for (const [title, value] of [["Inputs", step.input], ["Output", step.output]]) {
        body.append(element("h5", null, title), element("pre", null, JSON.stringify(value, null, 2)));
      }
    }
    details.append(body);
  });
  return details;
}

function renderTechnicalDetails(check) {
  const body = element("div", "technical-body");
  const facts = element("dl", "check-facts");
  fact(facts, "Catalogue check", element("dd", null, check.label));
  if (hasFujiOverlap(check)) {
    fact(facts, "F-UJI overlap", element("dd", null, check.fujiOverlap || check.duplicateOf.join(", ")));
  }
  fact(facts, "Pass rule", element("dd", null, check.passRule));
  fact(facts, "Searchability benefit", element("dd", null, check.searchabilityBenefit));
  if (check.mappedFields) fact(facts, "Mapped fields", renderMappedFields(check.mappedFields));
  body.append(facts);
  if (check.steps) {
    check.steps.forEach((step) => body.append(renderStep(step)));
  } else {
    (check.plannedSteps || []).forEach((step, index) => {
      const planned = element("details", "check-step");
      const summary = element("summary", null, `${index + 1}. ${step.operations.join(" → ") || step.method}`);
      planned.append(summary, element("p", "step-body", step.description));
      body.append(planned);
    });
  }
  return body;
}

function renderCheck(check) {
  const article = element("article", "individual-check");
  article.dataset.checkId = check.testId;
  article.setAttribute("aria-busy", String(check.status === "RUNNING"));
  const heading = element("h4", "check-title");
  heading.append(element("span", "check-id", check.testId), element("span", "check-question", check.question || check.label),
    statusBadge(check.status));
  article.append(heading);
  const reason = check.explanation?.summary || check.message;
  if (reason) article.append(element("p", "check-reason", reason));
  if (check.explanation?.example) {
    const evidence = element("p", "check-evidence");
    evidence.append(element("span", "evidence-label", "Evidence"), ` ${check.explanation.example}`);
    article.append(evidence);
  }
  const details = element("details", "check-details");
  details.append(element("summary", null, "Technical details"));
  details.addEventListener("toggle", () => {
    if (details.open && details.childElementCount === 1) details.append(renderTechnicalDetails(check));
  });
  article.append(details);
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
  const count = `${checks.length} ${checks.length === 1 ? "check" : "checks"}`;
  const completed = checks.some((check) => check.status && check.status !== "RUNNING");
  const passed = checks.filter((check) => check.status === "PASS").length;
  summary.append(element("span", "check-id", group.group || group.id),
    element("span", "group-name", group.label || group.title),
    element("span", "group-count", completed ? `${count} · ${passed} passed` : count),
    statusBadge(group.status ?? groupStatus(checks)));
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
  groups.forEach((group, index) => {
    const id = group.group || group.id;
    const items = checks.filter((check) => check.group === id);
    const section = element("details", "check-group");
    section.dataset.group = id;
    section.open = openGroups.get(id) ?? (index === 0);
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
    title.append(element("span", "check-question", check.label), statusBadge(check.status));
    article.append(title);
    if (check.message) article.append(element("p", "check-reason", check.message));
    if (check.doi) {
      const evidence = element("p", "check-evidence");
      evidence.append(element("span", "evidence-label", "DOI"), ` ${check.doi}`);
      article.append(evidence);
    }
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
  const replacement = renderCheck(currentChecks[index]);
  replacement.querySelector(".check-details").open = article.querySelector(".check-details").open;
  const hadFocus = article.contains(document.activeElement);
  article.replaceWith(replacement);
  if (hadFocus) replacement.querySelector(".check-details > summary").focus({preventScroll: true});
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
  highlightedFields = [];
  repositoryDetails.open = false;
  repositoryDetails.hidden = true;
  repositoryOutputLabel.textContent = "Raw response";
  repositoryOutput.textContent = "";
  updateMappedFieldLinks();
}

function renderResponseValue(value, path = [], depth = 0) {
  const node = element("span");
  rawFields.push({path, node});
  if (value !== null && typeof value === "object") {
    const array = Array.isArray(value);
    const entries = Object.entries(value);
    node.append(array ? "[" : "{");
    entries.forEach(([key, item], index) => {
      node.append("\n" + "  ".repeat(depth + 1));
      const child = renderResponseValue(item, [...path, array ? Number(key) : key], depth + 1);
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
  repositoryDetails.hidden = false;
  repositoryOutputLabel.textContent = `Raw response · ${repository}`;
  repositoryOutput.replaceChildren(renderResponseValue(response));
  repositoryOutput.scrollTop = 0;
  repositoryOutput.scrollLeft = 0;
  updateMappedFieldLinks();
}

function findRawFields(path) {
  const parts = [...path.matchAll(/([^.[\]]+)|\[(\d*)\]/g)]
    .map(([, key, index]) => key ?? (index === "" ? null : Number(index)));
  return rawFields.filter((field) => field.path.length === parts.length && parts.every((part, index) =>
    part === null ? typeof field.path[index] === "number" : part === field.path[index])).map((field) => field.node);
}

function updateMappedFieldLinks() {
  recordOutput.querySelectorAll(".mapped-field-link").forEach((button) => {
    button.disabled = !findRawFields(button.textContent).length;
    button.title = button.disabled ? "" : "Highlight in Raw response";
  });
}

function highlightMappedField(path) {
  highlightedFields.forEach((node) => node.classList.remove("raw-field-highlight"));
  highlightedFields = findRawFields(path);
  highlightedFields.forEach((node) => node.classList.add("raw-field-highlight"));
  if (!highlightedFields.length) return;
  repositoryDetails.open = true;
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
