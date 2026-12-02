// Orders placed by staff to test the store or the app, not real customers.
// Nothing in Shopify or the PF API marks them, so they're recognised by the
// customer name on the order (WeeklyReport's orderName). Names are compared
// whole, ignoring case, punctuation and extra spaces, so a real customer who
// only shares a first or last name is never hidden.
//
// 'Test' matches only an order whose whole name is "Test", not a customer
// whose name merely contains it.
//
// Add a name here to screen it out of the project lists that use this check.
const TEST_ORDER_NAMES = [
  'Emma Zag',
  'Emma Zagg',
  'Taylor Miller',
  'Andrew Tirpok',
  'Sarah Ferrill',
  'Hailey Hill',
  'Test',
];

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

const TEST_NAMES = new Set(TEST_ORDER_NAMES.map(normalizeName));

/** True when the order's customer name is one of the known test-order names. */
export function isTestOrderName(name: string | null | undefined): boolean {
  return !!name && TEST_NAMES.has(normalizeName(name));
}
