import { MATCH, RECIPES } from "./recipes.js";
import { buyOne, formatNeed, hasMatch, priceMenu, scaleAmount } from "./catalog.js";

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
  const recent = Array.isArray(avoidIds) ? avoidIds : [];
  const ban = new Set(recent);
  const pool = ready.filter((recipe) => !ban.has(recipe.id));
  const freeMains = pool.filter((recipe) => recipe.role !== "side" && recipe.role !== "light");
  if (freeMains.length < days.length) {
    return { error: "За 3 недели эти рецепты уже были. Сними день: раньше трёх недель они не повторяются." };
  }
  void avoidWeight;
  if (!pool.length) {
    return { error: "В Солнечном сейчас не нашлось продуктов для меню. Обнови цены." };
  }

  const used = new Set();
  let lightUsed = false;
  const dayPlans = [];
  for (const day of days) {
    const filled = await fillDay(day, pool, used, avoid, weight, budget, people, catalog, opt, rng, lightUsed, days.length - dayPlans.length);
    if (!filled) {
      const hint = dayPlans.length
        ? "На оставшиеся дни пачки уже не влезают в бюджет. Подними сумму или сними день."
        : "Даже одно блюдо не влезает: пачка выходит дороже бюджета. Подними сумму.";
      return { error: hint };
    }
    for (const recipe of filled.recipes) used.add(recipe.id);
    if (filled.usedLight) lightUsed = true;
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

async function fillDay(day, pool, used, avoid, weight, budget, people, catalog, opt, rng, lightUsed, daysLeft) {
  const mains = pool.filter((recipe) => recipe.role !== "light" && recipe.role !== "side" && !used.has(recipe.id));
  const sides = pool.filter((recipe) => recipe.role === "side" && !used.has(recipe.id));
  const lights = lightUsed ? [] : pool.filter((recipe) => recipe.role === "light" && !used.has(recipe.id));
  if (!mains.length) return null;
  const mainOptions = shuffle(mains, rng);
  let best = null;

  for (const main of mainOptions) {
    const solo = quoteDay(day, [main], 1, people, catalog, opt);
    if (!solo || solo.total > budget) continue;
    const sets = [[main]];
    for (const side of sides) sets.push([main, side]);
    for (const light of lights) sets.push([main, light]);
    for (let i = 0; i < sides.length; i += 1) {
      for (let j = i + 1; j < sides.length; j += 1) sets.push([main, sides[i], sides[j]]);
      for (const light of lights) sets.push([main, sides[i], light]);
    }

    for (const set of sets) {
      if (set.filter((recipe) => recipe.tag === "wing").length > 1) continue;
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
      if (fit && (!best || fit.trial.total > best.trial.total)) best = fit;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  void weight;
  void avoid;
  void daysLeft;
  if (!best) return null;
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
