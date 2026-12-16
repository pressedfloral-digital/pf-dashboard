import { supabase } from '@/lib/supabase';
import type { Review } from '@/lib/projectFlags';

// Decisions on projects in the Preview tab's "Needs review" bucket: marked as
// fine, or excluded.

const PAGE = 1000;

/** Every review, by order product. */
export async function loadReviews(): Promise<Map<string, Review>> {
  const reviews = new Map<string, Review>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('pf_project_reviews')
      .select('order_product_uuid, verdict, flag, status, cleared_by_name, cleared_at')
      .order('order_product_uuid')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    (data ?? []).forEach(r => reviews.set(r.order_product_uuid, {
      verdict: r.verdict, flag: r.flag, status: r.status, by: r.cleared_by_name, at: r.cleared_at,
    }));
    if (!data || data.length < PAGE) return reviews;
  }
}
