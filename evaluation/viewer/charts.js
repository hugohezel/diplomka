import { label, NO_SCORE, number } from "./report.js";

function bandLabel(band) {
  if (band === NO_SCORE) return "Bez skóre";
  if (band === 9) return "90 až 100 %";
  return `${band * 10} až <${(band + 1) * 10} %`;
}

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text != null) node.textContent = text;
  return node;
}

function tickStep(maximum) {
  const rough = Math.max(1, maximum / 4);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  return magnitude * [1, 2, 5, 10].find(step => step * magnitude >= rough);
}

export function barChart({ checks, statuses }, openCases) {
  const width = 1040, left = 42, right = 8, top = 13, baseline = 173;
  const stepX = (width - left - right) / checks.length;
  const maximum = Math.max(1, ...checks.flatMap(c => ["PASS", "FAIL"].map(s => c.counts.get(s) || 0)));
  const tick = tickStep(maximum);
  const upper = Math.ceil(maximum / tick) * tick;
  const y = value => baseline - value / upper * (baseline - top);
  const chart = svg("svg", {
    viewBox: `0 0 ${width} 201`, role: "group", "aria-label": "Počet PASS a FAIL pre každú kontrolu",
  });
  for (let value = 0; value <= upper; value += tick) {
    chart.append(
      svg("line", { x1: left, x2: width - right, y1: y(value), y2: y(value), class: "grid-line" }),
      svg("text", { x: left - 8, y: y(value) + 4, "text-anchor": "end" }, number.format(value)),
    );
  }
  checks.forEach((check, index) => {
    const x = left + (index + 0.5) * stepX;
    const counts = statuses.map(s => `${label(s)} ${check.counts.get(s) || 0}`).join(" · ");
    const title = `${check.id} · ${check.title}\n${counts}`;
    const group = svg("g", { class: "bar-pair", tabindex: 0, role: "button", "aria-label": title });
    group.append(
      svg("title", {}, title),
      svg("rect", { class: "bar-target", x: x - stepX / 2, y: 0, width: stepX, height: 201 }),
    );
    for (const status of ["PASS", "FAIL"]) {
      const height = baseline - y(check.counts.get(status) || 0);
      group.append(svg("rect", {
        x: x + (status === "PASS" ? -stepX * 0.33 : 1),
        y: baseline - height, width: stepX * 0.31, height, rx: 1.6, "data-status": status,
      }));
    }
    group.append(svg("text", { x, y: baseline + 19, "text-anchor": "middle" }, check.id));
    group.addEventListener("click", () => openCases(check));
    group.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openCases(check);
      }
    });
    chart.append(group);
  });
  return chart;
}

export function scatterPlot(check, model, openCases) {
  const card = element("article", null, "panel plot-card");
  card.id = `plot-${check.id}`;
  const heading = element("h3");
  const open = element("button", null, "plot-heading");
  const title = element("span", check.title);
  title.lang = "en";
  const arrow = element("span", "↗", "plot-open");
  arrow.setAttribute("aria-hidden", "true");
  open.title = "Otvoriť všetky záznamy kontroly";
  open.append(element("span", check.id, "check-code"), title, arrow);
  open.addEventListener("click", () => openCases(check));
  heading.append(open);

  const plot = element("div", null, "dot-plot");
  const bands = model.hasUnscored ? 11 : 10;
  plot.style.setProperty("--bands", bands);
  for (const status of model.statuses) {
    const axis = element("span", label(status), "status-axis");
    axis.title = status;
    plot.append(axis);
    for (let band = 0; band < bands; band++) {
      const cell = element("div", null, "plot-cell");
      const rows = check.bands.get(`${status}/${band}`);
      if (rows) {
        const caption = `${label(status)} · ${bandLabel(band)}`;
        const point = element("button", null, "point");
        point.dataset.status = status;
        point.title = `${caption} · n = ${rows.length}`;
        if (rows.length === 1) point.title += ` · ${rows[0].record.identifier}`;
        point.setAttribute("aria-label", `${check.id} · ${point.title}`);
        // The same scale across checks keeps large clusters comparable.
        const diameter = Math.max(5, 28 * Math.sqrt(rows.length / check.rows.length));
        point.style.setProperty("--diameter", `${diameter}px`);
        point.addEventListener("click", () => openCases(check, rows, caption));
        cell.append(point);
      }
      plot.append(cell);
    }
  }
  const scale = element("div", null, "band-scale");
  for (const tick of ["0 %", "50 %", "100 %"]) scale.append(element("span", tick));
  plot.append(scale);
  if (model.hasUnscored) {
    const none = element("span", "∅", "no-score");
    none.title = "Žiadny z ostatných verdiktov nie je PASS alebo FAIL.";
    plot.append(none);
  }
  card.append(heading, plot);
  return card;
}
