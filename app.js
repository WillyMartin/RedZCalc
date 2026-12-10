/* ===== RedZ Calc — калькулятор себестоимости производства (RedZ RP) ===== */

const STORAGE_KEY = "redzcalc.data.v1";

const DEFAULT_SETTINGS = { currencyName: "$", currencyPos: "prefix", targetMargin: 30, workRatePerSec: 0 };

let data = loadData();
let currentView = "calc";
let editingRecipeId = null; // рецепт, который сейчас редактируется в диалоге
let priceAuto = false; // цена продажи в диалоге рецепта автозаполняется формулой

/* ---------- Хранилище ---------- */

function withSettings(obj) {
  // миграция: у старых сохранений нет settings
  obj.settings = Object.assign({}, DEFAULT_SETTINGS, obj.settings || {});
  return obj;
}

function loadData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return withSettings(JSON.parse(raw));
  } catch (_) { /* повреждённые данные — используем дефолт */ }
  return withSettings(seedData());
}

function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ---------- Начальные данные (демонстрационный набор) ---------- */

function seedData() {
  const items = [
    ["Рыба", "кг.", 120],
    ["Металл", "шт.", 350],
    ["Дерево", "шт.", 90],
    ["Пшеница", "шт.", 60],
    ["Мука", "шт.", 80],
    ["Молоко", "л.", 140],
    ["Ягоды", "кг.", 55],
    ["Стекольщак", "шт.", 210],
    ["Кожура", "шт.", 45],
  ].map(([name, unit, price]) => ({ id: uid(), name, unit, price }));

  const professions = [
    { id: uid(), name: "Рыбак" },
    { id: uid(), name: "Фермер" },
    { id: uid(), name: "Добывщик" },
  ];

  const recipes = [
    makeRecipe("Удочка (басод)", professions[0], items, [["Металл", 2], ["Стекольщак", 1]], 4500),
    makeRecipe("Рыбный пирог", professions[0], items, [["Мука", 3], ["Рыба", 2]], 6800),
    makeRecipe("Хлеб", professions[1], items, [["Мука", 4]], 2200),
    makeRecipe("Печенье", professions[1], items, [["Мука", 2], ["Ягоды", 1]], 3100),
    makeRecipe("Кожаный крафт-мешок", professions[2], items, [["Кожура", 6], ["Металл", 1]], 5400),
  ];

  return { items, professions, recipes };
}

function makeRecipe(name, profession, items, ingredients, sellPrice) {
  const find = (n) => items.find((i) => i.name === n);
  return {
    id: uid(),
    name,
    professionId: profession.id,
    sellPrice,
    ingredients: ingredients.map(([itemName, qty]) => ({
      itemId: find(itemName).id,
      qty,
    })),
  };
}

/* ---------- Утилиты ---------- */

const fmt = (n) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(n);

function getSettings() {
  return Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
}

// Форматирование суммы с учётом названия и позиции валюты
const money = (n) => {
  const s = getSettings();
  const num = fmt(Math.round(n * 100) / 100);
  const cur = String(s.currencyName || "").trim();
  if (!cur) return num;
  return s.currencyPos === "suffix" ? `${num} ${cur}` : `${cur}${num}`;
};

function esc(s) {
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

function toast(msg) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 2500);
}

function itemById(id) { return data.items.find((i) => i.id === id); }
function profById(id) { return data.professions.find((p) => p.id === id); }

/* ---------- Расчёт себестоимости ---------- */

function recipeCost(recipe) {
  let cost = 0;
  for (const ing of recipe.ingredients) {
    const item = itemById(ing.itemId);
    if (!item) continue;
    cost += item.price * ing.qty;
  }
  return cost;
}

// Себестоимость 1 шт. = (материалы за цикл + работа за цикл) / выход за цикл
function recipeBasePrice(recipe) {
  const outputQty = Math.max(0.01, parseFloat(recipe.outputQty) || 1);
  const craftTimeSec = Math.max(0, parseFloat(recipe.craftTimeSec) || 0);
  const laborPerCycle = craftTimeSec * getWorkRate();
  return (recipeCost(recipe) + laborPerCycle) / outputQty;
}

// Дефолтная цена продажи: базовая цена + целевая маржа из настроек
function calcDefaultSellPrice(recipe) {
  const base = recipeBasePrice(recipe);
  const m = getTargetMargin();
  return m !== null ? base * (1 + m / 100) : base;
}

/* ---------- Переключение вкладок ---------- */

document.getElementById("tabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".tab");
  if (!btn) return;
  currentView = btn.dataset.view;
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("active", t === btn));
  document.querySelectorAll(".view").forEach((v) =>
    v.classList.toggle("active", v.id === "view-" + currentView));
  renderAll();
});

/* ================= КАЛЬКУЛЯТОР ================= */

const selProfession = document.getElementById("selProfession");
const selRecipe = document.getElementById("selRecipe");
const inpCycles = document.getElementById("inpCycles");
const inpSellPrice = document.getElementById("inpSellPrice");
const chkOverridePrice = document.getElementById("chkOverridePrice");

function renderCalcControls() {
  // запоминаем выбранную профессию: пересоздание innerHTML сбрасывает select на первый option
  const prevProf = selProfession.value;

  // Профессии
  const profs = [...data.professions].sort((a, b) => a.name.localeCompare(b.name));
  selProfession.innerHTML =
    '<option value="">— все профессии —</option>' +
    profs.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");

  // восстанавливаем выбор, если соответствующая профессия ещё существует
  if (prevProf && Array.from(selProfession.options).some((o) => o.value === prevProf)) {
    selProfession.value = prevProf;
  }

  // Рецепты (фильтр по выбранной профессии)
  const recipes = data.recipes.filter(
    (r) => !selProfession.value || r.professionId === selProfession.value);
  selRecipe.innerHTML = recipes.length
    ? recipes.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("")
    : '<option value="">— нет рецептов —</option>';

  syncSellPrice();
}

function currentRecipe() {
  return data.recipes.find((r) => r.id === selRecipe.value);
}

function syncSellPrice() {
  const r = currentRecipe();
  // если у рецепта нет цены — дефолтная формула (материалы + работа + маржа)
  inpSellPrice.value = r ? (r.sellPrice || calcDefaultSellPrice(r)) : "";
  chkOverridePrice.checked = false;
  recalc();
}

selProfession.addEventListener("change", () => { renderCalcControls(); });
selRecipe.addEventListener("change", syncSellPrice);
inpCycles.addEventListener("input", recalc);
inpSellPrice.addEventListener("input", recalc);
chkOverridePrice.addEventListener("change", () => {
  const r = currentRecipe();
  if (r && !chkOverridePrice.checked) inpSellPrice.value = r.sellPrice;
  recalc();
});

function recalc() {
  const recipe = currentRecipe();
  const tbody = document.querySelector("#breakdownTable tbody");

  if (!recipe || !recipe.ingredients.length) {
    ["resResCycleCost", "resWorkCycleCost", "resUnitCost", "resSellPrice", "resCycleCost", "resRevenue", "resProfit", "resTotalProfit", "resMargin", "resCraftTime", "resProfitPerSec", "resLaborCost", "resNetProfit"]
      .forEach((id) => (document.getElementById(id).textContent = "—"));
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Выберите рецепт, чтобы увидеть расклад по материалам.</td></tr>';
    return;
  }

  const cycles = Math.max(1, parseInt(inpCycles.value) || 1);
  const sellPrice = parseFloat(inpSellPrice.value) || 0;
  const targetMargin = getTargetMargin();

  // параметры крафта рецепта (старые рецепты без них — дефолты)
  const outputQty = Math.max(0.01, parseFloat(recipe.outputQty) || 1);
  const craftTimeSec = Math.max(0, parseFloat(recipe.craftTimeSec) || 0);

  let unitCost = 0;
  const rows = [];
  for (const ing of recipe.ingredients) {
    const item = itemById(ing.itemId);
    if (!item) continue;
    const lineCost = item.price * ing.qty;
    unitCost += lineCost;
    rows.push(`<tr>
      <td>${esc(item.name)}</td>
      <td class="num">${fmt(ing.qty)} ${esc(item.unit)}</td>
      <td class="num">${money(item.price)}</td>
      <td class="num">${money(lineCost)}</td>
    </tr>`);
  }

  // себестоимость ресурсов за цикл (материалы расходуются один раз за цикл)
  const resCycleCostVal = unitCost;
  // стоимость работы за цикл: ставка × время крафта
  const workRate = getWorkRate();
  const laborPerCycle = craftTimeSec > 0 && workRate > 0 ? craftTimeSec * workRate : 0;
  // себестоимость 1 шт. = (ресурсы за цикл + работа за цикл) / выход за цикл
  const costPerUnit = (resCycleCostVal + laborPerCycle) / outputQty;

  const cycleCost = unitCost * cycles; // материалы за все циклы
  const revenue = sellPrice * outputQty * cycles;
  const profit = revenue - cycleCost;
  const margin = sellPrice > 0 ? (profit / revenue) * 100 : 0;

  document.getElementById("resResCycleCost").textContent = money(resCycleCostVal);
  document.getElementById("resWorkCycleCost").textContent = laborPerCycle > 0 ? money(laborPerCycle) : "—";
  document.getElementById("resUnitCost").textContent = money(costPerUnit);
  document.getElementById("resSellPrice").textContent = money(calcDefaultSellPrice(recipe));

  // время крафта и прибыль в секунду
  const totalTimeSec = craftTimeSec > 0 ? cycles * craftTimeSec : 0;
  document.getElementById("resCraftTime").textContent =
    totalTimeSec > 0 ? fmt(totalTimeSec) + " сек" : "не задано";
  // затраты на работу за все циклы
  const laborCost = totalTimeSec > 0 && workRate > 0 ? totalTimeSec * workRate : 0;
  document.getElementById("resLaborCost").textContent = laborCost > 0 ? money(laborCost) : "—";
  document.getElementById("resNetProfit").textContent = money(profit - laborCost);

  // сравнение маржи с целевой
  const noteEl = document.getElementById("marginNote");
  if (targetMargin !== null) {
    const diff = margin - targetMargin;
    if (diff >= 0) {
      noteEl.className = "margin-note ok";
      noteEl.textContent = `Целевая маржа ${fmt(targetMargin)}% — достигнута (+${fmt(Math.round(diff * 10) / 10)} п.п.)`;
    } else {
      // целевая цена: себестоимость 1 шт. с маржой сверху
      const targetSellPrice = costPerUnit * (1 + targetMargin / 100);
      noteEl.className = "margin-note warn";
      noteEl.textContent = `Целевая маржа ${fmt(targetMargin)}% — не достигнута (${fmt(Math.round(diff * 10) / 10)} п.п.). Цена продажи для целевой маржи: ${money(targetSellPrice)}`;
    }
  } else {
    noteEl.className = "margin-note";
    noteEl.textContent = "";
  }

  document.getElementById("resCycleCost").textContent = money(resCycleCostVal + laborPerCycle);
  document.getElementById("resRevenue").textContent = money(revenue);
  document.getElementById("resProfit").textContent = money(profit);
  document.getElementById("resTotalProfit").textContent = money(profit); // profit за cycles
  document.getElementById("resMargin").textContent = fmt(Math.round(margin * 10) / 10) + "%";

  tbody.innerHTML = rows.length ? rows.join("") : '<tr><td colspan="4" class="muted">В рецепте пока нет материалов.</td></tr>';
}

/* ================= ПРОФЕССИИ ================= */

const dlgProfession = document.getElementById("dlgProfession");
const frmProfession = document.getElementById("frmProfession");

function renderProfessions() {
  const tbody = document.querySelector("#profTable tbody");
  if (!data.professions.length) {
    tbody.innerHTML = '<tr><td colspan="3" class="muted">Профессий пока нет.</td></tr>';
    return;
  }
  tbody.innerHTML = [...data.professions]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => {
      const count = data.recipes.filter((r) => r.professionId === p.id).length;
      return `<tr>
        <td>${esc(p.name)}</td>
        <td class="num">${count}</td>
        <td><div class="row-actions">
          <button class="btn icon" data-edit="${p.id}">Изменить</button>
          <button class="btn icon" data-del="${p.id}">Удалить</button>
        </div></td>
      </tr>`;
    }).join("");
}

document.getElementById("profTable").addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-edit]");
  const delBtn = e.target.closest("[data-del]");
  if (editBtn) openProfessionDialog(editBtn.dataset.edit);
  if (delBtn) deleteProfession(delBtn.dataset.del);
});

function openProfessionDialog(id) {
  const p = id ? profById(id) : null;
  frmProfession.reset();
  frmProfession.elements.id.value = p ? p.id : "";
  frmProfession.elements.name.value = p ? p.name : "";
  document.getElementById("dlgProfTitle").textContent = p ? "Изменить профессию" : "Новая профессия";
  dlgProfession.showModal();
}

function deleteProfession(id) {
  const p = profById(id);
  const used = data.recipes.filter((r) => r.professionId === id).length;
  let msg = `Удалить профессию «${p.name}»?`;
  if (used) msg += `\nК ней привязано рецептов: ${used}. Они останутся, но потеряют профессию.`;
  // подтверждение через confirm для простоты
  const ok = window.confirm(msg);
  if (!ok) return;
  data.professions = data.professions.filter((x) => x.id !== id);
  saveData();
  renderAll();
  toast("Профессия удалена");
}

document.getElementById("btnAddProfession").addEventListener("click", () => openProfessionDialog(null));

// событие close приходит на <dialog>, а не на форму внутри него
dlgProfession.addEventListener("close", () => {
  if (frmProfession.returnValue === "cancel") return;
  const name = frmProfession.elements.name.value.trim();
  if (!name) return;
  const id = frmProfession.elements.id.value;
  if (id) {
    profById(id).name = name; // существующая — переименование
  } else {
    data.professions.push({ id: uid(), name });
  }
  saveData();
  renderAll();
  toast("Профессия сохранена");
});

/* ================= МАТЕРИАЛЫ ================= */

const dlgItem = document.getElementById("dlgItem");
const frmItem = document.getElementById("frmItem");

function renderItems() {
  const tbody = document.querySelector("#itemTable tbody");
  if (!data.items.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Материалов пока нет.</td></tr>';
    return;
  }
  tbody.innerHTML = [...data.items]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((i) => `<tr>
      <td>${esc(i.name)}</td>
      <td class="muted">${esc(i.unit)}</td>
      <td class="num">${money(i.price)}</td>
      <td><div class="row-actions">
        <button class="btn icon" data-edit="${i.id}">Изменить</button>
        <button class="btn icon" data-del="${i.id}">Удалить</button>
      </div></td>
    </tr>`).join("");
}

document.getElementById("itemTable").addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-edit]");
  const delBtn = e.target.closest("[data-del]");
  if (editBtn) openItemDialog(editBtn.dataset.edit);
  if (delBtn) deleteItem(delBtn.dataset.del);
});

function openItemDialog(id) {
  const item = id ? itemById(id) : null;
  frmItem.reset();
  frmItem.elements.id.value = item ? item.id : "";
  frmItem.elements.name.value = item ? item.name : "";
  frmItem.elements.unit.value = item ? item.unit : "шт.";
  frmItem.elements.price.value = item ? item.price : "";
  document.getElementById("dlgItemTitle").textContent = item ? "Изменить материал" : "Новый материал";
  dlgItem.showModal();
}

function deleteItem(id) {
  const i = itemById(id);
  const usedIn = data.recipes.filter((r) =>
    r.ingredients.some((ing) => ing.itemId === id));
  let msg = `Удалить материал «${i.name}»?`;
  if (usedIn.length) msg += `\nОн используется в рецептах: ${usedIn.length}. В этих рецептах он будет пропущен.`;
  const ok = window.confirm(msg);
  if (!ok) return;
  data.items = data.items.filter((x) => x.id !== id);
  saveData();
  renderAll();
  toast("Материал удалён");
}

document.getElementById("btnAddItem").addEventListener("click", () => openItemDialog(null));

dlgItem.addEventListener("close", () => {
  if (frmItem.returnValue === "cancel") return;
  const name = frmItem.elements.name.value.trim();
  const price = parseFloat(frmItem.elements.price.value);
  if (!name || isNaN(price)) return;
  const id = frmItem.elements.id.value;
  const payload = { name, unit: frmItem.elements.unit.value, price };
  if (id) Object.assign(itemById(id), payload);
  else data.items.push({ id: uid(), ...payload });
  saveData();
  renderAll();
  toast("Материал сохранён");
});

/* ================= РЕЦЕПТЫ ================= */

const dlgRecipe = document.getElementById("dlgRecipe");
const frmRecipe = document.getElementById("frmRecipe");
const recipeIngBody = document.getElementById("recipeIngBody");
const newIngItem = document.getElementById("newIngItem");
const newIngQty = document.getElementById("newIngQty");

function renderRecipes() {
  const tbody = document.querySelector("#recipeTable tbody");
  if (!data.recipes.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted">Рецептов пока нет.</td></tr>';
    return;
  }
  tbody.innerHTML = data.recipes.map((r) => {
    const prof = profById(r.professionId);
    const cost = recipeCost(r);
    const chips = r.ingredients.map((ing) => {
      const item = itemById(ing.itemId);
      return item ? `<span class="chip">${esc(item.name)} × ${fmt(ing.qty)}</span>` : "";
    }).join("");
    return `<tr>
      <td>${esc(r.name)}</td>
      <td class="muted">${prof ? esc(prof.name) : "—"}</td>
      <td>${chips || '<span class="muted">нет материалов</span>'}</td>
      <td class="num muted">${fmt(r.outputQty ?? 1)} шт.${parseFloat(r.craftTimeSec) > 0 ? ` · ${fmt(parseFloat(r.craftTimeSec))} сек` : ""}</td>
      <td class="num">${money(cost)}</td>
      <td class="num">${money(r.sellPrice)}</td>
      <td><div class="row-actions">
        <button class="btn icon" data-edit="${r.id}">Изменить</button>
        <button class="btn icon" data-del="${r.id}">Удалить</button>
      </div></td>
    </tr>`;
  }).join("");
}

document.getElementById("recipeTable").addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-edit]");
  const delBtn = e.target.closest("[data-del]");
  if (editBtn) openRecipeDialog(editBtn.dataset.edit);
  if (delBtn) deleteRecipe(delBtn.dataset.del);
});

function deleteRecipe(id) {
  const r = data.recipes.find((x) => x.id === id);
  if (!window.confirm(`Удалить рецепт «${r.name}»?`)) return;
  data.recipes = data.recipes.filter((x) => x.id !== id);
  saveData();
  renderAll();
  toast("Рецепт удалён");
}

/* --- редактор ингредиентов внутри диалога рецепта --- */

let draftIngredients = []; // [{itemId, qty}] — черновик до сохранения

function openRecipeDialog(id) {
  editingRecipeId = id || null;
  const r = id ? data.recipes.find((x) => x.id === id) : null;

  frmRecipe.reset();
  frmRecipe.elements.id.value = r ? r.id : "";
  frmRecipe.elements.name.value = r ? r.name : "";
  frmRecipe.elements.sellPrice.value = r ? (r.sellPrice || "") : "";
  frmRecipe.elements.outputQty.value = r ? (r.outputQty ?? 1) : "";
  frmRecipe.elements.craftTimeSec.value = r && parseFloat(r.craftTimeSec) > 0 ? r.craftTimeSec : "";

  // список профессий в диалоге
  document.getElementById("dlgRecipeProf").innerHTML = data.professions
    .map((p) => `<option value="${p.id}">${esc(p.name)}</option>`)
    .join("");
  frmRecipe.elements.professionId.value = r ? (r.professionId || data.professions[0]?.id) : (data.professions[0]?.id ?? "");

  // список материалов для добавления
  newIngItem.innerHTML = data.items.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join("");

  draftIngredients = r ? r.ingredients.map((x) => ({ ...x })) : [];
  // новый рецепт — цена продажи автозаполняется формулой, пока пользователь не введёт свою
  priceAuto = !r;
  renderDraftIngredients();

  document.getElementById("dlgRecipeTitle").textContent = r ? "Изменить рецепт" : "Новый рецепт";
  dlgRecipe.showModal();
}

function renderDraftIngredients() {
  recipeIngBody.innerHTML = draftIngredients.length
    ? draftIngredients.map((ing, idx) => {
        const item = itemById(ing.itemId);
        return `<tr>
          <td>${item ? esc(item.name) : '<span class="muted">?</span>'}</td>
          <td><input type="number" step="any" min="0.01" value="${ing.qty}" data-qty="${idx}" /></td>
          <td><button type="button" class="btn icon" data-rm="${idx}">×</button></td>
        </tr>`;
      }).join("")
    : '<tr><td colspan="3" class="muted">Добавьте материалы кнопкой ниже.</td></tr>';

  // автообновление цены продажи по формуле (материалы + работа + маржа)
  if (priceAuto) fillDraftPrice();
}

function fillDraftPrice() {
  const draft = {
    outputQty: parseFloat(frmRecipe.elements.outputQty.value) || 1,
    craftTimeSec: parseFloat(frmRecipe.elements.craftTimeSec.value) || 0,
    ingredients: draftIngredients,
  };
  frmRecipe.elements.sellPrice.value = Math.round(calcDefaultSellPrice(draft) * 100) / 100;
}

recipeIngBody.addEventListener("input", (e) => {
  const idx = e.target.dataset.qty;
  if (idx !== undefined) draftIngredients[idx].qty = parseFloat(e.target.value) || 0;
});
recipeIngBody.addEventListener("click", (e) => {
  const rmBtn = e.target.closest("[data-rm]");
  if (!rmBtn) return;
  draftIngredients.splice(Number(rmBtn.dataset.rm), 1);
  renderDraftIngredients();
});

document.getElementById("btnAddIng").addEventListener("click", () => {
  const itemId = newIngItem.value;
  const qty = parseFloat(newIngQty.value);
  if (!itemId || !(qty > 0)) { toast("Выберите материал и укажите количество"); return; }
  draftIngredients.push({ itemId, qty });
  newIngQty.value = "";
  renderDraftIngredients();
});

document.getElementById("btnAddRecipe").addEventListener("click", () => openRecipeDialog(null));

// ручное редактирование цены отключает автозаполнение; qty/time пересчитывают цену
frmRecipe.elements.sellPrice.addEventListener("input", () => { priceAuto = false; });
frmRecipe.elements.outputQty.addEventListener("input", () => { if (priceAuto) fillDraftPrice(); });
frmRecipe.elements.craftTimeSec.addEventListener("input", () => { if (priceAuto) fillDraftPrice(); });

dlgRecipe.addEventListener("close", () => {
  if (frmRecipe.returnValue === "cancel") return;
  const name = frmRecipe.elements.name.value.trim();
  if (!name) return;

  // синхронизировать qty из таблицы (инпуты могли измениться)
  recipeIngBody.querySelectorAll("[data-qty]").forEach((inp) => {
    const idx = Number(inp.dataset.qty);
    draftIngredients[idx].qty = parseFloat(inp.value) || 0;
  });

  const outputQtyRaw = parseFloat(frmRecipe.elements.outputQty.value);
  const craftTimeRaw = parseFloat(frmRecipe.elements.craftTimeSec.value);

  // если цена продажи не задана — дефолтная формула (материалы + работа + маржа)
  let sellPrice = parseFloat(frmRecipe.elements.sellPrice.value);
  if (isNaN(sellPrice)) {
    sellPrice = calcDefaultSellPrice({
      outputQty: !isNaN(outputQtyRaw) && outputQtyRaw > 0 ? outputQtyRaw : 1,
      craftTimeSec: !isNaN(craftTimeRaw) && craftTimeRaw > 0 ? craftTimeRaw : null,
      ingredients: draftIngredients.filter((x) => x.qty > 0),
    });
  }

  const payload = {
    name,
    sellPrice,
    professionId: frmRecipe.elements.professionId.value,
    ingredients: draftIngredients.filter((x) => x.qty > 0),
    outputQty: !isNaN(outputQtyRaw) && outputQtyRaw > 0 ? outputQtyRaw : 1,
    craftTimeSec: !isNaN(craftTimeRaw) && craftTimeRaw > 0 ? craftTimeRaw : null,
  };

  if (editingRecipeId) Object.assign(data.recipes.find((x) => x.id === editingRecipeId), payload);
  else data.recipes.push({ id: uid(), ...payload });

  saveData();
  renderAll();
  toast("Рецепт сохранён");
});

/* ================= ЭКСПОРТ / ИМПОРТ ================= */

document.getElementById("btnExport").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "redzcalc-data.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById("fileImport").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  file.text().then((text) => {
    try {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.items) || !Array.isArray(parsed.professions) || !Array.isArray(parsed.recipes)) {
        throw new Error("неверная структура");
      }
      data = withSettings(parsed);
      saveData();
      renderAll();
      toast("Данные импортированы");
    } catch (_) {
      toast("Ошибка импорта — неверный файл");
    }
  });
  e.target.value = "";
});

/* ================= НАСТРОЙКИ ================= */

const setCurrencyName = document.getElementById("setCurrencyName");
const setTargetMargin = document.getElementById("setTargetMargin");
const setWorkRate = document.getElementById("setWorkRate");
const posRadios = document.querySelectorAll("input[name=currencyPos]");

// целевая маржа: число 0–100 или null (выключена)
function getTargetMargin() {
  const v = parseFloat(getSettings().targetMargin);
  return !isNaN(v) && v >= 0 && v < 100 ? v : null;
}

// ставка оплаты работы за секунду крафта: число > 0 или 0 (выключена)
function getWorkRate() {
  const v = parseFloat(getSettings().workRatePerSec);
  return !isNaN(v) && v > 0 ? v : 0;
}

function updatePreviews() {
  document.getElementById("posPreviewPrefix").textContent = money(1234);
  document.getElementById("posPreviewSuffix").textContent = money(1234);
}

function renderSettings() {
  const s = getSettings();
  setCurrencyName.value = s.currencyName;
  setTargetMargin.value = s.targetMargin ?? "";
  setWorkRate.value = parseFloat(s.workRatePerSec) > 0 ? s.workRatePerSec : "";
  posRadios.forEach((r) => (r.checked = r.value === s.currencyPos));
  updatePreviews(); // живые примеры в подписях радиокнопок

  // динамические подписи цен в диалогах
  const cur = String(s.currencyName || "").trim() || "$";
  document.getElementById("lblItemPrice").textContent =
    s.currencyPos === "suffix" ? `Цена закупки (${cur})` : `Цена закупки, ${cur}`;
  const sellLabel = s.currencyPos === "suffix" ? `Цена продажи 1 шт. (${cur})` : `Цена продажи 1 шт., ${cur}`;
  document.getElementById("lblSellPrice").textContent = sellLabel;
  document.getElementById("lblCalcSellPrice").textContent = sellLabel;
}

function applySettings() {
  // читаем актуальные значения из DOM (не из уже сохранённых настроек!)
  const name = String(document.getElementById("setCurrencyName").value || "").trim();
  const pos = Array.from(posRadios).find((r) => r.checked)?.value || DEFAULT_SETTINGS.currencyPos;
  const rawMargin = parseFloat(setTargetMargin.value);
  const rawRate = parseFloat(setWorkRate.value);
  data.settings = {
    currencyName: name,
    currencyPos: pos,
    targetMargin: !isNaN(rawMargin) && rawMargin >= 0 ? Math.min(rawMargin, 99.5) : null,
    workRatePerSec: !isNaN(rawRate) && rawRate > 0 ? rawRate : 0,
  };
  saveData();
  // перерисовываем всё, кроме поля ввода (идёт набор текста — не сбрасываем курсор)
  renderCalcControls();
  renderProfessions();
  renderItems();
  renderRecipes();
  updatePreviews();
}

setCurrencyName.addEventListener("input", applySettings);
setTargetMargin.addEventListener("input", applySettings);
setWorkRate.addEventListener("input", applySettings);
posRadios.forEach((r) => r.addEventListener("change", () => {
  data.settings = Object.assign(getSettings(), { currencyPos: r.value });
  saveData();
  renderAll();
}));

/* ================= Рендер всего ================= */

function renderAll() {
  renderCalcControls();
  renderProfessions();
  renderItems();
  renderRecipes();
  renderSettings();
}

renderAll();