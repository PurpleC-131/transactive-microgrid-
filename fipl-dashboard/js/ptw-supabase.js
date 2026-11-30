// ============================================================
// FIPL Dashboard - app logic
// Sign-in, database, photos, downloads and the AI connection.
// ============================================================
(function () {
  "use strict";

  var CFG = window.FIPL_CONFIG;
  var $ = function (id) { return document.getElementById(id); };

  if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.indexOf("YOUR-PROJECT-REF") >= 0) {
    document.addEventListener("DOMContentLoaded", function () {
      var a = $("authScreen");
      if (a) a.innerHTML = "<div class='card warn'><b>Setup needed.</b> Open <code>js/config.js</code> and paste your Supabase Project URL and anon public key.</div>";
    });
    return;
  }

  var sb = supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);

  // ------------------------------------------------------------
  // State
  // ------------------------------------------------------------
  var S = {
    user: null,
    me: null,                    // my profile row
    plants: [], units: [], permits: [], isolations: [], gas: [],
    photos: [], events: [], safety: [], profiles: [], limits: [],
    tab: "board",
    plant: "all",                // plant code filter
    permitId: null,              // permit open in the modal
    filters: { text: "", status: "live", type: "all" }
  };

  function isAdmin() { return S.me && S.me.role === "admin"; }
  function canAct() { return S.me && (S.me.role === "admin" || S.me.role === "lead"); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function nl2br(s) { return esc(s).replace(/\n/g, "<br>"); }
  function fmtD(t) {
    if (!t) return "—";
    var d = new Date(t);
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) + " " +
      d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  }
  function fmtLocal(t) {
    var d = new Date(t);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function daysSince(dateStr) {
    if (!dateStr) return null;
    return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000);
  }
  var LIVE = ["Requested", "Issued", "Accepted", "Suspended"];
  var STATUS_CLASS = {
    "Requested": "st-req", "Issued": "st-iss", "Accepted": "st-acc",
    "Suspended": "st-sus", "Closed": "st-clo", "Cancelled": "st-can", "Rejected": "st-can"
  };
  var UNIT_CLASS = {
    "In service": "un-ok", "Standby": "un-sb", "Maintenance": "un-mt",
    "Fault": "un-fl", "Out of service": "un-fl"
  };
  function pill(status) {
    return "<span class='pill " + (STATUS_CLASS[status] || "") + "'>" + esc(status) + "</span>";
  }

  function toast(msg, isErr) {
    var t = $("toast");
    t.innerHTML = esc(msg);
    t.className = "show" + (isErr ? " err" : "");
    clearTimeout(toast._h);
    toast._h = setTimeout(function () { t.className = ""; }, 3500);
  }

  function plantById(id) {
    for (var i = 0; i < S.plants.length; i++) if (S.plants[i].id === id) return S.plants[i];
    return null;
  }
  function plantByCode(code) {
    for (var i = 0; i < S.plants.length; i++) if (S.plants[i].code === code) return S.plants[i];
    return null;
  }
  function unitById(id) {
    for (var i = 0; i < S.units.length; i++) if (S.units[i].id === id) return S.units[i];
    return null;
  }
  function permitById(id) {
    for (var i = 0; i < S.permits.length; i++) if (S.permits[i].id === id) return S.permits[i];
    return null;
  }

  // ------------------------------------------------------------
  // Data loading
  // ------------------------------------------------------------
  var REALTIME_TABLES = ["plants", "units", "permits", "signoffs", "isolations",
    "gas_tests", "photos", "events", "safety_events", "profiles"];

  function subscribe() {
    if (S._subscribed) return;
    S._subscribed = true;
    var ch = sb.channel("fipl-ptw");
    REALTIME_TABLES.forEach(function (t) {
      ch.on("postgres_changes", { event: "*", schema: "public", table: t }, function () {
        clearTimeout(subscribe._h);
        subscribe._h = setTimeout(load, 800);
      });
    });
    ch.subscribe();
  }

  function load() {
    var jobs = {
      plants: function () { return sb.from("plants").select("*").order("sort"); },
      units: function () { return sb.from("units").select("*").order("sort"); },
      permits: function () { return sb.from("permits").select("*").order("created_at", { ascending: false }).limit(500); },
      signoffs: function () { return sb.from("signoffs").select("*").order("signed_at", { ascending: true }); },
      isolations: function () { return sb.from("isolations").select("*").order("created_at", { ascending: false }); },
      gas: function () { return sb.from("gas_tests").select("*").order("tested_at", { ascending: false }).limit(500); },
      safety: function () { return sb.from("safety_events").select("*").order("created_at", { ascending: false }).limit(200); },
      events: function () { return sb.from("events").select("*").order("created_at", { ascending: false }).limit(1000); },
      profiles: function () { return sb.from("profiles").select("*").order("created_at"); },
      limits: function () { return sb.from("gas_limits").select("*"); }
    };
    return Promise.all(Object.keys(jobs).map(function (k) { return jobs[k](); }))
      .then(function (res) {
        var keys = Object.keys(jobs);
        for (var i = 0; i < keys.length; i++) {
          if (res[i].error) { console.error(res[i].error); if (i === 0) throw res[i].error; }
          S[keys[i] === "gas" ? "gas" : keys[i]] = res[i].data || [];
        }
        S.photos = []; // loaded per permit on demand
        if (S.permitId) return loadPhotos(S.permitId);
      })
      .then(render)
      .catch(function (e) {
        console.error(e);
        if (e && e.message) toast(e.message, true);
      });
  }

  function signoffsFor(permitId) {
    return (S.signoffs || []).filter(function (s) { return s.permit_id === permitId; });
  }

  // ------------------------------------------------------------
  // Auth
  // ------------------------------------------------------------
  function showAuth(mode) {
    $("authSignin").style.display = mode === "in" ? "" : "none";
    $("authSignup").style.display = mode === "up" ? "" : "none";
    $("authError").textContent = "";
  }

  function initAuth() {
    $("toSignup").onclick = function () { showAuth("up"); };
    $("toSignin").onclick = function () { showAuth("in"); };

    $("signinForm").onsubmit = function (e) {
      e.preventDefault();
      sb.auth.signInWithPassword({
        email: $("inEmail").value.trim(),
        password: $("inPassword").value
      }).then(function (r) {
        if (r.error) $("authError").textContent = r.error.message;
      });
      return false;
    };

    $("signupForm").onsubmit = function (e) {
      e.preventDefault();
      sb.auth.signUp({
        email: $("upEmail").value.trim(),
        password: $("upPassword").value,
        options: { data: { full_name: $("upName").value.trim() } }
      }).then(function (r) {
        if (r.error) { $("authError").textContent = r.error.message; return; }
        $("authError").innerHTML = "Account created. If the board asks you to confirm your email, do that first. Then wait for an administrator to approve you.";
        $("signupForm").reset();
      });
      return false;
    };

    sb.auth.onAuthStateChange(function (_ev, session) {
      S.user = session ? session.user : null;
      if (S.user) afterLogin(); else afterLogout();
    });
  }

  function afterLogin() {
    sb.from("profiles").select("*").eq("id", S.user.id).single()
      .then(function (r) {
        S.me = r.data;
        if (!r.data) { showPending("Your account is not on the board yet. Ask an administrator to approve you."); return; }
        if (r.data.status === "pending") {
          showPending("Your account is waiting for an administrator to approve you. You will get in shortly.");
          return;
        }
        if (r.data.status === "disabled") { showPending("Your account has been disabled."); return; }
        enterApp();
      });
  }

  function showPending(msg) {
    $("authScreen").style.display = "";
    $("authWrap").style.display = "none";
    $("pendingBox").style.display = "";
    $("pendingMsg").textContent = msg;
    var b = $("pendingSignOut"), self = this;
    b.onclick = doSignOut;
    clearInterval(showPending._h);
    showPending._h = setInterval(function () {
      sb.from("profiles").select("*").eq("id", S.user.id).single().then(function (r) {
        if (r.data && r.data.status === "approved") {
          clearInterval(showPending._h);
          $("pendingBox").style.display = "none";
          enterApp();
        }
      });
    }, 20000);
  }

  function doSignOut() {
    sb.auth.signOut().then(function () { S.user = null; S.me = null; });
  }

  function afterLogout() {
    if (controlOpen) closeControl();
    $("app").style.display = "none";
    $("authScreen").style.display = "";
    $("authWrap").style.display = "";
    $("pendingBox").style.display = "none";
    if (S._chart1) { try { S._chart1.destroy(); S._chart2.destroy(); S._chart3.destroy(); } catch (e) { } S._chart1 = S._chart2 = S._chart3 = null; }
  }

  function enterApp() {
    $("authScreen").style.display = "none";
    $("app").style.display = "";
    $("userChip").innerHTML = esc(S.me.full_name || S.me.email) +
      " <span class='tag'>" + esc(S.me.role) + "</span>";
    $("btnNewPermit").style.display = isAdmin() ? "" : "none";
    $("btnControlRoom").onclick = openControl;
    $("btnSignOut").onclick = doSignOut;
    $("btnAI").style.display = CFG.AI_ENABLED ? "" : "none";
    $("btnSample").style.display = isAdmin() ? "" : "none";
    $("btnUnsample").style.display = isAdmin() ? "" : "none";
    handleUrlParams();
    load().then(subscribe);
  }

  function handleUrlParams() {
    var q = new URLSearchParams(location.search);
    var pc = q.get("plant");
    if (pc) S.plant = pc.toUpperCase();
    var unit = q.get("unit");
    if (unit) S.qrUnit = unit.toUpperCase();
    if (q.get("view") === "control") setTimeout(openControl, 500);
    setPlantTabs();
  }

  // ------------------------------------------------------------
  // Header plant tabs + nav
  // ------------------------------------------------------------
  function setPlantTabs() {
    var wrap = $("plantTabs");
    var items = [["all", "All plants"]].concat(S.plants.map(function (p) { return [p.code, p.name]; }));
    wrap.innerHTML = items.map(function (it) {
      return "<button class='ptab" + (S.plant === it[0] ? " on" : "") + "' data-plant='" + esc(it[0]) + "'>" +
        esc(it[1]) + "</button>";
    }).join("");
    wrap.querySelectorAll("button").forEach(function (b) {
      b.onclick = function () { S.plant = b.getAttribute("data-plant"); setPlantTabs(); render(); };
    });
  }

  function initNav() {
    document.querySelectorAll("[data-tab]").forEach(function (b) {
      b.onclick = function () {
        S.tab = b.getAttribute("data-tab");
        document.querySelectorAll("[data-tab]").forEach(function (x) { x.classList.toggle("on", x === b); });
        document.querySelectorAll(".tabpane").forEach(function (p) {
          p.style.display = p.id === "tab-" + S.tab ? "" : "none";
        });
        render();
      };
    });
    $("fltText").oninput = function () { S.filters.text = this.value; render(); };
    $("fltStatus").onchange = function () { S.filters.status = this.value; render(); };
    $("fltType").onchange = function () { S.filters.type = this.value; render(); };
    $("btnExportCSV").onclick = exportCSV;
    $("btnNewPermit").onclick = function () { permitForm(null); };
    $("btnSample").onclick = loadSamplePermits;
    $("btnUnsample").onclick = removeSamplePermits;
    $("btnAI").onclick = askBoard;
    $("btnReportSafety").onclick = function () { safetyForm(null); };
  }

  // ------------------------------------------------------------
  // Render dispatcher
  // ------------------------------------------------------------
  function render() {
    if (!S.user || !S.me) return;
    setPlantTabs();
    try {
      if (S.tab === "board") renderBoard();
      if (S.tab === "permits") renderPermits();
      if (S.tab === "loto") renderLoto();
      if (S.tab === "gas") renderGas();
      if (S.tab === "analytics") renderAnalytics();
      if (S.tab === "safety") renderSafety();
      if (S.tab === "plants") renderPlants();
      if (S.tab === "team") renderTeam();
    } catch (e) { console.error(e); }
    // pending badge on team tab
    var pend = S.profiles.filter(function (p) { return p.status === "pending"; }).length;
    $("pendingBadge").innerHTML = pend ? " <span class='badge'>" + pend + "</span>" : "";
  }

  function filteredPermits() {
    return S.permits.filter(function (p) {
      if (S.plant !== "all" && (!plantById(p.plant_id) || plantById(p.plant_id).code !== S.plant)) return false;
      if (S.filters.status === "live" && LIVE.indexOf(p.status) < 0) return false;
      if (S.filters.status !== "live" && S.filters.status !== "all" && p.status !== S.filters.status) return false;
      if (S.filters.type !== "all" && p.type !== S.filters.type) return false;
      if (S.filters.text) {
        var t = S.filters.text.toLowerCase();
        var hay = (p.permit_no + " " + p.title + " " + p.description + " " + p.location + " " + p.holder_name).toLowerCase();
        if (hay.indexOf(t) < 0) return false;
      }
      return true;
    });
  }

  // ------------------------------------------------------------
  // Board tab
  // ------------------------------------------------------------
  function renderBoard() {
    var host = $("plantCards"), html = "";
    S.plants.forEach(function (pl) {
      if (S.plant !== "all" && pl.code !== S.plant) return;
      var units = S.units.filter(function (u) { return u.plant_id === pl.id; });
      var lti = daysSince(pl.last_lti_date);
      var near = S.safety.filter(function (s) { return s.plant_id === pl.id; }).length;
      var live = S.permits.filter(function (p) { return p.plant_id === pl.id && LIVE.indexOf(p.status) >= 0; }).length;
      html += "<div class='card plantcard'>" +
        "<div class='pc-head'><b>" + esc(pl.name) + "</b>" +
        "<span class='muted'>Live permits: " + live + "</span></div>" +
        "<div class='pc-grid'>" +
        "<div><span class='lbl'>Output</span><b>" + nn(pl.output_mw) + " MW</b></div>" +
        "<div><span class='lbl'>Gas supply</span><b>" + nn(pl.gas_supply_mmscfd) + " MMscfd</b></div>" +
        "<div><span class='lbl'>Consumption</span><b>" + nn(pl.gas_consumption_mmscfd) + " MMscfd</b></div>" +
        "<div><span class='lbl'>Grid export</span><b>" + nn(pl.grid_export_mw) + " MW</b></div>" +
        "<div><span class='lbl'>Shift charge eng.</span><b>" + esc(pl.shift_charge_engineer || "—") + "</b></div>" +
        "<div><span class='lbl'>Days since LTI</span><b>" + (lti == null ? "—" : lti) + "</b></div>" +
        "</div>" +
        "<div class='unitsrow'>" + units.map(function (u) {
          var ni = u.next_inspection_date ? daysSince(u.next_inspection_date) : null;
          var due = ni != null && ni > -14 && ni <= 0 ? " <span class='tag warn'>inspection " + (-ni) + "d</span>" : "";
          return "<button class='chip " + (UNIT_CLASS[u.status] || "") + "' data-unit='" + u.id + "' title='" +
            esc(u.status) + (u.fired_hours ? " · " + u.fired_hours + " h fired" : "") + "'>" +
            esc(u.name) + " · " + esc(u.status) + "</button>" + due;
        }).join("") + "</div>" +
        "<div class='pc-foot'>" +
        "<span class='muted'>" + near + " safety report(s)</span>" +
        (canAct() ? "<button class='btn s' data-safety='" + pl.id + "'>Report safety event</button>" : "") +
        "</div></div>";
    });
    host.innerHTML = html || "";

    host.querySelectorAll("[data-unit]").forEach(function (b) {
      b.onclick = function () { unitModal(b.getAttribute("data-unit")); };
    });
    host.querySelectorAll("[data-safety]").forEach(function (b) {
      b.onclick = function () { safetyForm(b.getAttribute("data-safety")); };
    });

    // live permit snapshot
    var list = S.permits.filter(function (p) { return LIVE.indexOf(p.status) >= 0; })
      .filter(function (p) { return S.plant === "all" || (plantById(p.plant_id) && plantById(p.plant_id).code === S.plant); });
    $("snapshot").innerHTML = "<h3>Live permits (" + list.length + ")</h3>" + permitTable(list, false);
    $("snapshot").querySelectorAll("tr[data-permit]").forEach(function (r) {
      r.onclick = function () { openPermit(r.getAttribute("data-permit")); };
    });
  }

  function nn(v) { return (v == null || v === "") ? "—" : v; }

  function permitTable(list, withActions) {
    if (!list.length) return "<p class='muted'>No permits found.</p>";
    var rows = list.map(function (p) {
      var pl = plantById(p.plant_id), u = p.unit_id ? unitById(p.unit_id) : null;
      return "<tr class='prow' data-permit='" + p.id + "'>" +
        "<td><code>" + esc(p.permit_no || "—") + "</code></td>" +
        "<td>" + esc(pl ? pl.name : "—") + (u ? " / " + esc(u.name) : "") + "</td>" +
        "<td>" + esc(p.title) + "</td>" +
        "<td>" + esc(p.type) + "</td>" +
        "<td>" + esc(p.holder_name || "—") + "</td>" +
        "<td>" + pill(p.status) + "</td>" +
        "<td>" + fmtD(p.valid_to) + "</td></tr>";
    }).join("");
    return "<div class='tablewrap'><table><thead><tr><th>Permit</th><th>Plant / unit</th><th>Title</th><th>Type</th><th>Holder</th><th>Status</th><th>Valid to</th></tr></thead><tbody>" + rows + "</tbody></table></div>";
  }

  function renderPermits() {
    var list = filteredPermits();
    $("permitsTable").innerHTML = permitTable(list);
    $("permitsTable").querySelectorAll("tr[data-permit]").forEach(function (r) {
      r.onclick = function () { openPermit(r.getAttribute("data-permit")); };
    });
    var total = list.length;
    var closed = list.filter(function (p) { return p.status === "Closed"; }).length;
    $("permitsMeta").textContent = total + " permit(s) shown · " + closed + " closed · " + (total - closed) + " on live register";
  }

  // ------------------------------------------------------------
  // LOTO + gas registers
  // ------------------------------------------------------------
  function renderLoto() {
    var rows = S.isolations.filter(function (l) {
      if (S.plant === "all") return true;
      var pl = plantById(l.plant_id); return pl && pl.code === S.plant;
    }).map(function (l) {
      var p = l.permit_id ? permitById(l.permit_id) : null;
      var pl = plantById(l.plant_id), u = l.unit_id ? unitById(l.unit_id) : null;
      return "<tr><td>" + (p ? "<a href='#' data-open='" + p.id + "'>" + esc(p.permit_no) + "</a>" : "—") + "</td>" +
        "<td>" + esc(pl ? pl.name : "—") + (u ? " / " + esc(u.name) : "") + "</td>" +
        "<td>" + esc(l.point) + "</td><td>" + esc(l.kind) + "</td>" +
        "<td class='mono'>" + esc(l.lock_ref || "—") + "</td>" +
        "<td>" + pill(l.status === "Applied" ? "Requested" : l.status === "Verified" ? "Accepted" : "Closed") +
        "<span class='muted'> " + esc(l.status) + "</span></td>" +
        "<td>" + esc(l.applied_by || "—") + "<br><span class='muted'>" + fmtD(l.applied_at) + "</span></td>" +
        "<td>" + esc(l.verified_by || "—") + "</td></tr>";
    }).join("");
    $("lotoTable").innerHTML = rows
      ? "<div class='tablewrap'><table><thead><tr><th>Permit</th><th>Plant / unit</th><th>Isolation point</th><th>Kind</th><th>Lock no.</th><th>State</th><th>Applied by</th><th>Verified by</th></tr></thead><tbody>" + rows + "</tbody></table></div>"
      : "<p class='muted'>No isolations yet.</p>";
    $("lotoTable").querySelectorAll("[data-open]").forEach(function (a) {
      a.onclick = function (e) { e.preventDefault(); openPermit(a.getAttribute("data-open")); };
    });
  }

  function renderGas() {
    var rows = S.gas.filter(function (g) {
      if (S.plant === "all") return true;
      var pl = plantById(g.plant_id); return pl && pl.code === S.plant;
    }).map(function (g) {
      var p = permitById(g.permit_id);
      return "<tr><td>" + (p ? "<a href='#' data-open='" + p.id + "'>" + esc(p.permit_no) + "</a>" : "—") + "</td>" +
        "<td>" + fmtD(g.tested_at) + "</td>" +
        "<td class='mono'>" + numn(g.o2) + "%</td><td class='mono'>" + numn(g.lel) + "% LEL</td>" +
        "<td class='mono'>" + numn(g.h2s) + " ppm</td><td class='mono'>" + numn(g.co) + " ppm</td>" +
        "<td>" + (g.passed === true ? "<span class='pill st-acc'>Pass</span>" : "<span class='pill st-can'>Fail</span>") + "</td>" +
        "<td>" + esc(g.tester || "—") + "</td><td>" + esc(g.notes || "") + "</td></tr>";
    }).join("");
    $("gasTable").innerHTML = rows
      ? "<div class='tablewrap'><table><thead><tr><th>Permit</th><th>When</th><th>O₂</th><th>LEL</th><th>H₂S</th><th>CO</th><th>Result</th><th>Tester</th><th>Notes</th></tr></thead><tbody>" + rows + "</tbody></table></div>"
      : "<p class='muted'>No gas tests yet.</p>";
    $("gasTable").querySelectorAll("[data-open]").forEach(function (a) {
      a.onclick = function (e) { e.preventDefault(); openPermit(a.getAttribute("data-open")); };
    });
  }

  function numn(v) { return (v == null || v === "") ? "—" : v; }

  // ------------------------------------------------------------
  // Permits: create / edit form
  // ------------------------------------------------------------
  function permitForm(p) {
    var isNew = !p;
    p = p || {};
    var units = S.units.filter(function (u) {
      return !p.plant_id || u.plant_id === p.plant_id;
    });
    var html =
      "<div class='field'><label>Plant</label><select id='fPlant'>" +
      S.plants.map(function (pl) {
        return "<option value='" + pl.id + "'" + (p.plant_id === pl.id ? " selected" : "") + ">" + esc(pl.name) + "</option>";
      }).join("") + "</select></div>" +
      "<div class='field'><label>Unit (optional)</label><select id='fUnit'><option value=''>—</option>" +
      units.map(function (u) {
        return "<option value='" + u.id + "'" + (p.unit_id === u.id ? " selected" : "") + ">" + esc(u.name) + "</option>";
      }).join("") + "</select></div>" +
      "<div class='field'><label>Type of work</label><select id='fType'>" +
      ["Cold work", "Hot work", "Work at height", "Confined space", "Electrical isolation", "Excavation", "Radiography", "General work"]
        .map(function (t) { return "<option" + (p.type === t ? " selected" : "") + ">" + t + "</option>"; }).join("") +
      "</select></div>" +
      "<div class='field'><label>Title</label><input id='fTitle' maxlength='120' value='" + esc(p.title || "") + "'></div>" +
      "<div class='field'><label>Location / equipment</label><input id='fLocation' value='" + esc(p.location || "") + "'></div>" +
      "<div class='field'><label>Requested permit holder</label><input id='fHolder' value='" + esc(p.holder_name || "") + "'></div>" +
      "<div class='field2'><div class='field'><label>Valid from</label><input type='datetime-local' id='fFrom' value='" + (p.valid_from ? fmtLocal(p.valid_from) : fmtLocal(Date.now())) + "'></div>" +
      "<div class='field'><label>Valid to</label><input type='datetime-local' id='fTo' value='" + (p.valid_to ? fmtLocal(p.valid_to) : fmtLocal(Date.now() + 43200000)) + "'></div></div>" +
      "<div class='field'><label>Description of work</label><textarea id='fDesc' rows='4'>" + esc(p.description || "") + "</textarea></div>";
    openModal(isNew ? "Raise a permit" : "Edit permit " + (p.permit_no || ""), html, [
      { t: "Cancel", cls: "btn s" },
      { t: isNew ? "Raise permit" : "Save changes", cls: "btn primary", act: function () {
        var row = {
          plant_id: $("fPlant").value,
          unit_id: $("fUnit").value || null,
          type: $("fType").value,
          title: $("fTitle").value.trim(),
          location: $("fLocation").value.trim(),
          holder_name: $("fHolder").value.trim(),
          description: $("fDesc").value.trim(),
          valid_from: new Date($("fFrom").value).toISOString(),
          valid_to: new Date($("fTo").value).toISOString()
        };
        if (!row.title) { toast("Give the permit a title.", true); return; }
        var q = isNew ? sb.from("permits").insert(row) : sb.from("permits").update(row).eq("id", p.id);
        q.then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          if (!isNew && S.permitId && permitById(S.permitId)) {
            toast("Permit saved.");
            backToPermit();
          } else {
            closeModal();
            load();
            toast(isNew ? "Permit raised." : "Permit saved.");
          }
        });
      } }
    ]);
    $("fPlant").onchange = function () {
      var us = S.units.filter(function (u) { return u.plant_id === $("fPlant").value; });
      $("fUnit").innerHTML = "<option value=''>—</option>" + us.map(function (u) {
        return "<option value='" + u.id + "'>" + esc(u.name) + "</option>";
      }).join("");
    };
  }

  // ------------------------------------------------------------
  // Permit modal
  // ------------------------------------------------------------
  function openPermit(id) {
    var p = permitById(id);
    if (!p) return;
    S.permitId = id;
    S._pane = null;
    loadPhotos(id).then(function () { renderPermitModal(); });
    renderPermitModal();
  }

  function renderPermitModal() {
    var p = permitById(S.permitId);
    if (!p) { closeModal(); return; }
    var pl = plantById(p.plant_id), u = p.unit_id ? unitById(p.unit_id) : null;
    var live = LIVE.indexOf(p.status) >= 0;

    // action buttons by role and status
    var acts = [];
    if (isAdmin()) {
      if (p.status === "Requested") acts.push(["Issue permit", "primary", "issue"]);
      if (p.status === "Requested") acts.push(["Reject", "s", "reject"]);
      if (live) acts.push(["Revalidate", "s", "revalidate"]);
      if (p.status !== "Closed" && p.status !== "Cancelled") acts.push(["Close out", "s", "close"]);
      if (p.status !== "Cancelled" && p.status !== "Closed") acts.push(["Cancel", "danger", "cancel"]);
      acts.push(["Edit details", "s", "edit"]);
    }
    if (canAct()) {
      if (p.status === "Issued") acts.push(["Accept", "primary", "accept"]);
      if (p.status === "Accepted") acts.push(["Suspend", "warn", "suspend"]);
      if (p.status === "Suspended") acts.push(["Resume", "primary", "accept"]);
      if (p.status === "Issued" || p.status === "Accepted") acts.push(["Hand back", "s", "handback"]);
    }

    var html = "<div class='pm-head'>" +
      "<div><code class='bigmono'>" + esc(p.permit_no || "") + "</code><h2>" + esc(p.title) + "</h2>" +
      "<p class='muted'>" + esc(pl ? pl.name : "") + (u ? " / " + esc(u.name) : "") + " · " + esc(p.type) +
      " · " + esc(p.location || "no location") + "</p></div><div>" + pill(p.status) + "</div></div>";

    html += "<div class='permgrid'><div>" +
      "<span class='lbl'>Holder</span><b>" + esc(p.holder_name || "—") + "</b></div>" +
      "<div><span class='lbl'>Valid from</span><b>" + fmtD(p.valid_from) + "</b></div>" +
      "<div><span class='lbl'>Valid to</span><b>" + fmtD(p.valid_to) + "</b>" +
      (p.revalidated_to ? "<br><span class='tag warn'>revalidated to " + fmtD(p.revalidated_to) + "</span>" : "") + "</div>" +
      "<div>" + (isAdmin() ? "<button class='btn s danger' data-pact='delete'>Delete permit</button>" : "") + "</div>" +
      "</div>";
    if (p.description) html += "<p class='desc'>" + nl2br(p.description) + "</p>";

    if (acts.length) {
      html += "<div class='actionrow'>" + acts.map(function (a) {
        return "<button class='btn " + a[1] + "' data-act='" + a[2] + "'>" + a[0] + "</button>";
      }).join("") + "</div>";
    }

    html += "<div class='pm-tabs'>" +
      "<button class='on' data-ptab='loto'>Isolation (LOTO)</button>" +
      "<button data-ptab='gas'>Gas tests</button>" +
      "<button data-ptab='sign'>Sign-offs</button>" +
      "<button data-ptab='jsa'>JSA</button>" +
      "<button data-ptab='pics'>Photos (<span id='photoCount'>0</span>)</button>" +
      "<button data-ptab='log'>Timeline</button></div>";
    html += "<div class='pm-body' id='pmBody'></div>";
    if (CFG.AI_ENABLED) {
      html += "<div class='airow'><button class='btn s' data-ai='jsa'>AI: draft JSA</button>" +
        "<button class='btn s' data-ai='review'>AI: safety review</button>" +
        "<button class='btn s' data-ai='briefing'>AI: toolbox briefing</button>" +
        "<button class='btn s' data-pdf='1'>Download PDF</button><span id='aiOut' class='muted'></span></div>";
    } else {
      html += "<div class='airow'><button class='btn s' data-pdf='1'>Download PDF</button></div>";
    }

    openModal("Permit", html, null, "wide");

    // wire tabs
    document.querySelectorAll("[data-ptab]").forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll("[data-ptab]").forEach(function (x) { x.classList.toggle("on", x === b); });
        renderPermitPane(b.getAttribute("data-ptab"));
      };
    });
    document.querySelectorAll("[data-act]").forEach(function (b) {
      b.onclick = function () { permitAction(b.getAttribute("data-act")); };
    });
    var del = document.querySelector("[data-pact='delete']");
    if (del) del.onclick = function () {
      if (!confirm("Delete this permit and all its records permanently?")) return;
      sb.from("permits").delete().eq("id", p.id).then(function (r) {
        if (r.error) { toast(r.error.message, true); return; }
        closeModal(); load();
      });
    };
    document.querySelectorAll("[data-ai]").forEach(function (b) {
      b.onclick = function () { aiPermit(b.getAttribute("data-ai")); };
    });
    var pdf = document.querySelector("[data-pdf]");
    if (pdf) pdf.onclick = downloadPDF;

    renderPermitPane(S._pane || "loto");
  }

  // -------- permit panes --------
  function renderPermitPane(pane) {
    var p = permitById(S.permitId);
    if (!p) return;
    var b = $("pmBody");
    S._pane = pane;

    if (pane === "loto") {
      var rows = S.isolations.filter(function (l) { return l.permit_id === p.id; }).map(function (l, i) {
        return "<tr><td>" + esc(l.point) + "</td><td>" + esc(l.kind) + "</td><td class='mono'>" + esc(l.lock_ref || "—") + "</td>" +
          "<td>" + esc(l.status) + "</td><td>" + esc(l.applied_by || "—") + "</td><td>" + esc(l.verified_by || "—") + "</td>" +
          "<td>" + isoButtons(l) + "</td></tr>";
      }).join("");
      b.innerHTML = (rows
        ? "<div class='tablewrap'><table><thead><tr><th>Point</th><th>Kind</th><th>Lock</th><th>State</th><th>Applied by</th><th>Verified by</th><th></th></tr></thead><tbody>" + rows + "</tbody></table></div>"
        : "<p class='muted'>No isolation points yet. Add one before work starts on an isolated system.</p>")
        + (canAct() ? "<button class='btn s' id='addIso'>Add isolation point</button>" : "");
      var ai = $("addIso");
      if (ai) ai.onclick = function () { isoForm(null); };
      wireIsoButtons();
    }

    if (pane === "gas") {
      var lim = S.limits.filter(function (x) { return x.plant_id === p.plant_id; })[0] ||
        { o2_min: 19.5, o2_max: 23.5, lel_max: 5, h2s_max: 10, co_max: 25 };
      var rowsG = S.gas.filter(function (g) { return g.permit_id === p.id; }).map(function (g) {
        return "<tr><td>" + fmtD(g.tested_at) + "</td><td class='mono'>" + numn(g.o2) + "</td><td class='mono'>" + numn(g.lel) +
          "</td><td class='mono'>" + numn(g.h2s) + "</td><td class='mono'>" + numn(g.co) + "</td><td>" +
          (g.passed === true ? "<span class='pill st-acc'>Pass</span>" : g.passed === false ? "<span class='pill st-can'>Fail</span>" : "—") +
          "</td><td>" + esc(g.tester || "—") + "</td><td>" + esc(g.notes || "") + "</td></tr>";
      }).join("");
      b.innerHTML = "<p class='muted'>Limits: O₂ " + lim.o2_min + "–" + lim.o2_max + " % · LEL ≤ " + lim.lel_max +
        " % · H₂S ≤ " + lim.h2s_max + " ppm · CO ≤ " + lim.co_max + " ppm" +
        (isAdmin() ? " <button class='btn s' id='editLim'>Edit limits</button>" : "") + "</p>" +
        (rowsG
          ? "<div class='tablewrap'><table><thead><tr><th>When</th><th>O₂ %</th><th>LEL %</th><th>H₂S ppm</th><th>CO ppm</th><th>Result</th><th>Tester</th><th>Notes</th></tr></thead><tbody>" + rowsG + "</tbody></table></div>"
          : "<p class='muted'>No gas tests yet.</p>")
        + (canAct() ? "<button class='btn s' id='addGas'>Record gas test</button>" : "");
      var ag = $("addGas"); if (ag) ag.onclick = function () { gasForm(null); };
      var el2 = $("editLim"); if (el2) el2.onclick = function () { gasLimitsForm(); };
    }

    if (pane === "sign") {
      var sig = (S.signoffs || []).filter(function (s) { return s.permit_id === p.id; });
      var rowsS = sig.map(function (s) {
        return "<div class='signrow' data-id='" + s.id + "'><b>" + esc(s.stage) + "</b> — <b>" + esc(s.name) + "</b>" +
          (s.role_label ? " <span class='tag'>" + esc(s.role_label) + "</span>" : "") +
          "<br><span class='muted'>" + fmtD(s.signed_at) + (s.note ? " · " + esc(s.note) : "") + "</span>" +
          (isAdmin() ? " <button class='btn s danger' data-delsign='" + s.id + "'>Remove</button>" : "") + "</div>";
      }).join("");
      b.innerHTML = "<h4>Sign-off chain</h4>" + (rowsS || "<p class='muted'>No sign-offs yet.</p>") +
        (canAct() || isAdmin() ? "<button class='btn s' id='addSign'>Add sign-off</button>" : "") +
        "<div class='field'><label>Remarks</label><textarea id='pRemark' rows='2'></textarea>" +
        "<button class='btn s' id='postRemark'>Post remark</button></div>";
      var as = $("addSign"); if (as) as.onclick = function () { signoffForm(); };
      b.querySelectorAll("[data-delsign]").forEach(function (x) {
        x.onclick = function () {
          sb.from("signoffs").delete().eq("id", x.getAttribute("data-delsign")).then(load);
        };
      });
      $("postRemark").onclick = function () {
        var v = $("pRemark").value.trim();
        if (!v) return;
        addEvent(p, "remark", v).then(function () { $("pRemark").value = ""; load(); });
      };
    }

    if (pane === "jsa") {
      var jsa = p.jsa || [];
      var rowsJ = jsa.map(function (r, i) {
        return "<tr><td>" + (i + 1) + "</td><td>" + esc(r.step || "") + "</td><td>" + esc(r.hazard || "") +
          "</td><td>" + esc(r.control || "") + "</td>" +
          (isAdmin() ? "<td><button class='btn s danger' data-deljsa='" + i + "'>✕</button></td>" : "") + "</tr>";
      }).join("");
      b.innerHTML = "<h4>Job Safety Analysis</h4>" +
        (rowsJ ? "<div class='tablewrap'><table><thead><tr><th>#</th><th>Step</th><th>Hazard</th><th>Controls</th>" +
          (isAdmin() ? "<th></th>" : "") + "</tr></thead><tbody>" + rowsJ + "</tbody></table></div>" : "<p class='muted'>No JSA yet.</p>") +
        (isAdmin() ? "<button class='btn s' id='addJsa'>Add JSA step</button>" : "");
      var aj = $("addJsa"); if (aj) aj.onclick = function () { jsaStepForm(jsa); };
      b.querySelectorAll("[data-deljsa]").forEach(function (x) {
        x.onclick = function () {
          jsa.splice(parseInt(x.getAttribute("data-deljsa"), 10), 1);
          sb.from("permits").update({ jsa: jsa }).eq("id", p.id).then(load);
        };
      });
    }

    if (pane === "pics") {
      var ph = S.photos || [];
      $("photoCount").textContent = ph.length;
      var grid = ph.map(function (f) {
        return "<div class='photo'><img src='" + f.url + "' loading='lazy'><button class='btn s danger' data-delphoto='" + f.id + "'>✕</button>" +
          "<p>" + esc(f.caption || "") + "</p></div>";
      }).join("");
      b.innerHTML = "<h4>Site photos</h4><div id='photoGrid' class='photogrid'>" + (grid || "") + "</div>" +
        (canAct() ? "<div class='field'><label>Add photo</label><input type='file' id='photoFile' accept='image/*'>" +
          "<input id='photoCap' placeholder='Caption (optional)'></div>" : "");
      b.querySelectorAll("[data-delphoto]").forEach(function (x) {
        x.onclick = function () {
          var row = ph.filter(function (y) { return y.id === x.getAttribute("data-delphoto"); })[0];
          sb.storage.from("photos").remove([row.storage_path]);
          sb.from("photos").delete().eq("id", row.id).then(load);
        };
      });
      var pf = $("photoFile");
      if (pf) pf.onchange = function () {
        var f = pf.files[0];
        if (!f) return;
        if (!/^image\//.test(f.type)) { toast("Choose an image file.", true); return; }
        if (f.size > 8 * 1024 * 1024) { toast("Photo too large (over 8 MB).", true); return; }
        var path = "permits/" + p.id + "/" + Date.now() + "_" + f.name.replace(/[^\w.\-]/g, "_");
        sb.storage.from("photos").upload(path, f).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          return sb.from("photos").insert({
            permit_id: p.id, storage_path: path,
            caption: ($("photoCap").value || "").trim(), uploaded_by: S.user.id
          });
        }).then(function (r2) {
          if (r2 && r2.error) { toast(r2.error.message, true); return; }
          load();
        });
      };
    }

    if (pane === "log") {
      var ev = (S.events || []).filter(function (e) { return e.permit_id === p.id; });
      b.innerHTML = "<h4>Timeline</h4>" + (ev.map(function (e) {
        return "<div class='logrow'><b>" + esc(e.actor || "board") + "</b> <span class='tag'>" + esc(e.kind) + "</span> " +
          esc(e.message) + "<br><span class='muted'>" + fmtD(e.created_at) + "</span></div>";
      }).join("") || "<p class='muted'>No entries yet.</p>");
    }
  }

  function isoButtons(l) {
    if (!canAct()) return "";
    var b = "";
    if (l.status === "Applied") b += "<button class='btn s' data-iso-verify='" + l.id + "'>Verify</button>";
    if (l.status !== "Removed") b += "<button class='btn s' data-iso-remove='" + l.id + "'>Remove</button>";
    if (isAdmin()) b += "<button class='btn s danger' data-iso-del='" + l.id + "'>✕</button>";
    return b;
  }
  function wireIsoButtons() {
    document.querySelectorAll("[data-iso-verify]").forEach(function (x) {
      x.onclick = function () {
        var who = prompt("Verification by (name):", S.me.full_name || "");
        if (who == null) return;
        sb.from("isolations").update({
          status: "Verified", verified_by: who, verified_at: new Date().toISOString()
        }).eq("id", x.getAttribute("data-iso-verify")).then(load);
      };
    });
    document.querySelectorAll("[data-iso-remove]").forEach(function (x) {
      x.onclick = function () {
        var who = prompt("Removed by (name):", S.me.full_name || "");
        if (who == null) return;
        sb.from("isolations").update({
          status: "Removed", removed_by: who, removed_at: new Date().toISOString(), lock_ref: ""
        }).eq("id", x.getAttribute("data-iso-remove")).then(load);
      };
    });
    document.querySelectorAll("[data-iso-del]").forEach(function (x) {
      x.onclick = function () {
        sb.from("isolations").delete().eq("id", x.getAttribute("data-iso-del")).then(load);
      };
    });
  }

  function isoForm(l) {
    var p = permitById(S.permitId);
    var units = S.units.filter(function (u) { return u.plant_id === p.plant_id; });
    openModal(l ? "Edit isolation point" : "Add isolation point",
      "<div class='field'><label>Isolation point (e.g. breaker, valve, spade)</label><input id='iPoint' value='" + esc(l ? l.point : "") + "'></div>" +
      "<div class='field'><label>Kind</label><select id='iKind'>" +
      ["Electrical", "Mechanical", "Process", "Instrument", "Other"].map(function (k) {
        return "<option" + (l && l.kind === k ? " selected" : "") + ">" + k + "</option>";
      }).join("") + "</select></div>" +
      (l ? "" : "<div class='field'><label>Unit</label><select id='iUnit'><option value=''>—</option>" +
        units.map(function (u) { return "<option value='" + u.id + "'>" + esc(u.name) + "</option>"; }).join("") + "</select></div>") +
      "<div class='field'><label>Lock / tag reference</label><input id='iLock' value='" + esc(l ? l.lock_ref : "") + "'></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: l ? "Save" : "Apply lock", cls: "btn primary", act: function () {
        var row = {
          point: $("iPoint").value.trim(), kind: $("iKind").value, lock_ref: $("iLock").value.trim(),
          unit_id: p.unit_id || ($("iUnit") ? $("iUnit").value || null : null)
        };
        if (!row.point) { toast("Describe the isolation point.", true); return; }
        if (l) {
          sb.from("isolations").update(row).eq("id", l.id).then(function () { backToPermit(); });
        } else {
          row.permit_id = p.id; row.plant_id = p.plant_id;
          row.status = "Applied";
          row.applied_by = S.me.full_name || S.me.email;
          row.applied_at = new Date().toISOString();
          sb.from("isolations").insert(row).then(function (r) {
            if (r.error) { toast(r.error.message, true); return; }
            addEvent(p, "loto", "Isolation applied at " + row.point + " (lock " + (row.lock_ref || "n/a") + ").").then(function () {
            backToPermit();
          });
          });
        }
      } }]);
  }

  function gasForm(g) {
    var p = permitById(S.permitId);
    openModal(g ? "Edit gas test" : "Record gas test",
      "<div class='field2'><div class='field'><label>Oxygen %</label><input id='gO2' type='number' step='0.1' value='" + numn(g ? g.o2 : "") + "'></div>" +
      "<div class='field'><label>LEL %</label><input id='gLEL' type='number' step='0.1' value='" + numn(g ? g.lel : "") + "'></div></div>" +
      "<div class='field2'><div class='field'><label>H₂S ppm</label><input id='gH2S' type='number' step='0.1' value='" + numn(g ? g.h2s : "") + "'></div>" +
      "<div class='field'><label>CO ppm</label><input id='gCO' type='number' step='0.1' value='" + numn(g ? g.co : "") + "'></div></div>" +
      "<div class='field'><label>Tested by</label><input id='gTester' value='" + esc(g ? g.tester : (S.me.full_name || "")) + "'></div>" +
      "<div class='field'><label>Notes</label><input id='gNotes' value='" + esc(g ? g.notes : "") + "'></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: "Save", cls: "btn primary", act: function () {
        var v = function (id) { return $(id).value === "" ? null : parseFloat($(id).value); };
        var row = { o2: v("gO2"), lel: v("gLEL"), h2s: v("gH2S"), co: v("gCO"),
          tester: $("gTester").value.trim(), notes: $("gNotes").value.trim(), tested_at: new Date().toISOString() };
        var lim = S.limits.filter(function (x) { return x.plant_id === p.plant_id; })[0] ||
          { o2_min: 19.5, o2_max: 23.5, lel_max: 5, h2s_max: 10, co_max: 25 };
        var pass = function (x, lo, hi) { return (x == null) || (x >= lo && x <= hi); };
        var anyReading = [row.o2, row.lel, row.h2s, row.co].some(function (x) { return x != null; });
        row.passed = anyReading ? (pass(row.o2, lim.o2_min, lim.o2_max) && (row.lel == null || row.lel <= lim.lel_max) &&
          (row.h2s == null || row.h2s <= lim.h2s_max) && (row.co == null || row.co <= lim.co_max)) : null;
        row.plant_id = p.plant_id;
        if (g) {
          sb.from("gas_tests").update(row).eq("id", g.id).then(function () { backToPermit(); });
        } else {
          row.permit_id = p.id;
          sb.from("gas_tests").insert(row).then(function (r) {
            if (r.error) { toast(r.error.message, true); return; }
            addEvent(p, "gas", "Gas test recorded: " + (row.passed ? "PASS" : "FAIL") +
              " (O₂ " + numn(row.o2) + "%, LEL " + numn(row.lel) + "%).").then(function () { backToPermit(); });
          });
        }
      } }]);
  }

  function gasLimitsForm() {
    var p = permitById(S.permitId);
    var lim = S.limits.filter(function (x) { return x.plant_id === p.plant_id; })[0] ||
      { o2_min: 19.5, o2_max: 23.5, lel_max: 5, h2s_max: 10, co_max: 25 };
    openModal("Gas test limits — " + (plantById(p.plant_id) || {}).name,
      "<p class='muted'>These limits apply to every permit at this plant. Set them to match the site gas test procedure.</p>" +
      "<div class='field2'><div class='field'><label>O₂ minimum %</label><input id='lO2min' type='number' step='0.1' value='" + numn(lim.o2_min) + "'></div>" +
      "<div class='field'><label>O₂ maximum %</label><input id='lO2max' type='number' step='0.1' value='" + numn(lim.o2_max) + "'></div></div>" +
      "<div class='field2'><div class='field'><label>LEL maximum %</label><input id='lLEL' type='number' step='0.1' value='" + numn(lim.lel_max) + "'></div>" +
      "<div class='field'><label>H₂S maximum ppm</label><input id='lH2S' type='number' step='0.1' value='" + numn(lim.h2s_max) + "'></div></div>" +
      "<div class='field'><label>CO maximum ppm</label><input id='lCO' type='number' step='0.1' value='" + numn(lim.co_max) + "'></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: "Save limits", cls: "btn primary", act: function () {
        var row = {
          plant_id: p.plant_id,
          o2_min: parseFloat($("lO2min").value), o2_max: parseFloat($("lO2max").value),
          lel_max: parseFloat($("lLEL").value), h2s_max: parseFloat($("lH2S").value),
          co_max: parseFloat($("lCO").value)
        };
        sb.from("gas_limits").upsert(row).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          backToPermit();
        });
      } }]);
  }

  function signoffForm() {
    var p = permitById(S.permitId);
    openModal("Add sign-off",
      "<div class='field'><label>Stage</label><select id='sStage'>" +
      ["Work party briefed", "HSE check", "Second check", "Cleared for restart", "Work party signed off", "Other"]
        .map(function (s) { return "<option>" + s + "</option>"; }).join("") + "</select></div>" +
      "<div class='field'><label>Name</label><input id='sName' value='" + esc(S.me.full_name || "") + "'></div>" +
      "<div class='field'><label>Role label (e.g. Permit issuer)</label><input id='sRole' value='" + esc(S.me.role) + "'></div>" +
      "<div class='field'><label>Note</label><input id='sNote'></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: "Sign", cls: "btn primary", act: function () {
        var row = {
          permit_id: p.id, stage: $("sStage").value, name: $("sName").value.trim(),
          role_label: $("sRole").value.trim(), note: $("sNote").value.trim()
        };
        if (!row.name) { toast("Enter the name signing.", true); return; }
        sb.from("signoffs").insert(row).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          addEvent(p, "signoff", row.stage + " signed by " + row.name + ".").then(function () { backToPermit(); });
        });
      } }]);
  }

  function jsaStepForm(jsa) {
    openModal("Add JSA step",
      "<div class='field'><label>Step</label><input id='jStep'></div>" +
      "<div class='field'><label>Hazards</label><input id='jHaz'></div>" +
      "<div class='field'><label>Controls</label><input id='jCtl'></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: "Add step", cls: "btn primary", act: function () {
        var p = permitById(S.permitId);
        jsa.push({ step: $("jStep").value.trim(), hazard: $("jHaz").value.trim(), control: $("jCtl").value.trim() });
        sb.from("permits").update({ jsa: jsa }).eq("id", p.id).then(function () { backToPermit(); });
      } }]);
  }

  // ------------------------------------------------------------
  // Permit lifecycle actions
  // ------------------------------------------------------------
  function permitAction(act) {
    var p = permitById(S.permitId);
    if (!p) return;
    var me = S.me.full_name || S.me.email;

    function upd(row, msg, extra) {
      var q = sb.from("permits").update(row).eq("id", p.id);
      q.then(function (r) {
        if (r.error) { toast(r.error.message, true); return Promise.reject(r.error); }
        var after = extra || Promise.resolve();
        return after.then(function () { return addEvent(p, "status", msg); });
      }).then(function () { load(); loadPhotos(p.id).then(renderPermitModal); })
        .catch(function () { });
    }

    function signoff(stage, name, roleLabel, note) {
      return sb.from("signoffs").insert({
        permit_id: p.id, stage: stage, name: name, role_label: roleLabel || S.me.role, note: note || ""
      });
    }

    if (act === "issue") {
      var hrs = prompt("Valid for how many hours?", "12");
      if (hrs == null) return;
      var from = new Date(), to = new Date(Date.now() + parseInt(hrs || 12, 10) * 3600000);
      upd({ status: "Issued", issued_by: me, issued_at: from.toISOString(), valid_from: from.toISOString(), valid_to: to.toISOString() },
        "Issued by " + me + ", valid until " + fmtD(to) + ".",
        signoff("Issued by", me, "Administrator"));
    }
    if (act === "reject") {
      var whyR = prompt("Reason for rejecting this permit request?");
      if (whyR == null) return;
      upd({ status: "Rejected", cancel_reason: whyR || "" }, "Request rejected by " + me + ".");
    }
    if (act === "accept") {
      var holder = p.holder_name || me;
      upd({ status: "Accepted", accepted_at: new Date().toISOString(), holder_name: holder },
        "Accepted by " + me + (p.status === "Suspended" ? ", work resumed." : ", work may start."),
        p.status === "Accepted" ? Promise.resolve() : signoff("Work accepted by", me, "Permit holder"));
    }
    if (act === "suspend") {
      upd({ status: "Suspended" }, "Suspended by " + me + ".");
    }
    if (act === "handback") {
      upd({ status: "Requested" }, "Handed back by " + me + " for re-issue.");
    }
    if (act === "revalidate") {
      var dt = prompt("New expiry (YYYY-MM-DD HH:MM):", fmtLocal(new Date(Date.now() + 43200000)).replace("T", " "));
      if (dt == null) return;
      var d = new Date(dt.replace(" ", "T"));
      if (isNaN(d)) { toast("Could not read that date.", true); return; }
      upd({ revalidated_to: d.toISOString(), valid_to: d.toISOString() }, "Revalidated by " + me + " until " + fmtD(d) + ".");
    }
    if (act === "close") {
      if (!confirm("Close out this permit?")) return;
      upd({ status: "Closed", closed_by: me, closed_at: new Date().toISOString() },
        "Closed out by " + me + ".",
        signoff("Closed out by", me, "Administrator"));
    }
    if (act === "cancel") {
      var why = prompt("Reason for cancelling?");
      if (why == null) return;
      upd({ status: "Cancelled", cancel_reason: why || "" }, "Cancelled by " + me + ": " + why);
    }
    if (act === "edit") permitForm(p);
  }

  function addEvent(p, kind, message) {
    return sb.from("events").insert({
      permit_id: p.id, plant_id: p.plant_id, kind: kind,
      message: message, actor: S.me.full_name || S.me.email
    });
  }



  // called by the sub-forms opened inside the permit modal:
  // saves data, refreshes the board, then re-opens the permit view
  function backToPermit() {
    return load().then(function () {
      if (S.permitId && permitById(S.permitId)) {
        $("modal").style.display = "";
        renderPermitModal();
      } else {
        closeModal(); load();
      }
    });
  }

  // ------------------------------------------------------------
  // Photos
  // ------------------------------------------------------------
  function loadPhotos(permitId) {
    return sb.from("photos").select("*").eq("permit_id", permitId).order("created_at", { ascending: false })
      .then(function (r) {
        if (r.error) { console.error(r.error); return; }
        var rows = r.data || [];
        if (!rows.length) { S.photos = []; return; }
        return sb.storage.from("photos").createSignedUrls(
          rows.map(function (x) { return x.storage_path; }), 43200)
          .then(function (u) {
            var urls = u.data || [];
            S.photos = rows.map(function (x, i) {
              return { id: x.id, storage_path: x.storage_path, caption: x.caption, url: urls[i] ? urls[i].signedUrl : "" };
            });
            if (S.permitId === permitId && S._pane === "pics") renderPermitPane("pics");
          });
      });
  }

  // ------------------------------------------------------------
  // PDF
  // ------------------------------------------------------------
  function downloadPDF() {
    var p = permitById(S.permitId);
    if (!p || !window.jspdf) { toast("PDF library not loaded yet — check your connection and retry.", true); return; }
    var doc = new window.jspdf.jsPDF({ unit: "pt", format: "a4" });
    var W = doc.internal.pageSize.getWidth(), M = 40;
    var pl = plantById(p.plant_id), u = p.unit_id ? unitById(p.unit_id) : null;
    var y = 0;

    doc.setFillColor(240, 90, 20); doc.rect(0, 0, W, 60, "F");
    doc.setTextColor(255); doc.setFontSize(18); doc.setFont("helvetica", "bold");
    doc.text("PERMIT TO WORK", M, 30);
    doc.setFontSize(10); doc.setFont("helvetica", "normal");
    doc.text("FIPL · " + (pl ? pl.name : "") + (u ? " · " + u.name : ""), M, 45);
    y = 90; doc.setTextColor(30);

    function line(label, value) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(9);
      doc.text(label, M, y);
      doc.setFont("helvetica", "normal");
      doc.text(String(value == null ? "" : value), M + 120, y, { maxWidth: W - M * 2 - 120 });
      y += 16;
    }
    line("Permit no.", p.permit_no);
    line("Title", p.title);
    line("Type", p.type);
    line("Location", p.location || "—");
    line("Holder", p.holder_name || "—");
    line("Status", p.status + (p.revalidated_to ? " (revalidated to " + fmtD(p.revalidated_to) + ")" : ""));
    line("Valid from", fmtD(p.valid_from) + "   to   " + fmtD(p.valid_to));
    y += 8;

    if (p.description) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text("Description of work", M, y); y += 14;
      doc.setFont("helvetica", "normal"); doc.setFontSize(9);
      var dl = doc.splitTextToSize(p.description, W - M * 2);
      doc.text(dl, M, y); y += dl.length * 12 + 8;
    }

    var iso = S.isolations.filter(function (l) { return l.permit_id === p.id; });
    if (iso.length) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text("Isolation (LOTO)", M, y); y += 6;
      headRow(["Point", "Kind", "Lock", "State", "Verified by", "Applied"]);
      iso.forEach(function (l) {
        bodyRow([l.point, l.kind, l.lock_ref, l.status, l.verified_by || "—", fmtD(l.applied_at)]);
      });
      y += 12;
    }

    var gts = S.gas.filter(function (g) { return g.permit_id === p.id; });
    if (gts.length) {
      if (y > 650) { doc.addPage(); y = 50; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text("Gas tests", M, y); y += 6;
      headRow(["When", "O2 %", "LEL %", "H2S ppm", "CO ppm", "Result", "Tester"]);
      gts.forEach(function (g) {
        bodyRow([fmtD(g.tested_at), numn(g.o2), numn(g.lel), numn(g.h2s), numn(g.co),
          g.passed === true ? "PASS" : g.passed === false ? "FAIL" : "—", g.tester || ""]);
      });
      y += 12;
    }

    var sig = (S.signoffs || []).filter(function (s) { return s.permit_id === p.id; });
    if (sig.length) {
      if (y > 650) { doc.addPage(); y = 50; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text("Sign-offs", M, y); y += 6;
      headRow(["Stage", "Name", "When", "Note"]);
      sig.forEach(function (s) { bodyRow([s.stage, s.name, fmtD(s.signed_at), s.note || ""]); });
      y += 12;
    }

    var jsa = p.jsa || [];
    if (jsa.length) {
      if (y > 620) { doc.addPage(); y = 50; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text("Job safety analysis", M, y); y += 6;
      headRow(["#", "Step", "Hazard", "Controls"]);
      jsa.forEach(function (j, i) { bodyRow([String(i + 1), j.step || "", j.hazard || "", j.control || ""]); });
    }

    function headRow(cols) {
      y += 14; doc.setFont("helvetica", "bold"); doc.setFontSize(8);
      doc.text(cols, M, y); y += 4;
      doc.setDrawColor(200); doc.line(M, y, W - M, y);
    }
    function bodyRow(cols) {
      y += 12; doc.setFont("helvetica", "normal"); doc.setFontSize(8);
      var colW = [null, 90, 60, 60];
      cols.forEach(function (c, i) {
        var t = doc.splitTextToSize(String(c == null ? "" : c), W - M * 2 - 60);
        doc.text(t.slice(0, 2), M + (i === 0 ? 0 : i * 90 + 30), y);
        if (y + t.length * 9 > y + 20) y += (t.length - 1) * 9;
      });
      if (y > 780) { doc.addPage(); y = 40; }
    }

    doc.save("PTW-" + (p.permit_no || "permit") + ".pdf");
    toast("PDF downloaded.");
  }

  // ------------------------------------------------------------
  // Analytics
  // ------------------------------------------------------------
  function renderAnalytics() {
    var scoped = S.permits.filter(function (p) {
      return S.plant === "all" || (plantById(p.plant_id) && plantById(p.plant_id).code === S.plant);
    });
    var active = scoped.filter(function (p) { return LIVE.indexOf(p.status) >= 0; }).length;
    var locks = S.isolations.filter(function (l) { return l.status !== "Removed"; }).length;
    var gasToday = S.gas.filter(function (g) { return g.tested_at && new Date(g.tested_at).toDateString() === new Date().toDateString(); }).length;
    var closed30 = scoped.filter(function (p) { return p.closed_at && daysSince(p.closed_at) <= 30; }).length;

    var cards = [["Active permits", active], ["Locks in place", locks],
      ["Gas tests today", gasToday], ["Closed in 30 days", closed30]];
    S.plants.forEach(function (pl) {
      if (S.plant !== "all" && pl.code !== S.plant) return;
      var d = daysSince(pl.last_lti_date);
      cards.push(["Days since LTI — " + pl.name, d == null ? "—" : d]);
    });
    $("statCards").innerHTML = cards.map(function (c) {
      return "<div class='stat'><span>" + esc(c[0]) + "</span><b>" + c[1] + "</b></div>";
    }).join("");

    drawCharts(scoped);
  }

  function drawCharts(scoped) {
    if (!window.Chart) return;
    if (S._chart1) { try { S._chart1.destroy(); S._chart2.destroy(); S._chart3.destroy(); } catch (e) { } }
    var colors = ["#f05a14", "#f5a623", "#2e9e5b", "#c0392b", "#7f8c8d", "#3457d5", "#8e44ad"];

    var byStatus = ["Requested", "Issued", "Accepted", "Suspended", "Closed", "Cancelled", "Rejected"].map(function (st) {
      return scoped.filter(function (p) { return p.status === st; }).length;
    });
    var ctx1 = $("chartStatus").getContext("2d");
    S._chart1 = new Chart(ctx1, {
      type: "doughnut",
      data: { labels: ["Requested", "Issued", "Accepted", "Suspended", "Closed", "Cancelled", "Rejected"],
        datasets: [{ data: byStatus, backgroundColor: colors }] },
      options: { plugins: { legend: { position: "right" } } }
    });

    var labels2 = [], data2 = [];
    S.plants.forEach(function (pl) {
      labels2.push(pl.name);
      data2.push(S.permits.filter(function (p) { return p.plant_id === pl.id; }).length);
    });
    S._chart2 = new Chart($("chartPlants").getContext("2d"), {
      type: "bar",
      data: { labels: labels2, datasets: [{ label: "All permits", data: data2, backgroundColor: "#f05a14" }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
    });

    var labels3 = [], data3 = [];
    var now = new Date();
    for (var w = 7; w >= 0; w--) {
      var end = new Date(now.getTime() - w * 7 * 86400000);
      var start = new Date(end.getTime() - 7 * 86400000);
      var n = S.gas.filter(function (g) {
        var t = g.tested_at && new Date(g.tested_at);
        return t && t >= start && t < end;
      }).length;
      labels3.push(end.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }));
      data3.push(n);
    }
    S._chart3 = new Chart($("chartTrend").getContext("2d"), {
      type: "line",
      data: { labels: labels3, datasets: [{ label: "Gas tests per week", data: data3,
        borderColor: "#f05a14", backgroundColor: "rgba(240,90,20,.15)", tension: 0.3, fill: true }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
    });
  }

  // ------------------------------------------------------------
  // Safety events, plant status, admin forms
  // ------------------------------------------------------------
  function safetyForm(plantId) {
    var opts = S.plants.map(function (p) {
      return "<option value='" + p.id + "'" + (plantId === p.id ? " selected" : "") + ">" + esc(p.name) + "</option>";
    }).join("");
    openModal("Report safety event",
      "<div class='field'><label>Plant</label><select id='sfPlant'>" + opts + "</select></div>" +
      "<div class='field'><label>Kind</label><select id='sfKind'>" +
      ["Near miss", "Incident", "Observation", "Good practice"].map(function (k) { return "<option>" + k + "</option>"; }).join("") + "</select></div>" +
      "<div class='field'><label>What happened (short title)</label><input id='sfTitle'></div>" +
      "<div class='field'><label>Details</label><textarea id='sfDesc' rows='3'></textarea></div>" +
      (isAdmin() ? "<div class='field'><label><input type='checkbox' id='sfLti' style='width:auto'> This was a Lost Time Injury (updates the plant's LTI date)</label></div>" : ""),
      [{ t: "Cancel", cls: "btn s" },
      { t: "Report", cls: "btn primary", act: function () {
        var title = $("sfTitle").value.trim();
        if (!title) { toast("Add a short title.", true); return; }
        var row = {
          plant_id: $("sfPlant").value, kind: $("sfKind").value, title: title,
          description: $("sfDesc").value.trim(), reported_by: S.me.full_name || S.me.email
        };
        function done() {
          var ltiAdmin = $("sfLti");
          if (ltiAdmin && ltiAdmin.checked) {
            sb.from("plants").update({ last_lti_date: new Date().toISOString().slice(0, 10) })
              .eq("id", row.plant_id).then(function (r) {
                if (r.error) toast(r.error.message, true);
                closeModal(); load();
              });
          } else { closeModal(); load(); }
        }
        sb.from("safety_events").insert(row).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          done();
        });
      } }]);
  }

  function renderSafety() {
    var list = S.safety.filter(function (s) {
      if (S.plant === "all") return true;
      var pl = plantById(s.plant_id); return pl && pl.code === S.plant;
    });
    $("safetyList").innerHTML = list.map(function (s) {
      var pl = plantById(s.plant_id);
      return "<div class='card ev'><div class='ev-head'><span class='pill " +
        (s.kind === "Incident" ? "st-can" : s.kind === "Good practice" ? "st-acc" : "st-sus") + "'>" + esc(s.kind) +
        "</span><b>" + esc(s.title) + "</b>" +
        (isAdmin() ? " <button class='btn s danger' data-delsf='" + s.id + "'>✕</button>" : "") + "</div>" +
        "<p class='muted'>" + esc(pl ? pl.name : "") + " · " + esc(s.reported_by || "—") + " · " + fmtD(s.created_at) + "</p>" +
        (s.description ? "<p>" + nl2br(s.description) + "</p>" : "") + "</div>";
    }).join("") || "<p class='muted'>No safety events reported yet.</p>";
    $("safetyList").querySelectorAll("[data-delsf]").forEach(function (b) {
      b.onclick = function () {
        sb.from("safety_events").delete().eq("id", b.getAttribute("data-delsf")).then(load);
      };
    });
  }

  function renderPlants() {
    var html = "<table class='planttable'><thead><tr><th>Plant</th><th>Output MW</th><th>Gas supply</th><th>Consumption</th><th>Grid export</th><th>Shift charge engineer</th><th>Last LTI</th><th></th></tr></thead><tbody>" +
      S.plants.map(function (pl) {
        var d = daysSince(pl.last_lti_date);
        return "<tr><td><b>" + esc(pl.name) + "</b></td><td>" + nn(pl.output_mw) + "</td><td>" + nn(pl.gas_supply_mmscfd) +
          " MMscfd</td><td>" + nn(pl.gas_consumption_mmscfd) + " MMscfd</td><td>" + nn(pl.grid_export_mw) +
          " MW</td><td>" + esc(pl.shift_charge_engineer || "—") + "</td><td>" +
          (pl.last_lti_date || "—") + (d == null ? "" : " <span class='tag'>" + d + " days</span>") + "</td>" +
          "<td>" + (isAdmin() ? "<button class='btn s' data-plantupd='" + pl.id + "'>Update plant status</button>" : "") +
          (isAdmin() ? " <button class='btn s' data-qr='" + pl.code + "'>QR tag</button>" : "") + "</td></tr>";
      }).join("") + "</tbody></table>";
    html += isAdmin() ? "<div class='actionrow' style='margin-top:14px'>" +
      "<button class='btn s' id='syncUnits'>Sync units from list in index.html</button>" +
      "<button class='btn s' id='unitFormBtn'>Add unit</button>" +
      "<button class='btn s' id='qrAll'>QR tags for all plants</button></div>" +
      "<div id='unitsAdmin'></div>" : "";
    $("plantsAdmin").innerHTML = html;

    if (isAdmin()) {
      $("plantsAdmin").querySelectorAll("[data-plantupd]").forEach(function (b) {
        b.onclick = function () { plantUpdForm(b.getAttribute("data-plantupd")); };
      });
      $("plantsAdmin").querySelectorAll("[data-qr]").forEach(function (b) {
        b.onclick = function () { qrModal(b.getAttribute("data-qr"), null); };
      });
      $("syncUnits").onclick = syncUnits;
      $("unitFormBtn").onclick = unitAddForm;
      $("qrAll").onclick = function () { qrModal(S.plant === "all" ? null : S.plant, null); };
      renderUnitsAdmin();
    }
  }

  function renderUnitsAdmin() {
    var rows = S.units.map(function (u) {
      var pl = plantById(u.plant_id);
      return "<tr><td>" + esc(pl ? pl.code : "") + "</td><td><b>" + esc(u.name) + "</b></td><td>" + esc(u.status) +
        "</td><td>" + nn(u.fired_hours) + "</td><td>" + nn(u.starts) + "</td><td>" + (u.next_inspection_date || "—") +
        "</td><td><button class='btn s' data-uedit='" + u.id + "'>Edit</button></td></tr>";
    }).join("");
    var host = $("unitsAdmin");
    host.innerHTML = "<h4>Units</h4><div class='tablewrap'><table><thead><tr><th>Plant</th><th>Unit</th><th>Status</th><th>Fired hours</th><th>Starts</th><th>Next inspection</th><th></th></tr></thead><tbody>" + rows + "</tbody></table></div>";
    host.querySelectorAll("[data-uedit]").forEach(function (b) {
      b.onclick = function () { unitModal(b.getAttribute("data-uedit")); };
    });
  }

  function plantUpdForm(plantId) {
    var pl = plantById(plantId);
    openModal("Update plant status — " + pl.name,
      "<div class='field2'><div class='field'><label>Output (MW)</label><input id='puOut' type='number' step='0.1' value='" + numn(pl.output_mw) + "'></div>" +
      "<div class='field'><label>Grid export (MW)</label><input id='puGrid' type='number' step='0.1' value='" + numn(pl.grid_export_mw) + "'></div></div>" +
      "<div class='field2'><div class='field'><label>Gas supply (MMscfd)</label><input id='puSup' type='number' step='0.01' value='" + numn(pl.gas_supply_mmscfd) + "'></div>" +
      "<div class='field'><label>Gas consumption (MMscfd)</label><input id='puCon' type='number' step='0.01' value='" + numn(pl.gas_consumption_mmscfd) + "'></div></div>" +
      "<div class='field2'><div class='field'><label>Shift charge engineer</label><input id='puSce' value='" + esc(pl.shift_charge_engineer || "") + "'></div>" +
      "<div class='field'><label>Last LTI date</label><input id='puLti' type='date' value='" + (pl.last_lti_date || "") + "'></div></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: "Save", cls: "btn primary", act: function () {
        var num = function (id) { return $(id).value === "" ? null : parseFloat($(id).value); };
        sb.from("plants").update({
          output_mw: num("puOut"), grid_export_mw: num("puGrid"),
          gas_supply_mmscfd: num("puSup"), gas_consumption_mmscfd: num("puCon"),
          shift_charge_engineer: $("puSce").value.trim() || null,
          last_lti_date: $("puLti").value || null
        }).eq("id", plantId).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          closeModal(); load();
        });
      } }]);
  }

  function unitModal(unitId) {
    var u = unitById(unitId);
    if (!u) return;
    var pl = plantById(u.plant_id);
    var ro = !isAdmin();
    var ni = u.next_inspection_date ? daysSince(u.next_inspection_date) : null;
    openModal(pl.name + " · " + u.name,
      "<p class='muted'>" + (ni == null ? "No next inspection date set." :
        ni > 0 ? "Inspection was due " + (-ni) + " days ago." : "Next inspection in " + (-ni) + " days.") + "</p>" +
      "<div class='field'><label>Status</label><select id='uStatus'" + (ro ? " disabled" : "") + ">" +
      ["In service", "Standby", "Maintenance", "Fault", "Out of service"].map(function (s) {
        return "<option" + (u.status === s ? " selected" : "") + ">" + s + "</option>";
      }).join("") + "</select></div>" +
      "<div class='field2'><div class='field'><label>Fired hours</label><input id='uHours' type='number' step='1' value='" + nn(u.fired_hours) + "'" + (ro ? " disabled" : "") + "></div>" +
      "<div class='field'><label>Starts</label><input id='uStarts' type='number' step='1' value='" + nn(u.starts) + "'" + (ro ? " disabled" : "") + "></div></div>" +
      "<div class='field'><label>Next inspection date</label><input id='uInsp' type='date' value='" + (u.next_inspection_date || "") + "'" + (ro ? " disabled" : "") + "></div>",
      ro ? [{ t: "Close", cls: "btn s", act: closeModal }] :
      [{ t: "Cancel", cls: "btn s" },
      { t: "Save", cls: "btn primary", act: function () {
        sb.from("units").update({
          status: $("uStatus").value,
          fired_hours: $("uHours").value === "" ? 0 : parseFloat($("uHours").value),
          starts: $("uStarts").value === "" ? 0 : parseInt($("uStarts").value, 10),
          next_inspection_date: $("uInsp").value || null
        }).eq("id", unitId).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          closeModal(); load();
        });
      } }]);
  }

  function unitAddForm() {
    var opts = S.plants.map(function (p) { return "<option value='" + p.id + "'>" + esc(p.name) + "</option>"; }).join("");
    openModal("Add unit",
      "<div class='field'><label>Plant</label><select id='naPlant'>" + opts + "</select></div>" +
      "<div class='field'><label>Unit name (e.g. GT4)</label><input id='naName'></div>",
      [{ t: "Cancel", cls: "btn s" },
      { t: "Add", cls: "btn primary", act: function () {
        var name = $("naName").value.trim();
        if (!name) { toast("Enter a unit name.", true); return; }
        sb.from("units").insert({ plant_id: $("naPlant").value, name: name })
          .then(function (r) { if (r.error) { toast(r.error.message, true); return; } closeModal(); load(); });
      } }]);
  }

  function syncUnits() {
    var plconst = window.PLANTS || [];
    var toAdd = [];
    plconst.forEach(function (pc) {
      var pl = plantByCode(pc.code);
      if (!pl) return;
      var existing = S.units.filter(function (u) { return u.plant_id === pl.id; }).map(function (u) { return u.name; });
      pc.units.forEach(function (un, i) { if (existing.indexOf(un) < 0) toAdd.push({ plant_id: pl.id, name: un, sort: i }); });
    });
    if (!toAdd.length) { toast("Units already match the list."); return; }
    sb.from("units").insert(toAdd).then(function (r) {
      if (r.error) { toast(r.error.message, true); return; }
      toast(toAdd.length + " unit(s) added."); load();
    });
  }

  // ------------------------------------------------------------
  // Team & roles
  // ------------------------------------------------------------
  function renderTeam() {
    if (!isAdmin()) {
      $("teamList").innerHTML = "<p class='muted'>Only administrators manage the team.</p><div class='tablewrap'><table><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>" +
        S.profiles.map(function (p) { return "<tr><td>" + esc(p.full_name || "—") + "</td><td>" + esc(p.email) + "</td><td>" + esc(p.role) + "</td></tr>"; }).join("") +
        "</tbody></table></div>";
      return;
    }
    var rows = S.profiles.map(function (p) {
      return "<tr data-pf='" + p.id + "'><td><b>" + esc(p.full_name || "—") + "</b><br><span class='muted'>" + esc(p.email) + "</span></td>" +
        "<td><div class='field' style='margin:0'><select class='rSel'>" +
        ["admin", "lead", "viewer"].map(function (r) { return "<option" + (p.role === r ? " selected" : "") + ">" + r + "</option>"; }).join("") +
        "</select></div></td>" +
        "<td><select class='sSel'>" +
        ["approved", "pending", "disabled"].map(function (r) { return "<option" + (p.status === r ? " selected" : "") + ">" + r + "</option>"; }).join("") +
        "</select></td><td><button class='btn s savePF'>Save</button></td></tr>";
    }).join("");
    $("teamList").innerHTML =
      "<p class='muted'>The first administrator account approves everyone else. New people start as Pending and can see nothing until approved.</p>" +
      "<div class='tablewrap'><table><thead><tr><th>Person</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>" + rows + "</tbody></table></div>";

    $("teamList").querySelectorAll("tr[data-pf]").forEach(function (tr) {
      var id = tr.getAttribute("data-pf");
      tr.querySelector(".savePF").onclick = function () {
        var row = S.profiles.filter(function (p) { return p.id === id; })[0];
        var role = tr.querySelector(".rSel").value;
        var status = tr.querySelector(".sSel").value;
        var admins = S.profiles.filter(function (p) { return p.role === "admin" && p.status === "approved"; });
        if (row.role === "admin" && (role !== "admin" || status !== "approved") && admins.length === 1 && admins[0].id === id) {
          toast("The board always keeps at least one administrator.", true);
          return;
        }
        sb.from("profiles").update({ role: role, status: status }).eq("id", id).then(function (r) {
          if (r.error) { toast(r.error.message, true); return; }
          toast("Saved."); load();
        });
      };
    });
  }

  // ------------------------------------------------------------
  // QR tags
  // ------------------------------------------------------------
  function qrModal(plantCode, unitName) {
    var plants = plantCode ? [plantByCode(plantCode)].filter(Boolean) : S.plants;
    var base = location.origin + location.pathname;
    var cell = function (pl, un) {
      var url = base + "?plant=" + encodeURIComponent(pl.code) + (un ? "&unit=" + encodeURIComponent(un) : "");
      var holder = "qr-" + pl.code + (un || "") + "-" + Math.random().toString(36).slice(2, 6);
      return "<div class='qrbox'><canvas id='" + holder + "'></canvas><p><b>" + esc(pl.name) +
        (un ? " / " + esc(un) : "") + "</b><br><span class='muted mono'>" + esc(url) + "</span></p></div>";
    };
    var html = "<p class='muted'>Print and laminate these. Scanning the code opens the board filtered to that plant and unit.</p>" +
      plants.map(function (pl) {
        var units = S.units.filter(function (u) { return u.plant_id === pl.id; }).map(function (u) { return u.name; });
        return cell(pl, null) + units.map(function (un) { return cell(pl, un); }).join("");
      }).join("");
    openModal("QR worksite tags", html, [{ t: "Print tags", cls: "btn primary", act: function () { window.print(); } }], "wide");
    if (window.QRCode) {
      document.querySelectorAll(".qrbox canvas").forEach(function (cv) {
        var box = cv.closest(".qrbox");
        var txt = box.querySelector(".mono").textContent;
        QRCode.toCanvas(cv, txt, { width: 132, margin: 1 });
      });
    }
  }

  // ------------------------------------------------------------
  // Sample permits
  // ------------------------------------------------------------
  function sampleDefs() {
    var plant = plantByCode(S.plant === "all" ? "AF" : S.plant) || S.plants[0];
    var units = S.units.filter(function (u) { return u.plant_id === plant.id; });
    var U = function (i) { return units[i] ? units[i].id : null; };
    var now = Date.now();
    return [
      { status: "Requested", type: "Cold work", title: "[SAMPLE] Replace gasket on fuel gas skid", location: "FG skid, near valve FG-012", holder_name: "A. Nwosu", valid_from: now + 3600000, valid_to: now + 3600000 * 9, description: "Replace leaking flange gasket following vibration study.", unit_id: U(0) },
      { status: "Requested", type: "Electrical isolation", title: "[SAMPLE] LT panel breaker swap", location: "LT panel room 2", holder_name: "E. Amadi", valid_from: now + 7200000, valid_to: now + 3600000 * 8, description: "Swap faulty breaker on LT feed to aux transformer.", unit_id: U(1) },
      { status: "Issued", type: "Hot work", title: "[SAMPLE] Weld repair on demin water line", location: "Water treatment bay", holder_name: "K. Kalu", valid_from: now - 3600000, valid_to: now + 3600000 * 7, description: "3GR weld repair on DN80 line after hydrotest failure.", unit_id: U(2) },
      { status: "Accepted", type: "Confined space", title: "[SAMPLE] Internal inspection of FW tank", location: "Firewater tank north", holder_name: "B. Cole (Team lead)", valid_from: now - 7200000, valid_to: now + 3600000 * 6, description: "Visual internal inspection and sludge profiling.", unit_id: null },
      { status: "Accepted", type: "Work at height", title: "[SAMPLE] Stack flare tip lamp replacement", location: "Flare stack, 60 m", holder_name: "S. Obrand (Team lead)", valid_from: now - 10800000, valid_to: now + 3600000 * 5, description: "Replace blown aviation lamps using working at height permit.", unit_id: U(3) },
      { status: "Suspended", type: "Excavation", title: "[SAMPLE] Route cable trench to fuel gas metering", location: "Between substation and FG skid", holder_name: "T. Igbinedion", valid_from: now - 86400000, valid_to: now + 3600000 * 4, description: "Trench 40 m for new feeder cable. Suspended pending underground service checks.", unit_id: null },
      { status: "Closed", type: "General work", title: "[SAMPLE] Lubrication oil top-up GT bay", location: "GT hall", holder_name: "P. Wordu", valid_from: now - 90000000, valid_to: now - 86400000, description: "Completed under standing instructions.", unit_id: U(4) },
      { status: "Rejected", type: "Radiography", title: "[SAMPLE] RT of new spool before install", location: "Pipe rack bay C", holder_name: "R. Whyte", valid_from: now - 172800000, valid_to: now - 82800000, description: "Rejected — radiography contractor certificate expired, resubmit.", cancel_reason: "Contractor certificate expired.", unit_id: null }
    ].map(function (r) {
      return {
        plant_id: plant.id, unit_id: r.unit_id, type: r.type, title: r.title,
        description: r.description, location: r.location, holder_name: r.holder_name,
        status: r.status, valid_from: new Date(r.valid_from).toISOString(),
        valid_to: new Date(r.valid_to).toISOString(),
        cancel_reason: r.cancel_reason || null,
        created_at: new Date(now - 300000).toISOString()
      };
    });
  }

  function loadSamplePermits() {
    if (!isAdmin()) { toast("Only administrators load sample data.", true); return; }
    var defs = sampleDefs();
    sb.from("permits").insert(defs).then(function (r) {
      if (r.error) { toast(r.error.message, true); return; }
      // number and timestamps land via trigger; fetch inserted rows to add events/samples
      sb.from("permits").select("*").like("title", "[SAMPLE] %").then(function (g) {
        var list = (g.data || []).filter(function (p) { return p.status !== "Closed"; });
        return Promise.all(list.slice(0, 5).map(function (p, i) {
          return sb.from("signoffs").insert({ permit_id: p.id, stage: "Issued by", name: "Demo office", role_label: "Administrator" })
            .then(function () {
              if (p.status !== "Issued" && p.status !== "Suspended") {
                return sb.from("signoffs").insert({ permit_id: p.id, stage: "Work accepted by", name: p.holder_name, role_label: "lead" });
              }
            });
        }));
      }).then(function () { toast("8 sample permits loaded (this plant)."); load(); });
    });
  }

  function removeSamplePermits() {
    if (!isAdmin()) { toast("Only administrators remove sample data.", true); return; }
    sb.from("permits").delete().like("title", "[SAMPLE] %").then(function (r) {
      if (r.error) { toast(r.error.message, true); return; }
      toast("Sample permits removed."); load();
    });
  }

  // ------------------------------------------------------------
  // CSV export
  // ------------------------------------------------------------
  function exportCSV() {
    var list = S.permits.filter(function (p) {
      return S.plant === "all" || (plantById(p.plant_id) && plantById(p.plant_id).code === S.plant);
    });
    var head = ["permit_no", "plant", "unit", "type", "title", "holder", "status", "location", "valid_from", "valid_to", "created_at"];
    var rows = list.map(function (p) {
      var pl = plantById(p.plant_id), u = p.unit_id ? unitById(p.unit_id) : null;
      return [p.permit_no, pl ? pl.name : "", u ? u.name : "", p.type, p.title, p.holder_name, p.status,
        p.location, p.valid_from, p.valid_to, p.created_at];
    });
    var csv = [head].concat(rows).map(function (r) {
      return r.map(function (v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; }).join(",");
    }).join("\r\n");
    var blob = new Blob(["\uFEFF" + csv], { type: "text/csv" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "fipl-permits-" + (S.plant === "all" ? "all" : S.plant) + ".csv";
    a.click();
    toast("CSV downloaded (" + rows.length + " permits).");
  }

  // ------------------------------------------------------------
  // AI features
  // ------------------------------------------------------------
  function permitContext(p) {
    var pl = plantById(p.plant_id), u = p.unit_id ? unitById(p.unit_id) : null;
    var iso = S.isolations.filter(function (l) { return l.permit_id === p.id; });
    var gts = S.gas.filter(function (g) { return g.permit_id === p.id; });
    return JSON.stringify({
      permit: {
        no: p.permit_no, plant: pl && pl.name, unit: u && u.name, type: p.type, status: p.status,
        title: p.title, description: p.description, location: p.location, holder: p.holder_name,
        valid_to: p.valid_to, jsa: p.jsa
      },
      isolations: iso, gas_tests: gts
    });
  }

  function aiPermit(mode) {
    var p = permitById(S.permitId);
    if (!p) return;
    var out =$("aiOut");
    out.textContent = "Thinking…";
    sb.functions.invoke("ai", { body: { mode: mode, prompt:
      mode === "jsa" ? "Draft a JSA for this permit." :
      mode === "review" ? "Review this permit for issue." :
      "Write a toolbox briefing for this permit.",
      context: permitContext(p) } }).then(function (r) {
      if (r.error) { out.textContent = ""; toast(r.error.message || "AI call failed.", true); return; }
      out.textContent = "";
      var div = document.createElement("div");
      div.innerHTML = "<h4>" + (mode === "jsa" ? "AI draft JSA" : mode === "review" ? "AI safety review" : "AI toolbox briefing") + "</h4><div class='airesult'>" + nl2br(r.data.text) + "</div>";
      $("pmBody").appendChild(div);
      if (mode === "jsa" && isAdmin()) {
        var btn = document.createElement("button");
        btn.className = "btn s"; btn.textContent = "Use as JSA (replaces current)";
        btn.onclick = function () {
          var steps = [];
          String(r.data.text).split(/\n+/).forEach(function (ln) {
            var m = ln.replace(/^\s*\d+[.)]\s*/, "").split(/\s*\|\s*/);
            if (m.length >= 3) steps.push({ step: m[0], hazard: m[1], control: m.slice(2).join(" | ") });
          });
          if (!steps.length) { toast("Could not parse the AI draft.", true); return; }
          sb.from("permits").update({ jsa: steps }).eq("id", p.id).then(function () { load(); });
        };
        div.appendChild(document.createElement("br"));
        div.appendChild(btn);
      }
    });
  }

  function askBoard() {
    var summary = S.permits.slice(0, 80).map(function (p) {
      var pl = plantById(p.plant_id);
      return p.permit_no + " [" + p.status + "] " + (pl ? pl.code : "") + ": " + p.title + " (" + p.type + ", holder " + (p.holder_name || "—") + ", valid to " + fmtD(p.valid_to) + ")";
    }).join("\n");
    var unitSum = S.units.map(function (u) {
      var pl = plantById(u.plant_id);
      return (pl ? pl.code : "?") + "/" + u.name + ": " + u.status + (u.next_inspection_date ? ", next inspection " + u.next_inspection_date : "");
    }).join("\n");
    var plantSum = S.plants.map(function (pl) {
      return pl.code + ": output " + nn(pl.output_mw) + " MW, gas supply " + nn(pl.gas_supply_mmscfd) + ", grid export " + nn(pl.grid_export_mw) + (pl.last_lti_date ? ", last LTI " + pl.last_lti_date : "") + ", SCE " + (pl.shift_charge_engineer || "—");
    }).join("\n");
    var ctx = "LIVE PERMIT REGISTER:\n" + summary + "\n\nUNIT STATUS:\n" + unitSum + "\n\nPLANTS:\n" + plantSum;

    openModal("Ask the board",
      "<div class='field'><label>Your question</label><input id='askQ' placeholder='e.g. which permits expire today?'></div><div id='askOut' class='airesult muted'></div>",
      [{ t: "Close", cls: "btn s" },
      { t: "Ask", cls: "btn primary", act: function () {
        var q = $("askQ").value.trim();
        if (!q) return;
        $("askOut").innerHTML = "Thinking…";
        sb.functions.invoke("ai", { body: { mode: "ask", prompt: q, context: ctx } }).then(function (r) {
          if (r.error) { $("askOut").textContent = ""; toast(r.error.message || "AI call failed.", true); return; }
          $("askOut").className = "airesult";
          $("askOut").innerHTML = nl2br(r.data.text);
        });
      } }]);
  }

  // ------------------------------------------------------------
  // Control room view
  // ------------------------------------------------------------
  var controlOpen = false;
  function openControl() {
    controlOpen = true;
    var ov = $("controlView");
    ov.style.display = "";
    if (S.qrUnit && S.plant === "all") {
      var found = S.units.filter(function (u) { return u.name === S.qrUnit; })[0];
      if (found) { var pl = plantById(found.plant_id); S.plant = pl ? pl.code : "all"; }
    }
    refreshControl();
    clearInterval(controlTimer);
    controlTimer = setInterval(refreshControl, 30000);
  }
  var controlTimer = null;
  function closeControl() {
    controlOpen = false;
    $("controlView").style.display = "none";
    clearInterval(controlTimer);
  }
  function refreshControl() {
    if (!controlOpen) return;
    var ov = $("controlView");
    var list = S.permits.filter(function (p) {
      if (LIVE.indexOf(p.status) < 0) return false;
      if (S.plant === "all") return true;
      var pl = plantById(p.plant_id); return pl && pl.code === S.plant;
    });
    var opts = "<option value='all'>All plants</option>" + S.plants.map(function (p) {
      return "<option value='" + p.code + "'" + (S.plant === p.code ? " selected" : "") + ">" + esc(p.name) + "</option>";
    }).join("");

    var unitTable = S.units.filter(function (u) {
      if (S.plant === "all") return true;
      var pl = plantById(u.plant_id); return pl && pl.code === S.plant;
    }).map(function (u) {
      return "<div class='chip " + (UNIT_CLASS[u.status] || "") + " big'>" + esc(u.name) + " · " + esc(u.status) + "</div>";
    }).join("");

    ov.querySelector(".ctl-inner").innerHTML =
      "<div class='ctl-head'><h1>FIPL PTW — live register</h1>" +
      "<select id='ctlPlant'>" + opts + "</select>" +
      "<span class='muted'>" + new Date().toLocaleTimeString("en-GB") + "</span>" +
      "<button class='btn s' id='ctlClose'>Exit</button></div>" +
      "<div class='ctl-units'>" + unitTable + "</div>" +
      "<table class='ctltable'><thead><tr><th>Permit</th><th>Plant / unit</th><th>Title</th><th>Holder</th><th>Status</th><th>Valid to</th></tr></thead><tbody>" +
      list.map(function (p) {
        var pl = plantById(p.plant_id), u = p.unit_id ? unitById(p.unit_id) : null;
        return "<tr><td><code>" + esc(p.permit_no || "") + "</code></td><td>" + esc(pl ? pl.name : "") + (u ? " / " + esc(u.name) : "") +
          "</td><td>" + esc(p.title) + "</td><td>" + esc(p.holder_name || "") + "</td><td>" + pill(p.status) + "</td><td>" + fmtD(p.valid_to) + "</td></tr>";
      }).join("") + "</tbody></table>";

    var plSel = document.getElementById("ctlPlant");
    if (plSel) {
      plSel.value = S.plant;
      plSel.onchange = function () { S.plant = plSel.value; refreshControl(); };
    }
    var c = $("ctlClose");
    if (c) c.onclick = closeControl;
  }

  // ------------------------------------------------------------
  // Modal plumbing
  // ------------------------------------------------------------
  function openModal(title, bodyHtml, buttons, extraClass) {
    var m = $("modal");
    $("modalTitle").innerHTML = title;
    $("modalBody").innerHTML = bodyHtml;
    var bf = $("modalFoot");
    bf.innerHTML = "";
    (buttons || []).forEach(function (b, i) {
      var el = document.createElement("button");
      el.className = b.cls || "btn";
      el.innerHTML = esc(b.t);
      el.onclick = function () {
        if (b.act) b.act();
        else if (b.t === "Cancel" || b.t === "Close") {
          if (S.permitId && permitById(S.permitId)) backToPermit();
          else closeModal();
        }
      };
      bf.appendChild(el);
    });
    m.className = "modal-open" + (extraClass ? " " + extraClass : "");
    m.style.display = "";
    $("modalBox").scrollTop = 0;
  }
  function closeModal() { $("modal").style.display = "none"; S.permitId = null; }

  function initModal() {
    $("modalClose").onclick = closeModal;
    $("modal").addEventListener("click", function (e) {
      if (e.target === $("modal")) closeModal();
    });
  }

  // ------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------
  document.addEventListener("DOMContentLoaded", function () {
    initAuth();
    initNav();
    initModal();
    showAuth("in");
    var q = new URLSearchParams(location.search);
    if (q.get("view") === "control" || q.get("unit")) {
      $("btnControlRoom").innerHTML = "Control room view";
    }
  });
})();
