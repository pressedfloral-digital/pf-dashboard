// Hover text for the dashboard: what each thing is, and where its data comes from.
// "PF API" is the Pressed Floral production app (pressedfloralapi.azurewebsites.net).

export interface HelpEntry {
  what:   string;
  source: string;
}

const STATUS_COUNTS_SOURCE =
  'PF API order counts by status and location (/OrderProducts/CountsByLocation), loaded when the page opens. Click the number for the order list (PF API weekly reports).';

export const DASHBOARD_HELP = {
  // ── Top-level tabs ─────────────────────────────────────────────────────────
  'tab.dashboard': {
    what:   'Live view of where every order sits in production, by department and location, plus event-date lookups and designer response times.',
    source: 'PF API, Shopify, and the location cache in Supabase.',
  },
  'tab.scheduling': {
    what:   'Weekly staffing schedules, queue sizes, and weekly actuals for each department and location.',
    source: 'Weekly actuals and schedule settings saved in Supabase, live queue counts from the PF API, and event dates from Shopify.',
  },
  'tab.inventory': {
    what:   'Frame and component stock against the orders coming up in the design queue, plus what to reorder from suppliers.',
    source: 'Katana MRP (recipes, stock, purchase orders) matched to Shopify order line items.',
  },
  'tab.scorecards': {
    what:   'Monthly scorecards for managers and departments.',
    source: 'Weekly actuals in Supabase, rolled up by month.',
  },
  'tab.kpis': {
    what:   'Every department KPI side by side against its target, over rolling time windows.',
    source: 'Weekly actuals and labor uploads saved in Supabase; targets are set in the dashboard code.',
  },
  'tab.designQuality': {
    what:   'Weekly Design Quality grading: random frames per designer (1 under 20 hrs, 2 for 20–30, 3 for 30+) scored on the 23-point rubric.',
    source: 'Frames that first reached No Response that week, from the PF API; hours from the Rippling upload; grades saved in Supabase.',
  },
  'tab.growth': {
    what:   'Sales by state, which location each state routes to, and the forecast for planned routing moves.',
    source: 'Shopify sales by state, plus routing rules and forecast snapshots saved in Supabase.',
  },
  'tab.labor': {
    what:   'Labor cost forecast and actuals per order (admins only).',
    source: 'Rippling payroll uploads and weekly actuals saved in Supabase.',
  },
  'tab.team': {
    what:   'Who can sign in to the dashboard, their role, department, and location.',
    source: 'Clerk sign-in accounts plus user profiles in Supabase.',
  },
  'tab.preview': {
    what:   'Status Ownership (in progress): each manager\'s statuses, how long projects have waited in each, and the projects in a status. Cancelled, shipped and non-project items are left out, and doubtful ones sit in Needs review until someone marks them as fine or excludes them. Visible to general managers and accounts on the preview allowlist.',
    source: 'PF API weekly order reports (current status) and status change log (when each project entered its status, copied every 30 minutes); Shopify orders (checked every 4 hours); managers from Team Access profiles. Access: general managers, plus PREVIEW_VIEW_USER_IDS (Clerk user IDs).',
  },

  // ── Department Dashboard ───────────────────────────────────────────────────
  'dash.location': {
    what:   'Picks which location the Pipeline and Response Times sections show. "All" adds Utah and Georgia together.',
    source: 'Locations found in the PF API pipeline counts.',
  },
  'pipeline.title': {
    what:   'How many orders are in each production status right now, grouped by department.',
    source: STATUS_COUNTS_SOURCE,
  },
  'pipeline.inQueue': {
    what:   'Orders placed whose bouquet has not arrived yet (status "Order Received"). Not counted in any department.',
    source: 'PF API order counts (/OrderProducts/CountsByLocation).',
  },
  'pipeline.shopifyCheck': {
    what:   'Checks every Ready to Frame / Ready to Seal order against Shopify and flags ones that are cancelled, refunded, already fulfilled, store pickup, $0, or over 12 months old.',
    source: 'PF API weekly reports for the orders, then a Shopify lookup for each one. Runs only when clicked.',
  },
  'pipeline.export': {
    what:   'Downloads a CSV of all orders in Ready to Frame and Ready to Seal.',
    source: 'PF API weekly reports (/OrderProducts/WeeklyReport).',
  },
  'pipeline.dept.Preservation': {
    what:   'Orders with Preservation: bouquet received through almost ready to frame. The big number is the total of the rows below.',
    source: STATUS_COUNTS_SOURCE,
  },
  'pipeline.dept.Design': {
    what:   'Orders with Design: ready to frame, waiting on the client, disapproved, or approved. The big number is the total of the rows below.',
    source: STATUS_COUNTS_SOURCE,
  },
  'pipeline.dept.Fulfillment': {
    what:   'Orders with Fulfillment: ready to seal through preparing to ship. The big number is the total of the rows below.',
    source: STATUS_COUNTS_SOURCE,
  },
  'pipeline.onHold': {
    what:   'Open orders tagged "hold" in Shopify. Click to see which ones.',
    source: 'Shopify open orders with the "hold" tag.',
  },

  // Status rows (shared by Pipeline and Sorted by Location)
  'status.bouquetReceived':      { what: 'Bouquet has arrived and is waiting to start preservation.', source: STATUS_COUNTS_SOURCE },
  'status.checkedOn':            { what: 'Bouquet has had its first check-in by Preservation.', source: STATUS_COUNTS_SOURCE },
  'status.progress':             { what: 'Flowers are actively being pressed / preserved.', source: STATUS_COUNTS_SOURCE },
  'status.almostReadyToFrame':   { what: 'Preservation is nearly done; the order will move to Design soon.', source: STATUS_COUNTS_SOURCE },
  'status.readyToFrame':         { what: 'Flowers are ready and waiting for a designer to build the frame.', source: STATUS_COUNTS_SOURCE },
  'status.frameCompleted':       { what: 'Design was sent to the client and we are waiting for them to respond.', source: STATUS_COUNTS_SOURCE },
  'status.disapproved':          { what: 'Client asked for changes to the design.', source: STATUS_COUNTS_SOURCE },
  'status.approved':             { what: 'Client approved the design; it is headed to Fulfillment.', source: STATUS_COUNTS_SOURCE },
  'status.readyToSeal':          { what: 'Approved frame waiting to be sealed.', source: STATUS_COUNTS_SOURCE },
  'status.glued':                { what: 'Frame has been glued / sealed and is curing.', source: STATUS_COUNTS_SOURCE },
  'status.readyToPackage':       { what: 'Finished frame waiting to be packaged.', source: STATUS_COUNTS_SOURCE },
  'status.readyToFulfill':       { what: 'Packaged and waiting for a shipping label.', source: STATUS_COUNTS_SOURCE },
  'status.preparingToBeShipped': { what: 'Label made; waiting for carrier pickup.', source: STATUS_COUNTS_SOURCE },

  'sorted.title': {
    what:   'Same pipeline split into Utah and Georgia side by side, including orders that have no location in the PF app (matched to a location by staff or bouquet uploader).',
    source: 'PF API counts plus the order-location cache in Supabase (uuid_location_cache).',
  },
  'sorted.location': {
    what:   'Total orders in production at this location.',
    source: 'PF API counts plus resolved unassigned orders from the Supabase location cache.',
  },
  'sorted.unsorted': {
    what:   'Orders we still could not place at a location. Orders numbered below #22000 are assumed cancelled (from before location tracking).',
    source: 'Supabase location cache (uuid_location_cache).',
  },
  'sorted.resolve': {
    what:   'Tries to give unassigned orders a location using the staff member working on them.',
    source: 'Supabase staff → location list (staff_locations), applied to the location cache.',
  },
  'sorted.sync': {
    what:   'Rescans the PF app and rebuilds the order-location cache. Slow; also runs on a schedule.',
    source: 'PF API weekly reports and order search, written to Supabase.',
  },
  'sorted.refresh': {
    what:   'Reloads the counts on this section without rescanning.',
    source: 'PF API counts + Supabase location cache.',
  },

  'event.title': {
    what:   'Finds orders whose wedding / event date falls in the chosen range, so you can plan around upcoming events.',
    source: 'Shopify orders from the last 2 months, matched on their event-date tag.',
  },

  'response.title': {
    what:   'How long designers take to reply after a client sends a message. Green is under 1 hour, amber under 4 hours, red over 4 hours.',
    source: 'PF API order conversations (/OrderConversation/Messages) for orders in the date range, grouped by assigned designer. Runs only when you click Calculate.',
  },
  'response.average': {
    what:   'Average reply time across every client message in the range, all designers combined.',
    source: 'PF API order conversations.',
  },

  // ── Inventory ──────────────────────────────────────────────────────────────
  'inv.view.order': {
    what:   'Which Katana components to order, and by when, so they arrive before the Design schedule needs them.',
    source: 'Katana stock and open purchase orders, set against the Design schedule built from PF API orders.',
  },
  'inv.view.supplier': {
    what:   'A sheet per supplier showing when each of their items has to arrive, week by week or month by month, to print or download and send them.',
    source: 'The What to order plan (Katana stock, open purchase orders and recipes against the Design schedule), including manager edits.',
  },
  'inv.view.schedule': {
    what:   'Frames, backing and glass each upcoming week needs, order by order, in the order Design will work them.',
    source: 'PF API orders in Ready to Frame (plus late Preservation), their Shopify add-ons, and Design capacity from the Weekly Schedule.',
  },
  'inv.view.designed': {
    what:   'Frames, backing and glass already built into pieces that are designed but not shipped. Katana still counts them as in stock, so What to order subtracts them.',
    source: 'PF API orders in No Response, Approved, Disapproved, Glued, Ready to Seal, Ready to Package and Ready to Fulfill, their Shopify add-ons, and Katana recipes.',
  },
  'inv.view.supplyPo': {
    what:   'Builds the every-two-weeks Border and Square and InLine Ovals POs for both locations, sized to the plan\'s spending target, and creates them in Katana as Drafts.',
    source: 'Live Katana stock, the saved Design schedule (same rows as Download CSV), the uploaded Supply PO Plan workbook, and manual adjustments.',
  },
  'inv.supplyPo.title': {
    what:   'Need per SKU = demand through PO date + planning lead time + cover, plus safety stock, minus in stock and expected. Cover grows a week at a time until the location reaches its target, then the last week is added line by line, soonest run-low first.',
    source: 'Ported from the Nov/Dec 2026 Python scripts. See docs/supply-po-builder.md.',
  },
  'inv.supplyPo.poDate': {
    what:   'The day the POs go out. Picks the spending target and sets when stock is expected to arrive.',
    source: 'Defaults to today.',
  },
  'inv.supplyPo.target': {
    what:   'Total for this cycle across both locations and both suppliers. Leave blank to use the plan; type an amount to override it.',
    source: '"Their curve at ~half" targets (Spending targets & settings below). A date with no PO uses the nearest earlier one.',
  },
  'inv.supplyPo.split': {
    what:   'How the cycle target is split. Auto: by bouquets received over the last 8 weeks, with each location getting at least the minimum taken from the other.',
    source: 'Queue rows whose intake date source is Bouquet received, in the window shown.',
  },
  'inv.supplyPo.queue': {
    what:   'Every scheduled order line by design week, turned into parts (frames, sticks, glass, linen, foam…).',
    source: 'The Inventory tab\'s last saved Design schedule for each location.',
  },
  'inv.supplyPo.plan': {
    what:   'Weekly planned lines (to top up demand past the last full queue week) and the price list (median unit cost per SKU).',
    source: 'The "Supply PO Plan – UT + GA 12-month options" workbook: Design Forecast and Recommended PO Lines tabs.',
  },
  'inv.supplyPo.katana': {
    what:   'In stock, Expected (open POs), Safety stock and Average cost for every Border and Square / InLine Ovals SKU. Committed is never used.',
    source: 'Katana API, read when you build.',
  },
  'inv.supplyPo.adjustments': {
    what:   'Corrections Katana doesn\'t know about yet (event losses, count fixes). Added to In stock before quantities and run-low dates are computed.',
    source: 'Saved per location until cleared.',
  },
  'inv.supplyPo.toDate': {
    what:   'What has been ordered on cycle POs before this PO date, against the plan\'s cumulative target, so drift is visible.',
    source: 'PO history: Drafts created here plus POs logged by hand. Off-cycle POs are shown separately.',
  },
  'inv.supplyPo.export': {
    what:   'Summary, Rush + needed soon, and one tab per PO, with live formulas for line totals and subtotals.',
    source: 'The quantities on screen, including your edits.',
  },
  'inv.supplyPo.rush': {
    what:   'Rush: runs below safety stock before the order would arrive. Needed soon: within the next few weeks after arrival.',
    source: 'Arrival = PO date + actual lead time (B&S ~4 weeks, InLine ~6).',
  },
  'inv.supplyPo.warnings': {
    what:   'Parts the rules produced that Katana doesn\'t have, stock below zero, and queue items with no stock, order or safety stock.',
    source: 'This build.',
  },
  'inv.supplyPo.history': {
    what:   'Every cycle whose Drafts were created here, plus cycles and off-cycle POs logged by hand.',
    source: 'Supabase supply_po_runs.',
  },
  'inv.supplyPo.settings': {
    what:   'The plan\'s spending curve and the builder\'s rules. Admins only.',
    source: 'Saved in schedule_settings.',
  },
  'inv.csv': {
    what:   'Downloads the order-by-order list below as a spreadsheet.',
    source: 'The same data shown on this view.',
  },
  'inv.schedule.title': {
    what:   'How many of each frame, backing and glass Design will use each week if it works orders oldest-intake first.',
    source: 'PF API orders + Shopify Backing/Glass add-ons, scheduled against Design capacity saved in Supabase.',
  },
  'inv.plan.title': {
    what:   'Each scheduled order broken into its Katana recipe, taken out of stock week by week. The number is what you still need to order.',
    source: 'Katana MRP recipes, stock and open purchase orders. Manager edits are saved in Supabase.',
  },
  'inv.orderNow': {
    what:   'Items whose order-by date is this week or already passed, given each supplier\'s lead time.',
    source: 'Katana stock vs. the Design schedule, with supplier lead times set in the dashboard code.',
  },
  'inv.expedite': {
    what:   'Components already on order in time to cover the total, but whose purchase order arrives after the Design schedule needs them. Ask the supplier to ship that many sooner.',
    source: 'Katana open purchase orders (row arrival dates) against available stock and the Design schedule.',
  },
  'inv.overdue': {
    what:   'Items with part of their on-order quantity on a purchase order past its arrival date. The plan counts it as arriving now; "Short without them" is the week stock runs out if it doesn\'t come before the next on-time PO.',
    source: 'Katana open purchase orders (row arrival dates) against available stock and the Design schedule.',
  },
  'inv.createPos': {
    what:   'Groups what needs ordering by supplier so you can create purchase orders.',
    source: 'Katana (purchase orders are created there).',
  },
  'inv.col.intake':       { what: 'The week the order\'s bouquet came in. Design works oldest intake first.', source: 'PF API order history.' },
  'inv.col.total':        { what: 'Total needed across all the weeks shown.', source: 'Sum of the weeks in this row.' },
  'inv.col.supplier':     { what: 'Who we buy this component from.', source: 'Katana MRP supplier on the item.' },
  'inv.col.toOrder':      { what: 'How many more to order to cover every week shown.', source: 'Needed minus Katana in-stock and on-order.' },
  'inv.col.neededWk':     { what: 'Amount of this component the week\'s scheduled orders use.', source: 'Katana recipes × the Design schedule.' },
  'inv.col.neededThru':   { what: 'Total this component is needed through the end of the schedule.', source: 'Katana recipes × the Design schedule.' },
  'inv.col.inStock':      { what: 'On hand at this location according to Katana (negative counts as 0). Includes pieces already built into designs that haven\'t shipped.', source: 'Katana MRP stock.' },
  'inv.col.inDesigns':    { what: 'Already built into pieces that are designed but not shipped (No Response through Ready to Fulfill). Katana still counts them until the order is fulfilled.', source: 'PF API order statuses × Katana recipes, including each order\'s backing and glass.' },
  'inv.col.available':    { what: 'What\'s really free to use: Katana stock minus what\'s already in designs. The order plan works from this.', source: 'Katana stock − In designs.' },
  'inv.col.onOrder':      { what: 'Already on an open purchase order and not received yet. Hover to see when each PO is due; ⚑ means it arrives too late.', source: 'Katana MRP purchase orders and their arrival dates.' },
  'inv.col.orderBy':      { what: 'Latest week to place the order so it arrives in time, using the supplier\'s lead time.', source: 'Calculated from the schedule and lead times.' },
  'inv.col.usePerWk':     { what: 'Average used per week in the current schedule.', source: 'Katana recipes × the Design schedule.' },
  'inv.col.coveredUntil': { what: 'Week stock plus on-order runs out at the current pace.', source: 'Katana stock ÷ weekly use.' },
  'inv.col.poQty':        { what: 'Quantity that will go on the purchase order, in the supplier\'s unit.', source: 'Calculated shortfall; you can edit it before creating the PO.' },

  // ── Scorecards ─────────────────────────────────────────────────────────────
  'sc.title': {
    what:   'Monthly cost per order (CPO), ratios and production, with goals for next month.',
    source: 'Supabase: Rippling payroll uploads (weekly_labor_cost), weekly team actuals, and saved goals (scorecard_goals).',
  },
  'sc.cpoByDept':  { what: 'Labor cost ÷ production for each department, by month. Green = at/under goal, amber = between goal and minimum, red = over minimum.', source: 'Rippling payroll uploads + weekly production actuals in Supabase.' },
  'sc.blended':    { what: 'Utah and Georgia CPO and ratios combined into one company number. Excludes Resin.', source: 'Rippling payroll uploads + weekly actuals in Supabase.' },
  'sc.production': { what: 'Units each department finished per month: frames, bouquets, orders shipped, resin pieces.', source: 'Weekly actuals in Supabase (team_member_week_actuals).' },
  'sc.ratios':     { what: 'Each team member\'s hours ÷ units completed by month. Lower is better; compared to role targets.', source: 'Weekly hours and production in Supabase.' },
  'sc.whatIf':     { what: 'Scratch pad: change ratios for a group and see how CPO would move. Nothing here is saved.', source: 'Starts from this page\'s numbers.' },
  'sc.targets':    { what: 'Hours-per-unit goal for each role level (Specialist, Senior, Master).', source: 'Set in the dashboard code (ratioTargets).' },
  'sc.l3':         { what: 'Average of the last 3 complete months.', source: 'The months in this row.' },
  'sc.ytd':        { what: 'Average of every month so far this year.', source: 'The months in this row.' },
  'sc.goal':       { what: 'The target for next month. Click a cell to edit.', source: 'Saved goals in Supabase (scorecard_goals).' },
  'sc.minimum':    { what: 'The worst acceptable number for next month. Click a cell to edit.', source: 'Saved goals in Supabase (scorecard_goals).' },

  // ── All KPIs ───────────────────────────────────────────────────────────────
  'kpi.title':     { what: 'Ratio (hours per unit) and CPO (labor cost per unit) for every department and location.', source: 'Weekly actuals and Rippling payroll uploads in Supabase, via /api/kpis. Recalculated on every load.' },
  'kpi.location':  { what: 'Which location\'s numbers to show. Combined adds both.', source: '—' },
  'kpi.metric':    { what: 'Ratio = hours ÷ units (managers excluded). CPO = labor cost ÷ units.', source: 'Weekly hours/production and payroll in Supabase.' },
  'kpi.time':      { what: 'The period each number covers. "Est." months are projected from the saved schedules, not actuals.', source: 'Actuals for past periods; Scheduling rosters for estimates.' },
  'kpi.compare':   { what: 'What the small delta under each cell compares against: each person\'s own ratio (Estimated), their role target (Expected), or the stricter of the two (Goal).', source: 'The saved schedule for that period.' },
  'kpi.gm':        { what: 'Whether general manager salaries are added into CPO.', source: 'Manager salaries set in the dashboard code.' },
  'kpi.bonus':     { what: 'Whether monthly performance bonuses are added into CPO. Bonus data lags about 3–4 weeks.', source: 'Monthly bonus upload from Rippling.' },
  'kpi.metricCol': { what: 'The measure in each row.', source: '—' },
  'kpi.period':    { what: 'The week, month or quarter each row covers.', source: '—' },

  // ── Growth & Distribution ──────────────────────────────────────────────────
  'gr.companyTotal': { what: 'Bouquets expected vs. received each week, company-wide and split between Utah and Georgia.', source: 'Weekly received actuals in Supabase; forecast = same week last year × growth multiplier.' },
  'gr.lastYear':     { what: 'Bouquets received the same week last year (52 weeks back).', source: 'Weekly received actuals in Supabase.' },
  'gr.estMult':      { what: 'Growth multiplier applied to last year to get this year\'s estimate. Rolling average unless someone typed one in.', source: 'Calculated from recent weeks, or a saved weekly snapshot / manual override.' },
  'gr.estReceived':  { what: 'Forecast bouquets for the week: last year × multiplier.', source: 'Calculated.' },
  'gr.actReceived':  { what: 'Bouquets that actually came in that week.', source: 'Weekly received actuals in Supabase.' },
  'gr.variance':     { what: 'Actual minus estimated. Positive = more came in than forecast.', source: 'Calculated.' },
  'gr.actMult':      { what: 'Actual received ÷ last year, i.e. the growth that really happened.', source: 'Calculated.' },
  'gr.utPct':        { what: 'Share of the forecast expected to go to Utah, based on state routing and seasonality.', source: 'Shopify shipping-state history + State Routing below.' },
  'gr.gaPct':        { what: 'Share of the forecast expected to go to Georgia.', source: '100% minus the Utah share.' },
  'gr.actualDist':   { what: 'How received bouquets actually split between locations.', source: 'Weekly received actuals in Supabase.' },
  'gr.routing':      { what: 'Planning record of which location each state ships to. Editing here does not change live order routing.', source: 'Supabase (state_location_routing).' },
  'gr.plan':         { what: 'Simulate moving a state to the other location from a start date and see the forecast change.', source: 'Shopify state-level sales history + saved planned moves in Supabase.' },
  'gr.shipping':     { what: 'Estimated shipping and CPO gain or loss per order if each state moved locations.', source: 'Formula-based FedEx estimate (not a live rate), Shopify order volume by state, and last 3 months\' CPO.' },
  'gr.colOrders':    { what: 'Orders shipped to this state in the period.', source: 'Shopify order shipping states (shopify_order_state_facts).' },
  'gr.colShipUt':    { what: 'Estimated cost to ship one order to this state from Utah.', source: 'Formula estimate (shippingCost.ts).' },
  'gr.colShipGa':    { what: 'Estimated cost to ship one order to this state from Georgia.', source: 'Formula estimate (shippingCost.ts).' },
  'gr.colNetUt':     { what: 'Shipping difference plus the CPO gap if this state moved to Utah. Green = saves money.', source: 'Shipping estimate + 3-month blended CPO.' },
  'gr.colNetGa':     { what: 'Shipping difference plus the CPO gap if this state moved to Georgia. Green = saves money.', source: 'Shipping estimate + 3-month blended CPO.' },

  // ── Labor Cost ─────────────────────────────────────────────────────────────
  'lab.forecast':      { what: 'Projected labor cost for upcoming months by department.', source: 'Saved Scheduling rosters and hours × each person\'s pay rate; Preservation is staffed to expected bouquets.' },
  'lab.history':       { what: 'Past months: what the schedule planned vs. what payroll actually paid.', source: 'Rippling payroll uploads (weekly_labor_cost) + salaried managers, vs. saved schedules.' },
  'lab.gm':            { what: 'Adds general manager salaries into the totals.', source: 'Manager salaries set in the dashboard code.' },
  'lab.forecastTile':  { what: 'Projected labor cost for the period shown.', source: 'Scheduling rosters × pay rates.' },
  'lab.paid':          { what: 'Total payroll actually paid for scheduled departments over the range.', source: 'Rippling payroll uploads.' },
  'lab.planned':       { what: 'What the saved schedule said those same weeks would cost.', source: 'Saved schedules × today\'s pay rates.' },
  'lab.diff':          { what: 'Actually paid minus planned.', source: 'Calculated.' },
  'lab.worst':         { what: 'The department that went the most over its planned cost.', source: 'Calculated.' },
  'lab.presRange':     { what: 'Range of Preservation cost: lowest if hours flex to bouquets, highest if everyone works their minimum.', source: 'Expected bouquets + Preservation roster and pay.' },

  // ── Team Access ────────────────────────────────────────────────────────────
  'team.title':        { what: 'Everyone who can sign in to this dashboard.', source: 'Clerk accounts + user profiles in Supabase.' },
  'team.invite':       { what: 'Sends a sign-in invite and sets the person\'s role, location and department.', source: 'Creates a Clerk invitation and Supabase profile.' },
  'team.role':         { what: 'Controls what they can see: admins see everything, managers see their department, users see only their own dashboard.', source: 'Supabase user profile.' },
  'team.location':     { what: 'The location they work at; limits which schedules they can edit.', source: 'Supabase user profile.' },
  'team.manager':      { what: 'Who this person reports to.', source: 'Supabase user profile.' },
  'team.scheduleName': { what: 'Their name as it appears in Scheduling. Must match exactly to link their hours and production.', source: 'Supabase user profile.' },

  // ── Scheduling ─────────────────────────────────────────────────────────────
  'sched.dept.design':       { what: 'Design team schedules, queue, actuals and turnaround.', source: 'Schedules/actuals saved in Supabase; queue and production from the PF API.' },
  'sched.dept.preservation': { what: 'Preservation team schedules, staffing vs. incoming bouquets, and actuals.', source: 'Schedules/actuals saved in Supabase; bouquets received and checks from the PF API.' },
  'sched.dept.fulfillment':  { what: 'Fulfillment team schedules, queue and shipping turnaround.', source: 'Schedules/actuals saved in Supabase; queue from the PF API.' },
  'sched.dept.master':       { what: 'Everyone at a location by day, across departments, with days off and availability.', source: 'Rosters, schedules and time off saved in Supabase.' },
  'sched.dept.payroll':      { what: 'Upload Rippling payroll and hours reports that feed CPO everywhere.', source: 'Rippling report files you upload; stored in Supabase.' },
  'sched.dept.resin':        { what: 'Resin team schedule, queue and turnaround.', source: 'Resin orders synced from Shopify into Supabase; schedules saved in Supabase.' },
  'sched.dept.teamflow':     { what: 'What-if planner for Design and Fulfillment output, queues and turnaround. Never changes the real schedule.', source: 'The same live schedules, queues and bouquet estimates as Queue & Turnaround; your changes stay in this browser.' },
  'sched.dept.bloomstock':   { what: 'Handprint/paw print/footprint frames and recreations: schedule, open orders and deadlines.', source: 'Live Shopify orders for those products; hours from Rippling uploads.' },
  'sched.tab.thisweek':      { what: 'This week day by day: who\'s scheduled, planned vs. actual output, and month-to-date ratio and CPO.', source: 'Saved schedules + PF API completed production + KPI actuals.' },
  'sched.tab.schedule':      { what: 'Hours each person is scheduled each week going forward. Edits save automatically.', source: 'Schedules and rosters saved in Supabase.' },
  'sched.tab.queue':         { what: 'Every intake week, and how many weeks until it gets done at scheduled capacity.', source: 'PF API queue counts, forecast bouquets, and scheduled hours.' },
  'sched.tab.monthly':       { what: 'Hours, frames, ratio and CPO rolled up by month.', source: 'Weekly actuals + Rippling payroll in Supabase.' },
  'sched.tab.flow':          { what: 'Day by day: bouquets coming in, pressed and still waiting, hours used or short, and whether each day stays within the 2-day limit.', source: 'Hours from the 52-week planner, the weekly bouquet estimate split by the daily mix, and live received/pressed counts for days already past.' },
  'sched.flow.hoursNeeded':  { what: 'Hours to press this week’s estimated bouquets plus anything carried in from last week, at the team’s scheduled ratio.', source: 'Scheduled hours from the 52-week planner and the weekly bouquet estimate (Daily Flow tab).' },
  'sched.flow.carry':        { what: 'Bouquets still waiting at the end of Friday if the week runs as scheduled. They’re added to next week’s hours needed.', source: 'Daily Flow tab simulation.' },
  'sched.flow.dots':         { what: 'Each weekday’s turnaround: green = pressed within a day, amber = some wait overnight, red = some wait past 2 days.', source: 'Daily Flow tab simulation, using the daily order mix.' },
  'sched.tab.historicals':   { what: 'Week-by-week actual hours and production per person. Editable.', source: 'Weekly actuals in Supabase; synced counts from the PF API.' },
  'sched.kpi':               { what: 'Month-to-date pace against goal. Green = at/under goal, yellow = between goal and expected, red = worse than expected.', source: 'Weekly actuals + Rippling payroll via /api/kpis.' },
  'sched.staffingCheck':     { what: 'Whether each week\'s scheduled Preservation capacity covers the bouquets estimated to arrive that week.', source: 'Scheduled hours × ratios vs. the bouquet forecast (Growth & Distribution).' },
  'sched.hoursPerMember':    { what: 'Scheduled hours per person per week, and the output those hours should produce.', source: 'Schedules and rosters saved in Supabase.' },
  'sched.hiring':            { what: 'Try out hypothetical new hires and see how they change turnaround. Nothing is hired here.', source: 'Your inputs, saved with the schedule settings.' },
  'sched.queueTurnaround':   { what: 'Every intake week, oldest first, with the estimated weeks until it ships. Target is shown in the description.', source: 'PF API queue counts + scheduled capacity at each stage.' },
  'sched.masterSchedule':    { what: 'Everyone\'s week by day, coloured by department. Red ⚠ = over-scheduled.', source: 'Rosters, schedules, unavailability and time off saved in Supabase.' },
  'sched.monthlySummary':    { what: 'Each week attributed to the month of its Monday. Ratio = total hours ÷ total units.', source: 'Weekly actuals in Supabase.' },
  'sched.perDesigner':       { what: 'Each designer\'s hours, frames and ratio by month.', source: 'Weekly actuals in Supabase.' },
  'sched.rippling':          { what: 'Upload Rippling\'s payroll report every two weeks so CPO uses real pay. Pay is never shown to team members.', source: 'Rippling report you upload; stored in Supabase.' },
  'sched.historicals':       { what: 'Week-by-week actuals for this department and location. Edit any cell.', source: 'Weekly actuals in Supabase; synced counts from the PF API.' },
  'sched.weekActuals':       { what: 'Enter frames completed and hours worked for the selected week.', source: 'Saved to Supabase and shared with everyone.' },
  'sched.allWeeks':          { what: 'Every week saved so far.', source: 'Weekly actuals in Supabase.' },
  'sched.weeksUntilDesigned':  { what: 'Estimated weeks until this intake week is designed. Under 8 weeks means Design is scheduled to work faster than bouquets dry, so there is spare time to plan around. The real finish, with 8 weeks of drying, is the smaller line under Total to design.', source: 'Design queue (PF API) ÷ scheduled Design capacity.' },
  'sched.weeksUntilFulfilled': { what: 'Estimated weeks from today until this intake week ships.', source: 'Design estimate chained into the Fulfillment queue and capacity.' },
  'sched.bouquetsEst':       { what: 'Bouquets forecast to arrive that week.', source: 'Growth & Distribution forecast (last year × growth, split by location).' },
  'sched.disapproval':       { what: 'Disapprovals ÷ approvals. Green ≤15%.', source: 'PF API order status history.' },
  'sched.adjustOrder':       { what: 'Manually add or remove an order from someone\'s synced production.', source: 'Saved as an adjustment in Supabase.' },
  'sched.tab.messups':       { what: 'Resin orders that had to be redone, logged by hand under each team member: order #, the resin components used up, and whether it was a mistake or a mess-up.', source: 'Entries saved in Supabase; order names from Shopify; component list from Katana (Component - Resin).' },
  'resin.tab.schedule':      { what: 'Hours each Resin team member is scheduled, a full year ahead.', source: 'Resin schedule saved in Supabase.' },
  'bloom.tab.orders':        { what: 'Open bloom stock orders to sort and work. The badge counts new orders not sorted yet.', source: 'Live Shopify orders for these products.' },
  'resin.title':             { what: 'Resin team schedule, actuals and queue.', source: 'Resin orders synced from Shopify into Supabase; schedules saved in Supabase.' },
  'resin.turnaround':        { what: 'Weeks from event-date intake until each week\'s resin orders are done. Intake is the event date plus a few days.', source: 'Shopify event-date tags on resin orders + scheduled capacity.' },
  'resin.queue':             { what: 'Every open resin unit, page by page.', source: 'Resin queue synced from Shopify into Supabase.' },
  'bloom.title':             { what: 'Handprint, paw print, footprint frames and bloom recreations. Worked oldest order first.', source: 'Live Shopify orders for these products.' },
  'bloom.openOrders':        { what: 'New, Ready to Design and Influencer orders waiting to be made.', source: 'Live Shopify orders.' },
  'bloom.whatIf':            { what: 'Add extra weekly orders (e.g. a launch) to see the effect. Toggle off to compare.', source: 'Your inputs.' },
  'bloom.deadline':          { what: 'Whether everything ordered before a cutoff can be finished by a due date.', source: 'Open orders + scheduled hours ÷ ratios.' },
  'bloom.queue':             { what: 'Open orders then forecast weeks, with turnaround from order placed to finished.', source: 'Shopify orders; forecast = same week last year × growth.' },
  'bloom.hours':             { what: 'Hours and completed orders per person per week.', source: 'PF app designer assignments, synced Mondays (plus any order numbers you log) + hours from Rippling\'s Recreation department.' },
} satisfies Record<string, HelpEntry>;

export type HelpKey = keyof typeof DASHBOARD_HELP;

export function statusHelpKey(status: string): HelpKey | null {
  const key = `status.${status}`;
  return key in DASHBOARD_HELP ? (key as HelpKey) : null;
}
