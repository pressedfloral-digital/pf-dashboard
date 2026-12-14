# Supply PO Builder

**Inventory → Supply PO.** This builds the every-two-weeks Border and Square (B&S) and InLine Ovals POs for Utah and Georgia, sized to the plan's spending target. It creates them in Katana **as Drafts only**. Nothing is ever sent to a supplier: you open each Draft in Katana, review it and send it yourself.

## Running a cycle

1. **Refresh the queue.** Open Inventory → *Frames, backing & glass* for Utah, then for Georgia, and let each finish loading. Each finished load saves that location's Design schedule, and the builder reads the saved copy. The setup screen shows when each was saved.
2. **Check the plan sheet.** If the "Supply PO Plan – UT + GA 12-month options" workbook has changed, download it as .xlsx and upload it under *Plan sheet*.
3. **Add manual adjustments** for anything Katana doesn't know about yet, such as event losses or count corrections. Each one is added to that SKU's *In stock* and stays until you clear it.
4. **Set the PO date.** The cycle target fills in from the curve. You can override the target or the Utah / Georgia split. The plan value stays visible next to an override.
5. **Build.** This loads Katana live and computes the POs. Nothing is saved, and nothing goes to Katana.
6. **Review:**
   - Total vs. target, and spend to date vs. the plan's cumulative total
   - The *Rush + needed soon* list
   - The four PO tables, where quantities are editable and totals recalculate
   - Warnings
7. **Download XLSX** if you want the workbook. It has a Summary tab, a Rush + needed soon tab, and one tab per PO, with live formulas.
8. **Dry run** (admins) shows the exact payloads that would be sent to Katana.
9. **Create Drafts in Katana** (admins) creates one Draft per location × supplier that has lines. The PO numbers link to Katana, and the run is saved in *PO history*.

To record a cycle placed outside the tool, or an off-cycle PO such as a mini PO for one urgent item, use *PO history → Log a PO*. Off-cycle POs show against the next cycle's target, but they're not deducted automatically. Lower the cycle target yourself if they should count.

## Data sources

| Source | Where it comes from | Notes |
|---|---|---|
| Stock | Katana API `/inventory` per location | In stock, Expected, Safety stock (`safety_stock_level`), Average cost. **Committed is never used.** Only SKUs whose default supplier is Border and Square or InLine Ovals. |
| Design queue | The Inventory tab's last saved schedule (`pf_inventory_snapshots`) | Same rows as the tab's *Download CSV*. |
| Designed, not shipped | The same saved schedule (`designedLines`) | Frames already designed but not yet shipped. Their parts are subtracted from Katana's In stock (see below). |
| Forecast + prices | Uploaded plan workbook, saved in `schedule_settings` (Global / `supplyPoPlan`) | *Design Forecast*: Week of, Utah lines, Georgia lines. *Recommended PO Lines*: median Unit cost per SKU. |
| Spending targets | Seeded from "Their curve at ~half" (26 POs, $718,172); edits saved in `schedule_settings` (Global / `supplyPoTargets`) | Editable by admins under *Spending targets & settings*. |
| Manual adjustments | `schedule_settings` (per location / `supplyPoAdjustments`) | |
| Run history | `supply_po_runs` table | Migration `20261214000000_supply_po_runs.sql`. |

The Katana API key is the existing server-side `KATANA_API_KEY`. It never reaches the browser.

## The rules

- **Parts.** Each queue row becomes parts through `parts()`, a port of `model.py`. Ovals no longer add 2 × HNGHRD. Boutonnieres count as 6x8 Pressed Frames. A part SKU that Katana doesn't have at that location is dropped and listed as an *unmapped part*.
- **Timeline.**
  - Weeks run from the Monday of the PO week through the horizon.
  - The queue is treated as complete through the last "full" week: on or after the first-full-week setting, with at least 90% of the plan's lines.
  - After that week, any planned lines above the queue's are added at the queue's average part mix.
- **Hanging hardware (HNGHRD)** ships with every oval frame, so it's never demand and never goes on a PO. It's also left out of totals, run-low checks and warnings, even when Katana shows safety stock or negative stock for it, and the Draft route refuses it.
- **Designed, not shipped.** Katana keeps counting a frame's parts in stock until the order ships, even though they're already built into the piece. So each designed, not-shipped line goes through `parts()`, and those parts come out of In stock (after manual adjustments). This is the same thing the What to order view does.
  - Stock never goes below zero this way. If designed pieces use more than Katana shows, it's listed under *Designed pieces use more than Katana has*.
  - A SKU that's already negative in Katana stays negative, so the *Negative stock* warning still catches POs that arrived but weren't received.
  - A saved schedule from before this was tracked has no designed lines. The builder warns, and you can reload that location on the Inventory tab and rebuild.
- **Routing.** InLine Ovals now supplies oval and ornament glass only (`OVL-*-ART-GLASS`, `OVL-*-REG-FRONT`, `OVL-*-REG-BACK`, `ORN-GLASS`). Any other part whose Katana default supplier is still InLine is "moved": it goes on the B&S PO and gets only 4 weeks of cover.
- **Quantity.** Need = demand through (PO date + planning lead + cover) + safety stock − (in stock + expected), clipped at 0 and rounded up.
- **Cover search.**
  - Cover grows from 4 weeks until the location's total reaches its target.
  - The quantities one week below that cover are kept, and the extra for the final week is added one SKU at a time, soonest run-low first, until the target is reached.
  - If adding a whole line would go more than 3% over, only the units needed to reach the target are added.
- **Need over target.** If need-only spend (4 weeks of cover) is already over a location's target, only the need is ordered. The review screen lists the lines driving it, and Drafts can't be created until you approve going over.
- **Split.**
  - Each location's share is its count of bouquets received in the 8 weeks ending 2 weeks before the PO week.
  - A location under $6,000 is raised to $6,000, and the difference comes out of the other location, so the total stays the same.
- **Pricing.** The first of these that exists: plan-sheet median → Katana average cost at this location → the other location's average cost → family median. Drafts carry Katana's own purchase price, so the screen shows both totals.
- **Flags.**
  - Arrival = PO date + actual lead time.
  - *Rush*: the SKU runs below safety stock before arrival.
  - *Needed soon*: it runs below safety stock within 4 weeks after arrival.
  - Run-low dates are computed after manual adjustments.

## Settings

Admins can change these under *Spending targets & settings*. They're saved in `schedule_settings` (Global / `supplyPoSettings`).

| Setting | Default |
|---|---|
| Planning lead time (sizes quantities) | B&S 6 weeks, InLine 8 weeks |
| Actual lead time (arrival, for flags) | B&S 4 weeks, InLine 6 weeks |
| Cover for moved InLine parts | 4 weeks |
| Cover search | 4 to 26 weeks |
| Max over target | 3% (blank = no cap) |
| Minimum per location | $6,000 |
| First week that can count as full | 2027-01-04 |
| Full week threshold | 90% of plan lines |
| Bouquets-received window | 8 weeks, ending 2 weeks before the PO week |
| Needed soon | within 4 weeks after arrival |
| Demand horizon | 56 weeks |
| Exact fill starts from | cover − 1 |

**Differences from the Nov/Dec scripts:**
- **The exact fill starts from cover − 1.** The scripts actually started from need-only (4 weeks), because of how `po(loc, 0, maxcov=cov-1)` returns early. Starting from cover − 1 adds smaller steps, so the total lands closer to the target. Choose *need-only* in settings to get the old behavior.
- **The 3% overshoot cap is new.** It's the rule that would have trimmed Georgia's Dec 3 overshoot (4.6% over its location target).
- **Need over target now orders the full need.** The scripts stopped part-way through the need.
- **Designed, not-shipped frames are subtracted from stock.** The scripts used Katana's In stock as is, so they could under-order while those orders were waiting to ship.

## Tests

```bash
npm run test:supply-po
```

- `tests/supply-po.test.ts`:
  - `parts()`, with one test per product and branch
  - routing and pricing
  - the seeded targets summing to $718,172
  - the cover search, run-low fill order, overshoot cap, $6k minimum, moved items and manual adjustments
- `tests/supply-po-regression.test.ts` reproduces the Dec 3, 2026 cycle with boutonnieres excluded and the original settings: UT – B&S $12,875 / 43 lines, GA – B&S $12,364 / 61, GA – InLine $1,406 / 3, total $26,645. It also checks that with boutonnieres included, Georgia FC-RCT-68-SB has about 29 units of demand over 26 weeks.
  - Its fixtures are real stock data, so they're gitignored. Put the Dec 3 files in `tests/fixtures/supply-po-dec3/`: `utah-queue.csv`, `georgia-queue.csv`, `utah-katana.xlsx`, `georgia-katana.xlsx` and `plan.xlsx`. The test skips without them.
  - The Python fill sorted with pandas' unstable quicksort, so SKUs tied on the same run-low date were added in a particular order. The test reproduces that order. Normal builds break ties by Katana's item order instead.
