const percent = new Intl.NumberFormat("sk-SK", { style: "percent", maximumFractionDigits: 1 });
export const number = new Intl.NumberFormat("sk-SK");
export const rate = (passed, decided) => decided ? percent.format(passed / decided) : "—";

const STATUS_ORDER = ["PASS", "FAIL", "UNSURE", "NOT_APPLICABLE", "ERROR", "WARN", "MISSING", "UNKNOWN"];
const SHORT_NAMES = { NOT_APPLICABLE: "N/A", MISSING: "Chýba", UNKNOWN: "Neznámy" };
export const NO_SCORE = 10;

export function label(status) {
  return Object.hasOwn(SHORT_NAMES, status) ? SHORT_NAMES[status] : status;
}

export function analyze(catalogue, records) {
  const totals = new Map();
  const checks = catalogue.map(definition => ({
    ...definition, counts: new Map(), rows: [], bands: new Map(),
  }));
  let hasUnscored = false;
  for (const record of records) {
    const passed = record.statuses.filter(status => status === "PASS").length;
    const failed = record.statuses.filter(status => status === "FAIL").length;
    record.statuses.forEach((status, index) => {
      const check = checks[index];
      const otherPassed = passed - Number(status === "PASS");
      const otherDecided = passed + failed - Number(status === "PASS" || status === "FAIL");
      const band = otherDecided ? Math.min(9, Math.floor(10 * otherPassed / otherDecided)) : NO_SCORE;
      if (band === NO_SCORE) hasUnscored = true;
      const row = { record, status, otherPassed, otherDecided };
      check.rows.push(row);
      totals.set(status, (totals.get(status) || 0) + 1);
      check.counts.set(status, (check.counts.get(status) || 0) + 1);
      const key = `${status}/${band}`;
      if (!check.bands.has(key)) check.bands.set(key, []);
      check.bands.get(key).push(row);
    });
  }
  const statuses = STATUS_ORDER.filter(status => ["PASS", "FAIL"].includes(status) || totals.has(status));
  statuses.push(...Array.from(totals.keys()).filter(status => !STATUS_ORDER.includes(status)).sort());
  return { checks, totals, statuses, hasUnscored };
}

export function reviewCsv(report, blind) {
  const columns = ["repository", "file", "identifier", "source_url", "check_id", "question"];
  const extra = blind ? ["pass_rule", "manual_status", "note"] : ["status", "other_pass", "other_decided"];
  const table = [[...columns, ...extra]];
  for (const check of report.checks) {
    const rows = blind ? report.audit[check.id].map(index => check.rows[index]) : check.rows;
    for (const { record, status, otherPassed, otherDecided } of rows) {
      const common = [report.repo.id, record.file, record.identifier, record.sourceUrl, check.id, check.question];
      table.push([...common, ...(blind ? [check.passRule, "", ""] : [status, otherPassed, otherDecided])]);
    }
  }
  const quote = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
  return table.map(row => row.map(quote).join(",")).join("\r\n");
}
