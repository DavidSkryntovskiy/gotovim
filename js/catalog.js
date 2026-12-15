const SHOP = 9;
const BASE = `https://catalog.cc.kz/api/v1/shop/${SHOP}`;
const CACHE_KEY = "dastarkhan-catalog-v5";
const TTL = 6 * 60 * 60 * 1000;

const SECTIONS = [345, 340, 139, 132, 79, 71, 69, 84, 129, 131, 338, 145, 108, 90, 87, 106];

const EXTRAS = [
  { q: "пельмени", ok: (n) => n.includes("пельмен") && !n.includes("приправ") },
  { q: "фарш", ok: (n) => n.includes("фарш") && !["приправ", "манты", "беляш", "пирог", "самса"].some((w) => n.includes(w)) },
  { q: "лапша бесбармачная", ok: (n) => n.includes("бесбармач") },
  { q: "соль экстра", ok: (n) => n.includes("соль") && !["ванн", "чеснок", "нитрит"].some((w) => n.includes(w)) },
  { q: "майонез", ok: (n) => n.includes("майонез") },
  { q: "горошек зеленый", ok: (n) => n.includes("горошек") },
  { q: "кукуруза консерв", ok: (n) => n.includes("кукуруза") && !["палочки", "хлопья", "каша", "фруто", "пюре", "молоч", "детск", "батон", "морож"].some((word) => n.includes(word)) },
  { q: "сосиски", ok: (n) => n.includes("сосиск") && !n.includes("корм") && !n.includes("кошек") },
  { q: "ветчина", ok: (n) => n.includes("ветчин") && !n.includes("корм") },
  { q: "шампиньоны", ok: (n) => n.includes("шампиньон") && !n.includes("корм") && !n.includes("корей") },
  { q: "фасоль", ok: (n) => n.includes("фасол") && !n.includes("стручк") && !n.includes("суп") && !n.includes("буррито") },
  { q: "курица в собственном соку", ok: (n) => n.includes("курица") && n.includes("сок") && !n.includes("корм") },
];

const GLOBAL_NONE = ["корм для", "для собак", "для кошек", "для котят"];

export function formatMoney(n) {
  return new Intl.NumberFormat("ru-RU").format(Math.round(Number(n) || 0)) + " ₸";
}

export function formatNeed(scaled) {
  if (scaled.packs) return `${scaled.packs} уп.`;
  if (scaled.pieces) return `${scaled.pieces} шт`;
  if (scaled.ml) return formatMl(scaled.ml);
  return formatG(scaled.grams || 0);
}

export function scaleAmount(ing, factor) {
  if (ing.packs) return { packs: Math.max(1, Math.round(ing.packs * factor)) };
  if (ing.pieces != null) return { pieces: Math.max(1, Math.round(ing.pieces * factor)) };
  if (ing.ml != null) return { ml: Math.max(10, Math.round(ing.ml * factor)) };
  return { grams: Math.max(10, Math.round((ing.grams || 0) * factor)) };
}

export function clearCatalogCache() {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* ignore */
  }
}

export async function loadCatalog(onProgress) {
  const cached = readCache();
  if (cached) {
    onProgress?.(SECTIONS.length, SECTIONS.length);
    return cached;
  }
  const map = new Map();
  let done = 0;
  await mapPool(SECTIONS, 4, async (id) => {
    try {
      const items = await fetchSection(id);
      for (const item of items) {
        const slimmed = slim(item, id);
        if (slimmed && !map.has(slimmed.id)) map.set(slimmed.id, slimmed);
      }
    } catch {
      /* one section should not stop the menu */
    } finally {
      done += 1;
      onProgress?.(done, SECTIONS.length);
    }
  });
  for (const extra of EXTRAS) {
    try {
      const found = await searchRaw(extra.q, 20);
      for (const item of found) {
        const slimmed = slim(item, "x");
        if (!slimmed || map.has(slimmed.id)) continue;
        if (!extra.ok(norm(slimmed.name))) continue;
        map.set(slimmed.id, slimmed);
      }
    } catch {
      /* search is a backup */
    }
  }
  const products = [...map.values()];
  writeCache(products);
  return products;
}

export async function searchStore(query) {
  const data = await searchRaw(query, 24);
  return data
    .map((item) => slim(item, "x"))
    .filter((item) => item && item.price > 0 && item.balance > 0)
    .sort((a, b) => b.discount - a.discount || a.price - b.price);
}

export async function loadSales() {
  const map = new Map();
  const ids = [340, 79, 71, 84, 69, 129, 131, 108, 338, 145, 87, 90, 139];
  await mapPool(ids, 4, async (id) => {
    try {
      const json = await getJSON(`${BASE}/products?section=${id}&discount=1&limit=20`);
      for (const item of json.data || []) {
        const slimmed = slim(item, id);
        if (slimmed && slimmed.discount > 0 && slimmed.balance > 0) map.set(slimmed.id, slimmed);
      }
    } catch {
      /* skip section */
    }
  });
  return [...map.values()].sort((a, b) => b.discount - a.discount || a.price - b.price).slice(0, 40);
}

export function hasMatch(spec, catalog) {
  return candidates(spec, catalog).length > 0;
}

export function buyOne(spec, catalog, need, preferSale) {
  return choose(spec, catalog, need, preferSale);
}

export function priceMenu(entries, catalog, options) {
  const people = options.people;
  const preferSale = options.preferSale;
  const matchers = options.MATCH;
  const bags = new Map();

  for (const entry of entries) {
    const factor = (people / entry.recipe.servings) * (options.portionScale || 1);
    for (const ing of entry.recipe.ingredients) {
      const spec = matchers[ing.use];
      const scaled = scaleAmount(ing, factor);
      if (!bags.has(ing.use)) {
        bags.set(ing.use, { use: ing.use, spec, grams: 0, ml: 0, pieces: 0, packs: 0, parts: [] });
      }
      const bag = bags.get(ing.use);
      if (scaled.grams) bag.grams += scaled.grams;
      if (scaled.ml) bag.ml += scaled.ml;
      if (scaled.pieces) bag.pieces += scaled.pieces;
      if (scaled.packs) bag.packs += scaled.packs;
      const amount = scaled.grams || scaled.ml || scaled.pieces || scaled.packs || 0;
      bag.parts.push({ dayId: entry.dayId, dayShort: entry.dayShort, amount });
    }
  }

  const lines = [];
  let missing = false;
  for (const bag of bags.values()) {
    const need = {};
    if (bag.packs) need.packs = bag.packs;
    else if (bag.pieces) need.pieces = bag.pieces;
    else if (bag.ml) need.ml = bag.ml;
    else need.grams = bag.grams;
    const chosen = choose(bag.spec, catalog, need, preferSale);
    const days = [...new Set(bag.parts.map((part) => part.dayShort))];
    if (!chosen) {
      missing = true;
      lines.push({
        missing: true,
        use: bag.use,
        role: bag.spec.name,
        group: bag.spec.group,
        name: bag.spec.name,
        label: "нет в наличии",
        cost: 0,
        days,
        parts: bag.parts,
        discount: 0,
      });
      continue;
    }
    lines.push({
      missing: false,
      use: bag.use,
      role: bag.spec.name,
      group: bag.spec.group,
      name: chosen.product.name,
      label: chosen.buy.label,
      unitLabel: chosen.buy.unitLabel,
      cost: chosen.buy.cost,
      days,
      parts: bag.parts,
      discount: chosen.product.discount,
      oldPrice: chosen.product.oldPrice,
      slug: chosen.product.slug,
      preview: chosen.product.preview,
      price: chosen.product.price,
    });
  }

  const total = lines.reduce((sum, line) => sum + line.cost, 0);
  const dayTotals = new Map();
  for (const line of lines) {
    const base = line.parts.reduce((sum, part) => sum + part.amount, 0) || 1;
    for (const part of line.parts) {
      dayTotals.set(part.dayId, (dayTotals.get(part.dayId) || 0) + (line.cost * part.amount) / base);
    }
  }
  return { lines, total, missing, dayTotals };
}

function choose(spec, catalog, need, preferSale) {
  let best = null;
  for (const product of candidates(spec, catalog)) {
    const buy = planBuy(product, need, spec);
    if (!buy) continue;
    if (product.measure === "KGM" && need.grams && product.balance < (need.grams / 1000) * 0.75) continue;
    if (product.measure !== "KGM" && product.balance < (buy.qty || 1)) continue;
    const rank = rankOf(buy, product, preferSale, need);
    if (!best || rank < best.rank) best = { product, buy, rank };
  }
  return best;
}

const candidateCache = new WeakMap();

function candidates(spec, catalog) {
  let byCatalog = candidateCache.get(spec);
  if (!byCatalog) {
    byCatalog = new WeakMap();
    candidateCache.set(spec, byCatalog);
  }
  const cached = byCatalog.get(catalog);
  if (cached) return cached;
  const found = catalog.filter((product) => {
    if (!(product.price > 0) || !(product.balance > 0)) return false;
    const loose = spec.group === "veg" || spec.group === "fruit";
    if (product.measure === "KGM" && !loose) return false;
    if (!nameOk(product.name, spec.match)) return false;
    if (spec.match.sections?.length) {
      const inSection = spec.match.sections.includes(product.sectionId);
      const extraOk = product.sectionId === "x" && spec.match.allowExtra;
      if (!inSection && !extraOk) return false;
    }
    return true;
  });
  byCatalog.set(catalog, found);
  return found;
}

function nameOk(name, match) {
  const value = norm(name);
  if (GLOBAL_NONE.some((word) => value.includes(word))) return false;
  if ((match.none || []).some((word) => value.includes(norm(word)))) return false;
  if ((match.all || []).some((word) => !value.includes(norm(word)))) return false;
  if (match.any?.length && !match.any.some((word) => value.includes(norm(word)))) return false;
  if (match.also?.length && !match.also.some((word) => value.includes(norm(word)))) return false;
  return true;
}

function planBuy(product, need, spec) {
  const offer = parseOffer(product.name, product.measure);
  if (spec.packMin || spec.packMax) {
    const size = offer.grams || offer.ml || 0;
    if (size && spec.packMin && size < spec.packMin) return null;
    if (size && spec.packMax && size > spec.packMax) return null;
  }
  if (need.packs) {
    return {
      cost: need.packs * product.price,
      qty: need.packs,
      label: need.packs === 1 ? "1 уп." : `${need.packs} уп.`,
      unitLabel: `${formatMoney(product.price)} / уп`,
      waste: 0,
      bought: need.packs,
    };
  }
  if (need.pieces) {
    const packPcs = offer.pieces || (product.price >= 400 ? 10 : 1);
    const qty = Math.ceil(need.pieces / packPcs);
    const bought = qty * packPcs;
    const label = offer.pieces ? `${qty} уп. · ${packPcs} шт` : `${qty} уп.`;
    return {
      cost: qty * product.price,
      qty,
      label,
      unitLabel: `${formatMoney(product.price)} / уп`,
      waste: 0,
      bought,
    };
  }
  if (need.ml) {
    if (offer.kind === "weight") {
      const ml = roundWeight(need.ml);
      return {
        cost: Math.round((product.price * ml) / 1000),
        qty: 1,
        label: formatMl(ml),
        unitLabel: `${formatMoney(product.price)} / кг`,
        waste: 0,
        bought: ml,
      };
    }
    const pack = offer.ml || offer.grams;
    if (!pack) return null;
    const qty = Math.ceil(need.ml / pack);
    const bought = qty * pack;
    return {
      cost: qty * product.price,
      qty,
      label: qty === 1 ? `1 уп. · ${formatMl(pack)}` : `${qty} × ${formatMl(pack)}`,
      unitLabel: `${formatMoney(product.price)} / уп`,
      waste: bought - need.ml,
      bought,
    };
  }
  if (need.grams) {
    if (offer.kind === "weight" || product.measure === "KGM") {
      const grams = buyWeight(need.grams, spec);
      return {
        cost: Math.round((product.price * grams) / 1000),
        qty: 1,
        label: `${formatKg(grams)} × ${formatMoney(product.price)}/кг`,
        unitLabel: `${formatMoney(product.price)} / кг`,
        waste: 0,
        bought: grams,
      };
    }
    const pack = offer.grams || offer.ml;
    if (!pack) return null;
    const qty = Math.ceil(need.grams / pack);
    const bought = qty * pack;
    const shown = offer.grams ? formatG(pack) : formatMl(pack);
    return {
      cost: qty * product.price,
      qty,
      label: qty === 1 ? `1 уп. · ${shown}` : `${qty} × ${shown}`,
      unitLabel: `${formatMoney(product.price)} / уп`,
      waste: bought - need.grams,
      bought,
    };
  }
  return null;
}

function rankOf(buy, product, preferSale, need) {
  const boost = preferSale && product.discount > 0 ? 0.9 : 1;
  let penalty = 0;
  if (need.pieces) {
    const unused = Math.max(0, (buy.bought || 0) - need.pieces);
    penalty = unused * (buy.cost / Math.max(buy.bought, 1)) * 0.15;
  } else if (buy.waste && buy.bought) {
    penalty = buy.waste * (buy.cost / buy.bought) * 0.35;
  }
  return buy.cost * boost + penalty;
}

function parseOffer(name, measure) {
  const value = norm(name);
  if (measure === "KGM") return { kind: "weight" };
  const kg = value.match(/(\d+(?:\.\d+)?)\s*кг/);
  if (kg) return { kind: "pack", grams: Math.round(parseFloat(kg[1]) * 1000) };
  const grams = value.match(/(\d+(?:\.\d+)?)\s*г(?![а-яa-z])/);
  if (grams) return { kind: "pack", grams: Math.round(parseFloat(grams[1])) };
  const liters = value.match(/(\d+(?:\.\d+)?)\s*л(?![а-яa-z])/);
  if (liters) return { kind: "pack", ml: Math.round(parseFloat(liters[1]) * 1000) };
  const ml = value.match(/(\d+(?:\.\d+)?)\s*мл/);
  if (ml) return { kind: "pack", ml: Math.round(parseFloat(ml[1])) };
  const pieces = value.match(/(\d+)\s*шт/);
  if (pieces) return { kind: "pack", pieces: parseInt(pieces[1], 10) };
  return { kind: "pack" };
}

function roundWeight(grams) {
  if (grams < 200) return Math.max(10, Math.ceil(grams / 10) * 10);
  return Math.ceil(grams / 50) * 50;
}

function buyWeight(grams, spec) {
  const loose = spec?.group === "veg" || spec?.group === "fruit";
  const rounded = roundWeight(grams);
  if (!loose) return rounded;
  return Math.max(200, Math.ceil(rounded / 50) * 50);
}

function formatKg(grams) {
  const kg = Math.round(grams / 10) / 100;
  return String(kg).replace(".", ",") + " кг";
}

function formatG(grams) {
  if (grams >= 1000) return formatKg(grams);
  return `${grams} г`;
}

function formatMl(ml) {
  if (ml >= 1000) {
    const liters = Math.round(ml / 10) / 100;
    return String(liters).replace(".", ",") + " л";
  }
  return `${ml} мл`;
}

function norm(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/ё/g, "е")
    .replace(/(\d),(\d)/g, "$1.$2")
    .toLowerCase();
}

function ru(name) {
  if (!name) return "";
  if (typeof name === "string") return name;
  return name.ru || name.kk || "";
}

function slim(product, sectionId) {
  const name = ru(product.name);
  if (!name || !product.id) return null;
  return {
    id: product.id,
    name,
    price: Number(product.price) || 0,
    oldPrice: Number(product.old_price) || 0,
    discount: Number(product.discount) || 0,
    measure: product.measure?.code || "",
    balance: Number(product.balance) || 0,
    slug: product.slug,
    preview: product.preview ? String(product.preview).replace(/^http:\/\//, "https://") : "",
    sectionId,
  };
}

async function fetchSection(id) {
  const all = [];
  for (let page = 1; page <= 3; page += 1) {
    const json = await getJSON(`${BASE}/products?section=${id}&limit=100&page=${page}`);
    all.push(...(json.data || []));
    if (page >= (json.meta?.last_page || 1)) break;
  }
  return all;
}

async function searchRaw(query, limit) {
  const json = await getJSON(`${BASE}/products/search?limit=${limit}&query=${encodeURIComponent(query)}`);
  return json.data || [];
}

async function getJSON(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function mapPool(items, limit, fn) {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.at || Date.now() - parsed.at > TTL) return null;
    if (!Array.isArray(parsed.products) || parsed.products.length < 50) return null;
    return parsed.products;
  } catch {
    return null;
  }
}

function writeCache(products) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), products }));
  } catch {
    /* quota */
  }
}
