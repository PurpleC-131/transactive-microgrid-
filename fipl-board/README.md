# FIPL Board

Permit to Work, plant status and safety for FIPL's Afam I, Omoku and Trans Amadi plants. A single-page control-room board, built by Unitrtech.

This is the standalone build of the FIPL Dashboard artifact. It runs in any modern browser with no server, no account and no setup: open `index.html` and the board is live. All data is kept on the device (localStorage for records, IndexedDB for photos), so it is a working prototype you can hand round, project on a control-room screen or use to trial the workflow before wiring it to a shared database.

---

## What is on the board

- **Three plants, eleven units.** Afam I (1 x GE GT13E2, 180 MW), Omoku (6 x Nuovo Pignone units, 150 MW) and Trans Amadi (GT4 to GT7, 4 x 25 MW), with per-unit status: running, standby, turning gear, outage.
- **Permit register.** S/N, job, plant and unit, PTW code (`UT-PLANT-TYPE-YYMM-NNN`), user department, job status, opened and closed dates, remark and history. Search, scope, department and type filters, sortable columns.
- **Sign-off chain.** Raised, isolations applied, issued, accepted, handed back, closed out. Each step is a signed declaration; the board blocks a step until its gates pass.
- **Risk assessment to QHSE.** Each permit carries a risk assessment: activity, persons at risk, hazards, controls, inherent and residual risk on a 5x5 matrix. It is saved as a draft, sent to QHSE, then accepted or returned with a QHSE reference. The permit cannot be issued until QHSE has accepted the assessment.
- **Observations.** A dedicated section to report unsafe acts, unsafe conditions, safe practice, environmental issues and improvement ideas, with severity, location, linked permit, action taken and an action-open/closed state, plus 30-day counts on each plant card and in analytics.
- **Isolation (LOTO) register.** Apply a lock, independent second-person verification, removal with confirmation, and a close-out block while any lock is still on.
- **Gas tests.** O2, LEL, H2S and CO against editable site limits, pass or fail, retest interval, and automatic "gas test due" flags.
- **Safety intelligence.** Past-validity alerts, expiring permits, permits whose risk assessment is unsent or with QHSE, open high-severity observations, SIMOPS and shared-isolation clashes, unit-condition conflicts, lock-left-on checks, long-running permits.
- **Plants overview.** Capacity, availability, reported output, gas and grid status, days since last LTI, 30-day safety events, maintenance counters (fired hours and starts against the next inspection) and a 7-day output trend.
- **Timeline and analytics.** Permit bars against a 3 to 30 day window, permits raised per month, time to issue, average duration, closed-after-validity rate and breakdowns by plant, department, type and equipment.
- **Shift handover.** A plain-text summary of the board, ready to paste into the shift log, WhatsApp or email; copy to clipboard in one click.
- **Worksite QR tags and permit PDFs.** QR code that reopens the live permit, and an A4 permit PDF with details, chain of custody, isolation register, gas tests, JSA and history.
- **Photos, JSA and safety events.** Attach worksite photos, record a job safety analysis, and log safety events per plant.
- **Control room view.** Full-screen, large-type, auto-scrolling board for a wall screen.
- **Sample data.** Eight sample permits across the three plants with isolations, locks, gas tests and history, removable in one click.

## Files

```
fipl-board/
  index.html            the app: markup, styles and the board logic
  js/claude-local.js    standalone runtime that supplies db, user,
                        downloads and assets to the page
  README.md
```

`index.html` was written as a Claude artifact and asks its host for a set of capabilities through `window.claude.use(...)`. `js/claude-local.js` provides them locally:

| Capability | Local implementation |
|---|---|
| `db` | Document store in `localStorage`: collections (`permits`, `updates`, `isolations`, `gastests`, `photos`, `events`, `observations`, `plantlog`, `jsa`, `reviews`, `people`, `unitlog`) and documents (`meta/*`, `roster/*`, `risks/*`, `reviews/*`), with live snapshots, add, update, set and delete. Reacts to changes from other tabs. |
| `user` | One local operator, owner of the store. The board runs with administrator rights, so every action is available. |
| `downloads` | CSV and PDF files save straight from the page. |
| `assets` | Photos are resized in the page and kept in IndexedDB, then served back as object URLs. |
| `sample` (AI) | Not provided, so the optional AI features stay hidden. |

## Run it

Double-click `index.html`, or serve the folder:

```bash
cd fipl-board
python -m http.server 8000
# open http://localhost:8000
```

Serving is recommended: browsers treat `file://` pages more strictly, and the QR/PDF libraries load from a CDN.

## Deploy it

Any static host works. The folder has no build step.

- **GitHub Pages:** in the repository, Settings, Pages, choose the branch and set the folder to `/fipl-board`.
- **Netlify or Vercel:** drag the `fipl-board` folder in, or point the project at it as the publish directory.
- **Any web server:** copy the folder to the web root.

## Using it

1. The board opens empty. Press **Load 8 sample permits** to see a populated board, or **New permit** to raise your own.
2. Click a row for the permit drawer: sign-off chain, risk assessment, isolations, gas tests, photos, JSA and history.
3. **Risk assessment** must be sent to QHSE and accepted before the permit can be issued. QHSE records their reference on the same tab.
4. **Observations** has its own view for day-to-day HSE notes, with a filter for action open or closed.
5. **Shift handover** builds the summary for the incoming shift.
6. **Control room view** turns the board into a large auto-scrolling wall display. Press Escape to leave it.
7. **Remove sample permits** in the footer clears the demo data.

## What is local, and what is not

- Everything is stored in the browser on this device. Two people on two machines do not see the same register, and clearing site data clears the board. Export CSV for a durable record.
- There is no sign-in, so anyone with the page can do anything. Do not put production safety records in it.
- **Risk assessment "send" is a recorded hand-off, not an email.** Sending puts the assessment in the QHSE queue with the permit and records who sent it and when; there is no mail server in this build. QHSE acceptance is recorded with a reference and a name, and the permit stays blocked until that acceptance exists.
- AI features (autofill, safety review, JSA generation, meter photo check, Ask the board) need a server-side model connection and are switched off in this build.
- Photos live in IndexedDB; records live in localStorage, which is typically limited to about 5 MB per site, so export and clear old permits periodically.
- The QR link points at the page that drew it. On a hosted copy it reopens the live permit on that host; from a local file it opens that local file.

To run it as a shared register, replace `js/claude-local.js` with a runtime that implements the same small capability surface on top of a real backend (Supabase, Firebase, or your own API). The board itself does not need to change.

## Status

Prototype. Built for the FIPL permit office, HSE and shift teams. Not a substitute for the site permit procedure or the issuing authority's judgement.
