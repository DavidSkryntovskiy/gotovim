import { MATCH, RECIPES } from "./recipes.js?v=13";
import { buyOne, formatNeed, hasMatch, priceMenu, scaleAmount } from "./catalog.js?v=13";

const GROUPS = [
  ["meat", "Мясо"],
  ["fish", "Рыба"],
  ["veg", "Овощи"],
  ["dairy", "Молочное"],
  ["grocery", "Бакалея"],
  ["pantry", "На всю неделю"],
];

const SCALES = [1, 1.25, 1.5, 1.75, 2, 2.4, 2.8, 3.2, 3.6, 4, 4.8, 5.6, 6.4, 7.2, 8];

export function groupLabel(id) {
  return GROUPS.find((item) => item[0] === id)?.[1] || "Другое";
}

export function groupOrder(id) {
  const index = GROUPS.findIndex((item) => item[0] === id);
  return index === -1 ? 99 : index;
}

export async function buildPlan({ days, budget, people, preferSale, havePantry, avoidIds, avoidWeight, seed, catalog }) {
  const rng = mulberry32(seed || 1);
  const weight = 0;
  const avoid = new Set();
  const opt = { people, preferSale, MATCH };
  const ready = RECIPES.filter(
    (recipe) => recipe.tag !== "fish" && recipe.ingredients.every((ing) => MATCH[ing.use] && hasMatch(MATCH[ing.use], catalog)),
  );
  const seenAt = new Map();
  for (const item of Array.isArray(avoidIds) ? avoidIds : []) {
    if (typeof item === "string") seenAt.set(item, 0);
    else if (item && typeof item.id === "string") seenAt.set(item.id, Number(item.at) || 0);
  }
  const pool = ready;
  void avoidWeight;
  if (!pool.some((recipe) => recipe.role !== "side" && recipe.role !== "light")) {
    return { error: "В Солнечном сейчас не нашлось продуктов для меню. Обнови цены." };
  }

  const used = new Set();
  let lightUsed = false;
  const counts = {};
  let prevFamily = "";
  let saladDays = 0;
  const saladTarget = Math.min(2, days.length);
  const rareRoll = { mince: rng() < 0.12, wing: rng() < 0.1 };
  const dayPlans = [];
  for (const day of days) {
    const daysLeft = days.length - dayPlans.length;
    const stillNeed = saladTarget - saladDays;
    const filled = await fillDay(day, pool, used, avoid, weight, budget, people, catalog, opt, rng, lightUsed, daysLeft, {
      prev: prevFamily,
      counts,
      needSalad: stillNeed > 0,
      mustSalad: stillNeed > 0 && stillNeed >= daysLeft,
      rareRoll,
      seenAt,
    });
    if (!filled) {
      const hint = dayPlans.length
        ? "На оставшиеся дни пачки уже не влезают в бюджет. Подними сумму или сними день."
        : "Даже одно блюдо не влезает: пачка выходит дороже бюджета. Подними сумму.";
      return { error: hint };
    }
    for (const recipe of filled.recipes) used.add(recipe.id);
    const family = filled.recipes.map(familyOf).find((item) => item !== "side" && item !== "light") || "";
    if (family) {
      counts[family] = (counts[family] || 0) + 1;
      prevFamily = family;
    }
    if (filled.usedLight) lightUsed = true;
    if (filled.recipes.some((recipe) => recipe.role === "side")) saladDays += 1;
    dayPlans.push(filled);
  }

  const pantry = havePantry ? [] : pantryLines(catalog, preferSale);
  const pantryCost = pantry.reduce((sum, line) => sum + line.cost, 0);
  const foodTotal = dayPlans.reduce((sum, day) => sum + day.cost, 0);
  return {
    budget,
    total: foodTotal + pantryCost,
    foodTotal,
    pantryCost,
    pantry,
    over: dayPlans.some((day) => day.cost > budget),
    days: dayPlans,
  };
}

export function encodeShare(result, people) {
  const days = result.days
    .map((day) => `${day.dayId},${day.scale},${day.dishes.map((dish) => dish.id).join(".")}`)
    .join("|");
  return `${result.budget};${people};${days}`;
}

export function decodeShare(code) {
  const [budget, people, body] = String(code || "").split(";");
  if (!body) return null;
  const days = body.split("|").map((part) => {
    const [dayId, scale, ids] = part.split(",");
    return {
      dayId: Number(dayId),
      scale: Number(scale),
      recipeIds: (ids || "").split(".").filter(Boolean),
    };
  }).filter((day) => day.dayId && day.recipeIds.length && day.scale > 0);
  if (!days.length || !(Number(budget) > 0)) return null;
  return { budget: Number(budget), people: Math.max(1, Number(people) || 2), days };
}

export function restorePlan({ days, budget, people, preferSale, havePantry, catalog }) {
  const opt = { people, preferSale, MATCH };
  const dayPlans = [];
  for (const day of days) {
    const recipes = day.recipeIds.map((id) => RECIPES.find((recipe) => recipe.id === id)).filter(Boolean);
    if (recipes.length !== day.recipeIds.length) return { error: "В приглашении есть блюдо, которого уже нет." };
    const trial = quoteDay(day, recipes, day.scale, people, catalog, opt);
    if (!trial) return { error: "Не все продукты общего меню сейчас есть в Солнечном." };
    const lines = [...trial.lines].sort((a, b) => groupOrder(a.group) - groupOrder(b.group) || a.name.localeCompare(b.name, "ru"));
    dayPlans.push({
      dayId: day.id,
      dayShort: day.short,
      dayFull: day.full,
      cost: trial.total,
      over: trial.total > budget,
      scale: day.scale,
      dishes: recipes.map((recipe) => dishView(recipe, day.scale, trial.lines, people)),
      lines,
      recipes,
      usedLight: recipes.some((recipe) => recipe.role === "light"),
    });
  }
  const pantry = havePantry ? [] : pantryLines(catalog, preferSale);
  const pantryCost = pantry.reduce((sum, line) => sum + line.cost, 0);
  const foodTotal = dayPlans.reduce((sum, day) => sum + day.cost, 0);
  return {
    budget,
    total: foodTotal + pantryCost,
    foodTotal,
    pantryCost,
    pantry,
    over: dayPlans.some((day) => day.cost > budget),
    days: dayPlans,
    shared: true,
  };
}

async function fillDay(day, pool, used, avoid, weight, budget, people, catalog, opt, rng, lightUsed, daysLeft, variety) {
  const mains = pool.filter((recipe) => recipe.role !== "light" && recipe.role !== "side" && !used.has(recipe.id));
  const sides = pool.filter((recipe) => recipe.role === "side" && !used.has(recipe.id));
  const lights = lightUsed ? [] : pool.filter((recipe) => recipe.role === "light" && !used.has(recipe.id) && !variety?.seenAt?.has(recipe.id));
  if (!mains.length) return null;
  const prev = variety?.prev || "";
  const counts = variety?.counts || {};
  const rareRoll = variety?.rareRoll || { mince: false, wing: false };
  let found = [];
  if (variety?.needSalad) found = await gatherDays(true, false);
  if (!found.length) found = await gatherDays(false, false);
  if (!found.length && variety?.needSalad) found = await gatherDays(true, true);
  if (!found.length) found = await gatherDays(false, true);

  async function gatherDays(requireSide, forceRare) {
    let fits = [];
    for (let relax = 0; relax < 4 && !fits.length; relax += 1) {
      fits = await searchFamilies(mains, sides, lights, relax, prev, counts, day, people, catalog, opt, budget, rng, requireSide, rareRoll, forceRare, variety?.seenAt);
    }
    return fits;
  }

  void weight;
  void avoid;
  void daysLeft;
  if (!found.length) return null;
  const rich = found.filter((item) => item.trial.total >= budget * 0.4);
  const poolPick = rich.length ? rich : found;
  const unused = poolPick.filter((item) => !(counts[item.family]));
  const choicePool = unused.length ? unused : poolPick;
  const best = choicePool[Math.floor(rng() * choicePool.length)];
  const dishes = best.recipes.map((recipe) => dishView(recipe, best.trial.scale, best.trial.lines, people));
  const lines = [...best.trial.lines].sort((a, b) => groupOrder(a.group) - groupOrder(b.group) || a.name.localeCompare(b.name, "ru"));
  return {
    dayId: day.id,
    dayShort: day.short,
    dayFull: day.full,
    cost: best.trial.total,
    over: best.trial.total > budget,
    scale: best.trial.scale,
    dishes,
    lines,
    recipes: best.recipes,
    usedLight: best.recipes.some((recipe) => recipe.role === "light"),
  };
}

async function searchFamilies(mains, sides, lights, relax, prev, counts, day, people, catalog, opt, budget, rng, requireSide, rareRoll, forceRare, seenAt) {
  const groups = new Map();
  for (const recipe of mains) {
    const family = familyOf(recipe);
    if (!familyAllowed(family, relax, prev, counts, rareRoll, forceRare)) continue;
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(recipe);
  }
  const result = [];
  for (const [family, list] of groups) {
    const fits = [];
    const sample = requireSide && relax >= 2 ? 10 : 4;
    for (const main of freshFirst(list, seenAt, rng, sample)) {
      const solo = quoteDay(day, [main], 1, people, catalog, opt);
      if (!solo || solo.total > budget) continue;
      for (const set of compositions(main, sides, lights, rng, requireSide, seenAt)) {
        const fit = fitScale(day, set, people, catalog, opt, budget);
        if (fit) fits.push({ ...fit, family });
      }
    }
    if (fits.length) {
      const top = Math.max(...fits.map((item) => item.trial.total));
      const band = fits.filter((item) => item.trial.total >= top * 0.55);
      const options = band.length ? band : fits;
      result.push(options[Math.floor(rng() * options.length)]);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return result;
}

function needsSide(recipe) {
  if (familyOf(recipe) !== "mince") return false;
  const garnish = ["potato", "cabbage", "pasta", "rice", "beet", "noodle"];
  return !recipe.ingredients.some((item) => garnish.includes(item.use));
}

function freshFirst(list, seenAt, rng, count) {
  const fresh = list.filter((recipe) => !seenAt?.has(recipe.id));
  if (fresh.length) return shuffle(fresh, rng).slice(0, count);
  return [...list].sort((a, b) => (seenAt?.get(a.id) || 0) - (seenAt?.get(b.id) || 0)).slice(0, count);
}

function compositions(main, sides, lights, rng, requireSide, seenAt) {
  const extra = freshFirst(sides, seenAt, rng, sides.length);
  if (requireSide || needsSide(main)) return extra.map((side) => [main, side]);
  const sets = [[main]];
  if (lights.length && rng() > 0.55) sets.push([main, lights[0]]);
  return sets.filter((set) => set.filter((recipe) => recipe.tag === "wing").length < 2);
}

function fitScale(day, set, people, catalog, opt, budget) {
  let lo = 0;
  let hi = SCALES.length - 1;
  let fit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const trial = quoteDay(day, set, SCALES[mid], people, catalog, opt);
    if (trial && trial.total <= budget) {
      fit = { recipes: set, trial };
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return fit;
}

function familyAllowed(family, relax, prev, counts, rareRoll, forceRare) {
  const rare = family === "mince" || family === "wing";
  if (rare && !forceRare && !rareRoll?.[family]) return false;
  const cap = rare ? 1 : 2;
  const used = counts[family] || 0;
  if (relax < 2 && used >= cap) return false;
  if (relax < 1 && prev && family === prev) return false;
  if (relax < 3 && prev && family === prev && used >= 2) return false;
  return true;
}

function familyOf(recipe) {
  if (recipe.family) return recipe.family;
  if (recipe.role === "side") return "side";
  if (recipe.role === "light") return "light";
  const uses = recipe.ingredients.map((item) => item.use);
  const order = [
    ["mince", "mince"],
    ["wings", "wing"],
    ["sausage", "sausage"],
    ["ham", "ham"],
    ["chickcan", "chickcan"],
    ["pelmeni", "pelmeni"],
    ["mushroom", "mushroom"],
    ["beans", "bean"],
    ["lentil", "lentil"],
    ["tvorog", "tvorog"],
    ["cheese", "cheese"],
    ["egg", "egg"],
  ];
  for (const [use, family] of order) {
    if (uses.includes(use)) return family;
  }
  return "veg";
}

function quoteDay(day, recipes, scale, people, catalog, opt) {
  const entries = recipes.map((recipe) => ({
    dayId: day.id,
    dayShort: day.short,
    dayFull: day.full,
    recipe,
  }));
  const priced = priceMenu(entries, catalog, { ...opt, people, portionScale: scale });
  if (priced.missing) return null;
  return { ...priced, scale, total: Math.round(priced.total) };
}

function dishView(recipe, scale, lines, people) {
  const factor = (people / recipe.servings) * scale;
  const items = recipe.ingredients.map((ing) => {
    const spec = MATCH[ing.use];
    const scaled = scaleAmount(ing, factor);
    const line = lines.find((item) => item.use === ing.use);
    const amount = scaled.grams || scaled.ml || scaled.pieces || scaled.packs || 0;
    const totalAmount = line?.parts?.reduce((sum, part) => sum + part.amount, 0) || amount || 1;
    const price = line ? Math.round((line.cost * amount) / totalAmount) : 0;
    return {
      name: spec?.name || ing.use,
      text: formatNeed(scaled),
      product: line?.name || "нет в Солнечном",
      preview: line?.preview || "",
      use: ing.use,
      price,
      slug: line?.slug || "",
      discount: line?.discount || 0,
      label: line?.unitLabel?.includes("/ кг") ? line.unitLabel : line?.label || "",
    };
  });
  return {
    id: recipe.id,
    title: recipe.title,
    emoji: recipe.emoji,
    image: recipe.image,
    minutes: recipe.minutes,
    blurb: recipe.blurb,
    steps: recipe.steps,
    tag: recipe.tag,
    role: recipe.role,
    source: recipe.source || "",
    items,
  };
}

function pickRecipe(pool, used, avoid, weight, lastTag, rng) {
  const fresh = pool.filter((recipe) => !used.has(recipe.id) && recipe.tag !== lastTag);
  const fallback = pool.filter((recipe) => !used.has(recipe.id));
  const options = fresh.length ? fresh : fallback.length ? fallback : pool.filter((recipe) => recipe.tag !== lastTag);
  if (!options.length) return null;
  const weighted = options.map((recipe) => ({ recipe, score: rng() * 100 - (avoid.has(recipe.id) ? weight / 20 : 0) }));
  weighted.sort((a, b) => b.score - a.score);
  return weighted[0].recipe;
}

function pantryLines(catalog, preferSale) {
  const lines = [];
  for (const key of ["oil", "salt"]) {
    const spec = MATCH[key];
    const bought = buyOne(spec, catalog, { packs: 1 }, preferSale);
    if (!bought) continue;
    lines.push({
      missing: false,
      use: key,
      role: spec.name,
      group: "pantry",
      name: bought.product.name,
      label: bought.buy.label,
      unitLabel: bought.buy.unitLabel,
      cost: bought.buy.cost,
      days: ["неделя"],
      parts: [],
      discount: bought.product.discount,
      oldPrice: bought.product.oldPrice,
      slug: bought.product.slug,
      preview: bought.product.preview,
      price: bought.product.price,
    });
  }
  return lines;
}

function shuffle(list, rng) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
