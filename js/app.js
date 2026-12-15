import { clearCatalogCache, formatMoney, loadCatalog, loadSales, searchStore } from "./catalog.js?v=13";
import { buildPlan, decodeShare, encodeShare, restorePlan } from "./plan.js?v=13";

const DAYS = [
  { id: 1, short: "Пн", full: "Понедельник" },
  { id: 2, short: "Вт", full: "Вторник" },
  { id: 3, short: "Ср", full: "Среда" },
  { id: 4, short: "Чт", full: "Четверг" },
  { id: 5, short: "Пт", full: "Пятница" },
  { id: 6, short: "Сб", full: "Суббота" },
  { id: 7, short: "Вс", full: "Воскресенье" },
];

const PRESETS = [6000, 10000, 15000, 25000];
const SETTINGS_KEY = "dastarkhan-settings";
const SEEN_KEY = "dastarkhan-seen";
const THEME_KEY = "dastarkhan-theme";
const FAMILY_KEY = "dastarkhan-family";
const SEEN_MS = 21 * 24 * 60 * 60 * 1000;

const state = {
  days: [1, 3, 5],
  budget: 7000,
  people: 2,
  preferSale: true,
  havePantry: true,
  catalog: null,
  result: null,
  view: "plan",
  loading: false,
  progress: "",
  error: "",
  sales: null,
  dealQuery: "",
  dealHits: null,
  dealLoading: false,
  shared: false,
  botUser: "",
};

const $ = (id) => document.getElementById(id);

function init() {
  readSettings();
  $("budget").value = String(state.budget);
  $("sale").checked = state.preferSale;
  $("pantry").checked = state.havePantry;
  paintDays();
  paintPeople();
  paintPresets();
  bind();
  applySavedTheme();
  makeSnow();
  applyTelegram();
  paint();
  syncFamily();
  const shared = readShareCode();
  if (shared) openShared(shared);
}

function readSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (!saved) return;
    if (Array.isArray(saved.days) && saved.days.length) state.days = saved.days;
    if (saved.budget) state.budget = saved.budget;
    if (saved.people) state.people = saved.people;
    if (typeof saved.preferSale === "boolean") state.preferSale = saved.preferSale;
    if (typeof saved.havePantry === "boolean") state.havePantry = saved.havePantry;
  } catch {
    /* keep defaults */
  }
}

function saveSettings() {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        days: state.days,
        budget: state.budget,
        people: state.people,
        preferSale: state.preferSale,
        havePantry: state.havePantry,
      }),
    );
  } catch {
    /* ignore */
  }
}

function bind() {
  document.body.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (!el) return;
    const action = el.dataset.action;
    if (action === "day") toggleDay(Number(el.dataset.day));
    if (action === "preset") setBudget(Number(el.dataset.budget));
    if (action === "people") setPeople(state.people + (el.dataset.dir === "plus" ? 1 : -1));
    if (action === "generate") onGenerate(false);
    if (action === "regenerate") onGenerate(true);
    if (action === "nav") {
      el.classList.remove("lens");
      void el.offsetWidth;
      el.classList.add("lens");
      go(el.dataset.view);
    }
    if (action === "refresh") refreshPrices();
    if (action === "theme") toggleTheme();
    if (action === "copy") copyList();
    if (action === "share") shareList();
    if (action === "invite") inviteFriend();
    if (action === "open") openLink(el.dataset.href);
    if (action === "deal-search") runDealSearch();
  });

  $("budget").addEventListener("input", () => {
    const value = Number(String($("budget").value).replace(/\s/g, ""));
    if (value > 0) state.budget = value;
    paintPresets();
    saveSettings();
  });
  $("sale").addEventListener("change", () => {
    state.preferSale = $("sale").checked;
    saveSettings();
  });
  $("pantry").addEventListener("change", () => {
    state.havePantry = $("pantry").checked;
    saveSettings();
  });
  $("deal-q").addEventListener("input", () => {
    state.dealQuery = $("deal-q").value.trim();
    clearTimeout(bind.timer);
    bind.timer = setTimeout(runDealSearch, 400);
  });
  $("deal-q").addEventListener("keydown", (event) => {
    if (event.key === "Enter") runDealSearch();
  });

  const views = ["plan", "menu", "shop", "deals", "family"];
  let startX = 0;
  let startY = 0;
  document.querySelector(".app").addEventListener("touchstart", (event) => {
    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
  }, { passive: true });
  document.querySelector(".app").addEventListener("touchend", (event) => {
    const dx = event.changedTouches[0].clientX - startX;
    const dy = event.changedTouches[0].clientY - startY;
    if (event.target.closest(".day-rail")) return;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy)) return;
    const index = views.indexOf(state.view);
    const next = views[index + (dx < 0 ? 1 : -1)];
    if (next) go(next, dx < 0 ? 1 : -1);
  }, { passive: true });
}

function toggleDay(id) {
  if (state.days.includes(id)) state.days = state.days.filter((day) => day !== id);
  else state.days = [...state.days, id].sort((a, b) => a - b);
  saveSettings();
  paintDays();
}

function setBudget(value) {
  state.budget = value;
  $("budget").value = String(value);
  paintPresets();
  saveSettings();
}

function setPeople(value) {
  state.people = Math.min(8, Math.max(1, value));
  paintPeople();
  saveSettings();
}

function paintDays() {
  const today = new Date().getDay() || 7;
  $("days").innerHTML = DAYS.map((day) => {
    const on = state.days.includes(day.id);
    return `<button type="button" class="day${on ? " on" : ""}" data-action="day" data-day="${day.id}" aria-pressed="${on}">
      <span>${day.short}</span>${day.id === today ? '<i class="today"></i>' : ""}
    </button>`;
  }).join("");
}

function paintPeople() {
  $("people-label").textContent = String(state.people);
}

function paintPresets() {
  document.querySelectorAll("[data-action='preset']").forEach((button) => {
    button.classList.toggle("on", Number(button.dataset.budget) === Number(state.budget));
  });
}

function go(view, dir = 1) {
  if ((view === "menu" || view === "shop") && !state.result) {
    state.error = "Сначала собери меню.";
    state.view = "plan";
    state.slide = "";
    paint();
    return;
  }
  state.slide = dir < 0 ? "enter-right" : "enter-left";
  state.view = view;
  state.error = "";
  if (view === "deals" && !state.sales && !state.dealLoading) loadDealShelf();
  if (view === "family") syncFamily();
  paint();
  window.scrollTo(0, 0);
  syncTelegram();
}

async function onGenerate(another) {
  if (state.loading) return;
  if (!state.days.length) {
    state.error = "Выбери хотя бы один день.";
    paint();
    return;
  }
  if (!state.budget || state.budget < 1500) {
    state.error = "Бюджет лучше поставить от 1 500 ₸.";
    paint();
    return;
  }
  state.loading = true;
  state.error = "";
  state.progress = "Открываю каталог Солнечного…";
  paint();
  try {
    if (!state.catalog) {
      state.catalog = await loadCatalog((done, total) => {
        state.progress = `Цены Солнечного · ${done} из ${total}`;
        $("status").textContent = state.progress;
      });
    }
    const days = DAYS.filter((day) => state.days.includes(day.id));
    const seed = (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0;
    const result = await buildPlan({
      days,
      budget: state.budget,
      people: state.people,
      preferSale: state.preferSale,
      havePantry: state.havePantry,
      avoidIds: readSeen(),
      avoidWeight: 0,
      seed,
      catalog: state.catalog,
    });
    if (result.error) {
      state.error = result.error;
    } else {
      rememberSeen(dishIds(result));
      state.result = result;
      state.shared = false;
      state.view = "menu";
      rememberFamilyMenu(result);
      postFamily({ kind: "cooked", id: myProfile().id, name: myProfile().name, menu: familyMenuPayload(result) });
      haptic();
    }
  } catch {
    state.error = "Не удалось получить цены с cc.kz. Проверь интернет и нажми ещё раз.";
  } finally {
    state.loading = false;
    state.progress = "";
    paint();
    syncTelegram();
  }
}

function dishIds(result) {
  return (result.days || []).flatMap((day) => day.dishes.map((dish) => dish.id));
}

function readSeen() {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    const now = Date.now();
    if (raw.length && typeof raw[0] === "string") {
      const migrated = raw.filter((id) => typeof id === "string").map((id) => ({ id, at: now }));
      localStorage.setItem(SEEN_KEY, JSON.stringify(migrated));
      return migrated.map((item) => item.id);
    }
    return raw.filter((item) => item && typeof item.id === "string" && now - Number(item.at) < SEEN_MS);
  } catch {
    return [];
  }
}

function rememberSeen(ids) {
  const now = Date.now();
  const keep = [];
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]");
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item.id !== "string" || ids.includes(item.id)) continue;
        if (now - Number(item.at) < SEEN_MS) keep.push(item);
      }
    }
  } catch {
    /* start over */
  }
  localStorage.setItem(SEEN_KEY, JSON.stringify([...ids.map((id) => ({ id, at: now })), ...keep]));
}

async function refreshPrices() {
  if (state.loading) return;
  clearCatalogCache();
  state.catalog = null;
  state.sales = null;
  state.error = "";
  state.progress = "Сбрасываю старые цены…";
  await onGenerate(false);
}

async function loadDealShelf() {
  state.dealLoading = true;
  paintDeals();
  try {
    state.sales = await loadSales();
  } catch {
    state.sales = [];
    state.error = "Акции сейчас не открылись. Попробуй поиск.";
  } finally {
    state.dealLoading = false;
    paintDeals();
  }
}

async function runDealSearch() {
  const query = $("deal-q").value.trim();
  state.dealQuery = query;
  if (query.length < 2) {
    state.dealHits = null;
    paintDeals();
    return;
  }
  state.dealLoading = true;
  paintDeals();
  try {
    state.dealHits = await searchStore(query);
  } catch {
    state.dealHits = [];
  } finally {
    state.dealLoading = false;
    paintDeals();
  }
}

function paint() {
  $("status").textContent = state.loading ? state.progress || "Считаю меню…" : state.error || "";
  $("status").classList.toggle("bad", Boolean(state.error) && !state.loading);
  $("generate").disabled = state.loading;
  $("generate").textContent = state.loading ? "Считаю цены…" : "Собрать меню";
  $("bar").hidden = !state.loading;
  for (const view of ["plan", "menu", "shop", "deals", "family"]) {
    $(`view-${view}`).hidden = state.view !== view;
  }
  document.querySelectorAll(".nav button").forEach((button) => {
    button.classList.toggle("on", button.dataset.view === state.view);
  });
  if (state.view === "menu") paintMenu();
  if (state.view === "shop") paintShop();
  if (state.view === "deals") paintDeals();
  if (state.view === "family") paintFamily();
  const section = $(`view-${state.view}`);
  if (state.slide && section) {
    section.classList.remove("enter-left", "enter-right");
    void section.offsetWidth;
    section.classList.add(state.slide);
    state.slide = "";
  }
}

function paintMenu() {
  const result = state.result;
  if (!result) return;
  if (!result?.days) {
    $("menu-root").innerHTML = `<p class="empty">Меню появится после кнопки «Собрать меню».</p>`;
    return;
  }
  const dayBudget = result.budget * result.days.length;
  const gap = dayBudget - result.foodTotal;
  const note = result.over
    ? "Какой-то день вышел чуть выше дневного потолка."
    : `По дням набрано ${formatMoney(result.foodTotal)} из ${formatMoney(dayBudget)}.`;
  $("menu-root").innerHTML = `
    <div class="ticket">
      <span>${state.people} ${peopleWord(state.people)} · бюджет ${formatMoney(result.budget)} в день</span>
      <strong>${formatMoney(result.total)}</strong>
      <em>${note}</em>
    </div>
    ${state.shared ? `<p class="hint">Это общее меню. Его видит и тот, кто открыл приглашение в личке.</p>` : ""}
    <p class="hint">Соль, перец и сахар — из дома. ${
      state.havePantry ? "Масло в список не входит." : "Масло и соль лежат отдельным блоком в корзине."
    } Свайпай дни вбок.</p>
    <div class="day-rail">
      ${result.days.map((day) => `
        <article class="day-slide">
          <p class="kicker">${esc(day.dayFull)} · ${formatMoney(day.cost)} из ${formatMoney(result.budget)} · ${portionLabel(day.scale)}</p>
          <div class="meter"><i style="width:${Math.min(100, (day.cost / result.budget) * 100)}%"></i></div>
          ${day.dishes.map(dishCard).join("")}
        </article>`).join("")}
    </div>
    <div class="row-actions">
      <button type="button" class="ghost" data-action="regenerate">Другое меню</button>
      <button type="button" class="ghost" data-action="invite">Пригласить</button>
      <button type="button" class="primary" data-action="nav" data-view="shop">Список покупок</button>
    </div>`;
}

function portionLabel(scale) {
  const count = Math.max(1, Math.round((state.people || 2) * (scale || 1)));
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word = mod10 === 1 && mod100 !== 11 ? "порция" : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? "порции" : "порций";
  return `на ${count} ${word}`;
}

function dishCard(dish) {
  return `<article class="dish">
    <img class="hero" src="${esc(dish.image)}" alt="" onerror="this.remove()">
    <header>
      <p class="kicker">${dish.minutes} мин</p>
      <h2>${esc(dish.title)}</h2>
      <p>${esc(dish.blurb)}</p>
      ${dish.source ? `<button type="button" class="linkish src" data-action="open" data-href="${esc(dish.source)}">Рецепт на RussianFood</button>` : ""}
    </header>
    <ul class="amounts">
      ${dish.items.map((item) => `<li class="ing">
        ${item.preview ? `<img src="${esc(item.preview)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ph',textContent:'₸'}))">` : `<span class="ph">₸</span>`}
        <span><b>${esc(item.name)}</b><small>${esc(item.product)} · ${esc(item.text)}${item.label ? ` · ${esc(item.label)}` : ""}${item.discount ? ` · −${item.discount}%` : ""}</small></span>
        <strong>${formatMoney(item.price)}</strong>
      </li>`).join("")}
    </ul>
    <details>
      <summary>Как готовить</summary>
      <ol>${dish.steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>
    </details>
  </article>`;
}

function paintShop() {
  const result = state.result;
  if (!result?.days) {
    $("shop-root").innerHTML = `<p class="empty">Корзина появится вместе с меню.</p>`;
    return;
  }
  const blocks = result.days
    .map(
      (day) => `<section class="group day-basket">
        <h3>${esc(day.dayFull)} · ${formatMoney(day.cost)}</h3>
        ${shopChunks(day).map((chunk) => `<div class="basket-dish"><h4>${esc(chunk.title)}</h4>${chunk.rows.map(lineHtml).join("")}</div>`).join("")}
      </section>`,
    )
    .join("");
  const pantry = (result.pantry || []).length
    ? `<section class="group"><h3>На всю неделю</h3>${result.pantry.map(lineHtml).join("")}</section>`
    : "";
  $("shop-root").innerHTML = `
    <div class="ticket ${result.over ? "over" : ""}">
      <span>К оплате в Солнечном</span>
      <strong>${formatMoney(result.total)}</strong>
      <em>${formatMoney(result.budget)} на каждый из ${result.days.length} дней</em>
    </div>
    ${blocks}
    ${pantry}
    <p class="hint">В каждом дне продукты лежат под своим блюдом. Если пачка нужна двум блюдам одного дня, второй раз её не берём. Цены с cc.kz, Костанай. Доставка в сумму не входит: от 790 ₸, бесплатно от 25 000 ₸.</p>
    <div class="row-actions">
      <button type="button" class="ghost" data-action="copy">Скопировать</button>
      <button type="button" class="primary" data-action="share">В Telegram</button>
    </div>`;
}

function shopChunks(day) {
  const taken = new Set();
  return day.dishes.map((dish) => {
    const rows = [];
    for (const item of dish.items) {
      const line = day.lines.find((entry) => entry.use === item.use);
      if (!line) continue;
      if (taken.has(line.use)) {
        rows.push({
          ...line,
          note: true,
          discount: 0,
          cost: 0,
          label: `${item.text} · та же пачка в этом дне, отдельно не берём`,
        });
      } else {
        taken.add(line.use);
        rows.push(line);
      }
    }
    return { title: dish.title, rows };
  });
}

function lineHtml(line) {
  const href = line.slug ? `https://cc.kz/product/${line.slug}` : "";
  const sale = line.discount > 0 ? `<b class="sale">−${line.discount}%</b>` : "";
  const oldCost = line.discount > 0 && line.oldPrice > line.price && line.price > 0
    ? Math.round((line.cost * line.oldPrice) / line.price)
    : 0;
  const old = oldCost > line.cost ? `<s>${formatMoney(oldCost)}</s>` : "";
  const img = line.preview
    ? `<img src="${esc(line.preview)}" alt="" onerror="this.remove()">`
    : `<span class="ph">${line.missing ? "?" : "₸"}</span>`;
  return `<article class="goods${line.missing ? " miss" : ""}">
    ${img}
    <div>
      <h4>${esc(line.name)} ${sale}</h4>
      <p>${esc(line.role)} · ${esc(line.label)}${line.unitLabel ? ` · ${esc(line.unitLabel)}` : ""}</p>
    </div>
    <div class="sum">
      ${old}
      <strong>${line.missing || line.note ? "—" : formatMoney(line.cost)}</strong>
      ${href ? `<button type="button" data-action="open" data-href="${esc(href)}">На cc.kz</button>` : ""}
    </div>
  </article>`;
}

function paintDeals() {
  const root = $("deals-root");
  if (state.dealLoading) {
    root.innerHTML = `<p class="empty">Ищу товары со скидкой…</p>`;
    return;
  }
  const items = state.dealHits || state.sales || [];
  if (state.dealHits) {
    const sales = state.dealHits.filter((item) => item.discount > 0);
    const rest = state.dealHits.filter((item) => item.discount <= 0).slice(0, 8);
    root.innerHTML = `
      <h3 class="shelf-title">Со скидкой${sales.length ? ` · ${sales.length}` : ""}</h3>
      ${sales.length ? sales.map(dealCard).join("") : `<p class="empty">По запросу «${esc(state.dealQuery)}» акций нет.</p>`}
      ${rest.length ? `<h3 class="shelf-title">Без скидки</h3>${rest.map(dealCard).join("")}` : ""}`;
    return;
  }
  if (!items.length) {
    root.innerHTML = `<p class="empty">Полка акций пока пустая. Напиши продукт в поиск.</p>`;
    return;
  }
  root.innerHTML = `<h3 class="shelf-title">Сейчас со скидкой в продуктах</h3>${items.map(dealCard).join("")}`;
}

function dealCard(item) {
  const href = `https://cc.kz/product/${item.slug}`;
  const old = item.oldPrice > item.price ? `<s>${formatMoney(item.oldPrice)}</s>` : "";
  return `<article class="goods">
    ${item.preview ? `<img src="${esc(item.preview)}" alt="" onerror="this.remove()">` : `<span class="ph">%</span>`}
    <div>
      <h4>${esc(item.name)} ${item.discount ? `<b class="sale">−${item.discount}%</b>` : ""}</h4>
      <p>${esc(item.measure === "KGM" ? "за килограмм" : "за упаковку")}</p>
    </div>
    <div class="sum">
      ${old}
      <strong>${formatMoney(item.price)}</strong>
      <button type="button" data-action="open" data-href="${esc(href)}">На cc.kz</button>
    </div>
  </article>`;
}

function listText() {
  const result = state.result;
  if (!result) return "";
  return [
    "Готовим вместе · покупки в Солнечном",
    `Бюджет ${formatMoney(result.budget)} на день`,
    `Итого ${formatMoney(result.total)}`,
    "",
    ...result.days.flatMap((day) => [
      day.dayFull,
      ...shopChunks(day).flatMap((chunk) => [
        chunk.title,
        ...chunk.rows.map((line) =>
          line.missing
            ? `• ${line.role}: нет в наличии`
            : line.note
              ? `• ${line.role}: ${line.label}`
              : `• ${line.name} — ${line.label} — ${formatMoney(line.cost)}${line.discount ? ` (−${line.discount}%)` : ""}`,
        ),
      ]),
      "",
    ]),
  ].join("\n");
}

async function copyList() {
  const text = listText();
  try {
    await navigator.clipboard.writeText(text);
    $("status").textContent = "Список скопирован.";
    $("status").classList.remove("bad");
  } catch {
    $("status").textContent = "Не удалось скопировать. Выдели текст вручную.";
  }
}

function inviteFriend() {
  if (!state.result) return;
  const code = encodeShare(state.result, state.people);
  const me = myProfile();
  const hash = `m=${encodeURIComponent(code)}&who=${encodeURIComponent(me.name)}&uid=${encodeURIComponent(me.id)}`;
  const link = `${location.origin}${location.pathname}${location.search}#${hash}`;
  history.replaceState(null, "", `#${hash}`);
  rememberFamilyMenu(state.result);
  const text = "Прими приглашение в «Готовим вместе». Один раз открой ссылку — рецепты будут общими.";
  const url = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
  const tg = window.Telegram?.WebApp;
  if (tg?.openTelegramLink && inTelegram()) tg.openTelegramLink(url);
  else openLink(url);
}

function myProfile() {
  const user = window.Telegram?.WebApp?.initDataUnsafe?.user;
  if (!user) return { id: "local", name: "Я" };
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Я";
  return { id: String(user.id), name };
}

function readFamily() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAMILY_KEY) || "null");
    if (!raw || !Array.isArray(raw.members)) return { members: [], menu: null };
    return raw;
  } catch {
    return { members: [], menu: null };
  }
}

function saveFamily(family) {
  localStorage.setItem(FAMILY_KEY, JSON.stringify(family));
}

function addMember(person) {
  if (!person?.id || !person.name) return;
  if (person.id === myProfile().id) return;
  const family = readFamily();
  if (family.members.some((member) => member.id === person.id)) return;
  family.members.push({ id: String(person.id), name: person.name, at: Date.now() });
  saveFamily(family);
}

function familyMenuPayload(result) {
  return {
    code: encodeShare(result, state.people),
    titles: result.days.flatMap((day) => day.dishes.map((dish) => `${day.dayShort} · ${dish.title}`)),
    at: Date.now(),
  };
}

function rememberFamilyMenu(result) {
  const family = readFamily();
  family.menu = familyMenuPayload(result);
  saveFamily(family);
}

async function postFamily(body) {
  try {
    await fetch("/api/family", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    /* страница открыта без сервера семьи */
  }
}

async function syncFamily() {
  try {
    const data = await fetch("/api/family").then((response) => response.json());
    if (data.bot) state.botUser = data.bot;
    for (const member of data.members || []) addMember(member);
    if (data.menu?.titles) {
      const family = readFamily();
      family.menu = data.menu;
      saveFamily(family);
    }
  } catch {
    /* локальный список */
  }
  if (state.view === "family") paintFamily();
}

function acceptInvite() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  const who = params.get("who");
  const uid = params.get("uid");
  if (!who || !uid) return;
  const mark = `dastarkhan-joined:${uid}`;
  addMember({ id: uid, name: who });
  if (localStorage.getItem(mark)) return;
  localStorage.setItem(mark, "1");
  const me = myProfile();
  postFamily({ kind: "join", id: me.id, name: me.name });
  if (state.botUser && inTelegram()) {
    const tg = window.Telegram?.WebApp;
    tg?.openTelegramLink?.(`https://t.me/${state.botUser}?start=join_${encodeURIComponent(me.name)}`);
  }
}

function paintFamily() {
  const root = $("family-root");
  if (!root) return;
  const family = readFamily();
  const people = family.members.length
    ? family.members.map((member) => `<li><b>${esc(member.name)}</b><small>в семье</small></li>`).join("")
    : `<li class="empty">Пока никого. В меню нажми «Пригласить»: человек принимает один раз и остаётся здесь.</li>`;
  const dishes = family.menu?.titles?.length
    ? family.menu.titles.map((title) => `<li>${esc(title)}</li>`).join("")
    : `<li class="empty">Общие рецепты появятся, когда кто-то соберёт меню.</li>`;
  root.innerHTML = `
    <section class="card">
      <h2>Семья</h2>
      <p class="sub">Кто принял приглашение, видит те же рецепты. Когда меню собирают заново, в личку приходит: «Кто-то из семьи сделал рецепт».</p>
      <ul class="family-list">${people}</ul>
    </section>
    <section class="card">
      <h2>Общие рецепты</h2>
      <ul class="family-list">${dishes}</ul>
    </section>`;
}

async function openShared(code) {
  const parsed = decodeShare(code);
  if (!parsed) return;
  state.loading = true;
  state.error = "";
  state.progress = "Открываю общее меню…";
  paint();
  try {
    if (!state.catalog) {
      state.catalog = await loadCatalog((done, total) => {
        state.progress = `Цены Солнечного · ${done} из ${total}`;
        paint();
      });
    }
    const days = parsed.days.map((item) => {
      const meta = DAYS.find((day) => day.id === item.dayId);
      return meta ? { ...meta, scale: item.scale, recipeIds: item.recipeIds } : null;
    }).filter(Boolean);
    const result = restorePlan({
      days,
      budget: parsed.budget,
      people: parsed.people,
      preferSale: state.preferSale,
      havePantry: state.havePantry,
      catalog: state.catalog,
    });
    if (result.error || days.length !== parsed.days.length) {
      state.error = result.error || "Приглашение не разобралось.";
      state.view = "plan";
      return;
    }
    state.budget = parsed.budget;
    state.people = parsed.people;
    state.days = days.map((day) => day.id);
    $("budget").value = String(state.budget);
    paintDays();
    paintPeople();
    paintPresets();
    saveSettings();
    rememberSeen(dishIds(result));
    state.result = result;
    state.shared = true;
    state.view = "menu";
    rememberFamilyMenu(result);
    await syncFamily();
    acceptInvite();
  } catch {
    state.error = "Не удалось открыть приглашение. Проверь интернет.";
    state.view = "plan";
  } finally {
    state.loading = false;
    state.progress = "";
    paint();
    syncTelegram();
  }
}

function readShareCode() {
  const fromHash = new URLSearchParams(location.hash.replace(/^#/, "")).get("m");
  if (fromHash) return fromHash;
  const start = window.Telegram?.WebApp?.initDataUnsafe?.start_param;
  if (!start) return "";
  try {
    const pad = start.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(pad + "===".slice((pad.length + 3) % 4));
    const bytes = Uint8Array.from(bin, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

function applySavedTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") applyTheme(saved, false);
}

function toggleTheme() {
  applyTheme(document.body.classList.contains("dark") ? "light" : "dark", true);
}

function applyTheme(mode, persist) {
  const dark = mode === "dark";
  document.body.classList.toggle("dark", dark);
  if (persist) localStorage.setItem(THEME_KEY, mode);
  const tg = window.Telegram?.WebApp;
  tg?.setHeaderColor?.(dark ? "#16130f" : "#f3efe6");
  tg?.setBackgroundColor?.(dark ? "#16130f" : "#f3efe6");
}

function makeSnow() {
  const root = document.querySelector(".snow");
  if (!root || root.childElementCount) return;
  for (let i = 0; i < 18; i += 1) {
    const flake = document.createElement("i");
    flake.textContent = "❄";
    flake.style.left = `${Math.random() * 100}%`;
    flake.style.animationDuration = `${8 + Math.random() * 10}s`;
    flake.style.animationDelay = `${-Math.random() * 14}s`;
    flake.style.opacity = String(0.35 + Math.random() * 0.5);
    flake.style.fontSize = `${14 + Math.random() * 12}px`;
    root.appendChild(flake);
  }
}

function shareList() {
  const text = listText();
  const url = `https://t.me/share/url?text=${encodeURIComponent(text)}`;
  const tg = window.Telegram?.WebApp;
  if (tg?.openTelegramLink && inTelegram()) tg.openTelegramLink(url);
  else openLink(url);
}

function openLink(url) {
  const tg = window.Telegram?.WebApp;
  if (tg?.openLink && inTelegram()) tg.openLink(url);
  else window.open(url, "_blank", "noopener");
}

function inTelegram() {
  const tg = window.Telegram?.WebApp;
  return Boolean(tg && (tg.initData || tg.initDataUnsafe?.user || (tg.platform && tg.platform !== "unknown")));
}

function holdSheet() {
  if (holdSheet.bound) return;
  holdSheet.bound = true;
  let startX = 0;
  let startY = 0;
  const scroller = document.querySelector(".app");
  document.addEventListener("touchstart", (event) => {
    if (!event.touches[0]) return;
    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
    pinScroller(scroller);
    stopSheetSwipe();
  }, { capture: true, passive: true });
  document.addEventListener("touchmove", (event) => {
    if (event.touches.length !== 1 || !event.cancelable) return;
    const dx = event.touches[0].clientX - startX;
    const dy = event.touches[0].clientY - startY;
    if (Math.abs(dx) > Math.abs(dy) + 4) return;
    const box = verticalScroller(event.target) || scroller;
    if (!box) {
      event.preventDefault();
      return;
    }
    const room = box.scrollHeight - box.clientHeight;
    if (room <= 2) {
      event.preventDefault();
      return;
    }
    const atTop = box.scrollTop <= 1;
    const atBottom = box.scrollTop >= room - 2;
    if ((atTop && dy > 0) || (atBottom && dy < 0)) event.preventDefault();
  }, { capture: true, passive: false });
  scroller?.addEventListener("scroll", () => pinScroller(scroller), { passive: true });
  pinScroller(scroller);
}

function pinScroller(scroller) {
  if (!scroller) return;
  const room = scroller.scrollHeight - scroller.clientHeight;
  if (room <= 2) return;
  if (scroller.scrollTop <= 0) scroller.scrollTop = 1;
  if (scroller.scrollTop >= room) scroller.scrollTop = room - 1;
}

function verticalScroller(node) {
  let el = node instanceof Element ? node : node?.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && el.scrollHeight > el.clientHeight + 2) return el;
    el = el.parentElement;
  }
  return null;
}

function stopSheetSwipe() {
  const tg = window.Telegram?.WebApp;
  if (!tg) return;
  try { tg.expand(); } catch { /* desktop */ }
  try { tg.disableVerticalSwipes(); } catch { /* older clients */ }
  try {
    if ("isVerticalSwipesEnabled" in tg) tg.isVerticalSwipesEnabled = false;
  } catch { /* ignore */ }
  const payload = JSON.stringify({ allow_vertical_swipe: false });
  try { window.TelegramWebviewProxy?.postEvent?.("web_app_setup_swipe_behavior", payload); } catch { /* ignore */ }
}

function fitFrame() {
  const tg = window.Telegram?.WebApp;
  const height = inTelegram() ? (tg?.viewportStableHeight || tg?.viewportHeight || 0) : 0;
  if (height > 200) document.documentElement.style.setProperty("--tg-vh", `${Math.round(height)}px`);
}

function applyTelegram() {
  fitFrame();
  holdSheet();
  const tg = window.Telegram?.WebApp;
  if (!tg) return;
  tg.ready?.();
  stopSheetSwipe();
  tg.onEvent?.("viewportChanged", () => {
    stopSheetSwipe();
    fitFrame();
  });
  window.addEventListener("resize", fitFrame);
  window.visualViewport?.addEventListener("resize", fitFrame);
  if (!inTelegram()) return;
  if (!localStorage.getItem(THEME_KEY)) applyTheme(tg.colorScheme === "dark" ? "dark" : "light", false);
  tg.onEvent?.("themeChanged", () => {
    if (!localStorage.getItem(THEME_KEY)) applyTheme(tg.colorScheme === "dark" ? "dark" : "light", false);
  });
  syncTelegram();
}

function syncTelegram() {
  const tg = window.Telegram?.WebApp;
  if (!inTelegram() || !tg.MainButton) return;
  const button = tg.MainButton;
  button.setParams?.({ color: "#e23d1b", text_color: "#ffffff" });
  if (state.view === "plan") {
    button.setText(state.loading ? "Считаю…" : "Собрать меню");
    button.show();
  } else if (state.view === "menu") {
    button.setText("Список покупок");
    button.show();
  } else if (state.view === "shop") {
    button.setText("Скопировать список");
    button.show();
  } else {
    button.hide();
  }
  if (!syncTelegram.bound) {
    button.onClick(() => {
      if (state.view === "plan") onGenerate(false);
      else if (state.view === "menu") go("shop");
      else if (state.view === "shop") copyList();
    });
    tg.BackButton?.onClick(() => {
      if (state.view === "shop") go("menu");
      else go("plan");
    });
    syncTelegram.bound = true;
  }
  if (state.view === "plan") tg.BackButton?.hide();
  else tg.BackButton?.show();
}

function haptic() {
  window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.("medium");
}

function peopleWord(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return "человека";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "человека";
  return "человек";
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

init();
