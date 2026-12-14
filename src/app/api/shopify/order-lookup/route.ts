import { NextRequest, NextResponse } from 'next/server';
import { getAccess, forbidden } from '@/lib/routeAccess';

// GET /api/shopify/order-lookup?order=48213
// Looks up one Shopify order by its number and returns the name on it, so
// the Resin "Mess-ups" form can show who the order is for and catch typos in
// the order number before it's saved. Read-only.

const API_VERSION = '2024-10';

interface ShopifyOrder {
  name:              string;                     // "#48213"
  created_at:        string;
  customer?:         { first_name?: string | null; last_name?: string | null } | null;
  billing_address?:  { name?: string | null } | null;
  shipping_address?: { name?: string | null } | null;
}

export async function GET(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;
  if (!access.permissions.canViewScheduling) return forbidden('You don\'t have access to Scheduling');

  const raw = (req.nextUrl.searchParams.get('order') ?? '').trim().replace(/^#/, '');
  if (!/^\d{3,10}$/.test(raw)) return NextResponse.json({ found: false });

  const domain = process.env.SHOPIFY_STORE_DOMAIN;
  const token  = process.env.SHOPIFY_ADMIN_TOKEN;
  if (!domain || !token) return NextResponse.json({ found: false, error: 'Shopify is not configured' }, { status: 500 });

  try {
    const res = await fetch(
      `https://${domain}/admin/api/${API_VERSION}/orders.json?name=%23${raw}&status=any&limit=5` +
      `&fields=name,created_at,customer,billing_address,shipping_address`,
      { headers: { 'X-Shopify-Access-Token': token }, cache: 'no-store' },
    );
    if (!res.ok) throw new Error(`Shopify orders → ${res.status}`);
    const json = await res.json() as { orders?: ShopifyOrder[] };
    // name= is a prefix-style match on some API versions — require an exact hit.
    const order = (json.orders ?? []).find(o => o.name.replace(/^#/, '') === raw);
    if (!order) return NextResponse.json({ found: false });

    const customerName = [order.customer?.first_name, order.customer?.last_name].filter(Boolean).join(' ').trim();
    const name = customerName || order.shipping_address?.name || order.billing_address?.name || null;
    return NextResponse.json({ found: true, orderName: order.name, customerName: name, createdAt: order.created_at });
  } catch (e) {
    return NextResponse.json({ found: false, error: String(e) }, { status: 502 });
  }
}
