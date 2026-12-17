// Roof Wire tests: loads index.html in jsdom and checks the multi-roof feature.
// Run: NODE_PATH=/path/to/node_modules node tests/multiroof.test.js   (needs jsdom)
const fs = require("fs"), path = require("path"), assert = require("assert");
const { JSDOM, VirtualConsole } = require("jsdom");
const ROOT = path.join(__dirname, "..");

async function load() {
  let html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  // Test hook: expose app internals (only in this test copy, never in the app).
  const hook = `window.__RW={get P(){return P},set P(v){P=v},get view(){return view},get mode(){return mode},get tab(){return tab},set tab(v){tab=v},
    get selE(){return selE},set selE(v){selE=v},
    openProject,blankProject,sampleProject,initRoofs,jobStats,roofStats,edgeTotals,jobEdgeTotals,buildCSV,calcMaterials,startNewRoof,setActiveRoof,deleteRoof,
    snap,commit,undo,redo,renderAll,renderPanel,setMode,setEdge,prRefs,edgeListTxt,eref,profLF,jobSteps,firstUntypedEdge,panelTakeoff,panelRoof,closedRoofs,multiRoof,buildPDF,get ar(){return P.ar}};\n/* ---------- boot ---------- */`;
  assert.strictEqual(html.split("/* ---------- boot ---------- */").length, 2, "boot marker");
  html = html.replace("/* ---------- boot ---------- */", hook);
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", e => errors.push(String(e && (e.stack || e.message) || e)));
  vc.on("error", e => errors.push(String(e)));
  const dom = new JSDOM(html, {
    url: "file://" + path.join(ROOT, "index.html"), runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.Element.prototype.setPointerCapture = () => {}; w.Element.prototype.releasePointerCapture = () => {};
      w.HTMLCanvasElement.prototype.getContext = () => null;
      w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
      w.ResizeObserver = w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
      w.URL.createObjectURL = () => "blob:x"; w.URL.revokeObjectURL = () => {};
    }
  });
  await new Promise(r => dom.window.addEventListener("load", r));
  await new Promise(r => setTimeout(r, 50));
  return { dom, w: dom.window, RW: dom.window.__RW, errors };
}

const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
function tapImg(w, RW, x, y, target) {
  const v = RW.view, stage = w.document.getElementById("stage");
  const cx = x * v.z + v.tx, cy = y * v.z + v.ty;
  for (const type of ["pointerdown", "pointerup"]) {
    const e = new w.MouseEvent(type, { bubbles: true, clientX: cx, clientY: cy });
    Object.defineProperty(e, "pointerId", { value: 1 }); Object.defineProperty(e, "pointerType", { value: "mouse" });
    (target || stage).dispatchEvent(e);
  }
}
const click = (w, sel) => { const b = w.document.querySelector(sel); assert(b, "button " + sel); b.click(); };

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("app loads with no script errors and starts with one roof", async ({ RW, errors }) => {
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(RW.P.roofs.length, 1);
  assert.strictEqual(RW.P.roofs[0].name, "Roof A");
  assert.strictEqual(RW.P.outline, RW.P.roofs[0]);
});

test("old single-outline job migrates into Roof A, with edge metal links kept", async ({ RW }) => {
  const p = RW.blankProject(null);
  p.outline = { pts: sq(0, 0, 160), closed: true, edges: [{ type: "parapet", ht: 24 }] };
  p.profiles = [{ id: "pf", name: "Coping", pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }], edges: [0, 2] }];
  RW.openProject(p);
  const P = RW.P;
  assert.strictEqual(P.roofs.length, 1);
  assert.strictEqual(P.roofs[0].name, "Roof A");
  assert.strictEqual(P.roofs[0].pts.length, 4);
  assert.strictEqual(P.outline.edges[0].type, "parapet");
  assert.strictEqual(JSON.stringify(P.profiles[0].edges), JSON.stringify([`${P.roofs[0].id}:0`, `${P.roofs[0].id}:2`]));
  // 160 px * 0.0625 ft/px = 10 ft square
  assert.strictEqual(Math.round(RW.jobStats().area), 100);
  assert.strictEqual(Math.round(RW.profLF(P.profiles[0])), 20);
  // the saved copy has roofs and no outline field
  const saved = JSON.parse(JSON.stringify(P));
  assert(!("outline" in saved)); assert.strictEqual(saved.roofs.length, 1);
  // IndexedDB saves a structured clone of P: the outline accessor must not be copied
  const cloned = structuredClone(P);
  assert(!("outline" in cloned)); assert.strictEqual(cloned.roofs.length, 1);
});

test("closing a roof, then tapping again starts Roof B; totals add up", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p); RW.renderAll();
  RW.setMode("outline");
  for (const q of sq(100, 100, 160)) tapImg(w, RW, q.x, q.y);
  tapImg(w, RW, 100, 100); // first corner closes
  assert.strictEqual(RW.P.roofs[0].closed, true);
  assert.strictEqual(RW.mode, "select");
  RW.setMode("outline");
  for (const q of sq(600, 100, 320)) tapImg(w, RW, q.x, q.y);
  tapImg(w, RW, 600, 100);
  const P = RW.P;
  assert.strictEqual(P.roofs.length, 2);
  assert.strictEqual(P.roofs[1].name, "Roof B");
  assert.strictEqual(P.outline, P.roofs[1]);
  assert.strictEqual(P.roofs[1].closed, true);
  const js = RW.jobStats();
  assert.strictEqual(Math.round(js.area), 100 + 400);
  assert.strictEqual(Math.round(js.per), 40 + 80);
  assert.strictEqual(js.roofs.length, 2);
});

test("a corner near another roof snaps onto it", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p); RW.renderAll();
  RW.setMode("outline");
  for (const q of sq(100, 100, 160)) tapImg(w, RW, q.x, q.y);
  tapImg(w, RW, 100, 100);
  RW.setMode("outline");
  const z = RW.view.z;
  tapImg(w, RW, 260 + 3 / z, 100 + 2 / z); // 3-4 screen px from Roof A's corner
  assert.strictEqual(JSON.stringify(RW.P.roofs[1].pts[0]), JSON.stringify({ x: 260, y: 100 }));
});

test("switching, renaming and deleting roofs from the Roof tab", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); RW.P.outline.pts = sq(400, 0, 160); RW.P.outline.closed = true;
  RW.tab = "roof"; RW.renderAll();
  const rows = w.document.querySelectorAll('[data-act="roofsel"]');
  assert.strictEqual(rows.length, 2);
  assert.match(w.document.getElementById("tabbody").textContent, /All roofs/);
  rows[0].click();
  assert.strictEqual(RW.P.ar, RW.P.roofs[0].id);
  const inp = w.document.getElementById("roof-name");
  inp.value = "Main roof"; inp.dispatchEvent(new w.Event("input", { bubbles: true }));
  assert.strictEqual(RW.P.roofs[0].name, "Main roof");
  // delete needs two taps
  click(w, '[data-act="delroof"]');
  assert.strictEqual(RW.P.roofs.length, 2);
  click(w, '[data-act="delroof"]');
  assert.strictEqual(RW.P.roofs.length, 1);
  assert.strictEqual(RW.P.roofs[0].name, "Roof B");
  // undo brings it back
  RW.undo();
  assert.strictEqual(RW.P.roofs.length, 2);
  assert.strictEqual(RW.P.roofs[0].name, "Main roof");
  assert.strictEqual(RW.P.outline.name, "Main roof");
});

test("tapping another roof on the photo makes it the one being worked on", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); RW.P.outline.pts = sq(400, 0, 160); RW.P.outline.closed = true;
  RW.setMode("select"); RW.renderAll();
  const poly = w.document.querySelector(`[data-roof="${RW.P.roofs[0].id}"]`);
  assert(poly, "inactive roof is tappable");
  tapImg(w, RW, 80, 80, poly);
  assert.strictEqual(RW.P.ar, RW.P.roofs[0].id);
  assert.strictEqual(RW.tab, "roof");
});

test("+ Add another roof starts a new empty roof; an empty roof is dropped when you switch away", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.tab = "roof"; RW.renderAll();
  click(w, '[data-act="addroof"]');
  assert.strictEqual(RW.P.roofs.length, 2);
  assert.strictEqual(RW.P.outline.name, "Roof B");
  assert.strictEqual(RW.mode, "outline");
  RW.setActiveRoof(RW.P.roofs[0].id);
  assert.strictEqual(RW.P.roofs.length, 1);
});

test("edges, takeoff, materials and CSV cover every roof", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); const b = RW.P.outline; b.pts = sq(400, 0, 320); b.closed = true;
  for (let i = 0; i < 4; i++) RW.setEdge(i, { type: "parapet", ht: 24 });
  const et = RW.jobEdgeTotals();
  assert.strictEqual(Math.round(et.tot.parapet), 80);
  assert.strictEqual(Math.round(et.tot.none), 40);
  // first untyped edge jumps to Roof A
  RW.firstUntypedEdge();
  assert.strictEqual(RW.P.ar, RW.P.roofs[0].id); assert.strictEqual(RW.selE, 0);
  const tk = RW.panelTakeoff();
  assert.match(tk, /On these roofs/); assert.match(tk, /Roof A/); assert.match(tk, /Roof B/); assert.match(tk, /All roofs/); assert.match(tk, /500 sf/);
  const m = RW.calcMaterials();
  assert.strictEqual(Math.round(m.area), 500);
  const csv = RW.buildCSV();
  assert.match(csv, /ROOF AREAS/);
  assert.match(csv, /Roof A,100,1,40,4/);
  assert.match(csv, /Roof B,400,4,80,4/);
});

test("an unclosed roof is left out of totals and flagged", async ({ RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); RW.P.outline.pts = sq(400, 0, 160).slice(0, 3);
  assert.strictEqual(Math.round(RW.jobStats().area), 100);
  assert.match(RW.panelTakeoff(), /Roof B isn't closed yet/);
});

test("edge metal profile linked to edges on two roofs", async ({ RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); const b = RW.P.outline; b.pts = sq(400, 0, 160); b.closed = true;
  const a = RW.P.roofs[0];
  RW.P.profiles = [{ id: "pf", name: "Coping", pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }], edges: [RW.eref(0, a), RW.eref(1, b)] }];
  assert.strictEqual(Math.round(RW.profLF(RW.P.profiles[0])), 20);
  assert.strictEqual(RW.edgeListTxt(RW.prRefs(RW.P.profiles[0])), "Roof A edge 1; Roof B edge 2");
  RW.deleteRoof(b.id);
  assert.strictEqual(JSON.stringify(RW.P.profiles[0].edges), JSON.stringify([RW.eref(0, a)]));
});

test("PDF builds with two roofs and lists each roof", async ({ w, RW }) => {
  assert(w.jspdf && w.jspdf.jsPDF, "jsPDF loaded");
  const Orig = w.jspdf.jsPDF, texts = [];
  w.jspdf = { jsPDF: function (...a) { const d = new Orig(...a); const t = d.text.bind(d); d.text = (s, ...r) => { texts.push(...[].concat(s)); return t(s, ...r) }; return d } };
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); RW.P.outline.pts = sq(400, 0, 320); RW.P.outline.closed = true;
  for (let i = 0; i < 4; i++) RW.setEdge(i, { type: "metal", note: "check fascia" });
  const opt = { size: "letter", photo: false, fade: .4, taper: false, sections: "auto", statuses: new Set(["new", "existing"]), schedule: true, photos: false, metal: false, metalOnly: false };
  const blob = await RW.buildPDF(opt);
  assert(blob && blob.size > 1000, "pdf has content");
  const all = texts.join("\n");
  assert.match(all, /ROOF AREAS/); assert.match(all, /Roof A/); assert.match(all, /Roof B/); assert.match(all, /All roofs/);
  assert.match(all, /ROOF AREA \(2 ROOFS\)/); assert.match(all, /500 sf/); assert.match(all, /Roof B, edge 1/);
  // a one-roof job keeps the old wording
  texts.length = 0; RW.deleteRoof(RW.P.roofs[1].id);
  await RW.buildPDF(opt);
  const one = texts.join("\n");
  assert.doesNotMatch(one, /ROOF AREAS/); assert.match(one, /ROOF AREA/);
});

test("edge step-through flows into the next roof; Next roof jumps to its first unset edge", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.startNewRoof(); const b = RW.P.outline; b.pts = sq(400, 0, 160); b.closed = true;
  RW.setEdge(0, { type: "metal" }); // Roof B edge 1 set
  const a = RW.P.roofs[0];
  RW.setActiveRoof(a.id); RW.selE = 3; RW.tab = "item"; RW.renderAll();
  const body = () => w.document.getElementById("tabbody");
  assert.match(body().textContent, /Roof A · Edge 4 of 4/);
  assert.match(body().textContent, /On to Roof B/);
  click(w, '[data-act="enav"][data-v="1"]');
  assert.strictEqual(RW.ar, b.id); assert.strictEqual(RW.selE, 0);
  assert.match(body().textContent, /Roof B · Edge 1 of 4/);
  assert.match(body().textContent, /Back to Roof A/);
  click(w, '[data-act="enav"][data-v="-1"]');
  assert.strictEqual(RW.ar, a.id); assert.strictEqual(RW.selE, 3);
  // Next roof from Roof A edge 2 goes to Roof B's first edge with no type (edge 2)
  RW.selE = 1; RW.renderAll();
  click(w, '[data-act="enextroof"]');
  assert.strictEqual(RW.ar, b.id); assert.strictEqual(RW.selE, 1);
  // last roof wraps back to the first
  click(w, '[data-act="enextroof"]');
  assert.strictEqual(RW.ar, a.id); assert.strictEqual(RW.selE, 0);
});

test("one-roof job: edge buttons work as before, no Next roof button", async ({ w, RW }) => {
  const p = RW.blankProject(null); RW.openProject(p);
  p.roofs[0].pts = sq(0, 0, 160); p.roofs[0].closed = true;
  RW.selE = 3; RW.tab = "item"; RW.renderAll();
  assert(!w.document.querySelector('[data-act="enextroof"]'));
  assert.match(w.document.getElementById("tabbody").textContent, /Next edge/);
  click(w, '[data-act="enav"][data-v="1"]');
  assert.strictEqual(RW.selE, 0);
});

(async () => {
  let fails = 0;
  for (const t of tests) {
    const ctx = await load();
    try { await t.fn(ctx); assert.deepStrictEqual(ctx.errors, [], "no page errors"); console.log("ok   " + t.name); }
    catch (e) { fails++; console.log("FAIL " + t.name + "\n     " + (e.stack || e).toString().split("\n").slice(0, 4).join("\n     ")); }
    ctx.dom.window.close();
  }
  console.log(`\n${tests.length - fails}/${tests.length} passed`);
  process.exit(fails ? 1 : 0);
})();
