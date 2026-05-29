// Hits the same public JSON endpoint the resale page itself calls.
// Returns { available, sold, requested, name, items } for the target category UID,
// or throws if the category isn't found.

const API_BASE = 'https://shopping-api.paylogic.com';

function findCategory(categories, uid) {
  for (const c of categories || []) {
    if (c.uid === uid) return c;
    const inner = findCategory(c.categories, uid);
    if (inner) return inner;
  }
  return null;
}

export async function fetchCategoryStatus(shopUid, categoryUid, { signal } = {}) {
  const url = `${API_BASE}/resale/${shopUid}`;
  const res = await fetch(url, {
    signal,
    headers: {
      'Accept': 'application/json',
      'Origin': 'https://resale.paylogic.com',
      'Referer': `https://resale.paylogic.com/${shopUid}/${categoryUid}`,
      'User-Agent': 'Mozilla/5.0 (paylogic-watcher; personal monitor)',
    },
  });
  if (!res.ok) {
    throw new Error(`API ${res.status} ${res.statusText}`);
  }
  const data = await res.json();
  const cat = findCategory(data.categories, categoryUid);
  if (!cat) throw new Error(`category ${categoryUid} not found in shop ${shopUid}`);
  const stats = cat.statistics || { sold: 0, available: 0, requested: 0 };
  return {
    name: (cat.name && (cat.name.nl || cat.name.en || Object.values(cat.name)[0])) || '(unknown)',
    available: Number(stats.available) || 0,
    sold: Number(stats.sold) || 0,
    requested: Number(stats.requested) || 0,
    items: (cat.items || []).map(it => ({
      product: it.product,
      price: it.unit_price?.amount,
      currency: it.unit_price?.currency,
      isSoldOut: it.is_sold_out,
      maxQuantity: it.max_quantity,
    })),
  };
}
