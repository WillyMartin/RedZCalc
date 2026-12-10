/* ===== RedZ Calc — калькулятор себестоимости производства (RedZ RP) ===== */

const STORAGE_KEY = "redzcalc.data.v2";
const LEGACY_STORAGE_KEY = "redzcalc.data.v1";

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

  // миграция v1 → v2: все рецепты и профессии удалены,
  // ресурсы и настройки сохраняются
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy) {
      const migrated = withSettings(JSON.parse(legacy));
      migrated.professions = [];
      migrated.recipes = [];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
  } catch (_) { /* повреждённое сохранение v1 — используем дефолт */ }

  return withSettings(seedData());
}

function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  queueFileWrite(); // зеркальная запись в подключённый файл (если есть)
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ---------- Файл данных (File System Access API) ---------- */
/*
 * Файл — источник истины, localStorage — fallback и зеркало.
 * Handle выбранного файла хранится в IndexedDB (в localStorage handles не хранятся),
 * поэтому picker показывается только при первом подключении.
 */

let fileHandle = null; // FileSystemFileHandle или null
let fileWriteChain = Promise.resolve(); // последовательная запись, чтобы createWritable не пересекались

const DATA_FILE_NAME = "redzcalc-data.json";
const FILE_PICKER_TYPES = [{ description: "JSON", accept: { "application/json": [".json"] } }];

/* --- IndexedDB: хранение handle --- */

let idbPromise = null;

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("redzcalc", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("handles")) db.createObjectStore("handles");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idb() {
  return (idbPromise ||= idbOpen());
}

async function idbGetHandle() {
  const db = await idb();
  return new Promise((resolve) => {
    const req = db.transaction("handles", "readonly").objectStore("handles").get("dataFile");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function idbSetHandle(handle) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").put(handle, "dataFile");
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClearHandle() {
  const db = await idb();
  return new Promise((resolve) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").delete("dataFile");
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

/* --- Чтение и запись файла --- */

// Результат: { ok, data } | { empty } | { invalid } | { access }
async function readDataFile() {
  let text;
  try {
    const file = await fileHandle.getFile();
    text = await file.text();
  } catch (_) {
    return { access: true }; // файл недоступен (удалён, пропали права)
  }
  if (!text.trim()) return { empty: true };
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.professions) || !Array.isArray(parsed.recipes)) {
      return { invalid: true };
    }
    return { ok: true, data: withSettings(parsed) }; // settings проставятся при отсутствии
  } catch (_) {
    return { invalid: true };
  }
}

async function writeDataFile(json) {
  const writable = await fileHandle.createWritable();
  await writable.write(json);
  await writable.close();
}

// Зеркальная запись в файл при каждом сохранении (очередь — чтобы не пересекались)
function queueFileWrite() {
  if (!fileHandle) return;
  const json = JSON.stringify(data);
  fileWriteChain = fileWriteChain
    .then(() => writeDataFile(json))
    .catch(() => toast("Не удалось записать файл данных"));
}

/* --- Подключение / отключение файла --- */

// Заменить данные содержимым файла; true — если данные отличались
function adoptFileData(next, msg) {
  if (JSON.stringify(next) === JSON.stringify(data)) return false;
  data = next;
  renderAll();
  saveData(); // зеркало в localStorage и файл
  if (msg) toast(msg);
  return true;
}

async function connectFile() {
  if (!("showSaveFilePicker" in window)) {
    toast("Браузер не поддерживает хранение в файле — используйте Экспорт/Импорт");
    return;
  }
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName: DATA_FILE_NAME, types: FILE_PICKER_TYPES });
  } catch (e) {
    if (e && e.name === "AbortError") return; // выбор отменён в диалоге
    toast("Не удалось открыть файл: " + ((e && e.message) || String(e)));
    return;
  }
  fileHandle = handle;
  await idbSetHandle(handle).catch(() => {});
  updateFileUi();

  const result = await readDataFile();
  if (result.ok) {
    const changed = adoptFileData(result.data, "Данные загружены из файла");
    if (!changed) toast(`Файл подключён: ${handle.name}`);
  } else {
    // пустой, нераспознанный или нечитаемый файл — записываем в него текущие данные
    try {
      await writeDataFile(JSON.stringify(data));
      toast(result.empty ? `Файл подключён: ${handle.name}` : `Файл подключён: ${handle.name}, записаны текущие данные`);
    } catch (_) {
      toast("Не удалось записать файл данных");
    }
  }
}

async function disconnectFile() {
  fileHandle = null;
  await idbClearHandle().catch(() => {});
  updateFileUi();
  toast("Файл отключён — данные хранятся в браузере");
}

/* --- Инициализация при загрузке --- */

async function initFileStorage() {
  const handle = await idbGetHandle().catch(() => null);
  if (!handle) return;
  fileHandle = handle;
  updateFileUi();
  const result = await readDataFile();
  if (result.ok) {
    adoptFileData(result.data, "Данные загружены из файла");
  } else if (result.access) {
    // файл удалён или пропали права — отключаемся, данные остаются в localStorage
    fileHandle = null;
    await idbClearHandle().catch(() => {});
    updateFileUi();
    toast("Файл данных недоступен — открыты данные из браузера");
  }
  // empty/invalid при старте: молча остаёмся на текущих данных
}

function updateFileUi() {
  const btn = document.getElementById("btnFileData");
  const offBtn = document.getElementById("btnFileDisconnect");
  if (!btn || !offBtn) return;
  btn.classList.toggle("file-connected", !!fileHandle);
  btn.title = fileHandle ? `Подключён файл: ${fileHandle.name}` : "Хранить данные в файле";
  offBtn.hidden = !fileHandle;
}

document.getElementById("btnFileData").addEventListener("click", connectFile);
document.getElementById("btnFileDisconnect").addEventListener("click", disconnectFile);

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

  // профессии и рецепты удалены (миграция v2) — старт без них
  return { items, professions: [], recipes: [] };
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

// Цена 1 единицы ингредиента: цена ресурса или себестоимость продукции рецепта
// (рецепты могут использоваться как ингредиент других рецептов; защита от циклов через seen)
function ingUnitPrice(ing, seen) {
  if (ing.recipeId) {
    const sub = data.recipes.find((r) => r.id === ing.recipeId);
    if (!sub || seen.has(sub.id)) return 0;
    const s = new Set(seen); s.add(sub.id);
    const outQty = Math.max(0.01, parseFloat(sub.outputQty) || 1);
    const craftTimeSec = Math.max(0, parseFloat(sub.craftTimeSec) || 0);
    const laborPerCycle = craftTimeSec > 0 && getWorkRate() > 0 ? craftTimeSec * getWorkRate() : 0;
    return (recipeCost(sub, s) + laborPerCycle) / outQty;
  }
  const item = itemById(ing.itemId);
  return item ? item.price : 0;
}

function recipeCost(recipe, seen) {
  const s = seen || new Set([recipe.id]);
  let cost = 0;
  for (const ing of recipe.ingredients) {
    cost += ingUnitPrice(ing, s) * ing.qty;
  }
  return cost;
}

// Дефолтная цена продажи 1 шт. = (ресурсы за цикл × маржа + работа за цикл) / выход за цикл
function calcDefaultSellPrice(recipe) {
  const resCycleCost = recipeCost(recipe);
  const outputQty = Math.max(0.01, parseFloat(recipe.outputQty) || 1);
  const craftTimeSec = Math.max(0, parseFloat(recipe.craftTimeSec) || 0);
  const laborPerCycle = craftTimeSec * getWorkRate();
  const m = getTargetMargin();
  const resWithMargin = m !== null ? resCycleCost * (1 + m / 100) : resCycleCost;
  return (resWithMargin + laborPerCycle) / outputQty;
}

// время в 24-часовом формате ЧЧ:ММ:СС
function formatClock(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return [h, m, ss].map((v) => String(v).padStart(2, "0")).join(":");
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
  const tbodyTotal = document.querySelector("#breakdownTotalTable tbody");

  if (!recipe || !recipe.ingredients.length) {
    ["resResCycleCost", "resWorkCycleCost", "resSellPrice", "resOutputQty", "resCraftTime"]
      .forEach((id) => (document.getElementById(id).textContent = "—"));
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Выберите рецепт, чтобы увидеть расклад по ресурсам.</td></tr>';
    tbodyTotal.innerHTML = '<tr><td colspan="4" class="muted">Выберите рецепт, чтобы увидеть расклад по ресурсам.</td></tr>';
    document.getElementById("resOutputQty").textContent = "—";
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
  const rowsTotal = [];
  const seen = new Set([recipe.id]);
  for (const ing of recipe.ingredients) {
    const sub = ing.recipeId ? data.recipes.find((r) => r.id === ing.recipeId) : null;
    const item = !sub && itemById(ing.itemId);
    if (!sub && !item) continue;
    const name = sub ? `${sub.name} (рецепт)` : item.name;
    const unit = sub ? "шт." : item.unit;
    const pricePerUnit = ingUnitPrice(ing, seen);
    const lineCost = pricePerUnit * ing.qty;
    unitCost += lineCost;
    rows.push(`<tr>
      <td>${esc(name)}</td>
      <td class="num">${fmt(ing.qty)} ${esc(unit)}</td>
      <td class="num">${money(pricePerUnit)}</td>
      <td class="num">${money(lineCost)}</td>
    </tr>`);
    // расклад за все циклы: количество и стоимость умножаются на число циклов
    rowsTotal.push(`<tr>
      <td>${esc(name)}</td>
      <td class="num">${fmt(ing.qty * cycles)} ${esc(unit)}</td>
      <td class="num">${money(pricePerUnit)}</td>
      <td class="num">${money(lineCost * cycles)}</td>
    </tr>`);
  }

  // Вход: себестоимость ресурсов за цикл (материалы расходуются один раз за цикл)
  const resCycleCostVal = unitCost;
  // стоимость работы за цикл: ставка × время крафта
  const workRate = getWorkRate();
  const laborPerCycle = craftTimeSec > 0 && workRate > 0 ? craftTimeSec * workRate : 0;

  document.getElementById("resResCycleCost").textContent = money(resCycleCostVal);
  document.getElementById("resWorkCycleCost").textContent = laborPerCycle > 0 ? money(laborPerCycle) : "—";

  // Выход: количество продукции и время крафта за все циклы
  document.getElementById("resOutputQty").textContent = fmt(outputQty * cycles) + " шт.";
  const totalTimeSec = craftTimeSec > 0 ? cycles * craftTimeSec : 0;
  document.getElementById("resCraftTime").textContent =
    totalTimeSec > 0 ? fmt(totalTimeSec) + " сек — " + formatClock(totalTimeSec) : "не задано";

  // Цена продажи 1 шт. = (ресурсы за цикл × маржа + работа за цикл) / выход за цикл
  document.getElementById("resSellPrice").textContent = money(calcDefaultSellPrice(recipe));

  // фактическая маржа текущей цены продажи — обратная формуле calcDefaultSellPrice
  const margin = resCycleCostVal > 0
    ? ((sellPrice * outputQty - laborPerCycle) / resCycleCostVal - 1) * 100
    : null;

  // сравнение маржи с целевой
  const noteEl = document.getElementById("marginNote");
  if (targetMargin !== null && margin !== null) {
    const diff = margin - targetMargin;
    if (diff >= 0) {
      noteEl.className = "margin-note ok";
      noteEl.textContent = `Целевая маржа ${fmt(targetMargin)}% — достигнута (+${fmt(Math.round(diff * 10) / 10)} п.п.)`;
    } else {
      // целевая цена по формуле панели результата
      const targetSellPrice = calcDefaultSellPrice(recipe);
      noteEl.className = "margin-note warn";
      noteEl.textContent = `Целевая маржа ${fmt(targetMargin)}% — не достигнута (${fmt(Math.round(diff * 10) / 10)} п.п.). Цена продажи для целевой маржи: ${money(targetSellPrice)}`;
    }
  } else {
    noteEl.className = "margin-note";
    noteEl.textContent = "";
  }

  const emptyMsg = '<tr><td colspan="4" class="muted">В рецепте пока нет ресурсов.</td></tr>';
  tbody.innerHTML = rows.length ? rows.join("") : emptyMsg;
  tbodyTotal.innerHTML = rowsTotal.length ? rowsTotal.join("") : emptyMsg;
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
    tbody.innerHTML = '<tr><td colspan="4" class="muted">Ресурсов пока нет.</td></tr>';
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
  document.getElementById("dlgItemTitle").textContent = item ? "Изменить ресурс" : "Новый ресурс";
  dlgItem.showModal();
}

function deleteItem(id) {
  const i = itemById(id);
  const usedIn = data.recipes.filter((r) =>
    r.ingredients.some((ing) => ing.itemId === id));
  let msg = `Удалить ресурс «${i.name}»?`;
  if (usedIn.length) msg += `\nОн используется в рецептах: ${usedIn.length}. В этих рецептах он будет пропущен.`;
  const ok = window.confirm(msg);
  if (!ok) return;
  data.items = data.items.filter((x) => x.id !== id);
  saveData();
  renderAll();
  toast("Ресурс удалён");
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
  toast("Ресурс сохранён");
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
      const sub = ing.recipeId ? data.recipes.find((x) => x.id === ing.recipeId) : null;
      const item = !sub && itemById(ing.itemId);
      if (sub) return `<button type="button" class="chip" title="Изменить рецепт" data-ing-recipe="${sub.id}">${esc(sub.name)} × ${fmt(ing.qty)}</button>`;
      return item ? `<button type="button" class="chip" title="Изменить ресурс" data-ing-item="${item.id}">${esc(item.name)} × ${fmt(ing.qty)}</button>` : "";
    }).join("");
    return `<tr>
      <td>${esc(r.name)}</td>
      <td class="muted">${prof ? esc(prof.name) : "—"}</td>
      <td>${chips || '<span class="muted">нет ресурсов</span>'}</td>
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
  // клик по чипу ингредиента — открыть его редактор
  const ingItem = e.target.closest("[data-ing-item]");
  const ingRecipe = e.target.closest("[data-ing-recipe]");
  if (ingItem) openItemDialog(ingItem.dataset.ingItem);
  if (ingRecipe) openRecipeDialog(ingRecipe.dataset.ingRecipe);
});

function deleteRecipe(id) {
  const r = data.recipes.find((x) => x.id === id);
  let msg = `Удалить рецепт «${r.name}»?`;
  // используется ли продукция рецепта как ингредиент в других рецептах
  const usedIn = data.recipes.filter((x) =>
    x.ingredients.some((ing) => ing.recipeId === id));
  if (usedIn.length) msg += `\nОн используется как ингредиент в рецептах: ${usedIn.length}. В этих рецептах он будет пропущен.`;
  if (!window.confirm(msg)) return;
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

  // список ресурсов и рецептов для добавления в ингредиенты
  newIngItem.innerHTML =
    '<optgroup label="Ресурсы">' +
      data.items.map((i) => `<option value="item:${i.id}">${esc(i.name)}</option>`).join("") +
    "</optgroup>" +
    '<optgroup label="Рецепты (продукция)">' +
      data.recipes
        .filter((x) => x.id !== editingRecipeId) // не давать выбрать собственный рецепт
        .map((r) => `<option value="recipe:${r.id}">${esc(r.name)}</option>`).join("") +
    "</optgroup>";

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
        const sub = ing.recipeId ? data.recipes.find((r) => r.id === ing.recipeId) : null;
        const item = !sub && itemById(ing.itemId);
        const label = sub ? `${esc(sub.name)} (рецепт)` : item ? esc(item.name) : '<span class="muted">?</span>';
        return `<tr>
          <td>${label}</td>
          <td><input type="number" step="any" min="0.01" value="${ing.qty}" data-qty="${idx}" /></td>
          <td><button type="button" class="btn icon" data-rm="${idx}">×</button></td>
        </tr>`;
      }).join("")
    : '<tr><td colspan="3" class="muted">Добавьте ресурсы кнопкой ниже.</td></tr>';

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
  const [kind, id] = String(newIngItem.value).split(":");
  const qty = parseFloat(newIngQty.value);
  if (!id || !(qty > 0)) { toast("Выберите ресурс или рецепт и укажите количество"); return; }
  // ресурс: {itemId}; продукция рецепта: {recipeId}
  draftIngredients.push(kind === "recipe" ? { recipeId: id, qty } : { itemId: id, qty });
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

/* --- Бутстрап из файла в репозитории (GitHub Pages и другой статический хостинг) --- */

async function bootstrapFromRepoData() {
  // если в браузере уже есть сохранение — не трогаем его
  if (localStorage.getItem(STORAGE_KEY)) return;
  try {
    const resp = await fetch("data/redzcalc-data.json", { cache: "no-cache" });
    if (!resp.ok) return;
    const parsed = JSON.parse(await resp.text());
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.professions) || !Array.isArray(parsed.recipes)) return;
    if (fileHandle) return; // файл подключён — данные придут из initFileStorage
    adoptFileData(withSettings(parsed), "Данные загружены из файла");
  } catch (_) { /* нет файла или сети — остаёмся на дефолтах */ }
}

renderAll();
initFileStorage(); // асинхронно читаем подключённый файл данных (если есть)
bootstrapFromRepoData(); // fallback: данные из data/redzcalc-data.json