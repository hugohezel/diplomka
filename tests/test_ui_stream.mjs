import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../src/ui.js", import.meta.url), "utf8");

function loadUI(document = {
  createElement: () => ({}),
  getElementById: () => ({addEventListener() {}}),
}) {
  const context = vm.createContext({
    document,
    fetch: () => new Promise(() => {}),
    TextDecoder,
  });
  vm.runInContext(source, context);
  return context;
}

test("decodes split UTF-8 characters, split events, CRLF and a final line without a newline", async () => {
  const expected = [
    {event: "check_finished", check: {testId: "G2.2", message: "Priebežné výsledky — rieka"}},
    {event: "evaluation_finished", result: {}},
  ];
  const bytes = new TextEncoder().encode(`\r\n${expected.map((event) => JSON.stringify(event)).join("\r\n")}`);
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const actual = [];
  await loadUI().readEvaluationStream(new Response(body), (event) => actual.push(event));
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
});

test("delivers progress immediately, before the response finishes", async () => {
  let controller;
  const body = new ReadableStream({start(value) { controller = value; }});
  const events = [];
  let signalProgress;
  const progress = new Promise((resolve) => { signalProgress = resolve; });
  const reading = loadUI().readEvaluationStream(new Response(body), (event) => {
    events.push(event.event);
    signalProgress();
  });
  controller.enqueue(new TextEncoder().encode('{"event":"check_started","testId":"G2.2"}\n'));
  await progress;
  assert.deepEqual(events, ["check_started"]);
  controller.enqueue(new TextEncoder().encode('{"event":"evaluation_finished","result":{}}\n'));
  controller.close();
  await reading;
});

test("rejects an interrupted response instead of treating partial results as complete", async () => {
  await assert.rejects(
    loadUI().readEvaluationStream(new Response('{"event":"check_finished","check":{}}\n'), () => {}),
    /connection ended before all results arrived/,
  );
});

test("cancels the reader when the server reports an evaluation error", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"event":"evaluation_error","error":"Upstream unavailable"}\n'));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(loadUI().readEvaluationStream(new Response(body), (event) => {
    if (event.event === "evaluation_error") throw new Error(event.error);
  }), /Upstream unavailable/);
  assert.equal(cancelled, true);
});

test("G1.1 lists identifier values and declared schemes among its mapped fields", () => {
  const ui = loadUI();
  const binding = "dataset_ids";
  const mdposit = {
    testId: "G1.1",
    mappedFields: [
      ...["accession", "identifier", "internalId"].map((path) => ({binding, paths: [path]})),
      {binding, paths: ["local", "node"], slots: {value: "local", scope: "node"}},
    ],
  };
  const zenodoSlots = {value: "metadata.alternate_identifiers[].identifier", scheme: "metadata.alternate_identifiers[].scheme"};
  const zenodo = {testId: "G1.1", mappedFields: [{binding, paths: Object.values(zenodoSlots), slots: zenodoSlots}]};

  assert.deepEqual(Array.from(ui.mappedPaths(mdposit, binding)), ["accession", "identifier", "internalId", "local"]);
  assert.deepEqual(Array.from(ui.mappedPaths(zenodo, binding)), Object.values(zenodoSlots));
});

test("mapped fields highlight all occurrences and an exact source highlights just that value", () => {
  const document = {
    createElement() {
      const classes = new Set();
      return {
        classList: {add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name)},
        append() {}, prepend() {}, getBoundingClientRect: () => ({top: 0}),
      };
    },
    getElementById: () => ({
      addEventListener() {}, querySelectorAll: () => [], replaceChildren() {}, focus() {}, scrollIntoView() {},
      scrollTop: 0, clientHeight: 100, getBoundingClientRect: () => ({top: 0}),
    }),
  };
  const ui = loadUI(document);
  const field = "identifiers[].id";
  ui.showRepositoryResponse({identifiers: [{id: "repeat"}, {id: "repeat"}], "a/b~c": 1}, "demo");
  const [first, second] = ui.findRawFields(field);
  assert.equal(ui.findRawFields("/identifiers/1/id", true)[0], second);
  assert.equal(ui.findRawFields("/a~1b~0c", true).length, 1);
  ui.highlightMappedField(field);
  assert.ok(first.classList.contains("raw-field-highlight") && second.classList.contains("raw-field-highlight"));
  ui.highlightMappedField("/identifiers/1/id", true);
  assert.equal(first.classList.contains("raw-field-highlight"), false);
  assert.equal(second.classList.contains("raw-field-highlight"), true);

  ui.showRepositoryResponse({identifiers: [{id: "new"}]}, "demo");
  assert.equal(ui.findRawFields(field).length, 1);
  assert.notEqual(ui.findRawFields(field)[0], first);
  assert.equal(ui.findRawFields("/identifiers/1/id", true).length, 0);
});
