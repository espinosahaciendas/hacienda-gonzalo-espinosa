const state = {
  clientes: [],
  operaciones: [],
  cuenta: null,
  caja: { items: [], total: 0, totalHoy: 0, totalMes: 0, pendienteRecuperar: 0 },
  cajaConciliaciones: { items: [], totalRecibido: 0, totalAplicado: 0, saldo: 0, abiertas: 0 },
  recibosInternos: [],
  cuentaGahan: null,
  gahanBusy: false,
  documentos: [],
  fieldContracts: [],
  fieldLeases: [],
  fieldCretalBills: [],
  fieldCretalPayment: null,
  vista: "tablero",
  selectedClientId: "",
  editingRenspa: "",
  showAllClients: false,
  selectedOperationId: "",
  operationReadOnly: false,
  categorias: [],
  tabRules: [],
  currentOperation: null,
  operationStep: "operation",
  reportMode: "auto",
  editingSaleLineId: "",
  editingPartialBillingId: "",
  editingExternalMovementId: "",
  liquidationFacturadoTouched: false,
  liquidationCashProdTouched: false,
  liquidationCashCompTouched: false,
  liquidationIvaProdTouched: false,
  liquidationIvaCompTouched: false,
  frigoBrutoSinIvaTouched: false,
  externalDueRows: [],
  editingExternalDueRowId: "",
  commissionistRows: [],
  commissionistPage: 1,
  commissionistRefreshing: false,
  commissionistRefreshFailed: false,
  commissionistOperationOpening: false,
  commissionistOperationReturn: null,
  operationSearchRows: [],
  operationSearchPage: 1,
  buyerSummaryRows: [],
  fieldQuoteRows: [],
  editingFieldQuoteId: "",
  fieldLeasePaymentRows: [],
  fieldLeaseAgendaDue: null,
  fieldLeaseAdjustmentRows: [],
  fieldLeaseProductQuoteRows: [],
  fieldLeaseLineQuoteRows: [],
  fieldContractPartyRows: [],
  fieldContractInstallmentRows: [],
  fieldContractLineRows: [],
  fieldLeasePaymentPresetRows: [],
  editingFieldContractLineId: "",
  editingFieldContractInstallmentId: "",
  activeFieldContract: null,
  fieldDataLoaded: false,
  usuario: null,
  weightTickets: [],
  reportRefreshInFlight: false
};
let currentPaymentInstruments = [];
let documentFilterIds = [];
let selectedDocumentId = "";
let cashReconciliationBreakdown = [];
let cashReconciliationApplications = [];
let editingCashReconciliationBreakdownId = "";
let editingCashReconciliationApplicationId = "";
let fieldLeaseManualProductQuoteKeys = new Set();
let periodStatsRequestId = 0;
let operationSearchRequestId = 0;
let periodStatsTimer = null;
let operationSearchTimer = null;
let operationDataVersion = 0;
let accountDataVersion = 0;
let loadedOperationVersion = 0;
let loadedAccountVersion = 0;
const sharedBusinessViews = new Map();
const TABLE_PAGE_SIZE = 25;
const APP_BUILD = "20261201-edicion-liquidacion-parcial-v38";
const BUYER_PROVISIONAL_IVA_RATE = 0.105;

const currency = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  minimumFractionDigits: 2
});

function $(selector) {
  return document.querySelector(selector);
}

function $all(selector) {
  return Array.from(document.querySelectorAll(selector));
}

function finishPrintPopup(popup, autoPrint = false) {
  popup.document.close();
  const printButton = popup.document.querySelector("[data-print-popup]");
  if (printButton) printButton.addEventListener("click", () => popup.print());
  if (autoPrint) setTimeout(() => popup.print(), 250);
}

async function fetchJson(path, options = {}) {
  const originView = state.vista;
  const response = await fetch(path, {
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    ...options
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `No se pudo leer ${path}`);
  }
  const payload = await response.json();
  if (noteSharedBusinessWrite(path, options.method) && originView !== state.vista) {
    refreshSharedBusinessView(state.vista);
  }
  return payload;
}

function noteSharedBusinessWrite(path, method = "GET") {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) return false;
  if (/^\/api\/(operaciones|clientes)(?:\/|$)/.test(path)) {
    operationDataVersion++;
    accountDataVersion++;
  } else if (/^\/api\/(cuenta-corriente|comisionistas|comisiones|caja-conciliaciones)(?:\/|$)/.test(path)) {
    accountDataVersion++;
  } else {
    return false;
  }
  return true;
}

async function refreshSharedBusinessView(view, { force = false } = {}) {
  const needsOperations = ["operaciones", "resumenes", "tablero"].includes(view);
  const needsAccount = ["operaciones", "cuenta", "comisionistas", "resumenes", "tablero", "consulta", "calendario"].includes(view);
  if (!needsAccount) return;
  const operationVersion = operationDataVersion;
  const accountVersion = accountDataVersion;
  const previous = sharedBusinessViews.get(view);
  if (!force && (!needsOperations || (previous?.operationVersion ?? 0) === operationVersion)
    && (previous?.accountVersion ?? 0) === accountVersion) return;
  if (previous?.pending) return;
  const refresh = { operationVersion, accountVersion, pending: true };
  sharedBusinessViews.set(view, refresh);
  try {
    if (needsOperations && loadedOperationVersion < operationVersion) {
      const { items } = await fetchJson("/api/operaciones", { cache: "no-store" });
      if (loadedOperationVersion < operationVersion) {
        state.operaciones = items || [];
        loadedOperationVersion = operationVersion;
        renderOperaciones();
        renderMetrics();
      }
    }
    if (view === "comisionistas" && $("#commissionist-client").value.trim()) {
      if (!await refreshCommissionistOperations(true, { forceAccount: force })) throw new Error("No se actualizaron las comisiones.");
    } else if (loadedAccountVersion < accountVersion) {
      await reloadCurrentAccount();
    }
    if (view === "comisionistas") renderCommissionistStatus();
    if (view === "resumenes") {
      renderRealCommissionSummary();
      const refreshPeriod = (previous?.operationVersion ?? 0) !== operationVersion;
      await Promise.all([
        renderOperationSearch(),
        refreshPeriod && renderPeriodStats(),
        refreshPeriod && state.buyerSummaryRows.length && loadBuyerSummaryOperations({ preserveSelection: true })
      ]);
    }
  } catch (error) {
    if (previous) sharedBusinessViews.set(view, previous);
    else sharedBusinessViews.delete(view);
    if (view === "cuenta") $("#cc-refresh-status").textContent = `No se pudo actualizar: ${error.message}`;
    console.warn("No se pudo actualizar la vista", view, error);
    return;
  }
  refresh.pending = false;
  if (state.vista === view && (accountVersion !== accountDataVersion || (needsOperations && operationVersion !== operationDataVersion))) {
    refreshSharedBusinessView(view);
  }
}

async function fetchJsonOptional(path, fallback) {
  try {
    return await fetchJson(path);
  } catch (error) {
    console.warn(`No se pudo cargar ${path}:`, error.message);
    return fallback;
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function setClientMessage(message, type = "") {
  const node = $("#client-message");
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setRenspaMessage(message, type = "") {
  const node = $("#renspa-message");
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setOperationMessage(message, type = "") {
  const node = $("#operation-message");
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setSaleMessage(message, type = "") {
  const node = $("#sale-message");
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setLiquidationMessage(message, type = "") {
  const node = $("#liquidation-message");
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function normalizeSearch(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function normalizeAccountName(value) {
  return normalizeSearch(value)
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clientLookupText(client) {
  const cuit = String(client?.cuit || "");
  const cuitDigits = cuit.replace(/\D/g, "");
  return normalizeAccountName(`${client?.nombre || ""} ${cuit} ${cuitDigits} ${client?.tipo || ""}`);
}

function matchesClientLookup(client, query) {
  const words = normalizeAccountName(query).split(" ").filter(Boolean);
  if (!words.length) return true;
  const haystack = clientLookupText(client);
  return words.every((word) => haystack.includes(word));
}

function setView(view) {
  const previousView = state.vista;
  state.vista = view;
  $all(".view").forEach((section) => section.classList.toggle("active", section.id === view));
  $all("nav button").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  const titles = {
    inicio: "Inicio",
    tablero: "Tablero",
    consulta: "Consulta movil",
    clientes: "Clientes",
    operaciones: "Operaciones",
    cuenta: "Cuenta corriente",
    calendario: "Calendario",
    caja: "Caja",
    archivo: "Archivo documental",
    resumenes: "Resumenes",
    comisionistas: "Comisionistas",
    campos: "Campos"
  };
  $("#view-title").textContent = titles[view] || "Sistema";
  if (view === "campos") loadFieldModuleData();
  if (!state.restoringHistory && previousView !== view) {
    window.history.pushState({ view }, "", `#${view}`);
  }
  $("#operation-return-commissionist").hidden = view !== "operaciones" || !state.commissionistOperationReturn;
  const returningToCommissionist = previousView === "operaciones" && view === "comisionistas" && Boolean(state.commissionistOperationReturn);
  if (previousView !== view) refreshSharedBusinessView(view, { force: returningToCommissionist });
  if (previousView === "operaciones" && view !== previousView) {
    const origin = state.commissionistOperationReturn;
    state.commissionistOperationReturn = null;
    if (origin && view === "comisionistas") {
      window.requestAnimationFrame(() => {
        if (state.vista !== view) return;
        (origin.button.isConnected ? origin.button : $("#commissionist-load")).focus({ preventScroll: true });
        window.scrollTo(0, origin.scrollY);
      });
    }
  }
}

function showFieldsTab(tab = "contratos") {
  const target = tab || "contratos";
  if (target === "vencimientos") syncFieldContractFormToActive();
  $all("[data-fields-tab]").forEach((button) => {
    button.classList.toggle("active", String(button.dataset.fieldsTab) === String(target));
  });
  $all("[data-fields-tab-panel]").forEach((panel) => {
    panel.classList.toggle("active", String(panel.dataset.fieldsTabPanel) === String(target));
  });
  if (target === "vencimientos") {
    loadFieldModuleData(true).catch((error) => {
      const node = $("#field-due-message");
      if (!node) return;
      node.textContent = error.message;
      node.className = "form-message error";
    });
  }
  if (target === "resumen" || target === "cretal") refreshFieldConsolidated(target);
  if (state.fieldCretalPayment) closeFieldCretalPayment();
  if (target === "calculo") {
    fetchJson("/api/campos/cretal").then((result) => {
      state.fieldCretalBills = result.items || [];
      if ($('[data-fields-tab-panel="calculo"].active')) renderFieldLeaseCretal();
    }).catch((error) => {
      $("#field-lease-cretal-message").textContent = error.message;
      $("#field-lease-cretal").hidden = false;
    });
  }
}

function preferredInitialView() {
  return "inicio";
}

function applyUserRole(user) {
  state.usuario = user;
  $("#cash-internal-receipts-tab").hidden = user?.rol !== "ADMIN";
  $("#cash-gahan-tab").hidden = user?.rol !== "ADMIN";
  if (user?.rol !== "ADMIN") {
    state.recibosInternos = [];
    $("#cash-internal-receipt-body").replaceChildren();
    $("#cash-internal-receipt-form").reset();
    state.cuentaGahan = null;
    $("#gahan-opening-form").reset();
    $("#gahan-movement-form").reset();
    renderGahanAccount();
    if (!$("#cash-internal-receipts-view").hidden || !$("#cash-gahan-view").hidden) setCashTab("diaria");
  }
  const readonly = user && user.rol === "CONSULTA";
  document.body.classList.toggle("readonly-mode", Boolean(readonly));
  const restricted = [
    "#client-form",
    "#operation-start-new",
    "#operation-new",
    "#sale-form",
    "#sale-line-save-top",
    "#liquidation-form",
    "#cc-open-payment",
    "#cc-open-external",
    "#tab-save",
    "#category-admin-toggle",
    "#download-backup",
    "#cash-form",
    "#cash-clear",
    "#cash-rec-form",
    "#cash-rec-clear",
    "#document-form",
    "#commissionist-load",
    "#commissionist-generate",
    "#field-contract-clear",
    "#field-contract-party-add",
    "#field-contract-line-add",
    "#field-contract-installment-add",
    "#field-contract-pdf-upload",
    "#field-lease-clear",
    "#field-payment-preset-add",
    "#field-payment-commission-register",
    "#field-payment-add",
    "#field-adjustment-add",
    "#field-lease-form button[type='submit']",
    "#field-contract-form button[type='submit']"
  ];
  restricted.forEach((selector) => {
    const node = $(selector);
    if (node) node.hidden = Boolean(readonly);
  });
  $("#logout-button").hidden = !user || user.nombre === "Modo local";
}

function setSaleLineSaveText(text) {
  ["#sale-line-save", "#sale-line-save-top"].forEach((selector) => {
    const button = $(selector);
    if (button) button.textContent = text;
  });
}

async function login(event) {
  event.preventDefault();
  const message = $("#login-message");
  message.textContent = "Ingresando...";
  message.className = "form-message";
  try {
    await fetchJson("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: $("#login-email").value, password: $("#login-password").value })
    });
    window.location.reload();
  } catch (error) {
    message.textContent = error.message;
    message.className = "form-message error";
  }
}

async function logout() {
  await fetchJson("/api/auth/logout", { method: "POST" });
  window.location.reload();
}

async function reloadAppData() {
  const operationVersion = operationDataVersion;
  const accountVersion = accountDataVersion;
  const [clientes, operaciones, cuenta, categorias, tabs] = await Promise.all([
    fetchJson("/api/clientes"),
    fetchJson("/api/operaciones"),
    fetchJson("/api/cuenta-corriente/resumen"),
    fetchJson("/api/categorias"),
    fetchJson("/api/tabs")
  ]);
  const [caja, cajaConciliaciones, documentos] = await Promise.all([
    fetchJsonOptional("/api/caja-diaria", { items: [], total: 0, totalHoy: 0, totalMes: 0, pendienteRecuperar: 0 }),
    fetchJsonOptional("/api/caja-conciliaciones", { items: [], totalRecibido: 0, totalAplicado: 0, saldo: 0, abiertas: 0 }),
    fetchJsonOptional("/api/documentos", { items: [] })
  ]);

  state.clientes = clientes.items || [];
  if (loadedOperationVersion <= operationVersion) {
    state.operaciones = operaciones.items || [];
    loadedOperationVersion = operationVersion;
  }
  if (loadedAccountVersion <= accountVersion) {
    state.cuenta = applyCommissionInvoiceMarks(cuenta);
    loadedAccountVersion = accountVersion;
  }
  state.categorias = categorias.items || [];
  state.tabRules = tabs.items || [];
  state.caja = caja || { items: [], total: 0, totalHoy: 0, totalMes: 0, pendienteRecuperar: 0 };
  state.cajaConciliaciones = cajaConciliaciones || { items: [], totalRecibido: 0, totalAplicado: 0, saldo: 0, abiertas: 0 };
  state.documentos = documentos.items || [];

  renderMetrics();
  renderCajaDiaria();
  renderCashReconciliations();
  renderDocumentos();
  renderClientes();
  renderOperaciones();
  renderCategories();
  renderTabRules();
  renderCuentaCorriente();
  populateCurrentAccountClients();
  populateCommissionistClients();
  renderMobileSummary();
  renderCommissionistRows();
}

async function loadFieldModuleData(force = false) {
  if (state.fieldDataLoaded && !force) return;
  const [fieldContracts, fieldLeases] = await Promise.all([
    fetchJsonOptional("/api/campos/contratos", { items: [] }),
    fetchJsonOptional("/api/campos/arrendamientos", { items: [] })
  ]);
  state.fieldContracts = fieldContracts.items || [];
  state.fieldLeases = fieldLeases.items || [];
  state.fieldDataLoaded = true;
  renderFieldContracts();
  renderFieldLeases();
  renderFieldDueAgenda();
}

async function refreshFieldConsolidated(tab) {
  const message = $(tab === "resumen" ? "#field-summary-message" : "#field-cretal-message");
  try {
    await loadFieldModuleData();
    state.fieldCretalBills = (await fetchJson("/api/campos/cretal")).items || [];
    message.textContent = "";
    renderFieldConsolidated();
  } catch (error) {
    message.textContent = error.message;
    message.className = "form-message error";
  }
}

function fieldOptions(selector, values, placeholder) {
  const select = $(selector);
  const previous = select.value;
  const options = [...new Map(values.filter(Boolean).map((value) => [normalizeSearch(value), value])).values()]
    .sort((a, b) => a.localeCompare(b, "es"));
  select.replaceChildren(new Option(placeholder, ""), ...options.map((value) => new Option(value, value)));
  if (options.includes(previous)) select.value = previous;
}

function fieldCretalParties() {
  const farm = normalizeSearch($("#field-cretal-farm").value);
  const owner = normalizeSearch($("#field-cretal-owner").value);
  const groups = state.fieldContracts.filter((item) => farm && normalizeSearch(item.campo) === farm)
    .map(fieldContractPartyRowsFromContract);
  fieldOptions("#field-cretal-owner", groups.flat().filter((row) => row.tipo === "ARRENDADOR").map((row) => row.nombre), "Seleccione");
  const tenants = groups.filter((rows) => owner && rows.some((row) => row.tipo === "ARRENDADOR" && normalizeSearch(row.nombre) === owner))
    .flat().filter((row) => row.tipo === "ARRENDATARIO").map((row) => row.nombre);
  fieldOptions("#field-cretal-tenant-a", tenants, "Seleccione");
  fieldOptions("#field-cretal-tenant-b", tenants, "Seleccione");
}

function fieldSummaryQuarter(value) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const quarter = Math.ceil(Number(match[2]) / 3);
  return {
    from: dateToInputValue(new Date(year, (quarter - 1) * 3, 1)),
    to: dateToInputValue(new Date(year, quarter * 3, 0)),
    label: `Trimestre ${quarter} / ${year}`
  };
}

function fieldSummaryContractRows(agenda, role, person, farm, quarter) {
  const roleOpposite = role === "ARRENDADOR" ? "ARRENDATARIO" : "ARRENDADOR";
  return agenda.flatMap((due) => {
    const { contract, lease } = due;
    if (due.dueDate < quarter.from || due.dueDate > quarter.to
      || (farm && normalizeSearch(contract.campo) !== farm)) return [];
    const parties = fieldContractPartyRowsFromContract(contract);
    const roleParties = parties.filter((row) => row.tipo === role && row.nombre);
    if (!roleParties.some((row) => normalizeSearch(row.nombre) === person)) return [];
    const counterpart = parties.filter((row) => row.tipo === roleOpposite).map((row) => row.nombre).filter(Boolean).join(" / ");
    const base = Number(lease?.totalPesos || 0);
    const distribution = (lease?.distribucionPartes || []).filter((row) => row.tipo === role && normalizeSearch(row.nombre) === person);
    const amount = !lease ? null : distribution.length
      ? distribution.reduce((sum, row) => sum + Number(row.totalCuota || 0), 0)
      : roleParties.length === 1 ? base : null;
    const billed = distribution.length
      ? distribution.reduce((sum, row) => sum + Number(row.facturado || 0), 0)
      : Number(lease?.facturadoTotal || 0);
    const cash = distribution.length
      ? distribution.reduce((sum, row) => sum + Number(row.efectivo || 0), 0)
      : Number(lease?.efectivoTotal || 0);
    const hasSplit = amount != null && Math.abs(amount - billed - cash) < 0.01;
    const paymentRows = (lease?.pagos || []).filter((payment) => isFieldLeaseSettledPayment(payment)
      && !isFieldLeaseCommissionPayment(payment) && fieldLeasePaymentAppliesToParty(payment, role));
    const ambiguous = roleParties.length > 1 && paymentRows.some((payment) => !payment.partyKey);
    const partyKeys = new Set(roleParties.filter((row) => normalizeSearch(row.nombre) === person).map(fieldLeasePartyRowKey));
    const paid = amount == null || ambiguous ? null : paymentRows
      .filter((payment) => roleParties.length === 1 || partyKeys.has(payment.partyKey))
      .reduce((sum, payment) => sum + Number(payment.importe || 0), 0);
    const products = [lease?.facturadoDetalle, lease?.efectivoDetalle].flatMap((part) => part?.lineas?.length ? part.lineas : part ? [part] : []);
    const bases = [...new Set((products.length ? products.map((part) => part.base) : [contract.facturadoBase, contract.efectivoBase])
      .filter((part) => part && /CARNE|SOJA|MAIZ|TRIGO|CEREAL/.test(part)))].map(fieldContractProductLabel);
    return [{
      date: due.dueDate, farm: contract.campo, concept: "Alquiler",
      detail: `${fieldContractLabel(contract)}${due.cuotaNumero ? ` | Cuota ${due.cuotaNumero}` : ""}${bases.length ? ` | ${[...new Set(bases)].join(" / ")}` : ""}`,
      counterpart, amount, paid, billed: hasSplit ? billed : null, cash: hasSplit ? cash : null,
      status: !lease ? "Sin calcular" : amount == null || ambiguous ? "Sin discriminar por parte" : ""
    }];
  });
}

function fieldCretalPaid(share) {
  return (share.pagos || []).reduce((sum, payment) => sum + Math.round(payment.importe * 100), 0) / 100;
}

function fieldSummaryCretalRows(bills, role, person, farm, quarter) {
  return bills.filter((bill) => {
    const due = formatDateForInput(bill.vencimiento);
    return !bill.anulado && due >= quarter.from && due <= quarter.to && (!farm || normalizeSearch(bill.campo) === farm);
  }).flatMap((bill) => (bill.reintegros || [])
    .filter((share) => normalizeSearch(role === "ARRENDADOR" ? bill.pagador : share.arrendatario) === person)
    .map((share) => ({
      date: formatDateForInput(bill.vencimiento), farm: bill.campo, concept: "Reintegro pago CRETAL",
      detail: `${bill.mes} | ${bill.referencia}`,
      counterpart: role === "ARRENDADOR" ? share.arrendatario : bill.pagador,
      amount: share.importe, paid: fieldCretalPaid(share)
    })));
}

function fieldLeaseCretalRows(bills, contract, quarter) {
  if (!contract?.campo || !quarter) return [];
  const parties = fieldContractPartyRowsFromContract(contract);
  const owners = new Set(parties.filter((row) => row.tipo === "ARRENDADOR").map((row) => normalizeSearch(row.nombre)));
  const tenants = new Set(parties.filter((row) => row.tipo === "ARRENDATARIO").map((row) => normalizeSearch(row.nombre)));
  return bills.filter((bill) => {
    const date = formatDateForInput(bill.vencimiento);
    return !bill.anulado && normalizeSearch(bill.campo) === normalizeSearch(contract.campo)
      && owners.has(normalizeSearch(bill.pagador)) && date >= quarter.from && date <= quarter.to;
  }).flatMap((bill) => (bill.reintegros || [])
    .filter((share) => tenants.has(normalizeSearch(share.arrendatario))).map((share) => ({ bill, share })));
}

function renderFieldLeaseCretal(calc = fieldLeaseCurrentInput()) {
  const target = $("#field-lease-cretal");
  const contract = currentFieldContractForCalculation();
  const quarter = fieldSummaryQuarter(formatDateForInput(state.fieldLeaseAgendaDue?.date || calc.vencimiento || calc.fecha).slice(0, 7));
  const rows = fieldLeaseCretalRows(state.fieldCretalBills, contract, quarter);
  target.hidden = !rows.length;
  if (!rows.length) return;
  $("#field-lease-cretal-period").textContent = `${quarter.label} | Saldo separado del alquiler`;
  $("#field-lease-cretal-body").innerHTML = rows.map(({ bill, share }) => {
    const paid = fieldCretalPaid(share);
    const balance = Math.max(0, Math.round((share.importe - paid) * 100)) / 100;
    return `<tr><td>${escapeHtml(bill.mes)} | ${escapeHtml(bill.referencia)}</td>
      <td>${escapeHtml(bill.pagador)}</td><td>${escapeHtml(share.arrendatario)}</td>
      <td class="amount">${moneyValue(share.importe)}</td><td class="amount">${moneyValue(paid)}</td><td class="amount">${moneyValue(balance)}</td>
      <td>${state.usuario?.rol === "ADMIN" && balance > 0 ? `<button type="button" class="small-button" data-cretal-bill="${escapeHtml(bill.id)}" data-cretal-share="${escapeHtml(share.id)}">Registrar reintegro</button>` : ""}</td></tr>`;
  }).join("");
}

function renderFieldSummary() {
  const role = $("#field-summary-role").value;
  const names = state.fieldContracts.flatMap(fieldContractPartyRowsFromContract)
    .filter((row) => row.tipo === role).map((row) => row.nombre);
  fieldOptions("#field-summary-party", names, "Seleccione");
  const person = normalizeSearch($("#field-summary-party").value);
  const farm = normalizeSearch($("#field-summary-farm").value);
  const quarter = fieldSummaryQuarter($("#field-summary-month").value);
  const body = $("#field-summary-detail");
  const print = $("#field-summary-print");
  print.disabled = true;
  if (!person || !quarter) {
    body.innerHTML = '<p class="subtle">Seleccione una persona y un trimestre.</p>';
    return;
  }
  const rows = [...fieldSummaryContractRows(fieldDueAgendaRows(), role, person, farm, quarter),
    ...fieldSummaryCretalRows(state.fieldCretalBills, role, person, farm, quarter)];
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.concept.localeCompare(b.concept));
  const heading = `${$("#field-summary-party").value} | ${quarter.label}`;
  const balance = (row) => Math.max(0, Math.round(row.amount * 100) - Math.round(row.paid * 100)) / 100;
  const value = (amount) => amount == null ? "-" : moneyValue(amount);
  const total = rows.filter((row) => row.amount != null && row.paid != null).reduce((sum, row) => sum + balance(row), 0);
  const billedTotal = rows.reduce((sum, row) => sum + (row.billed || 0), 0);
  const cashTotal = rows.reduce((sum, row) => sum + (row.cash || 0), 0);
  body.innerHTML = `<h3>${escapeHtml(heading)}</h3>
    <div class="table-wrap compact-table"><table>
      <thead><tr><th>Vto. / cierre</th><th>Campo</th><th>Concepto</th><th>Detalle</th><th>${role === "ARRENDADOR" ? "Arrendatario" : "Arrendador"}</th><th>Facturado / contrato</th><th>Efectivo</th><th>Importe</th><th>Pagado</th><th>Pendiente</th></tr></thead>
      <tbody>${rows.map((row) => `<tr><td>${escapeHtml(formatDisplayDate(parseAnyLocalDate(row.date)))}</td><td>${escapeHtml(row.farm)}</td>
        <td>${escapeHtml(row.concept)}</td><td>${escapeHtml(row.detail)}</td><td>${escapeHtml(row.counterpart)}</td>
        <td class="amount">${value(row.billed)}</td><td class="amount">${value(row.cash)}</td>
        <td class="amount">${value(row.amount)}</td><td class="amount">${value(row.paid)}</td>
        <td class="amount">${row.status || value(balance(row))}</td></tr>`).join("") || '<tr><td colspan="10">Sin movimientos en este trimestre.</td></tr>'}</tbody>
      <tfoot><tr class="total"><th colspan="5">Totales de alquiler discriminados</th><td class="amount">${moneyValue(billedTotal)}</td><td class="amount">${moneyValue(cashTotal)}</td><td colspan="3"></td></tr>
        <tr class="total"><th colspan="9">Total pendiente determinado</th><td class="amount">${moneyValue(total)}</td></tr></tfoot>
    </table></div><p class="subtle">Importes de alquiler sin comisiones.</p>`;
  print.disabled = !rows.length;
}

function printFieldSummary() {
  const popup = window.open("", "_blank");
  if (!popup) return;
  popup.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Resumen de arrendamientos</title>
    <style>body{font:12px Arial;margin:22px;color:#243632}table{width:100%;border-collapse:collapse}th,td{border:1px solid #c4cdca;padding:6px;text-align:left}.amount{text-align:right;white-space:nowrap}@page{size:A4 landscape;margin:10mm}</style></head>
    <body><h1>Resumen de arrendamientos</h1>${$("#field-summary-detail").innerHTML}</body></html>`);
  popup.document.close();
  popup.print();
}

function renderFieldCretal() {
  const canWrite = state.usuario?.rol === "ADMIN";
  $("#field-cretal-form").hidden = !canWrite;
  $("#field-cretal-body").innerHTML = state.fieldCretalBills.filter((bill) => !bill.anulado)
    .sort((a, b) => b.mes.localeCompare(a.mes))
    .map((bill) => `<tr><td>${escapeHtml(bill.mes)}<br>${escapeHtml(bill.referencia)}</td>
      <td>${escapeHtml(bill.campo)}</td><td>${escapeHtml(bill.pagador)}<br>${escapeHtml(bill.fecha)} | ${moneyValue(bill.importe)}</td>
      <td>${moneyValue(bill.importePropio)}</td><td>${bill.reintegros.map((share) => {
        const paid = fieldCretalPaid(share);
        const balance = Math.max(0, Math.round((share.importe - paid) * 100)) / 100;
        return `<div><strong>${escapeHtml(share.arrendatario)}</strong> | ${moneyValue(share.importe)} | Pagado ${moneyValue(paid)} | Pendiente ${moneyValue(balance)}
          ${canWrite && balance ? ` <button type="button" class="small-button" data-cretal-bill="${escapeHtml(bill.id)}" data-cretal-share="${escapeHtml(share.id)}">Registrar reintegro</button>` : ""}
          ${share.pagos?.length ? `<details><summary>Pagos</summary>${share.pagos.map((payment) => `<div>${escapeHtml(payment.fecha)} | ${moneyValue(payment.importe)} | ${escapeHtml(payment.referencia)}</div>`).join("")}</details>` : ""}</div>`;
      }).join("")}</td></tr>`).join("") || '<tr><td colspan="5">Sin facturas CRETAL cargadas.</td></tr>';
}

function renderFieldConsolidated() {
  const today = dateToInputValue(new Date());
  for (const [selector, value] of [["#field-summary-month", today.slice(0, 7)], ["#field-cretal-month", today.slice(0, 7)], ["#field-cretal-date", today]]) {
    if (!$(selector).value) $(selector).value = value;
  }
  const farms = state.fieldContracts.map((item) => item.campo);
  fieldOptions("#field-summary-farm", farms, "Todos");
  fieldOptions("#field-cretal-farm", farms, "Seleccione");
  fieldCretalParties();
  renderFieldSummary();
  renderFieldCretal();
}

async function saveFieldCretalForm(event, payment = false) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type='submit']");
  if (button.disabled) return;
  const target = state.fieldCretalPayment;
  if (payment && !target) return;
  const route = payment ? `/${encodeURIComponent(target.billId)}/${encodeURIComponent(target.shareId)}/pagos` : "";
  const prefix = payment ? "#field-cretal-payment-" : "#field-cretal-";
  const payload = {
    fecha: $(prefix + "date").value, importe: numberValue(prefix + "amount"), referencia: $(prefix + "reference").value,
    ...(!payment ? {
      campo: $("#field-cretal-farm").value, pagador: $("#field-cretal-owner").value, mes: $("#field-cretal-month").value,
      arrendatario1: $("#field-cretal-tenant-a").value, arrendatario2: $("#field-cretal-tenant-b").value
    } : {})
  };
  const message = $(payment && target.inLease ? "#field-lease-cretal-message" : "#field-cretal-message");
  button.disabled = true;
  try {
    state.fieldCretalBills = (await fetchJson(`/api/campos/cretal${route}`, { method: "POST", body: JSON.stringify(payload) })).items;
    if (payment) closeFieldCretalPayment();
    $(prefix + "reference").value = "";
    $(prefix + "amount").value = "";
    renderFieldCretal();
    renderFieldSummary();
    if (payment && target.inLease) renderFieldLeaseCretal();
    message.textContent = payment ? "Reintegro registrado." : "Factura CRETAL guardada.";
    message.className = "form-message ok";
  } catch (error) {
    message.textContent = error.message;
    message.className = "form-message error";
  } finally {
    button.disabled = false;
  }
}

function closeFieldCretalPayment() {
  state.fieldCretalPayment = null;
  $("#field-cretal-payment-form").hidden = true;
}

function openFieldCretalPayment(button) {
  const bill = state.fieldCretalBills.find((item) => item.id === button.dataset.cretalBill);
  const share = bill?.reintegros.find((item) => item.id === button.dataset.cretalShare);
  if (!share) return;
  const inLease = Boolean(button.closest("#field-lease-cretal"));
  state.fieldCretalPayment = { billId: bill.id, shareId: share.id, inLease };
  const form = $("#field-cretal-payment-form");
  $(inLease ? "#field-lease-cretal-payment-host" : "#field-cretal-payment-host").append(form);
  form.reset();
  $("#field-cretal-payment-title").textContent = `Registrar reintegro | ${share.arrendatario} | ${bill.referencia}`;
  $("#field-cretal-payment-date").value = dateToInputValue(new Date());
  setMoneyInput("#field-cretal-payment-amount", share.importe - fieldCretalPaid(share));
  form.hidden = false;
  $("#field-cretal-payment-date").focus();
}

function filenameFromDisposition(disposition, fallback) {
  const text = String(disposition || "");
  const utfMatch = text.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch) return decodeURIComponent(utfMatch[1].replace(/"/g, ""));
  const match = text.match(/filename="?([^";]+)"?/i);
  return match ? match[1] : fallback;
}

async function downloadBackup() {
  const button = $("#download-backup");
  const message = $("#backup-message");
  const originalText = button?.textContent || "Descargar backup de datos";
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.textContent = "Preparando backup...";
  }
  if (message) {
    message.textContent = "Generando y descargando backup. Espere unos segundos...";
    message.className = "form-message";
  }
  try {
    const response = await fetch("/api/backup/download", { cache: "no-store" });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `No se pudo descargar el backup (HTTP ${response.status}).`);
    }
    const disposition = response.headers.get("Content-Disposition");
    if (!/^attachment\b/i.test(disposition || "")) throw new Error("El servidor no devolvio un archivo de backup.");
    if (button) button.textContent = "Descargando archivo...";
    const blob = await response.blob();
    if (!blob.size) throw new Error("El archivo de backup llego vacio.");
    const filename = filenameFromDisposition(disposition, `backup-hacienda-${new Date().toISOString().slice(0, 10)}.json`);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    if (message) {
      message.textContent = filename.endsWith(".enc") ? `Descarga iniciada: ${filename} (ultima copia automatica cifrada).` : `Descarga iniciada: ${filename}.`;
      message.className = "form-message ok";
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
      message.className = "form-message error";
    }
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.textContent = originalText;
    }
  }
}

function setDocumentMessage(message, type = "") {
  const node = $("#document-message");
  if (!node) return;
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function resetDocumentForm() {
  $("#document-entity-type").value = "MOVIMIENTO";
  $("#document-entity-id").value = "";
  $("#document-client").value = "";
  $("#document-type").value = "Liquidacion";
  $("#document-party").value = "";
  $("#document-title").value = "";
  $("#document-file").value = "";
  $("#document-notes").value = "";
  setDocumentMessage("");
}

function documentDownloadUrl(documentId) {
  return `/api/documentos/${encodeURIComponent(documentId)}/descargar`;
}

function documentReferenceText(documento) {
  const type = documento.entidadTipo || "GENERAL";
  const id = documento.entidadId || documento.operacion || documento.movimientoId || documento.pagoId || "-";
  const party = documento.parte ? ` · ${documentPartyLabel(documento.parte)}` : "";
  return `${type}: ${id}${party}`;
}

function documentPartyLabel(value) {
  const key = normalizeSearch(value).toUpperCase();
  if (key === "VENDEDOR") return "Vendedor / productor";
  if (key === "COMPRADOR") return "Comprador";
  if (key === "CONSIGNATARIA") return "Consignataria";
  if (key === "INTERNO") return "Interno administrativo";
  return "General / comun";
}

function movementDocumentParty(movement) {
  const explicit = normalizeSearch(movement?.parte || "");
  if (explicit.includes("VENDEDOR")) return "VENDEDOR";
  if (explicit.includes("COMPRADOR")) return "COMPRADOR";
  if (explicit.includes("CONSIGNATARIA")) return "CONSIGNATARIA";
  const text = normalizeSearch(`${movement?.concepto || ""} ${movement?.id || ""}`);
  if (text.includes("VENDEDOR") || text.includes("PRODUCTOR")) return "VENDEDOR";
  if (text.includes("COMPRADOR")) return "COMPRADOR";
  if (text.includes("CONSIGNATARIA")) return "CONSIGNATARIA";
  return "";
}

function documentPaymentRoot(value) {
  return String(value || "").replace(/-CP$/i, "");
}

function documentMatchesMovement(documento, movement) {
  const movementId = String(movement.id || "");
  const operationId = String(movement.operacion || "");
  const paymentId = String(movement.paymentId || "");
  const paymentRoot = documentPaymentRoot(paymentId);
  const documentMovement = String(documento.movimientoId || "");
  const documentEntity = String(documento.entidadId || "");
  const documentOperation = String(documento.operacion || "");
  const documentPayment = String(documento.pagoId || "");
  const documentPaymentRootValue = documentPaymentRoot(documentPayment || (documento.entidadTipo === "PAGO" ? documentEntity : ""));
  const movementParty = movementDocumentParty(movement);
  const documentParty = normalizeSearch(documento.parte || "").toUpperCase();
  const sameClient = !documento.cliente || !movement.cliente || normalizeSearch(documento.cliente) === normalizeSearch(movement.cliente);
  const commonDocument = !documentParty || documentParty === "GENERAL" || documentParty === "COMUN";
  const internalDocument = documentParty === "INTERNO";
  if (movementId && (documentMovement === movementId || (documento.entidadTipo === "MOVIMIENTO" && documentEntity === movementId))) return true;
  if (paymentId && (documentPayment === paymentId || (documento.entidadTipo === "PAGO" && documentEntity === paymentId) || (commonDocument && paymentRoot && documentPaymentRootValue === paymentRoot))) {
    if (internalDocument) return sameClient;
    if (commonDocument) return true;
    if (documentParty && movementParty && documentParty !== movementParty) return false;
    return true;
  }
  if (!operationId) return false;
  const sameOperation = documentOperation === operationId || (documento.entidadTipo === "OPERACION" && documentEntity === operationId);
  if (!sameOperation) return false;
  if (internalDocument) return sameClient;
  if (commonDocument) return true;
  if (documentParty && movementParty && documentParty !== movementParty) return false;
  return sameClient;
}

function relatedDocumentsForMovement(movement) {
  return (state.documentos || []).filter((documento) => documentMatchesMovement(documento, movement));
}

function documentActionButtons(movement) {
  const docs = relatedDocumentsForMovement(movement);
  const payload = encodeURIComponent(JSON.stringify({
    id: movement.id || "",
    cliente: movement.cliente || "",
    operacion: movement.operacion || "",
    pagoId: movement.paymentId || "",
    comprobante: movement.comprobante || "",
    concepto: movement.concepto || "",
    parte: movementDocumentParty(movement)
  }));
  return ` <button type="button" class="small-button" data-document-attach="${payload}">Adjuntar PDF</button>${docs.length ? ` <button type="button" class="small-button" data-document-list="${payload}">PDFs (${docs.length})</button>` : ""}`;
}

function renderDocumentos() {
  if (!$("#document-body")) return;
  const allDocs = state.documentos || [];
  const docs = documentFilterIds.length
    ? allDocs.filter((documento) => documentFilterIds.includes(String(documento.id)))
    : allDocs;
  $("#document-show-all").hidden = !documentFilterIds.length;
  $("#document-summary").textContent = documentFilterIds.length
    ? docs.length
      ? `${docs.length} PDF relacionado/s con el movimiento seleccionado.`
      : "No hay PDF adjunto para este movimiento."
    : docs.length ? `${docs.length} documento/s cargado/s.` : "Sin documentos cargados.";
  $("#document-body").innerHTML = docs.length
    ? docs.map((documento) => `
        <tr class="${String(documento.id) === selectedDocumentId ? "selected-row" : ""}">
          <td>${escapeHtml(documento.creadoEn ? new Date(documento.creadoEn).toLocaleDateString("es-AR") : "-")}</td>
          <td>${escapeHtml(documento.cliente || "-")}</td>
          <td>${escapeHtml(documento.tipo || "-")}</td>
          <td><strong>${escapeHtml(documento.titulo || "-")}</strong>${documento.observacion ? `<small>${escapeHtml(documento.observacion)}</small>` : ""}</td>
          <td>${escapeHtml(documentReferenceText(documento))}</td>
          <td>${escapeHtml(documento.nombreOriginal || "-")}<small>${escapeHtml(`${documento.storageProvider || "-"} / ${documento.storageBucket || "-"} / ${documento.storagePath || "-"}`)}</small></td>
          <td><button type="button" class="small-button" data-document-view="${escapeHtml(documento.id)}">Ver en pantalla</button> <a class="small-button" href="${documentDownloadUrl(documento.id)}" target="_blank" rel="noopener">Abrir PDF</a>${state.usuario?.rol === "CONSULTA" ? "" : ` <button type="button" class="small-button danger-button" data-document-delete="${escapeHtml(documento.id)}">Eliminar</button>`}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="7">Sin documentos cargados.</td></tr>`;
}

function showDocumentPreview(documentId) {
  const documento = (state.documentos || []).find((item) => String(item.id) === String(documentId));
  if (!documento) return;
  selectedDocumentId = String(documento.id);
  const url = documentDownloadUrl(documento.id);
  $("#document-preview-panel").hidden = false;
  $("#document-preview-title").textContent = documento.titulo || documento.nombreOriginal || "Vista del comprobante";
  $("#document-preview-subtitle").textContent = `${documento.cliente || "-"} · ${documentReferenceText(documento)}`;
  $("#document-preview-open").href = url;
  $("#document-preview-frame").src = url;
  renderDocumentos();
}

function clearDocumentPreview() {
  selectedDocumentId = "";
  $("#document-preview-panel").hidden = true;
  $("#document-preview-frame").src = "about:blank";
}

function fillDocumentFormFromMovement(movement) {
  documentFilterIds = [];
  clearDocumentPreview();
  const isPayment = Boolean(movement.pagoId);
  const paymentReference = isPayment ? documentPaymentRoot(movement.pagoId) : "";
  $("#document-entity-type").value = isPayment ? "PAGO" : "MOVIMIENTO";
  $("#document-entity-id").value = isPayment ? paymentReference : movement.id || movement.operacion || "";
  $("#document-client").value = movement.cliente || "";
  $("#document-party").value = movement.parte || movementDocumentParty(movement) || "";
  $("#document-title").value = movement.comprobante ? `${movement.comprobante} - ${movement.cliente || ""}`.trim() : movement.concepto || "";
  $("#document-type").value = isPayment ? "Recibo / pago" : "Liquidacion";
  $("#document-notes").value = movement.concepto || "";
  setView("archivo");
  setDocumentMessage("Referencia cargada. Selecciona el PDF y guarda.", "ok");
}

function openDocumentsForMovement(movement) {
  const docs = relatedDocumentsForMovement(movement);
  documentFilterIds = docs.map((documento) => String(documento.id));
  setView("archivo");
  if (docs.length) {
    showDocumentPreview(docs[0].id);
    setDocumentMessage(`${docs.length} PDF relacionado/s.`, "ok");
  } else {
    clearDocumentPreview();
    fillDocumentFormFromMovement(movement);
    setDocumentMessage("Este movimiento todavia no tiene PDF adjunto. Queda cargada la referencia por si queres adjuntarlo.", "error");
  }
  renderDocumentos();
}

async function saveDocument(event) {
  event.preventDefault();
  const file = $("#document-file").files[0];
  if (!file) {
    setDocumentMessage("Falta seleccionar un PDF.", "error");
    return;
  }
  setDocumentMessage("Subiendo PDF...");
  const entityType = $("#document-entity-type").value;
  const entityId = $("#document-entity-id").value.trim();
  const form = new FormData();
  form.append("archivo", file);
  form.append("entidadTipo", entityType);
  form.append("entidadId", entityId);
  form.append("cliente", $("#document-client").value);
  form.append("tipo", $("#document-type").value);
  form.append("parte", $("#document-party").value);
  form.append("titulo", $("#document-title").value || file.name);
  form.append("observacion", $("#document-notes").value);
  if (entityType === "OPERACION") form.append("operacion", entityId);
  if (entityType === "MOVIMIENTO") form.append("movimientoId", entityId);
  if (entityType === "PAGO") form.append("pagoId", entityId);
  try {
    const response = await fetch("/api/documentos", { method: "POST", body: form });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || "No se pudo subir el PDF.");
    }
    resetDocumentForm();
    await reloadAppData();
    setView("archivo");
    setDocumentMessage("PDF adjuntado correctamente.", "ok");
  } catch (error) {
    setDocumentMessage(error.message, "error");
  }
}

async function deleteDocument(documentId) {
  if (!window.confirm("Se eliminará la referencia y el PDF original. ¿Continuar?")) return;
  await fetchJson(`/api/documentos/${encodeURIComponent(documentId)}`, { method: "DELETE" });
  await reloadAppData();
  setView("archivo");
  if (String(selectedDocumentId) === String(documentId)) clearDocumentPreview();
}

function setCashMessage(message, type = "") {
  const node = $("#cash-message");
  if (!node) return;
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setCashReconciliationMessage(message, type = "") {
  const node = $("#cash-rec-message");
  if (!node) return;
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setCashReconciliationPayMessage(message, type = "") {
  const node = $("#cash-rec-pay-message");
  if (!node) return;
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setCashTab(tab) {
  const target = (["recibos", "gahan"].includes(tab) && state.usuario?.rol === "ADMIN") || tab === "conciliaciones" ? tab : "diaria";
  $("#cash-daily-view").hidden = target !== "diaria";
  $("#cash-reconciliation-view").hidden = target !== "conciliaciones";
  $("#cash-internal-receipts-view").hidden = target !== "recibos";
  $("#cash-gahan-view").hidden = target !== "gahan";
  $all("[data-cash-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.cashTab === target);
  });
  if (target === "recibos") {
    const date = $("#cash-internal-receipt-form").elements.fecha;
    if (!date.value) date.value = dateToInputValue(new Date());
    loadInternalReceipts().catch((error) => setInternalReceiptMessage(error.message, "error"));
  }
  if (target === "gahan") {
    const form = $("#gahan-movement-form");
    if (!form.elements.fecha.value) form.elements.fecha.value = [dateToInputValue(new Date()), "2027-01-01"].sort().at(-1);
    syncGahanMovementForm();
    runGahanRequest("/api/gahan/cuenta", {}, "", true);
  }
}

const GAHAN_ACCOUNT_LABELS = { A: "Comisiones A", B: "Comisiones B", IVA: "IVA a recuperar" };
const GAHAN_MOVEMENT_LABELS = {
  COMISION: "Comision a favor", GASTO: "Gasto pagado por Gahan", ENTREGA: "Entrega recibida de Gahan",
  IVA_FACTURA: "IVA de factura", IVA_DEVUELTO: "IVA devuelto"
};

function renderGahanAccount() {
  const account = state.cuentaGahan;
  const filter = $("#gahan-account-filter").value;
  $("#gahan-balances").innerHTML = account ? Object.entries(GAHAN_ACCOUNT_LABELS).map(([key, label]) => {
    const initial = account.saldosIniciales[key];
    const balance = account.saldos[key];
    return `<div><span>${label}</span><strong class="${amountClass(balance)}">${moneyValue(balance)}</strong>
      <span>${initial === null ? "Provisorio: saldo inicial sin definir" : `Saldo inicial: ${moneyValue(initial)}`}</span></div>`;
  }).join("") : "";
  const rows = (account?.items || []).filter((row) => !filter || filter === row.cuenta);
  $("#gahan-movements-body").innerHTML = rows.length ? rows.map((row) => `
    <tr class="${row.anuladoEn ? "movement-cancelled" : ""}">
      <td>${escapeHtml(formatDisplayDate(parseInputDate(row.fecha)))}</td>
      <td>${escapeHtml(GAHAN_ACCOUNT_LABELS[row.cuenta])}</td>
      <td><strong>${escapeHtml(GAHAN_MOVEMENT_LABELS[row.tipo])}</strong><small>${escapeHtml(row.detalle)}</small></td>
      <td>${escapeHtml(row.referencia)}${row.tercero ? `<small>${escapeHtml(row.tercero)}</small>` : ""}</td>
      <td class="amount">${row.importe > 0 ? moneyValue(row.importe) : "-"}</td>
      <td class="amount">${row.importe < 0 ? moneyValue(-row.importe) : "-"}</td>
      <td class="amount ${amountClass(row.saldo)}">${row.anuladoEn ? "-" : moneyValue(row.saldo)}</td>
      <td>${row.anuladoEn ? "Anulado" : `<button type="button" class="small-button danger-button" data-gahan-void="${escapeHtml(row.id)}">Anular</button>`}</td>
    </tr>`).join("") : '<tr><td colspan="8">Sin movimientos para esta cuenta.</td></tr>';
}

function syncGahanMovementForm() {
  const fields = $("#gahan-movement-form").elements;
  const isIva = fields.tipo.value.startsWith("IVA_");
  const isExpense = fields.tipo.value === "GASTO";
  if (isIva) fields.cuenta.value = "IVA";
  else if (fields.cuenta.value === "IVA") fields.cuenta.value = "A";
  fields.cuenta.disabled = isIva;
  fields.cuenta.querySelector('[value="IVA"]').disabled = !isIva;
  fields.iva.disabled = !isExpense;
  $("#gahan-expense-iva").hidden = !isExpense;
  $("#gahan-amount-label").textContent = isExpense ? "Importe descontado de A o B" : "Importe";
}

function gahanInputAmount(input) {
  const value = input.value.trim().replace(/^-\s*\$/, "$ -");
  if (!value) return null;
  if (!/^\$?\s*-?(?:\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)$/.test(value)) {
    throw new Error("Ingrese un importe valido, con hasta dos decimales.");
  }
  return parseMoneyInput(value.startsWith("$") ? value : `$ ${value}`);
}

function setGahanMessage(message, type = "") {
  const node = $("#gahan-message");
  node.textContent = message;
  node.className = `form-message ${type}`.trim();
}

async function runGahanRequest(path, options, successMessage, updateOpening = false) {
  if (state.gahanBusy || state.usuario?.rol !== "ADMIN") return false;
  const opening = $("#gahan-opening-form");
  const buttons = $all("#cash-gahan-view button");
  state.gahanBusy = true;
  buttons.forEach((button) => { button.disabled = true; });
  setGahanMessage(options.method ? "Guardando..." : "Leyendo cuenta Gahan...");
  try {
    const account = await fetchJson(path, { cache: "no-store", ...options });
    if (state.usuario?.rol !== "ADMIN") return false;
    state.cuentaGahan = account;
    if (updateOpening) Object.entries(account.saldosIniciales).forEach(([key, value]) => {
      opening.elements[key].value = value === null ? "" : moneyValue(value);
    });
    renderGahanAccount();
    setGahanMessage(successMessage, successMessage ? "ok" : "");
    return true;
  } catch (error) {
    if (state.usuario?.rol === "ADMIN") setGahanMessage(error.message, "error");
    return false;
  } finally {
    state.gahanBusy = false;
    $all("#cash-gahan-view button").forEach((button) => { button.disabled = !state.cuentaGahan; });
  }
}

async function saveGahanOpening(event) {
  event.preventDefault();
  const fields = event.currentTarget.elements;
  try {
    const payload = Object.fromEntries(Object.keys(GAHAN_ACCOUNT_LABELS).map((key) => [key, gahanInputAmount(fields[key])]));
    await runGahanRequest("/api/gahan/saldo-inicial", { method: "PUT", body: JSON.stringify(payload) }, "Saldo inicial actualizado.", true);
  } catch (error) {
    setGahanMessage(error.message, "error");
  }
}

async function saveGahanMovement(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const fields = form.elements;
  try {
    const payload = { ...Object.fromEntries(new FormData(form)), cuenta: fields.cuenta.value,
      importe: gahanInputAmount(fields.importe), iva: fields.iva.disabled ? null : gahanInputAmount(fields.iva) };
    if (await runGahanRequest("/api/gahan/movimientos", { method: "POST", body: JSON.stringify(payload) }, "Movimiento registrado.")) {
      form.reset();
      for (const key of ["fecha", "tipo", "cuenta"]) fields[key].value = payload[key];
      syncGahanMovementForm();
    }
  } catch (error) {
    setGahanMessage(error.message, "error");
  }
}

function setInternalReceiptMessage(text, type = "") {
  const node = $("#cash-internal-receipt-message");
  node.className = `form-message ${type}`.trim();
  node.textContent = text;
}

function renderInternalReceipts() {
  const words = normalizeSearch($("#cash-internal-receipt-search").value).split(" ").filter(Boolean);
  const rows = state.recibosInternos.filter((row) => {
    const text = normalizeSearch([row.id, row.fecha, row.destinatario, row.porOrdenDe, row.concepto].join(" "));
    return words.every((word) => text.includes(word));
  });
  $("#cash-internal-receipt-body").innerHTML = rows.map((row) => `<tr>
    <td><strong>${escapeHtml(row.id)}</strong></td><td>${escapeHtml(row.fecha)}</td><td>${escapeHtml(row.destinatario)}</td>
    <td>${escapeHtml(row.porOrdenDe || "-")}</td><td class="amount">${moneyValue(row.importe)}</td>
    <td>${row.anuladoEn ? "Anulado" : "Vigente"}</td>
    <td><button type="button" class="small-button" data-internal-receipt-print="${escapeHtml(row.id)}">PDF</button>
      ${row.anuladoEn ? "" : `<button type="button" class="small-button danger-button" data-internal-receipt-void="${escapeHtml(row.id)}">Anular</button>`}</td></tr>
    ${row.notaInterna ? `<tr class="cc-detail-row"><td colspan="7"><details><summary>Nota interna</summary>
      <p>${escapeHtml(row.notaInterna)}</p></details></td></tr>` : ""}
  `).join("") || '<tr><td colspan="7">Sin recibos para esta busqueda.</td></tr>';
}

let internalReceiptLoadVersion = 0;
async function loadInternalReceipts() {
  const version = ++internalReceiptLoadVersion;
  const { items } = await fetchJson("/api/recibos-internos", { cache: "no-store" });
  if (version !== internalReceiptLoadVersion || state.usuario?.rol !== "ADMIN") return;
  state.recibosInternos = items || [];
  renderInternalReceipts();
}

function internalReceiptPrintHtml(row, logoUrl) {
  const title = `Recibo interno ${row.id}`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
  <style>
    @page{size:A4;margin:18mm}
    body{font:14px Arial,sans-serif;color:#173632;max-width:740px;margin:24px auto;padding:0 14px}
    header{display:flex;align-items:center;gap:16px;padding-bottom:16px;border-bottom:2px solid #173632}
    img{width:64px;height:64px;object-fit:contain;background:#173632;padding:6px}
    h1{margin:0 0 6px;font-size:24px}p{margin:9px 0;line-height:1.4}
    dl{margin:18px 0;display:grid;grid-template-columns:140px 1fr;gap:10px}
    dt{font-weight:bold}dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
    .total{background:#edf5f1;padding:14px;font-size:18px}.void{color:#9b1c1c;font-weight:bold}
    .signature{width:55%;margin-top:62px;border-top:1px solid #173632;padding-top:8px}
    button{margin-top:20px;padding:8px 12px}@media print{body{margin:0;padding:0}button{display:none}}
  </style></head><body>
  <header><img src="${escapeHtml(logoUrl)}" alt=""><div><h1>Recibo de entrega de dinero</h1>
    <strong>${escapeHtml(row.id)}</strong><p>Gonzalo Espinosa - Hacienda y Liquidaciones</p></div></header>
  ${row.anuladoEn ? '<p class="void">RECIBO ANULADO</p>' : ""}
  <dl><dt>Fecha</dt><dd>${escapeHtml(row.fecha)}</dd><dt>Recibe</dt><dd>${escapeHtml(row.destinatario)}</dd>
    ${row.porOrdenDe ? `<dt>Por orden de</dt><dd>${escapeHtml(row.porOrdenDe)}</dd>` : ""}
    <dt>Medio de pago</dt><dd>${escapeHtml(row.medio)}</dd><dt>Concepto</dt><dd>${escapeHtml(row.concepto)}</dd></dl>
  <p class="total"><strong>Importe recibido: ${moneyValue(row.importe)}</strong></p>
  ${row.anuladoEn ? "" : '<p>Recibí el importe indicado.</p><p class="signature">Firma y aclaración de quien recibe</p>'}
  <button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`;
}

function printInternalReceipt(row, popup = window.open("", "_blank", "width=900,height=760")) {
  if (!popup) return false;
  popup.document.write(internalReceiptPrintHtml(row, `${window.location.origin}/logo-espinosa-blanco.png`));
  finishPrintPopup(popup);
  return true;
}

function formatInternalReceiptAmount(event) {
  if (event.isComposing) return;
  const input = event.target;
  const cursor = input.selectionStart;
  let text = input.value;
  if (event.inputType === "insertText" && event.data === "." && !text.includes(",")) {
    text = text.slice(0, cursor - 1) + "," + text.slice(cursor);
  }
  const pasted = event.inputType === "insertFromPaste" || event.inputType === "insertFromDrop";
  const digitsAfterCursor = text.slice(cursor).replace(/[^\d,]/g, "").length;
  let amount = text.replace(/\s/g, "").replace(/^\$/, "");
  if (pasted && /^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(amount)) {
    amount = amount.replace(/,/g, "").replace(".", ",");
  } else if (pasted && /^\d*\.\d{1,2}$/.test(amount)) {
    amount = amount.replace(".", ",");
  }
  if (!/^[\d.]*,?\d*$/.test(amount)) return;
  if (!/\d/.test(amount) && !amount.includes(",")) {
    input.value = "";
    return;
  }
  const [integer, cents] = amount.replace(/\./g, "").split(",");
  const grouped = (integer || "0").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const formatted = `$ ${grouped}${cents === undefined ? "" : `,${cents}`}`;
  if (input.value === formatted) return;
  input.value = formatted;
  let position = formatted.length;
  for (let remaining = digitsAfterCursor; position > 2 && remaining > 0;) {
    if (/[\d,]/.test(formatted[--position])) remaining -= 1;
  }
  input.setSelectionRange(position, position);
}

async function saveInternalReceipt(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const data = Object.fromEntries(new FormData(form));
  data.importe = parseMoneyInput(data.importe);
  if (!data.destinatario.trim() || !data.concepto.trim() || data.importe <= 0) {
    setInternalReceiptMessage("Complete quien recibe, el importe y el concepto.", "error");
    return;
  }
  const popup = window.open("", "_blank", "width=900,height=760");
  button.disabled = true;
  setInternalReceiptMessage("Guardando recibo...");
  try {
    const { item } = await fetchJson("/api/recibos-internos", { method: "POST", body: JSON.stringify(data) });
    ++internalReceiptLoadVersion;
    state.recibosInternos = [item, ...state.recibosInternos.filter((row) => row.id !== item.id)];
    renderInternalReceipts();
    form.reset();
    form.elements.fecha.value = data.fecha;
    let opened = false;
    try {
      if (popup && !popup.closed) opened = printInternalReceipt(item, popup);
    } catch {
      popup?.close();
    }
    setInternalReceiptMessage(`Recibo ${item.id} guardado.${opened ? "" : " Abra el PDF desde Recibos emitidos."}`, "ok");
  } catch (error) {
    popup?.close();
    setInternalReceiptMessage(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function handleInternalReceiptsClick(event) {
  const print = event.target.closest("[data-internal-receipt-print]");
  const voidButton = event.target.closest("[data-internal-receipt-void]");
  const row = state.recibosInternos.find((item) => item.id === (print?.dataset.internalReceiptPrint || voidButton?.dataset.internalReceiptVoid));
  if (!row) return;
  if (print) {
    if (!printInternalReceipt(row)) setInternalReceiptMessage("El navegador bloqueo la ventana del PDF.", "error");
    return;
  }
  if (voidButton.disabled || !window.confirm(`¿Anular el recibo interno ${row.id}? No modifica saldos.`)) return;
  voidButton.disabled = true;
  try {
    const { item } = await fetchJson(`/api/recibos-internos/${encodeURIComponent(row.id)}/anular`, { method: "POST" });
    ++internalReceiptLoadVersion;
    state.recibosInternos = state.recibosInternos.map((receipt) => receipt.id === row.id ? item : receipt);
    renderInternalReceipts();
    setInternalReceiptMessage(`Recibo ${row.id} anulado.`, "ok");
  } catch (error) {
    setInternalReceiptMessage(error.message, "error");
  } finally {
    voidButton.disabled = false;
  }
}

function setCurrentAccountTab(tab) {
  const dueTab = tab === "vencimientos";
  $("#cc-account-view").hidden = dueTab;
  $("#cc-due-view").hidden = !dueTab;
  $all("[data-cc-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.ccTab === (dueTab ? "vencimientos" : "estado"));
  });
}

function resetCashForm() {
  $("#cash-id").value = "";
  $("#cash-date").value = new Date().toISOString().slice(0, 10);
  $("#cash-concept").value = "";
  $("#cash-provider").value = "";
  $("#cash-category").value = "Gasto oficina";
  $("#cash-amount").value = "";
  $("#cash-method").value = "Efectivo";
  $("#cash-source").value = "";
  $("#cash-paid-by").value = "";
  $("#cash-receipt").value = "";
  $("#cash-recovered").checked = false;
  $("#cash-notes").value = "";
  setCashMessage("");
}

function resetCashReconciliationForm() {
  const today = new Date().toISOString().slice(0, 10);
  $("#cash-rec-id").value = "";
  $("#cash-rec-date").value = today;
  $("#cash-rec-client").value = "";
  $("#cash-rec-reference").value = "";
  $("#cash-rec-amount").value = "";
  $("#cash-rec-notes").value = "";
  $("#cash-rec-app-date").value = today;
  $("#cash-rec-app-concept").value = "";
  $("#cash-rec-app-to").value = "";
  $("#cash-rec-app-amount").value = "";
  editingCashReconciliationApplicationId = "";
  if ($("#cash-rec-app-add")) $("#cash-rec-app-add").textContent = "Agregar aplicacion";
  if ($("#cash-rec-pay-date")) $("#cash-rec-pay-date").value = today;
  if ($("#cash-rec-pay-concept")) $("#cash-rec-pay-concept").value = "";
  if ($("#cash-rec-pay-to")) $("#cash-rec-pay-to").value = "";
  if ($("#cash-rec-pay-amount")) $("#cash-rec-pay-amount").value = "";
  $("#cash-rec-break-concept").value = "";
  $("#cash-rec-break-detail").value = "";
  $("#cash-rec-break-amount").value = "";
  editingCashReconciliationBreakdownId = "";
  if ($("#cash-rec-break-add")) $("#cash-rec-break-add").textContent = "Agregar detalle";
  cashReconciliationBreakdown = [];
  cashReconciliationApplications = [];
  setCashReconciliationMessage("");
  setCashReconciliationPayMessage("");
  renderCashReconciliationBreakdown();
  renderCashReconciliationApplications();
}

function uniqueSortedValues(values) {
  return Array.from(new Set((values || []).map((value) => String(value || "").trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, "es"));
}

function populateCashFilterOptions(items) {
  const sourceList = $("#cash-source-list");
  const paidByList = $("#cash-paid-by-list");
  const categorySelect = $("#cash-filter-category");
  if (sourceList) {
    sourceList.innerHTML = uniqueSortedValues(items.map((item) => item.origenEfectivo))
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join("");
  }
  if (paidByList) {
    paidByList.innerHTML = uniqueSortedValues(items.map((item) => item.pagadoPor))
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join("");
  }
  if (categorySelect) {
    const current = categorySelect.value;
    const categories = uniqueSortedValues([
      ...items.map((item) => item.categoria),
      "Gasto oficina",
      "Libreria",
      "Combustible",
      "Comida / viaticos",
      "Correo / cadeteria",
      "Impuestos / sellados",
      "Servicios",
      "Otro"
    ]);
    categorySelect.innerHTML = `<option value="">Todas</option>${categories.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("")}`;
    categorySelect.value = categories.includes(current) ? current : "";
  }
}

function getFilteredCashItems() {
  const items = state.caja?.items || [];
  const status = $("#cash-filter-status")?.value || "TODOS";
  const source = normalizeSearch($("#cash-filter-source")?.value || "");
  const paidBy = normalizeSearch($("#cash-filter-paid-by")?.value || "");
  const category = normalizeSearch($("#cash-filter-category")?.value || "");
  return items.filter((item) => {
    if (status === "PENDIENTE" && item.recuperado) return false;
    if (status === "RECUPERADO" && !item.recuperado) return false;
    if (source && !normalizeSearch(item.origenEfectivo).includes(source)) return false;
    if (paidBy && !normalizeSearch(item.pagadoPor).includes(paidBy)) return false;
    if (category && normalizeSearch(item.categoria) !== category) return false;
    return true;
  });
}

function updateCashFilterSummary(items, totalItems) {
  const node = $("#cash-filter-summary");
  if (!node) return;
  const total = items.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const pending = items
    .filter((item) => !item.recuperado)
    .reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const hasFilters = ($("#cash-filter-status")?.value || "TODOS") !== "TODOS"
    || Boolean($("#cash-filter-source")?.value)
    || Boolean($("#cash-filter-paid-by")?.value)
    || Boolean($("#cash-filter-category")?.value);
  node.textContent = hasFilters
    ? `${items.length} de ${totalItems} movimiento/s - Total ${moneyValue(total)} - Pendiente ${moneyValue(pending)}`
    : `${totalItems} movimiento/s registrados - sin filtros aplicados`;
}

function clearCashFilters() {
  if ($("#cash-filter-status")) $("#cash-filter-status").value = "TODOS";
  if ($("#cash-filter-source")) $("#cash-filter-source").value = "";
  if ($("#cash-filter-paid-by")) $("#cash-filter-paid-by").value = "";
  if ($("#cash-filter-category")) $("#cash-filter-category").value = "";
  renderCajaDiaria();
}

function renderCajaDiaria() {
  if (!$("#cash-body")) return;
  const caja = state.caja || {};
  const allItems = caja.items || [];
  populateCashFilterOptions(allItems);
  const items = getFilteredCashItems();
  $("#cash-total-today").textContent = moneyValue(caja.totalHoy);
  $("#cash-total-month").textContent = moneyValue(caja.totalMes);
  $("#cash-pending-recover").textContent = moneyValue(caja.pendienteRecuperar);
  $("#cash-total-all").textContent = moneyValue(caja.total);
  updateCashFilterSummary(items, allItems.length);
  $("#cash-body").innerHTML = items.length
    ? items.map((item) => `
        <tr class="${item.recuperado ? "cash-recovered-row" : ""}">
          <td>${escapeHtml(item.fecha || "-")}</td>
          <td><strong>${escapeHtml(item.concepto || "-")}</strong>${item.proveedor ? `<small>${escapeHtml(item.proveedor)}</small>` : ""}</td>
          <td>${escapeHtml(item.categoria || "-")}</td>
          <td class="amount negative">${moneyValue(item.importe)}</td>
          <td>${escapeHtml(item.origenEfectivo || "-")}</td>
          <td>${escapeHtml(item.pagadoPor || "-")}</td>
          <td>${item.recuperado ? "Recuperado" : "Pendiente"}</td>
          <td>
            ${state.usuario?.rol === "CONSULTA" ? "-" : `<button type="button" class="small-button" data-cash-edit="${escapeHtml(item.id)}">Editar</button>
            <button type="button" class="small-button danger-button" data-cash-delete="${escapeHtml(item.id)}">Eliminar</button>`}
          </td>
        </tr>
      `).join("")
    : `<tr><td colspan="8">Sin movimientos de caja para los filtros seleccionados.</td></tr>`;
}

function renderCashReconciliationApplications() {
  const total = cashReconciliationApplications.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const recibido = parseMoneyInput($("#cash-rec-amount")?.value || 0);
  const saldo = recibido - total;
  $("#cash-rec-app-summary").textContent = cashReconciliationApplications.length
    ? `${cashReconciliationApplications.length} aplicacion/es - aplicado ${moneyValue(total)} - saldo ${moneyValue(saldo)}`
    : recibido ? `Sin aplicaciones - saldo ${moneyValue(recibido)}` : "Sin aplicaciones cargadas";
  $("#cash-rec-app-body").innerHTML = cashReconciliationApplications.length
    ? cashReconciliationApplications.map((item) => `
        <tr class="${String(item.id) === String(editingCashReconciliationApplicationId) ? "selected-row" : ""}">
          <td>${escapeHtml(item.fecha || "-")}</td>
          <td>${escapeHtml(item.concepto || "-")}</td>
          <td>${escapeHtml(item.destino || "-")}</td>
          <td class="amount negative">${moneyValue(item.importe)}</td>
          <td><button type="button" class="small-button" data-cash-rec-app-edit="${escapeHtml(item.id)}">Editar</button> <button type="button" class="small-button danger-button" data-cash-rec-app-remove="${escapeHtml(item.id)}">Quitar</button></td>
        </tr>
      `).join("")
    : `<tr><td colspan="5">Sin aplicaciones cargadas.</td></tr>`;
}

function renderCashReconciliationBreakdown() {
  const total = cashReconciliationBreakdown.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const recibido = parseMoneyInput($("#cash-rec-amount")?.value || 0);
  const diff = recibido - total;
  $("#cash-rec-breakdown-summary").textContent = cashReconciliationBreakdown.length
    ? `${cashReconciliationBreakdown.length} item/s - detallado ${moneyValue(total)} - diferencia ${moneyValue(diff)}`
    : recibido ? `Sin detalle - recibido ${moneyValue(recibido)}` : "Sin detalle cargado";
  $("#cash-rec-break-body").innerHTML = cashReconciliationBreakdown.length
    ? cashReconciliationBreakdown.map((item) => `
        <tr class="${String(item.id) === String(editingCashReconciliationBreakdownId) ? "selected-row" : ""}">
          <td>${escapeHtml(item.concepto || "-")}</td>
          <td>${escapeHtml(item.detalle || "-")}</td>
          <td class="amount positive">${moneyValue(item.importe)}</td>
          <td><button type="button" class="small-button" data-cash-rec-break-edit="${escapeHtml(item.id)}">Editar</button> <button type="button" class="small-button danger-button" data-cash-rec-break-remove="${escapeHtml(item.id)}">Quitar</button></td>
        </tr>
      `).join("")
    : `<tr><td colspan="4">Sin detalle cargado.</td></tr>`;
}

function addCashReconciliationBreakdown() {
  const importe = parseMoneyInput($("#cash-rec-break-amount").value);
  const concepto = $("#cash-rec-break-concept").value.trim();
  if (!concepto || importe <= 0) {
    setCashReconciliationMessage("Para agregar el detalle carga concepto e importe mayor a cero.", "error");
    return;
  }
  if (editingCashReconciliationBreakdownId) {
    const index = cashReconciliationBreakdown.findIndex((item) => String(item.id) === String(editingCashReconciliationBreakdownId));
    if (index >= 0) {
      cashReconciliationBreakdown[index] = {
        ...cashReconciliationBreakdown[index],
        concepto,
        detalle: $("#cash-rec-break-detail").value,
        importe
      };
      editingCashReconciliationBreakdownId = "";
      $("#cash-rec-break-add").textContent = "Agregar detalle";
      $("#cash-rec-break-concept").value = "";
      $("#cash-rec-break-detail").value = "";
      $("#cash-rec-break-amount").value = "";
      setCashReconciliationMessage("Detalle actualizado. Guarde la conciliacion para confirmar el cambio.", "ok");
      renderCashReconciliationBreakdown();
      return;
    }
  }
  cashReconciliationBreakdown.push({
    id: `DET-${Date.now()}-${cashReconciliationBreakdown.length}`,
    concepto,
    detalle: $("#cash-rec-break-detail").value,
    importe
  });
  $("#cash-rec-break-concept").value = "";
  $("#cash-rec-break-detail").value = "";
  $("#cash-rec-break-amount").value = "";
  setCashReconciliationMessage("");
  renderCashReconciliationBreakdown();
}

function editCashReconciliationBreakdown(detailId) {
  const item = cashReconciliationBreakdown.find((row) => String(row.id) === String(detailId));
  if (!item) return;
  editingCashReconciliationBreakdownId = String(item.id);
  $("#cash-rec-break-concept").value = item.concepto || "";
  $("#cash-rec-break-detail").value = item.detalle || "";
  $("#cash-rec-break-amount").value = moneyValue(item.importe);
  $("#cash-rec-break-add").textContent = "Guardar detalle";
  setCashReconciliationMessage("Modifique el detalle y presione Guardar detalle. Luego guarde la conciliacion.", "ok");
  renderCashReconciliationBreakdown();
}

function addCashReconciliationApplication() {
  const importe = parseMoneyInput($("#cash-rec-app-amount").value);
  const concepto = $("#cash-rec-app-concept").value.trim();
  if (!concepto || importe <= 0) {
    setCashReconciliationMessage("Para agregar una aplicacion carga concepto e importe mayor a cero.", "error");
    return;
  }
  if (editingCashReconciliationApplicationId) {
    const index = cashReconciliationApplications.findIndex((item) => String(item.id) === String(editingCashReconciliationApplicationId));
    if (index >= 0) {
      cashReconciliationApplications[index] = {
        ...cashReconciliationApplications[index],
        fecha: $("#cash-rec-app-date").value || $("#cash-rec-date").value,
        concepto,
        destino: $("#cash-rec-app-to").value,
        importe
      };
      editingCashReconciliationApplicationId = "";
      $("#cash-rec-app-add").textContent = "Agregar aplicacion";
      $("#cash-rec-app-concept").value = "";
      $("#cash-rec-app-to").value = "";
      $("#cash-rec-app-amount").value = "";
      setCashReconciliationMessage("Aplicacion actualizada. Guarde la conciliacion para confirmar el cambio.", "ok");
      renderCashReconciliationApplications();
      return;
    }
  }
  cashReconciliationApplications.push({
    id: `APP-${Date.now()}-${cashReconciliationApplications.length}`,
    fecha: $("#cash-rec-app-date").value || $("#cash-rec-date").value,
    concepto,
    destino: $("#cash-rec-app-to").value,
    importe
  });
  $("#cash-rec-app-concept").value = "";
  $("#cash-rec-app-to").value = "";
  $("#cash-rec-app-amount").value = "";
  setCashReconciliationMessage("");
  renderCashReconciliationApplications();
}

function editCashReconciliationApplication(applicationId) {
  const item = cashReconciliationApplications.find((row) => String(row.id) === String(applicationId));
  if (!item) return;
  editingCashReconciliationApplicationId = String(item.id);
  $("#cash-rec-app-date").value = dateToInput(item.fecha) || $("#cash-rec-date").value;
  $("#cash-rec-app-concept").value = item.concepto || "";
  $("#cash-rec-app-to").value = item.destino || "";
  $("#cash-rec-app-amount").value = moneyValue(item.importe);
  $("#cash-rec-app-add").textContent = "Guardar aplicacion";
  setCashReconciliationMessage("Modifique la aplicacion y presione Guardar aplicacion. Luego guarde la conciliacion.", "ok");
  renderCashReconciliationApplications();
}

function openCashReconciliationApplicationEdit(conciliationId, applicationId) {
  const item = (state.cajaConciliaciones.items || []).find((row) => String(row.id) === String(conciliationId));
  if (!item) {
    setCashReconciliationMessage("No se encontro la conciliacion para editar.", "error");
    return;
  }
  fillCashReconciliationForm(item);
  if (applicationId) {
    const app = cashReconciliationApplications.find((row) => String(row.id) === String(applicationId));
    if (app) editCashReconciliationApplication(app.id);
    else setCashReconciliationMessage("Se abrio la conciliacion, pero no se encontro esa aplicacion puntual. Puede editarla desde el listado de aplicaciones.", "error");
  }
  setCashTab("conciliaciones");
  $("#cash-rec-app-concept")?.scrollIntoView({ behavior: "smooth", block: "center" });
  $("#cash-rec-app-concept")?.focus();
}

function cashReconciliationApplicationsDetailHtml(item) {
  const applications = item.aplicaciones || [];
  if (!applications.length && Math.abs(Number(item.totalAplicado || 0)) <= 0.01) return "";
  const body = applications.length
    ? applications.map((app) => `
        <tr>
          <td>${escapeHtml(app.fecha || "-")}</td>
          <td>${escapeHtml(app.concepto || "-")}</td>
          <td>${escapeHtml(app.destino || "-")}</td>
          <td class="amount negative">${moneyValue(app.importe)}</td>
          <td>${state.usuario?.rol === "CONSULTA" ? "-" : `<button type="button" class="small-button" data-cash-rec-edit-app="${escapeHtml(item.id)}" data-cash-rec-app-id="${escapeHtml(app.id)}">Editar aplicacion</button>`}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="5">Este efectivo tiene importe aplicado (${moneyValue(item.totalAplicado)}), pero no tiene detalle de aplicaciones guardado.</td></tr>`;
  return `<tr class="cc-detail-row"><td colspan="8"><strong>Aplicaciones / imputaciones:</strong><table class="nested-table"><thead><tr><th>Fecha</th><th>Concepto</th><th>Destino</th><th>Importe</th><th></th></tr></thead><tbody>${body}</tbody></table></td></tr>`;
}

function renderCashReconciliations() {
  if (!$("#cash-rec-body")) return;
  const data = state.cajaConciliaciones || {};
  const items = data.items || [];
  $("#cash-rec-total-in").textContent = moneyValue(data.totalRecibido || 0);
  $("#cash-rec-total-out").textContent = moneyValue(data.totalAplicado || 0);
  $("#cash-rec-balance").textContent = moneyValue(data.saldo || 0);
  $("#cash-rec-open-count").textContent = data.abiertas || 0;
  $("#cash-rec-body").innerHTML = items.length
    ? items.map((item) => `
        <tr>
          <td>${escapeHtml(item.fecha || "-")}</td>
          <td><strong>${escapeHtml(item.recibidoDe || "-")}</strong>${item.observacion ? `<small>${escapeHtml(item.observacion)}</small>` : ""}</td>
          <td>${escapeHtml(item.referencia || "-")}</td>
          <td class="amount positive">${moneyValue(item.importeRecibido)}</td>
          <td class="amount negative">${moneyValue(item.totalAplicado)}</td>
          <td class="${amountClass(item.saldo)}">${moneyValue(item.saldo)}</td>
          <td>${Math.abs(Number(item.saldo || 0)) <= 0.01 ? "Cerrada" : "Abierta"}</td>
          <td>
            <button type="button" class="small-button" data-cash-rec-print="${escapeHtml(item.id)}">PDF</button>
            ${state.usuario?.rol === "CONSULTA" ? "" : `<button type="button" class="small-button" data-cash-rec-edit="${escapeHtml(item.id)}">Editar</button>
            <button type="button" class="small-button" data-cash-rec-edit-apps="${escapeHtml(item.id)}">Editar aplicaciones</button>
            <button type="button" class="small-button danger-button" data-cash-rec-delete="${escapeHtml(item.id)}">Eliminar</button>`}
          </td>
        </tr>
        ${item.detalleRecibido?.length ? `<tr class="cc-detail-row"><td colspan="8"><strong>Detalle recibido:</strong> ${item.detalleRecibido.map((det) => `${escapeHtml(det.concepto || "-")} · ${escapeHtml(det.detalle || "-")} · ${moneyValue(det.importe)}`).join(" | ")}</td></tr>` : ""}
        ${cashReconciliationApplicationsDetailHtml(item)}
      `).join("")
    : `<tr><td colspan="8">Sin conciliaciones de efectivo cargadas.</td></tr>`;
  renderCashReconciliationOpenBalances(items);
}

function renderCashReconciliationOpenBalances(items = state.cajaConciliaciones.items || []) {
  if (!$("#cash-rec-open-body")) return;
  const openItems = items.filter((item) => Math.abs(Number(item.saldo || 0)) > 0.01);
  $("#cash-rec-open-body").innerHTML = openItems.length
    ? openItems.map((item) => `
        <tr>
          <td><input type="checkbox" data-cash-rec-open="${escapeHtml(item.id)}" data-cash-rec-balance="${Number(item.saldo || 0)}"></td>
          <td>${escapeHtml(item.fecha || "-")}</td>
          <td>${escapeHtml(item.recibidoDe || "-")}</td>
          <td>${escapeHtml(item.referencia || "-")}</td>
          <td class="${amountClass(item.saldo)}">${moneyValue(item.saldo)}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="5">Sin ingresos con saldo disponible.</td></tr>`;
}

function fillCashForm(item) {
  $("#cash-id").value = item.id || "";
  $("#cash-date").value = dateToInput(item.fecha);
  $("#cash-concept").value = item.concepto || "";
  $("#cash-provider").value = item.proveedor || "";
  $("#cash-category").value = item.categoria || "Gasto oficina";
  $("#cash-amount").value = moneyValue(item.importe);
  $("#cash-method").value = item.medio || "Efectivo";
  $("#cash-source").value = item.origenEfectivo || "";
  $("#cash-paid-by").value = item.pagadoPor || "";
  $("#cash-receipt").value = item.comprobante || "";
  $("#cash-recovered").checked = Boolean(item.recuperado);
  $("#cash-notes").value = item.observacion || "";
  setCashMessage("Movimiento listo para editar.", "ok");
}

function fillCashReconciliationForm(item) {
  editingCashReconciliationBreakdownId = "";
  if ($("#cash-rec-break-add")) $("#cash-rec-break-add").textContent = "Agregar detalle";
  editingCashReconciliationApplicationId = "";
  if ($("#cash-rec-app-add")) $("#cash-rec-app-add").textContent = "Agregar aplicacion";
  $("#cash-rec-id").value = item.id || "";
  $("#cash-rec-date").value = dateToInput(item.fecha);
  $("#cash-rec-client").value = item.recibidoDe || "";
  $("#cash-rec-reference").value = item.referencia || "";
  $("#cash-rec-amount").value = moneyValue(item.importeRecibido);
  $("#cash-rec-notes").value = item.observacion || "";
  cashReconciliationBreakdown = (item.detalleRecibido || []).map((detail, index) => ({
    id: detail.id || `DET-EDIT-${index}`,
    concepto: detail.concepto || "",
    detalle: detail.detalle || "",
    importe: Number(detail.importe || 0)
  }));
  cashReconciliationApplications = (item.aplicaciones || []).map((app, index) => ({
    id: app.id || `EDIT-${index}`,
    fecha: dateToInput(app.fecha),
    concepto: app.concepto || "",
    destino: app.destino || "",
    importe: Number(app.importe || 0)
  }));
  setCashTab("conciliaciones");
  renderCashReconciliationBreakdown();
  renderCashReconciliationApplications();
  setCashReconciliationMessage("Conciliacion lista para editar.", "ok");
}

async function saveCashMovement(event) {
  event.preventDefault();
  setCashMessage("Guardando movimiento...");
  const payload = {
    id: $("#cash-id").value,
    fecha: $("#cash-date").value,
    concepto: $("#cash-concept").value,
    proveedor: $("#cash-provider").value,
    categoria: $("#cash-category").value,
    importe: parseMoneyInput($("#cash-amount").value),
    medio: $("#cash-method").value,
    origenEfectivo: $("#cash-source").value,
    pagadoPor: $("#cash-paid-by").value,
    comprobante: $("#cash-receipt").value,
    recuperado: $("#cash-recovered").checked,
    observacion: $("#cash-notes").value
  };
  try {
    const path = payload.id ? `/api/caja-diaria/${encodeURIComponent(payload.id)}` : "/api/caja-diaria";
    await fetchJson(path, { method: payload.id ? "PUT" : "POST", body: JSON.stringify(payload) });
    setCashMessage("Movimiento de caja guardado.", "ok");
    resetCashForm();
    await reloadAppData();
    setView("caja");
  } catch (error) {
    setCashMessage(error.message, "error");
  }
}

async function saveCashReconciliation(event) {
  event.preventDefault();
  setCashReconciliationMessage("Guardando conciliacion...");
  const payload = {
    id: $("#cash-rec-id").value,
    fecha: $("#cash-rec-date").value,
    recibidoDe: $("#cash-rec-client").value,
    referencia: $("#cash-rec-reference").value,
    importeRecibido: parseMoneyInput($("#cash-rec-amount").value),
    observacion: $("#cash-rec-notes").value,
    detalleRecibido: cashReconciliationBreakdown,
    aplicaciones: cashReconciliationApplications
  };
  try {
    const path = payload.id ? `/api/caja-conciliaciones/${encodeURIComponent(payload.id)}` : "/api/caja-conciliaciones";
    await fetchJson(path, { method: payload.id ? "PUT" : "POST", body: JSON.stringify(payload) });
    setCashReconciliationMessage("Conciliacion guardada.", "ok");
    resetCashReconciliationForm();
    await reloadAppData();
    setView("caja");
    setCashTab("conciliaciones");
  } catch (error) {
    setCashReconciliationMessage(error.message, "error");
  }
}

async function applyCashReconciliationPayment() {
  const selected = $all("[data-cash-rec-open]:checked");
  const payload = {
    conciliacionIds: selected.map((item) => item.dataset.cashRecOpen),
    fecha: $("#cash-rec-pay-date").value,
    concepto: $("#cash-rec-pay-concept").value,
    destino: $("#cash-rec-pay-to").value,
    importe: parseMoneyInput($("#cash-rec-pay-amount").value)
  };
  try {
    setCashReconciliationPayMessage("Aplicando pago...");
    await fetchJson("/api/caja-conciliaciones/aplicar-pago", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    $("#cash-rec-pay-concept").value = "";
    $("#cash-rec-pay-to").value = "";
    $("#cash-rec-pay-amount").value = "";
    setCashReconciliationPayMessage("Pago aplicado a los ingresos seleccionados.", "ok");
    await reloadAppData();
    setView("caja");
    setCashTab("conciliaciones");
  } catch (error) {
    setCashReconciliationPayMessage(error.message, "error");
  }
}

async function deleteCashMovement(id) {
  if (!window.confirm("Se eliminará este movimiento de caja. ¿Continuar?")) return;
  await fetchJson(`/api/caja-diaria/${encodeURIComponent(id)}`, { method: "DELETE" });
  await reloadAppData();
  setView("caja");
}

async function deleteCashReconciliation(id) {
  if (!window.confirm("Se eliminará esta conciliación de efectivo. ¿Continuar?")) return;
  await fetchJson(`/api/caja-conciliaciones/${encodeURIComponent(id)}`, { method: "DELETE" });
  await reloadAppData();
  setView("caja");
  setCashTab("conciliaciones");
}

function printCashReport() {
  const caja = state.caja || {};
  const rows = getFilteredCashItems();
  const filteredTotal = rows.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const filteredPending = rows
    .filter((item) => !item.recuperado)
    .reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const popup = window.open("", "_blank", "width=1000,height=800");
  if (!popup) return;
  popup.document.write(`<!doctype html><html><head><title>Caja diaria</title><style>
    body{font-family:Arial,sans-serif;margin:12mm;color:#173632}
    header{border-bottom:2px solid #173632;padding-bottom:8px;margin-bottom:12px}
    h1{font-size:20px;margin:0} p{margin:4px 0}.summary{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
    .summary div{border:1px solid #cbd7d4;padding:7px 9px;min-width:150px}.summary span{display:block;color:#52706b;font-size:10px}.summary strong{font-size:14px}
    table{width:100%;border-collapse:collapse;font-size:10px}th,td{border:1px solid #cbd7d4;padding:5px;text-align:left;vertical-align:top}th{background:#edf3f1}.amount{text-align:right;font-weight:700}.pending{color:#9b1c1c;font-weight:700}
    button{margin-top:16px;padding:8px 12px}@media print{@page{size:A4 landscape;margin:8mm}button{display:none}body{margin:0}}
  </style></head><body>
    <header><h1>Gonzalo Espinosa Hacienda y Liquidaciones</h1><p>Caja diaria - gastos internos de oficina</p></header>
    <div class="summary">
      <div><span>Hoy</span><strong>${moneyValue(caja.totalHoy)}</strong></div>
      <div><span>Mes actual</span><strong>${moneyValue(caja.totalMes)}</strong></div>
      <div><span>Pendiente recuperar</span><strong>${moneyValue(caja.pendienteRecuperar)}</strong></div>
      <div><span>Total registrado</span><strong>${moneyValue(caja.total)}</strong></div>
      <div><span>Total filtrado</span><strong>${moneyValue(filteredTotal)}</strong></div>
      <div><span>Pendiente filtrado</span><strong>${moneyValue(filteredPending)}</strong></div>
    </div>
    <table><thead><tr><th>Fecha</th><th>Concepto</th><th>Categoria</th><th>Importe</th><th>Salio de</th><th>Pagado por</th><th>Comprobante</th><th>Estado</th><th>Observacion</th></tr></thead><tbody>
      ${rows.map((item) => `<tr><td>${escapeHtml(item.fecha || "-")}</td><td>${escapeHtml(item.concepto || "-")}${item.proveedor ? `<br>${escapeHtml(item.proveedor)}` : ""}</td><td>${escapeHtml(item.categoria || "-")}</td><td class="amount">${moneyValue(item.importe)}</td><td>${escapeHtml(item.origenEfectivo || "-")}</td><td>${escapeHtml(item.pagadoPor || "-")}</td><td>${escapeHtml(item.comprobante || "-")}</td><td class="${item.recuperado ? "" : "pending"}">${item.recuperado ? "Recuperado" : "Pendiente"}</td><td>${escapeHtml(item.observacion || "-")}</td></tr>`).join("")}
    </tbody></table>
    <button type="button" data-print-popup>Imprimir / guardar PDF</button>
  </body></html>`);
  finishPrintPopup(popup);
}

function cashReconciliationReportItems(itemId = "") {
  const items = state.cajaConciliaciones?.items || [];
  if (itemId) return items.filter((item) => String(item.id) === String(itemId));
  const from = parseInputDate($("#cash-rec-report-from")?.value);
  const to = parseInputDate($("#cash-rec-report-to")?.value);
  return items.filter((item) => {
    const date = parseDisplayDate(item.fecha);
    if (!date) return false;
    const value = dateOnly(date);
    if (from && value < dateOnly(from)) return false;
    if (to && value > dateOnly(to)) return false;
    return true;
  });
}

function cashReconciliationRowsHtml(items) {
  if (!items.length) return `<tr><td colspan="7">Sin conciliaciones para el filtro seleccionado.</td></tr>`;
  return items.map((item) => {
    const detailRows = (item.detalleRecibido || []).length
      ? `<tr class="detail-row"><td colspan="7"><strong>Detalle recibido</strong><table><thead><tr><th>Concepto</th><th>Detalle</th><th>Importe</th></tr></thead><tbody>${item.detalleRecibido.map((detail) => `<tr><td>${escapeHtml(detail.concepto || "-")}</td><td>${escapeHtml(detail.detalle || "-")}</td><td class="amount positive">${moneyValue(detail.importe)}</td></tr>`).join("")}</tbody></table></td></tr>`
      : "";
    const applicationRows = (item.aplicaciones || []).length
      ? `<tr class="detail-row"><td colspan="7"><strong>Egresos / aplicaciones</strong><table><thead><tr><th>Fecha</th><th>Concepto</th><th>Destino</th><th>Importe</th></tr></thead><tbody>${item.aplicaciones.map((app) => `<tr><td>${escapeHtml(app.fecha || "-")}</td><td>${escapeHtml(app.concepto || "-")}</td><td>${escapeHtml(app.destino || "-")}</td><td class="amount negative">${moneyValue(app.importe)}</td></tr>`).join("")}</tbody></table></td></tr>`
      : "";
    return `<tr>
      <td>${escapeHtml(item.fecha || "-")}</td>
      <td>${escapeHtml(item.recibidoDe || "-")}</td>
      <td>${escapeHtml(item.referencia || "-")}</td>
      <td class="amount positive">${moneyValue(item.importeRecibido)}</td>
      <td class="amount negative">${moneyValue(item.totalAplicado)}</td>
      <td class="amount ${Number(item.saldo || 0) >= 0 ? "positive" : "negative"}">${moneyValue(item.saldo)}</td>
      <td>${Math.abs(Number(item.saldo || 0)) <= 0.01 ? "Cerrada" : "Abierta"}</td>
    </tr>${detailRows}${applicationRows}${item.observacion ? `<tr class="detail-row"><td colspan="7"><strong>Observacion:</strong> ${escapeHtml(item.observacion)}</td></tr>` : ""}`;
  }).join("");
}

function printCashReconciliationReport(itemId = "") {
  const items = cashReconciliationReportItems(itemId);
  const totals = items.reduce((acc, item) => {
    acc.income += Number(item.importeRecibido || 0);
    acc.out += Number(item.totalAplicado || 0);
    acc.balance += Number(item.saldo || 0);
    return acc;
  }, { income: 0, out: 0, balance: 0 });
  const fromLabel = itemId ? "Movimiento individual" : ($("#cash-rec-report-from").value || "inicio");
  const toLabel = itemId ? "" : ($("#cash-rec-report-to").value || "fin");
  const title = itemId && items[0]
    ? safePdfTitle("Conciliacion", items[0].recibidoDe, items[0].fecha)
    : safePdfTitle("Conciliaciones_efectivo", fromLabel, toLabel);
  const popup = window.open("", "_blank", "width=1100,height=850");
  if (!popup) return;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:10mm;color:#173632}
    header{display:flex;align-items:center;gap:14px;border-bottom:2px solid #173632;padding-bottom:8px;margin-bottom:10px}
    img{width:72px;height:72px;object-fit:contain;background:#173632;padding:6px}
    h1{font-size:18px;margin:0} p{margin:3px 0;font-size:11px}
    .summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:10px 0}
    .summary div{border:1px solid #cbd7d4;background:#f8fbfa;padding:6px}
    .summary span{display:block;color:#52706b;font-size:9px}.summary strong{font-size:12px}
    table{width:100%;border-collapse:collapse;font-size:9.5px;margin-top:7px}
    th,td{border:1px solid #cbd7d4;padding:4px 5px;text-align:left;vertical-align:top}
    th{background:#edf3f1}.amount{text-align:right;font-weight:700;white-space:nowrap}.positive{color:#0f6b43}.negative{color:#9b1c1c}
    .detail-row td{background:#f8fbfa}.detail-row table{font-size:9px;margin-top:4px}
    button{margin-top:14px;padding:8px 12px}@media print{@page{size:A4 landscape;margin:8mm}body{margin:0}button{display:none}}
  </style></head><body>
    <header><img src="${window.location.origin}/logo-espinosa-blanco.png"><div><h1>Conciliaciones de efectivo</h1><p>Gonzalo Espinosa - Hacienda y Liquidaciones</p><p>${escapeHtml(itemId ? "Movimiento individual" : `Periodo: ${fromLabel} a ${toLabel}`)}</p></div></header>
    <div class="summary">
      <div><span>Ingresos</span><strong>${moneyValue(totals.income)}</strong></div>
      <div><span>Egresos / aplicaciones</span><strong>${moneyValue(totals.out)}</strong></div>
      <div><span>Saldo</span><strong>${moneyValue(totals.balance)}</strong></div>
      <div><span>Movimientos</span><strong>${items.length}</strong></div>
    </div>
    <table><thead><tr><th>Fecha</th><th>Recibido de</th><th>Referencia</th><th>Ingreso</th><th>Egreso</th><th>Saldo</th><th>Estado</th></tr></thead><tbody>${cashReconciliationRowsHtml(items)}</tbody></table>
    <button type="button" data-print-popup>Imprimir / guardar PDF</button>
  </body></html>`);
  finishPrintPopup(popup);
}

function cashReconciliationSummaryEntries(items) {
  const incomes = [];
  const outcomes = [];
  items.forEach((item) => {
    incomes.push({
      fecha: item.fecha,
      concepto: item.recibidoDe || "-",
      detalle: item.referencia || item.observacion || "-",
      importe: Number(item.importeRecibido || 0)
    });
    (item.aplicaciones || []).forEach((app) => {
      outcomes.push({
        fecha: app.fecha || item.fecha,
        concepto: app.concepto || "-",
        detalle: app.destino || item.recibidoDe || "-",
        importe: Number(app.importe || 0)
      });
    });
  });
  return { incomes, outcomes };
}

function summaryColumnRows(rows, type) {
  if (!rows.length) return `<tr><td colspan="4">Sin ${type === "income" ? "ingresos" : "egresos"}.</td></tr>`;
  return rows.map((row) => `<tr>
    <td>${escapeHtml(row.fecha || "-")}</td>
    <td>${escapeHtml(row.concepto || "-")}</td>
    <td>${escapeHtml(row.detalle || "-")}</td>
    <td class="amount ${type === "income" ? "positive" : "negative"}">${moneyValue(row.importe)}</td>
  </tr>`).join("");
}

function printCashReconciliationSummaryReport() {
  const items = cashReconciliationReportItems();
  const { incomes, outcomes } = cashReconciliationSummaryEntries(items);
  const totalIn = incomes.reduce((sum, row) => sum + Number(row.importe || 0), 0);
  const totalOut = outcomes.reduce((sum, row) => sum + Number(row.importe || 0), 0);
  const balance = totalIn - totalOut;
  const fromLabel = $("#cash-rec-report-from").value || "inicio";
  const toLabel = $("#cash-rec-report-to").value || "fin";
  const title = safePdfTitle("Resumen_conciliaciones", fromLabel, toLabel);
  const popup = window.open("", "_blank", "width=1100,height=850");
  if (!popup) return;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:10mm;color:#173632}
    header{display:flex;align-items:center;gap:14px;border-bottom:2px solid #173632;padding-bottom:8px;margin-bottom:10px}
    img{width:72px;height:72px;object-fit:contain;background:#173632;padding:6px}
    h1{font-size:18px;margin:0} h2{font-size:13px;margin:12px 0 5px} p{margin:3px 0;font-size:11px}
    .summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:10px 0}
    .summary div{border:1px solid #cbd7d4;background:#f8fbfa;padding:6px}.summary span{display:block;color:#52706b;font-size:9px}.summary strong{font-size:12px}
    .columns{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start}
    table{width:100%;border-collapse:collapse;font-size:9px;margin-top:5px}th,td{border:1px solid #cbd7d4;padding:4px 5px;text-align:left;vertical-align:top}
    th{background:#edf3f1}.income-title{background:#eaf5ef}.out-title{background:#f8ebe5}.amount{text-align:right;font-weight:700;white-space:nowrap}.positive{color:#0f6b43}.negative{color:#9b1c1c}
    tfoot td{font-weight:700;background:#fff3e8}.balance{background:#eaf2ff!important}
    button{margin-top:14px;padding:8px 12px}@media print{@page{size:A4 landscape;margin:8mm}body{margin:0}button{display:none}}
  </style></head><body>
    <header><img src="${window.location.origin}/logo-espinosa-blanco.png"><div><h1>Resumen de conciliaciones de efectivo</h1><p>Gonzalo Espinosa - Hacienda y Liquidaciones</p><p>Periodo: ${escapeHtml(fromLabel)} a ${escapeHtml(toLabel)}</p></div></header>
    <div class="summary">
      <div><span>Total ingresos</span><strong>${moneyValue(totalIn)}</strong></div>
      <div><span>Total egresos</span><strong>${moneyValue(totalOut)}</strong></div>
      <div><span>Saldo</span><strong>${moneyValue(balance)}</strong></div>
      <div><span>Ingresos considerados</span><strong>${items.length}</strong></div>
    </div>
    <div class="columns">
      <section>
        <h2>Ingresos</h2>
        <table><thead><tr class="income-title"><th>Fecha</th><th>Recibido de</th><th>Referencia</th><th>Importe</th></tr></thead><tbody>${summaryColumnRows(incomes, "income")}</tbody><tfoot><tr><td colspan="3">Total ingresos</td><td class="amount positive">${moneyValue(totalIn)}</td></tr></tfoot></table>
      </section>
      <section>
        <h2>Egresos / aplicaciones</h2>
        <table><thead><tr class="out-title"><th>Fecha</th><th>Concepto</th><th>Destino</th><th>Importe</th></tr></thead><tbody>${summaryColumnRows(outcomes, "out")}</tbody><tfoot><tr><td colspan="3">Total egresos</td><td class="amount negative">${moneyValue(totalOut)}</td></tr><tr><td colspan="3" class="balance">Saldo del periodo</td><td class="amount balance">${moneyValue(balance)}</td></tr></tfoot></table>
      </section>
    </div>
    <button type="button" data-print-popup>Imprimir / guardar PDF</button>
  </body></html>`);
  finishPrintPopup(popup);
}

function setFieldLeaseMessage(message, type = "") {
  const node = $("#field-lease-message");
  if (!node) return;
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function setFieldContractMessage(message, type = "") {
  const node = $("#field-contract-message");
  if (!node) return;
  node.textContent = message || "";
  node.className = `form-message ${type}`.trim();
}

function fieldContractDocuments(contractId) {
  if (!contractId) return [];
  return (state.documentos || []).filter((documento) =>
    documento.entidadTipo === "CAMPO_CONTRATO" && String(documento.entidadId || "") === String(contractId)
  );
}

function updateFieldContractPdfSummary(contractId = $("#field-contract-id")?.value || "") {
  const summary = $("#field-contract-pdf-summary");
  if (!summary) return;
  const docs = fieldContractDocuments(contractId);
  summary.textContent = docs.length ? `${docs.length} PDF asociado/s.` : "Sin PDF asociado.";
}

function fieldContractPartyTypeLabel(value) {
  const key = String(value || "").toUpperCase();
  return key === "ARRENDATARIO" ? "Arrendatario / paga" : "Arrendador / cobra";
}

function normalizeFieldContractParty(row = {}) {
  return {
    id: row.id || `PARTE-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    tipo: String(row.tipo || "ARRENDADOR").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR",
    nombre: String(row.nombre || "").trim(),
    cuit: String(row.cuit || "").trim(),
    porcentaje: parseMoneyInput(row.porcentaje || 0),
    observaciones: String(row.observaciones || "").trim()
  };
}

function fieldContractPartyRowsFromContract(contract = {}) {
  const rows = Array.isArray(contract.partes)
    ? contract.partes.map(normalizeFieldContractParty).filter((row) => row.nombre || row.porcentaje)
    : [];
  if (rows.length) return rows;
  const fallback = [];
  if (contract.arrendador) {
    fallback.push(normalizeFieldContractParty({
      tipo: "ARRENDADOR",
      nombre: contract.arrendador,
      porcentaje: 100
    }));
  }
  if (contract.arrendatario) {
    fallback.push(normalizeFieldContractParty({
      tipo: "ARRENDATARIO",
      nombre: contract.arrendatario,
      porcentaje: 100
    }));
  }
  return fallback;
}

function fieldContractPartyTotals(rows = state.fieldContractPartyRows || []) {
  return rows.reduce((acc, row) => {
    const type = String(row.tipo || "").toUpperCase();
    const percent = parseMoneyInput(row.porcentaje || 0);
    if (type === "ARRENDATARIO") acc.arrendatarios += percent;
    else acc.arrendadores += percent;
    return acc;
  }, { arrendadores: 0, arrendatarios: 0 });
}

function setFieldContractPanelDisabled(panel, disabled, message = "") {
  if (!panel) return;
  panel.classList.toggle("locked-panel", !!disabled);
  panel.dataset.lockMessage = disabled ? message : "";
  panel.querySelectorAll("input, select, textarea, button").forEach((node) => {
    node.disabled = !!disabled;
  });
}

function fieldContractRuleModeFromForm() {
  const explicit = $("#field-contract-rule-type")?.value || "";
  if (explicit) return explicit;
  return (state.fieldContractLineRows || []).length ? "MIXTA" : "SIMPLE";
}

function syncFieldContractRuleMode() {
  const ruleMode = fieldContractRuleModeFromForm();
  const isMixed = ruleMode === "MIXTA";
  const ruleTitle = $("#field-contract-rule-title");
  const ruleHelp = $("#field-contract-rule-help");
  if (ruleTitle) ruleTitle.textContent = isMixed ? "Lineas mixtas" : "Regla simple";
  if (ruleHelp) {
    ruleHelp.textContent = isMixed
      ? "Use solo el bloque de lineas mixtas. Las reglas simples quedan apagadas para evitar duplicar criterios."
      : "Use los bloques de parte facturada y parte efectivo. Las lineas mixtas quedan apagadas.";
  }
  setFieldContractPanelDisabled(
    $("#field-contract-mixed-panel"),
    !isMixed,
    "Bloque deshabilitado: active 'Lineas mixtas de calculo' en Tipo de regla para cargarlo."
  );
  setFieldContractPanelDisabled(
    $("#field-contract-simple-panel"),
    isMixed,
    "Bloque deshabilitado: este contrato usa lineas mixtas de calculo."
  );

  const frequency = String($("#field-contract-frequency")?.value || "").toUpperCase();
  const manual = frequency === "MANUAL";
  const installmentHelp = $("#field-contract-installment-help");
  if (installmentHelp) {
    installmentHelp.textContent = manual
      ? "Plan manual habilitado: cargue cuotas con vencimientos fijos o condiciones especiales."
      : "Plan manual deshabilitado: se usa la frecuencia base del contrato. Para cargar vencimientos fijos, seleccione 'Manual / sin vencimiento fijo'.";
  }
  setFieldContractPanelDisabled(
    $("#field-contract-installment-panel"),
    !manual,
    "Bloque deshabilitado: solo se usa con frecuencia Manual / sin vencimiento fijo."
  );
}

function renderFieldContractPartyRows() {
  const body = $("#field-contract-party-body");
  if (!body) return;
  const rows = state.fieldContractPartyRows || [];
  body.innerHTML = rows.length
    ? rows.map((row) => `<tr>
        <td>${escapeHtml(fieldContractPartyTypeLabel(row.tipo))}</td>
        <td>${escapeHtml(row.nombre || "-")}</td>
        <td>${escapeHtml(row.cuit || "-")}</td>
        <td>${plainNumberValue(row.porcentaje || 0)}%</td>
        <td>${escapeHtml(row.observaciones || "-")}</td>
        <td><button type="button" class="small-button danger-button" data-field-contract-party-remove="${escapeHtml(row.id)}">Quitar</button></td>
      </tr>`).join("")
    : `<tr><td colspan="6">Sin partes cargadas. Se usaran arrendador y arrendatario principal al 100%.</td></tr>`;
  const totals = fieldContractPartyTotals(rows);
  if ($("#field-contract-landlord-percent")) $("#field-contract-landlord-percent").textContent = `${plainNumberValue(totals.arrendadores)}%`;
  if ($("#field-contract-tenant-percent")) $("#field-contract-tenant-percent").textContent = `${plainNumberValue(totals.arrendatarios)}%`;
}

function fieldContractInstallmentTypeLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "EFECTIVO") return "Efectivo";
  if (key === "MIXTA") return "Mixta";
  if (key === "INFORMATIVA") return "Informativa";
  return "Facturada / contrato";
}

function normalizeFieldContractInstallment(row = {}) {
  return {
    id: row.id || `CUOTA-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    numero: Math.max(Number(parseMoneyInput(row.numero || 0)) || 0, 0),
    vencimiento: row.vencimiento || "",
    tipo: ["EFECTIVO", "MIXTA", "INFORMATIVA"].includes(String(row.tipo || "").toUpperCase())
      ? String(row.tipo || "").toUpperCase()
      : "FACTURADO",
    porcentaje: parseMoneyInput(row.porcentaje || 0),
    cantidadFija: parseFieldDecimalInput(row.cantidadFija || row.cantidad || 0),
    unidadCantidad: ["TN"].includes(String(row.unidadCantidad || "").toUpperCase()) ? "TN" : "KG",
    importeFijo: parseMoneyInput(row.importeFijo || 0),
    detalle: String(row.detalle || "").trim()
  };
}

function renderFieldContractInstallmentRows() {
  const body = $("#field-contract-installment-body");
  if (!body) return;
  const rows = (state.fieldContractInstallmentRows || [])
    .slice()
    .sort((a, b) => Number(a.numero || 0) - Number(b.numero || 0));
  body.innerHTML = rows.length
    ? rows.map((row) => `<tr>
        <td>${plainNumberValue(row.numero || 0)}</td>
        <td>${escapeHtml(formatDisplayDate(parseAnyLocalDate(row.vencimiento)) || row.vencimiento || "-")}</td>
        <td>${escapeHtml(fieldContractInstallmentTypeLabel(row.tipo))}</td>
        <td>${row.porcentaje ? `${plainNumberValue(row.porcentaje)}%` : "-"}</td>
        <td>${row.cantidadFija ? `${plainNumberValue(row.cantidadFija)} ${escapeHtml(row.unidadCantidad || "KG")}` : "-"}</td>
        <td class="amount">${row.importeFijo ? moneyValue(row.importeFijo) : "-"}</td>
        <td>${escapeHtml(row.detalle || "-")}</td>
        <td><button type="button" class="small-button" data-field-contract-installment-edit="${escapeHtml(row.id)}">Modificar</button> <button type="button" class="small-button danger-button" data-field-contract-installment-remove="${escapeHtml(row.id)}">Quitar</button></td>
      </tr>`).join("")
    : `<tr><td colspan="8">Sin cuotas manuales. El calculo usara la frecuencia base del contrato.</td></tr>`;
  if ($("#field-contract-installment-summary")) {
    $("#field-contract-installment-summary").textContent = rows.length ? `${rows.length} cuota/s manual/es.` : "Sin cuotas manuales.";
  }
  if ($("#field-contract-installment-add")) {
    $("#field-contract-installment-add").textContent = state.editingFieldContractInstallmentId ? "Guardar cambio" : "Agregar cuota";
  }
  if ($("#field-contract-installment-cancel")) {
    $("#field-contract-installment-cancel").hidden = !state.editingFieldContractInstallmentId;
  }
  renderFieldLeaseInstallmentOptions();
  syncFieldContractRuleMode();
}

function clearFieldContractInstallmentInputs() {
  if ($("#field-contract-installment-number")) $("#field-contract-installment-number").value = "";
  if ($("#field-contract-installment-due")) $("#field-contract-installment-due").value = "";
  if ($("#field-contract-installment-type")) $("#field-contract-installment-type").value = "FACTURADO";
  if ($("#field-contract-installment-percent")) $("#field-contract-installment-percent").value = "";
  if ($("#field-contract-installment-quantity")) $("#field-contract-installment-quantity").value = "";
  if ($("#field-contract-installment-quantity-unit")) $("#field-contract-installment-quantity-unit").value = "KG";
  if ($("#field-contract-installment-amount")) $("#field-contract-installment-amount").value = "";
  if ($("#field-contract-installment-notes")) $("#field-contract-installment-notes").value = "";
  state.editingFieldContractInstallmentId = "";
  if ($("#field-contract-installment-add")) $("#field-contract-installment-add").textContent = "Agregar cuota";
  if ($("#field-contract-installment-cancel")) $("#field-contract-installment-cancel").hidden = true;
}

function editFieldContractInstallmentRow(installmentId) {
  const row = (state.fieldContractInstallmentRows || []).find((item) => String(item.id) === String(installmentId));
  if (!row) return;
  state.editingFieldContractInstallmentId = row.id;
  $("#field-contract-installment-number").value = row.numero || "";
  $("#field-contract-installment-due").value = formatDateForInput(row.vencimiento);
  $("#field-contract-installment-type").value = row.tipo || "FACTURADO";
  $("#field-contract-installment-percent").value = row.porcentaje ? plainNumberValue(row.porcentaje) : "";
  $("#field-contract-installment-quantity").value = row.cantidadFija ? plainNumberValue(row.cantidadFija) : "";
  $("#field-contract-installment-quantity-unit").value = row.unidadCantidad || "KG";
  $("#field-contract-installment-amount").value = row.importeFijo ? moneyValue(row.importeFijo) : "";
  $("#field-contract-installment-notes").value = row.detalle || "";
  renderFieldContractInstallmentRows();
  setFieldContractMessage("Cuota cargada para modificar. Cambie solamente el detalle necesario y presione Guardar cambio.", "ok");
}

function fieldContractLineAppliesLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "EFECTIVO") return "Efectivo";
  if (key === "AMBAS") return "Ambas";
  return "Facturado / contrato";
}

function fieldContractBaseLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "KG_CARNE") return "Kg carne/ha";
  if (key === "KG_SOJA") return "Kg soja/ha";
  if (key === "KG_TRIGO") return "Kg trigo/ha";
  if (key === "KG_CEREAL") return "Kg cereal/ha";
  if (key === "PESOS_HA") return "Pesos por ha";
  if (key === "DOLARES_HA") return "Dolares por ha";
  if (key === "IMPORTE_FIJO") return "Importe fijo";
  return key || "-";
}

function parseFieldDecimalInput(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const raw = String(value || "").trim();
  if (!raw) return 0;
  const normalized = raw.toLowerCase().replace(/\u00d7|\u00c3\u2014/g, "x");
  if (/[x*]/.test(normalized)) {
    const factors = normalized
      .split(/[x*]/)
      .map((part) => parseFieldDecimalInput(part))
      .filter((number) => Number.isFinite(number));
    return factors.length ? factors.reduce((total, number) => total * number, 1) : 0;
  }
  const cleaned = normalized.replace(/[^0-9,.\-]/g, "");
  return parseMoneyInput(cleaned || normalized);
}

function normalizeFieldContractLine(row = {}) {
  const applies = String(row.aplicaA || row.aplica || "FACTURADO").toUpperCase();
  const base = String(row.base || "KG_CARNE").toUpperCase();
  return {
    id: row.id || `LINEA-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    aplicaA: ["EFECTIVO", "AMBAS"].includes(applies) ? applies : "FACTURADO",
    detalle: String(row.detalle || "").trim(),
    hectareas: parseFieldDecimalInput(row.hectareas || 0),
    base: ["KG_CARNE", "KG_SOJA", "KG_TRIGO", "KG_CEREAL", "PESOS_HA", "DOLARES_HA", "IMPORTE_FIJO"].includes(base) ? base : "KG_CARNE",
    tasa: parseFieldDecimalInput(row.tasa || 0),
    cotizacion: parseFieldDecimalInput(row.cotizacion || 0),
    observaciones: String(row.observaciones || "").trim()
  };
}

function renderFieldContractLineRows() {
  const body = $("#field-contract-line-body");
  if (!body) return;
  const rows = state.fieldContractLineRows || [];
  body.innerHTML = rows.length
    ? rows.map((row) => `<tr>
        <td>${escapeHtml(fieldContractLineAppliesLabel(row.aplicaA))}</td>
        <td>${escapeHtml(row.detalle || "-")}</td>
        <td>${plainNumberValue(row.hectareas || 0)}</td>
        <td>${escapeHtml(fieldContractBaseLabel(row.base))}</td>
        <td>${plainNumberValue(row.tasa || 0)}</td>
        <td class="amount">${row.cotizacion ? moneyValue(row.cotizacion) : "-"}</td>
        <td>${escapeHtml(row.observaciones || "-")}</td>
        <td><button type="button" class="small-button" data-field-contract-line-edit="${escapeHtml(row.id)}">Modificar</button> <button type="button" class="small-button danger-button" data-field-contract-line-remove="${escapeHtml(row.id)}">Quitar</button></td>
      </tr>`).join("")
    : `<tr><td colspan="8">Sin lineas mixtas. Se usaran las reglas simples de facturado/efectivo.</td></tr>`;
  if ($("#field-contract-line-summary")) {
    $("#field-contract-line-summary").textContent = rows.length ? `${rows.length} linea/s mixta/s.` : "Sin lineas mixtas.";
  }
  if ($("#field-contract-line-add")) {
    $("#field-contract-line-add").textContent = state.editingFieldContractLineId ? "Guardar cambio" : "Agregar linea";
  }
  syncFieldContractRuleMode();
}

function clearFieldContractLineInputs() {
  if ($("#field-contract-line-label")) $("#field-contract-line-label").value = "";
  if ($("#field-contract-line-hectares")) $("#field-contract-line-hectares").value = "";
  if ($("#field-contract-line-rate")) $("#field-contract-line-rate").value = "";
  if ($("#field-contract-line-price")) $("#field-contract-line-price").value = "";
  if ($("#field-contract-line-notes")) $("#field-contract-line-notes").value = "";
  state.editingFieldContractLineId = "";
  if ($("#field-contract-line-add")) $("#field-contract-line-add").textContent = "Agregar linea";
}

function editFieldContractLineRow(lineId) {
  const row = (state.fieldContractLineRows || []).find((item) => String(item.id) === String(lineId));
  if (!row) return;
  state.editingFieldContractLineId = row.id;
  if ($("#field-contract-line-applies")) $("#field-contract-line-applies").value = row.aplicaA || "FACTURADO";
  if ($("#field-contract-line-label")) $("#field-contract-line-label").value = row.detalle || "";
  if ($("#field-contract-line-hectares")) $("#field-contract-line-hectares").value = plainNumberValue(row.hectareas || 0);
  if ($("#field-contract-line-base")) $("#field-contract-line-base").value = row.base || "KG_CARNE";
  if ($("#field-contract-line-rate")) $("#field-contract-line-rate").value = plainNumberValue(row.tasa || 0);
  if ($("#field-contract-line-price")) $("#field-contract-line-price").value = row.cotizacion ? moneyValue(row.cotizacion) : "";
  if ($("#field-contract-line-notes")) $("#field-contract-line-notes").value = row.observaciones || "";
  renderFieldContractLineRows();
  setFieldContractMessage("Linea cargada para modificar. Cambie los datos y presione Guardar cambio.", "ok");
}

function addFieldContractLineRow() {
  const hectares = parseFieldDecimalInput($("#field-contract-line-hectares")?.value || 0);
  const rate = parseFieldDecimalInput($("#field-contract-line-rate")?.value || 0);
  const base = $("#field-contract-line-base")?.value || "KG_CARNE";
  const detail = String($("#field-contract-line-label")?.value || "").trim();
  if (!hectares && base !== "IMPORTE_FIJO") {
    setFieldContractMessage("Cargue hectareas para agregar la linea mixta.", "error");
    return;
  }
  if (!rate) {
    setFieldContractMessage("Cargue kg/ha o importe base para agregar la linea mixta.", "error");
    return;
  }
  const nextLine = normalizeFieldContractLine({
    id: state.editingFieldContractLineId || "",
    aplicaA: $("#field-contract-line-applies")?.value || "FACTURADO",
    detalle: detail || fieldContractBaseLabel(base),
    hectareas: hectares,
    base,
    tasa: rate,
    cotizacion: parseFieldDecimalInput($("#field-contract-line-price")?.value || 0),
    observaciones: $("#field-contract-line-notes")?.value || ""
  });
  if (state.editingFieldContractLineId) {
    state.fieldContractLineRows = (state.fieldContractLineRows || []).map((row) => String(row.id) === String(state.editingFieldContractLineId) ? nextLine : row);
  } else {
    state.fieldContractLineRows.push(nextLine);
  }
  const wasEditing = !!state.editingFieldContractLineId;
  clearFieldContractLineInputs();
  renderFieldContractLineRows();
  syncFieldContractFormToActive();
  updateFieldLeasePreview();
  setFieldContractMessage(wasEditing ? "Linea mixta modificada. Para conservar el cambio, guarde el contrato." : "Linea mixta agregada al contrato. Para conservarla, guarde el contrato.", "ok");
}

function addFieldContractInstallmentRow() {
  const number = parseMoneyInput($("#field-contract-installment-number")?.value || 0);
  const due = $("#field-contract-installment-due")?.value || "";
  const percent = parseMoneyInput($("#field-contract-installment-percent")?.value || 0);
  const quantity = parseFieldDecimalInput($("#field-contract-installment-quantity")?.value || 0);
  const amount = parseMoneyInput($("#field-contract-installment-amount")?.value || 0);
  const type = $("#field-contract-installment-type")?.value || "FACTURADO";
  if (!number || !due) {
    setFieldContractMessage("Cargue numero y vencimiento para agregar una cuota manual.", "error");
    return;
  }
  const fullBlockPercent = !percent && !quantity && !amount && type !== "INFORMATIVA" ? 100 : percent;
  const nextInstallment = normalizeFieldContractInstallment({
    id: state.editingFieldContractInstallmentId || "",
    numero: number,
    vencimiento: due,
    tipo: type,
    porcentaje: fullBlockPercent,
    cantidadFija: quantity,
    unidadCantidad: $("#field-contract-installment-quantity-unit")?.value || "KG",
    importeFijo: amount,
    detalle: $("#field-contract-installment-notes")?.value || ""
  });
  const wasEditing = !!state.editingFieldContractInstallmentId;
  if (wasEditing) {
    state.fieldContractInstallmentRows = (state.fieldContractInstallmentRows || []).map((row) => String(row.id) === String(state.editingFieldContractInstallmentId) ? nextInstallment : row);
  } else {
    state.fieldContractInstallmentRows.push(nextInstallment);
  }
  clearFieldContractInstallmentInputs();
  renderFieldContractInstallmentRows();
  syncFieldContractFormToActive();
  setFieldContractMessage(wasEditing
    ? "Cuota modificada. Para conservar el cambio, guarde el contrato."
    : "Cuota manual agregada. Si no cargaste porcentaje/cantidad/importe, se tomo el 100% del bloque elegido.", "ok");
}

window.addFieldContractLineRow = addFieldContractLineRow;
window.addFieldContractInstallmentRow = addFieldContractInstallmentRow;

function renderFieldLeaseInstallmentOptions(selectedId = $("#field-lease-installment")?.value || "") {
  const select = $("#field-lease-installment");
  if (!select) return;
  const rawContract = currentFieldContractForCalculation() || {};
  const lineQuotes = fieldLeaseLineQuoteOverridesFromInputs(rawContract);
  const contract = applyFieldLeaseLineQuoteOverrides(rawContract, lineQuotes);
  const rows = (Array.isArray(contract.cuotas) && contract.cuotas.length ? contract.cuotas : state.fieldContractInstallmentRows || [])
    .map(normalizeFieldContractInstallment)
    .sort((a, b) => Number(a.numero || 0) - Number(b.numero || 0));
  select.innerHTML = `<option value="">Sin cuota manual / calculo normal</option>` + rows.map((row) => {
    const quantityText = row.cantidadFija ? ` - ${plainNumberValue(row.cantidadFija)} ${row.unidadCantidad || "KG"}` : "";
    const percentText = row.porcentaje ? ` - ${plainNumberValue(row.porcentaje)}%` : "";
    const amountText = row.importeFijo ? ` - ${moneyValue(row.importeFijo)}` : "";
    const label = `Cuota ${plainNumberValue(row.numero || 0)} - ${formatDisplayDate(parseAnyLocalDate(row.vencimiento)) || row.vencimiento || "-"} - ${fieldContractInstallmentTypeLabel(row.tipo)}${quantityText || percentText || amountText}`;
    return `<option value="${escapeHtml(row.id)}">${escapeHtml(label)}</option>`;
  }).join("");
  if (selectedId && rows.some((row) => String(row.id) === String(selectedId))) select.value = selectedId;
}

function addFieldContractPartyRow() {
  const name = $("#field-contract-party-name")?.value || "";
  const percent = parseMoneyInput($("#field-contract-party-percent")?.value || 0);
  if (!name || !percent) {
    setFieldContractMessage("Cargue nombre y porcentaje para agregar una parte del contrato.", "error");
    return;
  }
  state.fieldContractPartyRows.push(normalizeFieldContractParty({
    tipo: $("#field-contract-party-type")?.value || "ARRENDADOR",
    nombre: name,
    cuit: $("#field-contract-party-cuit")?.value || "",
    porcentaje: percent,
    observaciones: $("#field-contract-party-notes")?.value || ""
  }));
  $("#field-contract-party-name").value = "";
  $("#field-contract-party-cuit").value = "";
  $("#field-contract-party-percent").value = "";
  $("#field-contract-party-notes").value = "";
  renderFieldContractPartyRows();
  syncFieldContractFormToActive();
  setFieldContractMessage("");
}

function fieldContractPayload() {
  const reglaCalculo = fieldContractRuleModeFromForm();
  const usesMixedLines = reglaCalculo === "MIXTA";
  const frecuencia = $("#field-contract-frequency")?.value || "MENSUAL";
  const usesManualInstallments = String(frecuencia || "").toUpperCase() === "MANUAL";
  return {
    id: $("#field-contract-id")?.value || "",
    nombre: $("#field-contract-name")?.value || "",
    arrendador: $("#field-contract-owner")?.value || "",
    arrendatario: $("#field-contract-tenant")?.value || "",
    campo: $("#field-contract-farm")?.value || "",
    hectareas: parseMoneyInput($("#field-contract-hectares")?.value || 0),
    inicio: $("#field-contract-start")?.value || "",
    fin: $("#field-contract-end")?.value || "",
    frecuencia,
    vencimientoHabitual: $("#field-contract-due-text")?.value || "",
    proximoVencimiento: "",
    criterioCotizacion: $("#field-contract-quote-criteria")?.value || "",
    reglaCalculo,
    facturadoModo: usesMixedLines ? "HECTAREAS" : ($("#field-contract-billed-mode")?.value || "HECTAREAS"),
    facturadoValor: usesMixedLines ? 0 : parseMoneyInput($("#field-contract-billed-value")?.value || 0),
    facturadoBase: usesMixedLines ? "KG_SOJA" : ($("#field-contract-billed-base")?.value || "KG_SOJA"),
    facturadoTasa: usesMixedLines ? 0 : parseMoneyInput($("#field-contract-billed-rate")?.value || 0),
    efectivoModo: usesMixedLines ? "NINGUNO" : ($("#field-contract-cash-mode")?.value || "NINGUNO"),
    efectivoValor: usesMixedLines ? 0 : parseMoneyInput($("#field-contract-cash-value")?.value || 0),
    efectivoBase: usesMixedLines ? "MISMA_FACTURADA" : ($("#field-contract-cash-base")?.value || "MISMA_FACTURADA"),
    efectivoTasa: usesMixedLines ? 0 : parseMoneyInput($("#field-contract-cash-rate")?.value || 0),
    condiciones: $("#field-contract-notes")?.value || "",
    partes: state.fieldContractPartyRows || [],
    lineas: usesMixedLines ? (state.fieldContractLineRows || []) : [],
    cuotas: usesManualInstallments ? (state.fieldContractInstallmentRows || []) : []
  };
}

function renderFieldContracts() {
  renderFieldContractSuggestions();
  renderFieldContractTable();
}

function renderFieldContractTable() {
  const body = $("#field-contract-body");
  if (!body) return;
  const rows = state.fieldContracts || [];
  $("#field-contract-summary").textContent = rows.length ? `${rows.length} contrato/s guardado/s.` : "Sin contratos guardados.";
  body.innerHTML = rows.length
    ? rows.map((item) => {
        const docs = fieldContractDocuments(item.id);
        return `<tr>
          <td><strong>${escapeHtml(item.nombre || "-")}</strong></td>
          <td>${escapeHtml(item.arrendador || "-")}</td>
          <td>${escapeHtml(item.arrendatario || "-")}</td>
          <td>${escapeHtml(item.campo || "-")}</td>
          <td>${plainNumberValue(item.hectareas || 0)}</td>
          <td>${docs.length ? `${docs.length} PDF` : "-"}</td>
          <td>
            <button type="button" class="small-button" data-field-contract-edit="${escapeHtml(item.id)}">Editar</button>
            <button type="button" class="small-button" data-field-contract-use-row="${escapeHtml(item.id)}">Usar</button>
            ${docs.length ? `<button type="button" class="small-button" data-field-contract-doc="${escapeHtml(item.id)}">Ver PDF</button>` : ""}
            <button type="button" class="small-button danger-button" data-field-contract-delete="${escapeHtml(item.id)}">Eliminar</button>
          </td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="7">Sin contratos guardados.</td></tr>`;
  updateFieldContractPdfSummary();
}

function fieldContractSearchLabel(item) {
  return [item.nombre, item.arrendador, item.arrendatario, item.campo].filter(Boolean).join(" - ");
}

function fieldContractSearchHaystack(item) {
  const partyNames = fieldContractPartyRowsFromContract(item).map((row) => row.nombre).filter(Boolean).join(" ");
  return [item.nombre, item.arrendador, item.arrendatario, item.campo, partyNames].filter(Boolean).join(" ");
}

function fieldContractMatchesQuery(item, query) {
  const words = normalizeSearch(query).split(" ").filter(Boolean);
  if (!words.length) return false;
  const haystack = normalizeSearch(fieldContractSearchHaystack(item));
  return words.every((word) => haystack.includes(word));
}

function renderFieldContractSuggestions() {
  const node = $("#field-contract-suggestions");
  if (!node) return;
  const query = $("#field-contract-search")?.value || "";
  if (normalizeSearch(query).length < 2) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }
  const matches = (state.fieldContracts || [])
    .filter((item) => fieldContractMatchesQuery(item, query))
    .slice(0, 8);
  node.hidden = false;
  node.innerHTML = matches.length
    ? matches.map((item) => `
        <div class="suggestion-row">
          <div>
            <strong>${escapeHtml(item.nombre || item.campo || "Contrato sin referencia")}</strong>
            <span>${escapeHtml([item.arrendador, item.arrendatario, item.campo].filter(Boolean).join(" / ") || "Sin partes cargadas")} · ${plainNumberValue(item.hectareas)} has. · ${fieldContractPartyRowsFromContract(item).length} parte/s</span>
          </div>
          <button type="button" class="small-button" data-field-contract-pick="${escapeHtml(item.id)}">Elegir</button>
        </div>
      `).join("")
    : `<div class="suggestion-empty">No aparece un contrato guardado con esos datos.</div>`;
}

function findFieldContractBySearch() {
  const query = normalizeSearch($("#field-contract-search")?.value || "");
  if (!query) return null;
  return (state.fieldContracts || []).find((item) => {
    const label = normalizeSearch(fieldContractSearchHaystack(item));
    const compactLabel = normalizeSearch([item.nombre, item.arrendador, item.campo].filter(Boolean).join(" - "));
    return label === query || compactLabel === query || label.includes(query) || compactLabel.includes(query);
  }) || null;
}

function findFieldContractByLeaseFields() {
  const contractName = normalizeSearch($("#field-lease-contract")?.value || "");
  const clientName = normalizeSearch($("#field-lease-client")?.value || "");
  const farmName = normalizeSearch($("#field-lease-farm")?.value || "");
  if (!contractName && !clientName && !farmName) return null;
  return (state.fieldContracts || []).find((item) => {
    const name = normalizeSearch(item.nombre || "");
    const owner = normalizeSearch(item.arrendador || "");
    const tenant = normalizeSearch(item.arrendatario || "");
    const farm = normalizeSearch(item.campo || "");
    const matchesContract = contractName && name && (name === contractName || name.includes(contractName) || contractName.includes(name));
    const matchesClient = clientName && (
      (owner && (owner === clientName || owner.includes(clientName) || clientName.includes(owner)))
      || (tenant && (tenant === clientName || tenant.includes(clientName) || clientName.includes(tenant)))
    );
    const matchesFarm = farmName && farm && (farm === farmName || farm.includes(farmName) || farmName.includes(farm));
    return matchesContract || (matchesClient && matchesFarm);
  }) || null;
}

function currentFieldContractForCalculation() {
  const payload = fieldContractPayloadForCalculation();
  if (
    payload.nombre || payload.arrendador || payload.campo || payload.hectareas
    || payload.facturadoValor || payload.facturadoTasa || payload.efectivoValor || payload.efectivoTasa
    || (Array.isArray(payload.partes) && payload.partes.length)
    || (Array.isArray(payload.lineas) && payload.lineas.length)
    || (Array.isArray(payload.cuotas) && payload.cuotas.length)
  ) {
    state.activeFieldContract = payload;
    return payload;
  }
  if (state.activeFieldContract) return state.activeFieldContract;
  const formId = $("#field-contract-id")?.value || "";
  const saved = formId
    ? (state.fieldContracts || []).find((item) => String(item.id) === String(formId))
    : findFieldContractBySearch();
  if (saved) return saved;
  const leaseSaved = findFieldContractByLeaseFields();
  if (leaseSaved) return leaseSaved;
  return null;
}

function fieldContractPayloadForCalculation() {
  const visible = fieldContractPayload();
  const active = state.activeFieldContract || {};
  const hasVisibleRule = Boolean(
    visible.nombre || visible.arrendador || visible.campo || visible.hectareas
    || visible.facturadoValor || visible.facturadoTasa || visible.efectivoValor || visible.efectivoTasa
    || (Array.isArray(visible.partes) && visible.partes.length)
    || (Array.isArray(visible.lineas) && visible.lineas.length)
    || (Array.isArray(visible.cuotas) && visible.cuotas.length)
  );
  if (!hasVisibleRule) return active;
  const visibleRule = visible.reglaCalculo || active.reglaCalculo || "SIMPLE";
  return {
    ...active,
    ...visible,
    reglaCalculo: visibleRule,
    hectareas: visible.hectareas || active.hectareas || 0,
    facturadoValor: visible.facturadoValor || active.facturadoValor || 0,
    facturadoTasa: visible.facturadoTasa || active.facturadoTasa || 0,
    efectivoValor: visible.efectivoValor || active.efectivoValor || 0,
    efectivoTasa: visible.efectivoTasa || active.efectivoTasa || 0,
    facturadoBase: visible.facturadoBase || active.facturadoBase || "KG_SOJA",
    efectivoBase: visible.efectivoBase || active.efectivoBase || "MISMA_FACTURADA",
    facturadoModo: visible.facturadoModo || active.facturadoModo || "HECTAREAS",
    efectivoModo: visible.efectivoModo || active.efectivoModo || "NINGUNO",
    partes: Array.isArray(visible.partes) && visible.partes.length ? visible.partes : (active.partes || []),
    lineas: visibleRule === "SIMPLE" ? [] : (Array.isArray(visible.lineas) && visible.lineas.length ? visible.lineas : (active.lineas || [])),
    cuotas: Array.isArray(visible.cuotas) && visible.cuotas.length ? visible.cuotas : (active.cuotas || [])
  };
}

function syncFieldContractFormToActive() {
  const payload = fieldContractPayload();
  if (
    payload.nombre || payload.arrendador || payload.campo || payload.hectareas
    || payload.facturadoValor || payload.facturadoTasa || payload.efectivoValor || payload.efectivoTasa
    || (Array.isArray(payload.partes) && payload.partes.length)
    || (Array.isArray(payload.lineas) && payload.lineas.length)
    || (Array.isArray(payload.cuotas) && payload.cuotas.length)
  ) {
    state.activeFieldContract = payload;
  }
  updateFieldLeasePreview();
}

function fillFieldContractForm(item) {
  if (!item) return;
  state.activeFieldContract = item;
  $("#field-contract-id").value = item.id || "";
  $("#field-contract-search").value = fieldContractSearchLabel(item);
  $("#field-contract-name").value = item.nombre || "";
  $("#field-contract-owner").value = item.arrendador || "";
  $("#field-contract-tenant").value = item.arrendatario || "";
  $("#field-contract-farm").value = item.campo || "";
  $("#field-contract-hectares").value = item.hectareas || "";
  $("#field-contract-start").value = formatDateForInput(item.inicio);
  $("#field-contract-end").value = formatDateForInput(item.fin);
  $("#field-contract-frequency").value = item.frecuencia || "MENSUAL";
  $("#field-contract-due-text").value = item.vencimientoHabitual || "";
  $("#field-contract-quote-criteria").value = item.criterioCotizacion || "";
  const itemLineRows = Array.isArray(item.lineas) ? item.lineas.map(normalizeFieldContractLine) : [];
  $("#field-contract-rule-type").value = item.reglaCalculo || (itemLineRows.length ? "MIXTA" : "SIMPLE");
  $("#field-contract-billed-mode").value = item.facturadoModo || "HECTAREAS";
  $("#field-contract-billed-value").value = item.facturadoValor || "";
  $("#field-contract-billed-base").value = item.facturadoBase || "KG_SOJA";
  $("#field-contract-billed-rate").value = item.facturadoTasa || "";
  $("#field-contract-cash-mode").value = item.efectivoModo || "NINGUNO";
  $("#field-contract-cash-value").value = item.efectivoValor || "";
  $("#field-contract-cash-base").value = item.efectivoBase || "MISMA_FACTURADA";
  $("#field-contract-cash-rate").value = item.efectivoTasa || "";
  $("#field-contract-notes").value = item.condiciones || "";
  state.fieldContractPartyRows = Array.isArray(item.partes) ? item.partes.map(normalizeFieldContractParty) : [];
  renderFieldContractPartyRows();
  state.fieldContractLineRows = itemLineRows;
  clearFieldContractLineInputs();
  renderFieldContractLineRows();
  state.fieldContractInstallmentRows = Array.isArray(item.cuotas) ? item.cuotas.map(normalizeFieldContractInstallment) : [];
  clearFieldContractInstallmentInputs();
  renderFieldContractInstallmentRows();
  updateFieldContractPdfSummary(item.id || "");
  syncFieldContractRuleMode();
}

function resetFieldContractForm() {
  $("#field-contract-form")?.reset();
  state.activeFieldContract = null;
  $("#field-contract-id").value = "";
  if ($("#field-contract-rule-type")) $("#field-contract-rule-type").value = "SIMPLE";
  $("#field-contract-pdf").value = "";
  $("#field-contract-suggestions").hidden = true;
  $("#field-contract-suggestions").innerHTML = "";
  state.fieldContractPartyRows = [];
  renderFieldContractPartyRows();
  state.fieldContractLineRows = [];
  clearFieldContractLineInputs();
  renderFieldContractLineRows();
  state.fieldContractInstallmentRows = [];
  clearFieldContractInstallmentInputs();
  renderFieldContractInstallmentRows();
  updateFieldContractPdfSummary("");
  setFieldContractMessage("");
  syncFieldContractRuleMode();
}

function useFieldContractInCalculation(item = currentFieldContractForCalculation()) {
  if (!item) {
    setFieldContractMessage("Seleccione un contrato guardado o complete los datos del contrato para usarlo en el calculo.", "error");
    return;
  }
  const savedLease = (state.fieldLeases || []).find((lease) => lease.id === $("#field-lease-id")?.value);
  if (savedLease && !fieldLeaseContractMatchesDue(savedLease, { contract: item })) resetFieldLeaseForm();
  if (state.fieldLeaseAgendaDue && state.fieldLeaseAgendaDue.contractId !== String(item.id || "")) {
    state.fieldLeaseAgendaDue = null;
  }
  state.activeFieldContract = item;
  if (item.id) fillFieldContractForm(item);
  state.activeFieldContract = fieldContractPayload();
  $("#field-lease-contract").value = item.nombre || "";
  $("#field-lease-client").value = item.arrendador || "";
  $("#field-lease-farm").value = item.campo || "";
  const calculationDate = $("#field-lease-date")?.value || new Date().toISOString().slice(0, 10);
  $("#field-lease-date").value = calculationDate;
  $("#field-lease-from").value = formatDateForInput(fieldContractStartValue(item));
  $("#field-lease-to").value = formatDateForInput(fieldContractEndValue(item));
  $("#field-lease-due-date").value = calculationDate;
  $("#field-lease-next-due").value = formatDateForInput(item.proximoVencimiento);
  renderFieldLeaseInstallmentOptions("");
  const firstLineBase = Array.isArray(item.lineas) && item.lineas.length ? item.lineas[0].base : "";
  $("#field-lease-cereal").value = fieldContractProductLabel(firstLineBase || item.facturadoBase) || "";
  $("#field-lease-market").value = item.criterioCotizacion || "";
  $("#field-lease-unit").value = fieldContractDefaultQuoteUnit(item.facturadoBase);
  $("#field-lease-notes").value = item.condiciones || "";
  updateFieldLeasePreview();
  const calc = fieldLeaseCurrentInput();
  const rule = fieldLeaseMissingRuleMessage(calc);
  if (rule) {
    setFieldLeaseMessage(`${rule} Datos tomados: ${plainNumberValue(calc.hectareas)} ha, valor facturado ${plainNumberValue(calc.facturadoDetalle?.hectareas || 0)} ha, ${plainNumberValue(calc.facturadoDetalle?.tasa || 0)} kg/ha, promedio ${moneyValue(calc.cotizacionPesos)}.`, "error");
  } else {
    setFieldLeaseMessage(`Contrato listo para calcular: ${plainNumberValue(calc.hectareas)} ha, ${plainNumberValue(calc.facturadoDetalle?.tasa || 0)} kg/ha. Facturado ${moneyValue(calc.facturadoTotal)} / efectivo ${moneyValue(calc.efectivoTotal)}.`, "ok");
  }
  setFieldContractMessage("Contrato cargado en el calculo.", "ok");
}

function fieldContractProductLabel(base) {
  const key = String(base || "").toUpperCase();
  if (key.includes("SOJA")) return "Soja";
  if (key.includes("TRIGO")) return "Trigo";
  if (key.includes("CEREAL")) return "Cereal";
  if (key.includes("CARNE")) return "Carne";
  if (key.includes("DOLAR")) return "Dolar";
  if (key.includes("PESO")) return "Pesos";
  return "";
}

function fieldContractDefaultQuoteUnit(base) {
  const key = String(base || "").toUpperCase();
  if (key === "IMPORTE_FIJO" || key === "PESOS_HA" || key === "DOLARES_HA") return "FIJO";
  if (key.includes("SOJA") || key.includes("CEREAL") || key.includes("MAIZ") || key.includes("TRIGO")) return "TN";
  return "KG";
}

async function saveFieldContract(event) {
  event.preventDefault();
  const payload = fieldContractPayload();
  if (!payload.nombre && !payload.arrendador && !payload.campo) {
    setFieldContractMessage("Cargue al menos referencia, arrendador o campo.", "error");
    return;
  }
  try {
    const saved = await fetchJson("/api/campos/contratos", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    state.fieldContracts = saved.items || [];
    renderFieldContracts();
    const current = state.fieldContracts.find((item) => item.id === (saved.item && saved.item.id));
    if (current) {
      fillFieldContractForm(current);
      useFieldContractInCalculation(current);
    }
    setFieldContractMessage("Contrato guardado correctamente y cargado en el calculo.", "ok");
  } catch (error) {
    setFieldContractMessage(error.message, "error");
  }
}

async function deleteFieldContract(id) {
  const item = (state.fieldContracts || []).find((row) => String(row.id) === String(id));
  if (!item) return;
  const label = item.nombre || item.campo || "este contrato";
  if (!window.confirm(`Se eliminará ${label}. Los PDF asociados quedarán en Archivo documental. ¿Continuar?`)) return;
  const saved = await fetchJson(`/api/campos/contratos/${encodeURIComponent(id)}`, { method: "DELETE" });
  state.fieldContracts = saved.items || [];
  if (String($("#field-contract-id")?.value || "") === String(id)) resetFieldContractForm();
  renderFieldContracts();
  setFieldContractMessage("Contrato eliminado.", "ok");
}

async function uploadFieldContractPdf() {
  const contractId = $("#field-contract-id")?.value || "";
  if (!contractId) {
    setFieldContractMessage("Primero guarda o selecciona el contrato para adjuntar el PDF.", "error");
    return;
  }
  const file = $("#field-contract-pdf")?.files?.[0];
  if (!file) {
    setFieldContractMessage("Falta seleccionar el PDF del contrato.", "error");
    return;
  }
  const contract = (state.fieldContracts || []).find((item) => String(item.id) === String(contractId)) || fieldContractPayload();
  const form = new FormData();
  form.append("archivo", file);
  form.append("entidadTipo", "CAMPO_CONTRATO");
  form.append("entidadId", contractId);
  form.append("cliente", contract.arrendador || "");
  form.append("tipo", "Contrato de campo");
  form.append("parte", "INTERNO");
  form.append("titulo", contract.nombre ? `Contrato ${contract.nombre}` : file.name);
  form.append("observacion", [contract.campo, contract.arrendatario].filter(Boolean).join(" / "));
  setFieldContractMessage("Subiendo PDF del contrato...");
  const response = await fetch("/api/documentos", { method: "POST", body: form });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    setFieldContractMessage(payload.error || "No se pudo subir el PDF.", "error");
    return;
  }
  const documentos = await fetchJsonOptional("/api/documentos", { items: [] });
  state.documentos = documentos.items || [];
  $("#field-contract-pdf").value = "";
  renderFieldContracts();
  setFieldContractMessage("PDF asociado al contrato.", "ok");
}

function openFieldContractPdf(contractId = $("#field-contract-id")?.value || "") {
  const docs = fieldContractDocuments(contractId);
  if (!docs.length) {
    setFieldContractMessage("Este contrato no tiene PDF asociado.", "error");
    return;
  }
  window.open(documentDownloadUrl(docs[0].id), "_blank", "noopener");
}

function fieldLeaseCurrentInput() {
  const leaseId = $("#field-lease-id")?.value || "";
  const savedLease = leaseId ? (state.fieldLeases || []).find((item) => String(item.id) === String(leaseId)) || {} : {};
  const quoteAverage = fieldQuoteAverage();
  const manualPrice = parseMoneyInput($("#field-lease-price")?.value || 0);
  const price = quoteAverage || manualPrice;
  const exchange = parseMoneyInput($("#field-lease-exchange")?.value || 0);
  const currencyType = $("#field-lease-currency")?.value || "ARS";
  const unit = $("#field-lease-unit")?.value || "KG";
  const priceInPesos = currencyType === "USD" ? price * exchange : price;
  const rawContract = currentFieldContractForCalculation() || {};
  const productQuotes = fieldLeaseProductQuoteOverridesFromInputs(rawContract);
  state.fieldLeaseProductQuoteRows = productQuotes;
  const lineQuotes = fieldLeaseLineQuoteOverridesFromInputs(rawContract);
  const contract = applyFieldLeaseLineQuoteOverrides(rawContract, lineQuotes);
  const frequency = contract.frecuencia || "MENSUAL";
  const selectedInstallment = selectedFieldLeaseInstallment(contract);
  const frequencyDivisor = selectedInstallment ? 1 : fieldLeaseFrequencyDivisor(frequency);
  const billedAnnual = calculateFieldContractComponent(contract, "FACTURADO", priceInPesos, unit);
  const cashAnnual = calculateFieldContractComponent(contract, "EFECTIVO", priceInPesos, unit);
  const manualComponents = selectedInstallment
    ? applyFieldLeaseManualInstallment(selectedInstallment, billedAnnual, cashAnnual)
    : null;
  const billed = manualComponents ? manualComponents.facturado : fieldLeaseComponentForInstallment(billedAnnual, frequencyDivisor);
  const cash = manualComponents ? manualComponents.efectivo : fieldLeaseComponentForInstallment(cashAnnual, frequencyDivisor);
  const totalPesos = billed.total + cash.total;
  const commission = calculateFieldLeaseCommission(totalPesos, billed.total, cash.total);
  const partes = fieldContractPartyRowsFromContract(contract);
  const distribucionPartes = calculateFieldLeasePartyDistribution(partes, billed.total, cash.total, commission);
  return {
    id: leaseId,
    contratoId: rawContract.id || "",
    contrato: $("#field-lease-contract")?.value || "",
    cliente: $("#field-lease-client")?.value || "",
    arrendatario: contract.arrendatario || savedLease.arrendatario || "",
    campo: $("#field-lease-farm")?.value || "",
    fecha: $("#field-lease-date")?.value || new Date().toISOString().slice(0, 10),
    contratoDesde: contract.inicio || "",
    contratoHasta: contract.fin || "",
    periodoDesde: $("#field-lease-from")?.value || "",
    periodoHasta: $("#field-lease-to")?.value || "",
    vencimiento: selectedInstallment?.vencimiento || $("#field-lease-due-date")?.value || "",
    proximoVencimiento: $("#field-lease-next-due")?.value || "",
    cuotaManualId: selectedInstallment?.id || "",
    cuotaManual: selectedInstallment || null,
    hectareas: parseMoneyInput(contract.hectareas || 0),
    cereal: $("#field-lease-cereal")?.value || "",
    mercado: $("#field-lease-market")?.value || "",
    unidadCotizacion: unit,
    moneda: currencyType,
    cotizacion: price,
    tipoCambio: exchange,
    frecuencia: frequency,
    frecuenciaDivisor: frequencyDivisor,
    vencimientoHabitual: contract.vencimientoHabitual || "",
    criterioCotizacion: contract.criterioCotizacion || "",
    observaciones: $("#field-lease-notes")?.value || "",
    cotizaciones: state.fieldQuoteRows || [],
    productQuotes,
    lineQuotes,
    pagos: state.fieldLeasePaymentRows || [],
    ajustes: state.fieldLeaseAdjustmentRows || [],
    partes,
    distribucionPartes,
    cotizacionPesos: priceInPesos,
    facturadoDetalle: billed,
    efectivoDetalle: cash,
    facturadoAnualDetalle: billedAnnual,
    efectivoAnualDetalle: cashAnnual,
    facturadoTotal: billed.total,
    efectivoTotal: cash.total,
    facturadoAnualTotal: billedAnnual.total,
    efectivoAnualTotal: cashAnnual.total,
    totalAnual: billedAnnual.total + cashAnnual.total,
    comisionBase: commission.base,
    comisionPorcentaje: commission.rate,
    comisionBaseImporte: commission.baseAmount,
    comisionGeneralImporte: commission.generalTotal,
    comisionFacturadoPorcentaje: commission.billedRate,
    comisionFacturadoImporte: commission.billedTotal,
    comisionEfectivoPorcentaje: commission.cashRate,
    comisionEfectivoImporte: commission.cashTotal,
    comisionImporte: commission.total,
    totalPesos,
    totalConComision: totalPesos + commission.total,
    importeCuota: totalPesos
  };
}

function selectedFieldLeaseInstallment(contract = currentFieldContractForCalculation() || {}) {
  const selectedId = $("#field-lease-installment")?.value || "";
  if (!selectedId) return null;
  const rows = (Array.isArray(contract.cuotas) && contract.cuotas.length ? contract.cuotas : state.fieldContractInstallmentRows || [])
    .map(normalizeFieldContractInstallment);
  return rows.find((row) => String(row.id) === String(selectedId)) || null;
}

function scaleFieldLeaseComponent(component = {}, factor = 0, totalOverride = null) {
  const baseTotal = Number(component.total || 0);
  const total = totalOverride !== null ? Number(totalOverride || 0) : baseTotal * factor;
  const lineScale = totalOverride !== null && baseTotal ? total / baseTotal : factor;
  const quantityScale = totalOverride !== null && baseTotal ? lineScale : factor;
  return {
    ...component,
    totalAnual: baseTotal,
    total,
    cantidad: Number(component.cantidad || 0) * quantityScale,
    toneladas: Number(component.toneladas || 0) * quantityScale,
    hectareas: Number(component.hectareas || 0) * quantityScale,
    lineas: Array.isArray(component.lineas)
      ? component.lineas.map((line) => ({
          ...line,
          totalAnual: Number(line.total || 0),
          total: Number(line.total || 0) * lineScale,
          cantidad: Number(line.cantidad || 0) * quantityScale,
          toneladas: Number(line.toneladas || 0) * quantityScale,
          hectareas: Number(line.hectareas || 0) * quantityScale
        }))
      : []
  };
}

function fieldLeaseInstallmentQuantityAmount(installment = {}, component = {}) {
  const quantity = parseMoneyInput(installment.cantidadFija || 0);
  if (!quantity) return null;
  const unit = String(installment.unidadCantidad || "KG").toUpperCase();
  const total = Number(component.total || 0);
  const kilograms = Number(component.cantidad || 0);
  const tons = Number(component.toneladas || 0) || kilograms / 1000;
  if (unit === "TN") {
    const pricePerTon = tons ? total / tons : 0;
    return pricePerTon ? quantity * pricePerTon : 0;
  }
  const pricePerKg = kilograms ? total / kilograms : (tons ? total / (tons * 1000) : 0);
  return pricePerKg ? quantity * pricePerKg : 0;
}

function fieldLeaseInstallmentQuantityAmountForMixed(installment = {}, billedAnnual = {}, cashAnnual = {}) {
  const quantity = parseMoneyInput(installment.cantidadFija || 0);
  if (!quantity) return null;
  const billedAmount = fieldLeaseInstallmentQuantityAmount(installment, billedAnnual);
  if (billedAmount) return billedAmount;
  const cashAmount = fieldLeaseInstallmentQuantityAmount(installment, cashAnnual);
  return cashAmount || 0;
}

function applyFieldLeaseManualInstallment(installment, billedAnnual, cashAnnual) {
  const type = String(installment?.tipo || "FACTURADO").toUpperCase();
  const percent = parseMoneyInput(installment?.porcentaje || 0);
  const fixedAmount = parseMoneyInput(installment?.importeFijo || 0);
  const hasQuantity = !!parseMoneyInput(installment?.cantidadFija || 0);
  const factor = percent ? percent / 100 : (!fixedAmount && !hasQuantity ? 1 : 0);
  const emptyBilled = scaleFieldLeaseComponent(billedAnnual, 0, 0);
  const emptyCash = scaleFieldLeaseComponent(cashAnnual, 0, 0);
  if (type === "INFORMATIVA") return { facturado: emptyBilled, efectivo: emptyCash };
  if (type === "EFECTIVO") {
    const quantityAmount = fieldLeaseInstallmentQuantityAmount(installment, cashAnnual);
    return {
      facturado: emptyBilled,
      efectivo: scaleFieldLeaseComponent(cashAnnual, factor, fixedAmount || quantityAmount || null)
    };
  }
  if (type === "MIXTA") {
    const quantityAmount = fieldLeaseInstallmentQuantityAmountForMixed(installment, billedAnnual, cashAnnual);
    const manualAmount = fixedAmount || quantityAmount || 0;
    if (manualAmount) {
      const billedBase = Number(billedAnnual.total || 0);
      const cashBase = Number(cashAnnual.total || 0);
      const totalBase = billedBase + cashBase;
      const billedShare = totalBase ? billedBase / totalBase : 0.5;
      return {
        facturado: scaleFieldLeaseComponent(billedAnnual, factor, manualAmount * billedShare),
        efectivo: scaleFieldLeaseComponent(cashAnnual, factor, manualAmount * (1 - billedShare))
      };
    }
    return {
      facturado: scaleFieldLeaseComponent(billedAnnual, factor),
      efectivo: scaleFieldLeaseComponent(cashAnnual, factor)
    };
  }
  const quantityAmount = fieldLeaseInstallmentQuantityAmount(installment, billedAnnual);
  return {
    facturado: scaleFieldLeaseComponent(billedAnnual, factor, fixedAmount || quantityAmount || null),
    efectivo: emptyCash
  };
}

function fieldLeaseFrequencyDivisor(frequency) {
  const key = String(frequency || "").toUpperCase();
  if (key === "MENSUAL") return 12;
  if (key === "TRIMESTRAL") return 4;
  if (key === "CUATRIMESTRAL") return 3;
  if (key === "SEMESTRAL") return 2;
  return 1;
}

function fieldLeaseComponentForInstallment(component, divisor) {
  const safeDivisor = Math.max(Number(divisor || 1), 1);
  const factor = 1 / safeDivisor;
  return {
    ...component,
    totalAnual: Number(component?.total || 0),
    total: Number(component?.total || 0) * factor,
    cantidad: Number(component?.cantidad || 0) * factor,
    toneladas: Number(component?.toneladas || 0) * factor,
    hectareas: Number(component?.hectareas || 0),
    lineas: Array.isArray(component?.lineas)
      ? component.lineas.map((line) => ({
          ...line,
          totalAnual: Number(line.total || 0),
          total: Number(line.total || 0) * factor,
          cantidad: Number(line.cantidad || 0) * factor,
          toneladas: Number(line.toneladas || 0) * factor
        }))
      : []
  };
}

function calculateFieldLeaseCommission(total, billed, cash) {
  const base = $("#field-lease-commission-base")?.value || "NINGUNA";
  const rate = parseMoneyInput($("#field-lease-commission-rate")?.value || 0);
  const billedRate = parseMoneyInput($("#field-lease-commission-billed-rate")?.value || 0);
  const cashRate = parseMoneyInput($("#field-lease-commission-cash-rate")?.value || 0);
  let baseAmount = 0;
  if (base === "TOTAL") baseAmount = Number(total || 0);
  if (base === "FACTURADO") baseAmount = Number(billed || 0);
  if (base === "EFECTIVO") baseAmount = Number(cash || 0);
  const generalTotal = base === "NINGUNA" ? 0 : baseAmount * rate / 100;
  const billedTotal = Number(billed || 0) * billedRate / 100;
  const cashTotal = Number(cash || 0) * cashRate / 100;
  const commissionTotal = generalTotal + billedTotal + cashTotal;
  return { base, rate, baseAmount, generalTotal, billedRate, billedTotal, cashRate, cashTotal, total: commissionTotal };
}

function fieldLeaseCommissionParts(commission = 0) {
  if (commission && typeof commission === "object") {
    const general = Number(commission.generalTotal || 0);
    const billed = Number(commission.billedTotal || 0);
    const cash = Number(commission.cashTotal || 0);
    return {
      general,
      billed,
      cash,
      total: Number(commission.total || 0) || general + billed + cash
    };
  }
  return { general: Number(commission || 0), billed: 0, cash: 0, total: Number(commission || 0) };
}

function calculateFieldLeasePartyDistribution(partes = [], billedTotal = 0, cashTotal = 0, commission = 0) {
  const rows = (partes || []).map(normalizeFieldContractParty).filter((row) => row.nombre || row.porcentaje);
  const totals = fieldContractPartyTotals(rows);
  const commissionParts = fieldLeaseCommissionParts(commission);
  return rows.map((row) => {
    const type = String(row.tipo || "").toUpperCase();
    const typeTotal = type === "ARRENDATARIO" ? totals.arrendatarios : totals.arrendadores;
    const percent = parseMoneyInput(row.porcentaje || 0);
    const factor = typeTotal > 0 ? percent / typeTotal : percent / 100;
    const facturado = Number(billedTotal || 0) * factor;
    const efectivo = Number(cashTotal || 0) * factor;
    const comisionGeneral = commissionParts.general * factor;
    const comisionFacturado = commissionParts.billed * factor;
    const comisionEfectivo = commissionParts.cash * factor;
    const comision = comisionGeneral + comisionFacturado + comisionEfectivo;
    const totalCuota = facturado + efectivo;
    const netoInformado = type === "ARRENDATARIO" ? totalCuota + comision : totalCuota - comision;
    return {
      ...row,
      porcentajeNormalizado: factor * 100,
      facturado,
      efectivo,
      totalCuota,
      comisionGeneral,
      comisionFacturado,
      comisionEfectivo,
      comision,
      netoInformado,
      totalConComision: netoInformado
    };
  });
}

function calculateFieldContractComponent(contract, type, priceInPesos, unit) {
  const mixedLines = Array.isArray(contract.lineas)
    ? contract.lineas.map(normalizeFieldContractLine).filter((row) => row.hectareas || row.tasa)
    : [];
  if (mixedLines.length) return calculateFieldContractMixedLines(mixedLines, type, priceInPesos);
  const totalHectares = parseMoneyInput(contract.hectareas || 0);
  const prefix = type === "EFECTIVO" ? "efectivo" : "facturado";
  const mode = String(contract[`${prefix}Modo`] || (type === "EFECTIVO" ? "NINGUNO" : "HECTAREAS")).toUpperCase();
  if (mode === "NINGUNO") return { tipo: type, modo: mode, hectareas: 0, tasa: 0, base: "", cantidad: 0, total: 0 };
  const value = parseMoneyInput(contract[`${prefix}Valor`] || 0);
  let base = String(contract[`${prefix}Base`] || "KG_SOJA").toUpperCase();
  if (type === "EFECTIVO" && base === "MISMA_FACTURADA") base = String(contract.facturadoBase || "KG_SOJA").toUpperCase();
  const rate = parseMoneyInput(contract[`${prefix}Tasa`] || 0) || (type === "EFECTIVO" ? parseMoneyInput(contract.facturadoTasa || 0) : 0);
  let hectares = totalHectares;
  if (mode === "HECTAREAS") hectares = value || totalHectares;
  if (mode === "PORCENTAJE") hectares = totalHectares * value / 100;
  if (mode === "IMPORTE_FIJO" || base === "IMPORTE_FIJO") {
    return { tipo: type, modo: mode, hectareas: 0, tasa: value || rate, base, cantidad: 1, total: value || rate };
  }
  if (base === "PESOS_HA" || base === "DOLARES_HA") {
    const total = hectares * rate * (base === "DOLARES_HA" ? parseMoneyInput($("#field-lease-exchange")?.value || 0) : 1);
    return { tipo: type, modo: mode, hectareas: hectares, tasa: rate, base, cantidad: hectares, total };
  }
  const kg = hectares * rate;
  const tn = kg / 1000;
  const cerealBase = base.includes("SOJA") || base.includes("CEREAL") || base.includes("MAIZ") || base.includes("TRIGO");
  const quotedByTon = unit === "TN" || cerealBase;
  const total = quotedByTon ? tn * priceInPesos : kg * priceInPesos;
  return { tipo: type, modo: mode, hectareas: hectares, tasa: rate, base, cantidad: kg, toneladas: tn, unidadCalculo: quotedByTon ? "TN" : "KG", total };
}

function fieldContractLineAppliesToType(line, type) {
  const applies = String(line.aplicaA || "FACTURADO").toUpperCase();
  return applies === "AMBAS" || applies === type;
}

function fieldLeaseLineQuoteSignature(contract = {}) {
  const rows = Array.isArray(contract.lineas) ? contract.lineas.map(normalizeFieldContractLine) : [];
  return rows.map((row) => `${row.id}:${row.aplicaA}:${row.detalle}:${row.base}:${row.hectareas}:${row.tasa}`).join("|");
}

function fieldContractLineProductKey(base = "") {
  const key = String(base || "").toUpperCase();
  if (key.includes("CARNE")) return "CARNE";
  if (key.includes("SOJA")) return "SOJA";
  if (key.includes("TRIGO")) return "TRIGO";
  if (key.includes("MAIZ")) return "MAIZ";
  if (key.includes("CEREAL")) return "CEREAL";
  if (key.includes("DOLAR")) return "DOLAR";
  if (key.includes("PESO")) return "PESOS";
  if (key.includes("FIJO")) return "FIJO";
  return key || "GENERAL";
}

function fieldContractLineProductLabel(value = "") {
  const key = fieldContractLineProductKey(value);
  if (key === "CARNE") return "Carne";
  if (key === "SOJA") return "Soja";
  if (key === "TRIGO") return "Trigo";
  if (key === "MAIZ") return "Maiz";
  if (key === "CEREAL") return "Cereal";
  if (key === "DOLAR") return "Dolar";
  if (key === "PESOS") return "Pesos";
  if (key === "FIJO") return "Importe fijo";
  return key;
}

function fieldLeaseDefaultQuoteUnitForProduct(product = "") {
  const key = fieldContractLineProductKey(product);
  if (key === "SOJA" || key === "TRIGO" || key === "MAIZ" || key === "CEREAL") return "TN";
  return "KG";
}

function fieldLeaseProductQuoteRowsFromContract(contract = {}) {
  const saved = new Map((state.fieldLeaseProductQuoteRows || []).map((row) => [String(row.producto), row]));
  const quoteAverages = fieldQuoteAverageByProduct();
  const lines = Array.isArray(contract.lineas) ? contract.lineas.map(normalizeFieldContractLine) : [];
  const groups = new Map();
  lines.forEach((line) => {
    const product = fieldContractLineProductKey(line.base);
    const savedRow = saved.get(product) || {};
    const savedQuote = parseMoneyInput(savedRow.cotizacion || 0);
    const savedManual = Boolean(savedRow.manual);
    if (product === "FIJO" || product === "PESOS") return;
    const productAverage = parseMoneyInput(quoteAverages.get(product) || 0);
    const existing = groups.get(product) || {
      producto: product,
      etiqueta: fieldContractLineProductLabel(product),
      lineas: 0,
      unidad: savedRow.unidad || fieldLeaseDefaultQuoteUnitForProduct(product),
      manual: savedManual,
      cotizacion: savedManual ? savedQuote : (productAverage || savedQuote || 0)
    };
    existing.lineas += 1;
    groups.set(product, existing);
  });
  return Array.from(groups.values());
}

function fieldLeaseProductQuoteOverridesFromInputs(contract = {}) {
  return fieldLeaseProductQuoteRowsFromContract(contract).map((row) => {
    const input = $all("[data-field-product-quote]").find((node) => String(node.dataset.fieldProductQuote) === String(row.producto));
    const unitInput = $all("[data-field-product-quote-unit]").find((node) => String(node.dataset.fieldProductQuoteUnit) === String(row.producto));
    const inputQuote = input ? parseMoneyInput(input.value || 0) : 0;
    const manualQuote = fieldLeaseManualProductQuoteKeys.has(String(row.producto));
    return {
      ...row,
      unidad: unitInput ? unitInput.value : (row.unidad || fieldLeaseDefaultQuoteUnitForProduct(row.producto)),
      manual: manualQuote,
      cotizacion: manualQuote && inputQuote ? inputQuote : parseMoneyInput(row.cotizacion || 0)
    };
  });
}

function fieldLeaseProductQuoteByKey(rows = []) {
  return new Map((rows || []).map((row) => [String(row.producto), parseMoneyInput(row.cotizacion || 0)]));
}

function fieldLeaseProductQuoteUnitByKey(rows = []) {
  return new Map((rows || []).map((row) => [String(row.producto), row.unidad || fieldLeaseDefaultQuoteUnitForProduct(row.producto)]));
}

function fieldLeaseLineQuoteRowsFromContract(contract = {}) {
  const saved = new Map((state.fieldLeaseLineQuoteRows || []).map((row) => [String(row.id), row]));
  const productRows = fieldLeaseProductQuoteOverridesFromInputs(contract);
  const productQuotes = fieldLeaseProductQuoteByKey(productRows);
  const productUnits = fieldLeaseProductQuoteUnitByKey(productRows);
  return (Array.isArray(contract.lineas) ? contract.lineas.map(normalizeFieldContractLine) : []).map((line) => {
    const existing = saved.get(String(line.id)) || {};
    const product = fieldContractLineProductKey(line.base);
    return {
      id: line.id,
      aplicaA: line.aplicaA,
      detalle: line.detalle,
      base: line.base,
      tasa: line.tasa,
      producto: product,
      unidad: existing.unidad || productUnits.get(product) || fieldLeaseDefaultQuoteUnitForProduct(product),
      cotizacion: parseMoneyInput(productQuotes.get(product) || existing.cotizacion || line.cotizacion || 0)
    };
  });
}

function fieldLeaseLineQuoteOverridesFromInputs(contract = {}) {
  const rows = fieldLeaseLineQuoteRowsFromContract(contract);
  return rows.map((row) => {
    const input = $all("[data-field-line-quote]").find((node) => String(node.dataset.fieldLineQuote) === String(row.id));
    return {
      ...row,
      cotizacion: input ? parseMoneyInput(input.value || 0) : parseMoneyInput(row.cotizacion || 0)
    };
  });
}

function renderFieldLeaseLineQuoteRows(contract = currentFieldContractForCalculation() || {}, force = false) {
  const panel = $("#field-line-quotes-panel");
  const body = $("#field-line-quote-body");
  const productBody = $("#field-product-quote-body");
  if (!panel || !body || !productBody) return;
  const productRows = fieldLeaseProductQuoteOverridesFromInputs(contract);
  state.fieldLeaseProductQuoteRows = productRows;
  const rows = fieldLeaseLineQuoteRowsFromContract(contract);
  const signature = `${fieldLeaseLineQuoteSignature(contract)}||${productRows.map((row) => `${row.producto}:${row.cotizacion}:${row.unidad}`).join("|")}`;
  panel.hidden = !rows.length;
  if (!rows.length) {
    body.innerHTML = "";
    productBody.innerHTML = "";
    body.dataset.signature = "";
    return;
  }
  if (!force && body.dataset.signature === signature) return;
  body.dataset.signature = signature;
  productBody.innerHTML = productRows.length
    ? productRows.map((row) => `<tr>
      <td>${escapeHtml(row.etiqueta || row.producto)}</td>
      <td>${plainNumberValue(row.lineas || 0)}</td>
      <td><input class="money-input field-product-quote-input" data-field-product-quote="${escapeHtml(row.producto)}" inputmode="decimal" value="${row.cotizacion ? moneyValue(row.cotizacion) : ""}" placeholder="Usa promedio general"></td>
      <td><select data-field-product-quote-unit="${escapeHtml(row.producto)}"><option value="KG"${row.unidad === "KG" ? " selected" : ""}>Por kg</option><option value="TN"${row.unidad === "TN" ? " selected" : ""}>Por tonelada</option></select></td>
    </tr>`).join("")
    : `<tr><td colspan="4">Sin productos que requieran cotizacion diferenciada.</td></tr>`;
  body.innerHTML = rows.map((row) => `<tr>
    <td>${escapeHtml(fieldContractLineAppliesLabel(row.aplicaA))}</td>
    <td>${escapeHtml(row.detalle || "-")}</td>
    <td>${escapeHtml(fieldContractBaseLabel(row.base))}</td>
    <td>${plainNumberValue(row.tasa || 0)}</td>
    <td class="amount">${row.cotizacion ? moneyValue(row.cotizacion) : "Promedio general"}</td>
  </tr>`).join("");
}

function applyFieldLeaseLineQuoteOverrides(contract = {}, quoteRows = []) {
  if (!contract || !Array.isArray(contract.lineas) || !contract.lineas.length) return contract || {};
  const quoteById = new Map((quoteRows || []).map((row) => [String(row.id), parseMoneyInput(row.cotizacion || 0)]));
  const productQuotes = fieldLeaseProductQuoteByKey(state.fieldLeaseProductQuoteRows || []);
  const productUnits = fieldLeaseProductQuoteUnitByKey(state.fieldLeaseProductQuoteRows || []);
  return {
    ...contract,
    lineas: contract.lineas.map((line) => {
      const normalized = normalizeFieldContractLine(line);
      const product = fieldContractLineProductKey(normalized.base);
      const quote = quoteById.get(String(normalized.id)) || productQuotes.get(product);
      return {
        ...normalized,
        cotizacionUnidad: productUnits.get(product) || fieldLeaseDefaultQuoteUnitForProduct(product),
        cotizacion: quote || normalized.cotizacion || 0
      };
    })
  };
}

function calculateFieldContractLine(line, priceInPesos) {
  const base = String(line.base || "KG_CARNE").toUpperCase();
  const hectares = parseMoneyInput(line.hectareas || 0);
  const rate = parseMoneyInput(line.tasa || 0);
  const ownPrice = parseMoneyInput(line.cotizacion || 0);
  const price = ownPrice || Number(priceInPesos || 0);
  if (base === "IMPORTE_FIJO") {
    return {
      ...line,
      cantidad: 1,
      toneladas: 0,
      cotizacionAplicada: 1,
      total: rate
    };
  }
  if (base === "PESOS_HA" || base === "DOLARES_HA") {
    const exchange = parseMoneyInput($("#field-lease-exchange")?.value || 0);
    const total = hectares * rate * (base === "DOLARES_HA" ? exchange : 1);
    return {
      ...line,
      cantidad: hectares,
      toneladas: 0,
      cotizacionAplicada: base === "DOLARES_HA" ? exchange : 1,
      total
    };
  }
  const kg = hectares * rate;
  const toneladas = kg / 1000;
  const cerealBase = base.includes("SOJA") || base.includes("TRIGO") || base.includes("CEREAL") || base.includes("MAIZ");
  const quoteUnit = String(line.cotizacionUnidad || (cerealBase ? "TN" : "KG")).toUpperCase();
  const quotedByTon = quoteUnit === "TN";
  const total = quotedByTon ? toneladas * price : kg * price;
  return {
    ...line,
    cantidad: kg,
    toneladas,
    cotizacionAplicada: price,
    unidadCalculo: quotedByTon ? "TN" : "KG",
    total
  };
}

function calculateFieldContractMixedLines(lines, type, priceInPesos) {
  const calculatedLines = lines
    .filter((line) => fieldContractLineAppliesToType(line, type))
    .map((line) => calculateFieldContractLine(line, priceInPesos));
  const total = calculatedLines.reduce((sum, line) => sum + Number(line.total || 0), 0);
  return {
    tipo: type,
    modo: "LINEAS_MIXTAS",
    hectareas: calculatedLines.reduce((sum, line) => sum + Number(line.hectareas || 0), 0),
    tasa: 0,
    base: "LINEAS_MIXTAS",
    cantidad: calculatedLines.reduce((sum, line) => sum + Number(line.cantidad || 0), 0),
    toneladas: calculatedLines.reduce((sum, line) => sum + Number(line.toneladas || 0), 0),
    total,
    lineas: calculatedLines
  };
}

function fieldQuoteAverage() {
  const rows = state.fieldQuoteRows || [];
  if (!rows.length) return 0;
  const values = rows
    .map((item) => parseMoneyInput(item.cotizacion || 0))
    .filter((value) => value > 0);
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function isFieldQuoteWithoutPrice(row = {}) {
  if (row.sinCotizacion) return true;
  const raw = String(row.cotizacionTexto || row.cotizacion || "").trim().toLowerCase();
  return /s\/?\s*cotiz|sin\s+cotiz/.test(raw);
}

function fieldQuoteDisplayValue(row = {}) {
  if (isFieldQuoteWithoutPrice(row)) return "s/cotizacion";
  const value = parseMoneyInput(row.cotizacion || 0);
  return value ? moneyValue(value) : "-";
}

function fieldQuoteAverageByProduct() {
  const grouped = new Map();
  (state.fieldQuoteRows || []).forEach((item) => {
    const value = parseMoneyInput(item.cotizacion || 0);
    if (!value) return;
    const product = fieldContractLineProductKey(item.producto || "");
    if (!grouped.has(product)) grouped.set(product, []);
    grouped.get(product).push(value);
  });
  const averages = new Map();
  grouped.forEach((values, product) => {
    averages.set(product, values.reduce((sum, value) => sum + value, 0) / values.length);
  });
  return averages;
}

function syncFieldQuoteAverageToPrice() {
  const average = fieldQuoteAverage();
  if (average) {
    setMoneyInput("#field-lease-price", average);
  } else if ($("#field-lease-price")) {
    $("#field-lease-price").value = "";
  }
  return average;
}

function renderFieldQuoteRows() {
  const body = $("#field-quote-body");
  if (!body) return;
  const rows = state.fieldQuoteRows || [];
  body.innerHTML = rows.length
    ? rows.map((item) => `<tr>
        <td>${escapeHtml(item.fecha || "-")}</td>
        <td>${escapeHtml(item.mercado || "-")}</td>
        <td>${escapeHtml(item.producto || "-")}</td>
        <td>${escapeHtml(fieldQuoteDisplayValue(item))}</td>
        <td><button type="button" class="small-button" data-field-quote-edit="${escapeHtml(item.id)}">Modificar</button> <button type="button" class="small-button danger-button" data-field-quote-remove="${escapeHtml(item.id)}">Quitar</button></td>
      </tr>`).join("")
    : `<tr><td colspan="5">Sin cotizaciones cargadas para promedio.</td></tr>`;
  if ($("#field-quote-add")) {
    $("#field-quote-add").textContent = state.editingFieldQuoteId ? "Guardar cambio" : "Agregar cotizacion";
  }
  if ($("#field-quote-cancel")) {
    $("#field-quote-cancel").hidden = !state.editingFieldQuoteId;
  }
}

function clearFieldQuoteInputs() {
  state.editingFieldQuoteId = "";
  if ($("#field-quote-date")) $("#field-quote-date").value = "";
  if ($("#field-quote-market")) $("#field-quote-market").value = "";
  if ($("#field-quote-product")) $("#field-quote-product").value = "";
  if ($("#field-quote-price")) $("#field-quote-price").value = "";
  if ($("#field-quote-add")) $("#field-quote-add").textContent = "Agregar cotizacion";
  if ($("#field-quote-cancel")) $("#field-quote-cancel").hidden = true;
}

function editFieldQuoteRow(quoteId) {
  const row = (state.fieldQuoteRows || []).find((item) => String(item.id) === String(quoteId));
  if (!row) return;
  state.editingFieldQuoteId = row.id;
  $("#field-quote-date").value = formatDateForInput(row.fecha);
  $("#field-quote-market").value = row.mercado || "";
  $("#field-quote-product").value = row.producto || "";
  if (isFieldQuoteWithoutPrice(row)) $("#field-quote-price").value = "s/cotizacion";
  else setMoneyInput("#field-quote-price", row.cotizacion || 0);
  renderFieldQuoteRows();
  $("#field-quote-date")?.focus();
}

function addFieldQuoteRow() {
  const rawQuote = String($("#field-quote-price")?.value || "").trim();
  const withoutQuote = !rawQuote || /s\/?\s*cotiz|sin\s+cotiz/i.test(rawQuote);
  const cotizacion = withoutQuote ? 0 : parseMoneyInput(rawQuote);
  if (!cotizacion && !withoutQuote) return;
  const nextQuote = {
    id: state.editingFieldQuoteId || `COT-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    fecha: $("#field-quote-date")?.value || "",
    mercado: $("#field-quote-market")?.value || $("#field-lease-market")?.value || "",
    producto: $("#field-quote-product")?.value || $("#field-lease-cereal")?.value || "",
    cotizacion,
    cotizacionTexto: withoutQuote ? "s/cotizacion" : "",
    sinCotizacion: withoutQuote
  };
  const wasEditing = !!state.editingFieldQuoteId;
  if (wasEditing) {
    state.fieldQuoteRows = (state.fieldQuoteRows || []).map((item) => String(item.id) === String(state.editingFieldQuoteId) ? nextQuote : item);
  } else {
    state.fieldQuoteRows.push(nextQuote);
  }
  if (wasEditing) clearFieldQuoteInputs();
  else $("#field-quote-price").value = "";
  renderFieldQuoteRows();
  syncFieldQuoteAverageToPrice();
  updateFieldLeasePreview();
  setFieldLeaseMessage(wasEditing
    ? "Cotizacion modificada. Guarde el calculo para conservar el cambio."
    : "Cotizacion agregada. Guarde el calculo para conservarla.", "ok");
}

function fieldLeaseFrequencyDays(frequency) {
  const key = String(frequency || "").toUpperCase();
  if (key === "TRIMESTRAL") return 90;
  if (key === "CUATRIMESTRAL") return 120;
  if (key === "SEMESTRAL") return 180;
  if (key === "ANUAL") return 365;
  return 30;
}

function buildFieldLeaseInstallments({ fecha, cuotas, frecuencia, importeCuota }) {
  const count = Math.max(Number(cuotas || 1), 1);
  const manual = String(frecuencia || "").toUpperCase() === "MANUAL";
  const days = fieldLeaseFrequencyDays(frecuencia);
  return Array.from({ length: count }, (_, index) => ({
    numero: index + 1,
    fecha: manual ? "-" : addDisplayDays(formatDateForInput(fecha) || new Date().toISOString().slice(0, 10), days * index),
    importe: Number(importeCuota || 0)
  }));
}

function updateFieldLeasePreview() {
  if (!$("#field-lease-total")) return;
  renderFieldLeaseLineQuoteRows(currentFieldContractForCalculation() || {});
  const calc = fieldLeaseCurrentInput();
  renderFieldLeaseCretal(calc);
  const setPreview = (selector, value) => {
    const node = $(selector);
    if (node) node.textContent = value;
  };
  setPreview("#field-lease-average", moneyValue(calc.cotizacionPesos));
  setPreview("#field-lease-billed-total", moneyValue(calc.facturadoTotal));
  setPreview("#field-lease-cash-total", moneyValue(calc.efectivoTotal));
  setPreview("#field-lease-total", moneyValue(calc.totalPesos));
  setPreview("#field-lease-commission-total", moneyValue(calc.comisionImporte));
  setPreview("#field-lease-grand-total", moneyValue(calc.totalConComision));
  setPreview("#field-lease-due-preview", calc.vencimiento ? formatDisplayDate(calc.vencimiento) : "-");
  renderFieldLeasePartyDistributionRows(calc.distribucionPartes || []);
  renderFieldLeasePartyReceiptRows(calc.distribucionPartes || []);
  renderFieldLeaseMiniLedgerRows(calc.distribucionPartes || []);
  renderFieldLeasePaymentPresetRows(calc);
  renderFieldLeasePaymentRows(calc.totalConComision);
  renderFieldLeaseAdjustmentRows();
  const messageNode = $("#field-lease-message");
  if (messageNode && calc.totalPesos && /Falta|promedio esta cargado/i.test(messageNode.textContent || "")) {
    setFieldLeaseMessage("");
  }
}

function renderFieldLeasePartyDistributionRows(rows = []) {
  const body = $("#field-lease-party-distribution-body");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows.map((row) => `<tr>
        <td>${escapeHtml(fieldContractPartyTypeLabel(row.tipo))}</td>
        <td>${escapeHtml(row.nombre || "-")}</td>
        <td>${plainNumberValue(row.porcentaje || 0)}%</td>
        <td class="amount">${moneyValue(row.facturado || 0)}</td>
        <td class="amount">${moneyValue(row.efectivo || 0)}</td>
        <td class="amount">${moneyValue(row.totalCuota || 0)}</td>
        <td class="amount">${moneyValue(row.comision || 0)}</td>
        <td class="amount">${moneyValue(row.netoInformado ?? row.totalConComision ?? row.totalCuota ?? 0)}<br><button type="button" class="small-button" data-field-party-receipt="${escapeHtml(fieldLeasePartyRowKey(row))}">Recibo</button></td>
      </tr>`).join("")
    : `<tr><td colspan="8">Sin distribucion especial. Se usaran las partes principales del contrato.</td></tr>`;
}

function renderFieldLeasePartyReceiptRows(rows = []) {
  const body = $("#field-party-receipts-body");
  if (!body) return;
  const summary = $("#field-party-receipts-summary");
  const receiptRows = (rows || []).filter((row) => row.nombre || Number(row.totalCuota || 0) || Number(row.netoInformado || 0));
  if (summary) {
    const landlords = receiptRows.filter((row) => String(row.tipo || "").toUpperCase() === "ARRENDADOR").length;
    const tenants = receiptRows.filter((row) => String(row.tipo || "").toUpperCase() === "ARRENDATARIO").length;
    summary.textContent = receiptRows.length
      ? `${landlords} arrendador/es - ${tenants} arrendatario/s`
      : "Sin partes para recibo individual";
  }
  body.innerHTML = receiptRows.length
    ? receiptRows.map((row) => {
        const result = fieldLeaseMiniLedgerNet(row);
        const role = String(row.tipo || "").toUpperCase() === "ARRENDATARIO" ? "Arrendatario" : "Arrendador";
        return `<tr>
          <td>${escapeHtml(role)}</td>
          <td>${escapeHtml(row.nombre || "-")}</td>
          <td>${plainNumberValue(row.porcentaje || 0)}%</td>
          <td class="amount">${moneyValue(row.facturado || 0)}</td>
          <td class="amount">${moneyValue(row.efectivo || 0)}</td>
          <td class="amount">${moneyValue(row.comision || 0)}</td>
          <td class="amount">${moneyValue(result.neto)}</td>
          <td><button type="button" class="small-button" data-field-party-receipt="${escapeHtml(fieldLeasePartyRowKey(row))}">Recibo individual</button></td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="8">Sin partes cargadas para generar recibos individuales.</td></tr>`;
}

function fieldLeasePartyRowKey(row = {}) {
  return [
    String(row.tipo || "").toUpperCase(),
    String(row.nombre || "").trim().toUpperCase(),
    String(row.cuit || "").replace(/[^\d]/g, "")
  ].join("|");
}

function fieldLeaseMiniLedgerNet(row = {}) {
  const role = String(row.tipo || "").toUpperCase();
  const base = Number(row.totalCuota || 0);
  const commission = Number(row.comision || 0);
  if (role === "ARRENDATARIO") {
    return {
      criterio: commission ? "Comision sumada" : "Sin comision",
      neto: base + commission
    };
  }
  return {
    criterio: commission ? "Comision descontada" : "Sin comision",
    neto: base - commission
  };
}

function fieldLeaseAppliedAmountForBalance(totals = {}, role = "ARRENDADOR") {
  const normalizedRole = String(role || "").toUpperCase();
  const paid = Number(totals.pagado || 0) + Number(totals.pagos || 0) + Number(totals.facturado || 0) + Number(totals.efectivo || 0);
  const commission = Number(totals.comision || 0);
  if (normalizedRole === "ARRENDADOR") return paid - commission;
  return paid + commission;
}

function renderFieldLeaseMiniLedgerRows(rows = []) {
  const body = $("#field-lease-mini-ledger-body");
  if (!body) return;
  body.innerHTML = rows.length
    ? rows.map((row) => {
        const result = fieldLeaseMiniLedgerNet(row);
        return `<tr${String(row.tipo || "").toUpperCase() === "ARRENDADOR" ? ' class="cash-row-soft"' : ""}>
          <td>${escapeHtml(row.nombre || "-")}</td>
          <td>${escapeHtml(fieldContractPartyTypeLabel(row.tipo))}</td>
          <td class="amount">${moneyValue(row.totalCuota || 0)}</td>
          <td class="amount">${moneyValue(row.comision || 0)}</td>
          <td>${escapeHtml(result.criterio)}</td>
          <td class="amount">${moneyValue(result.neto)}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="6">Sin cuenta minima calculada. Cargue/seleccione un contrato.</td></tr>`;
}

function fieldLeaseMissingRuleMessage(payload) {
  if (!payload.cotizacionPesos && !payload.totalPesos) {
    return "Falta cargar cotizacion/promedio o una regla fija del contrato.";
  }
  if (!payload.totalPesos) {
    return "El promedio esta cargado, pero falta una regla de calculo del contrato: hectareas y kg/ha, importe fijo o porcentaje. Selecciona/guarda el contrato y verifica la parte facturada o efectivo.";
  }
  return "";
}

function resetFieldLeaseForm() {
  $("#field-lease-form")?.reset();
  state.fieldLeaseAgendaDue = null;
  if ($("#field-lease-id")) $("#field-lease-id").value = "";
  const today = new Date().toISOString().slice(0, 10);
  $("#field-lease-date").value = today;
  $("#field-lease-due-date").value = today;
  if ($("#field-payment-date")) $("#field-payment-date").value = today;
  $("#field-lease-currency").value = "ARS";
  $("#field-lease-unit").value = "KG";
  if ($("#field-payment-commission-mode")) $("#field-payment-commission-mode").value = "NO_APLICA";
  if ($("#field-payment-commission-bucket")) $("#field-payment-commission-bucket").value = "GENERAL";
  if ($("#field-payment-commission-party")) $("#field-payment-commission-party").value = "ARRENDATARIO";
  if ($("#field-payment-commission-status")) $("#field-payment-commission-status").value = "PENDIENTE";
  if ($("#field-payment-party-simple")) $("#field-payment-party-simple").value = "ARRENDADOR";
  if ($("#field-payment-concept-simple")) $("#field-payment-concept-simple").value = "PAGO_CUOTA";
  state.fieldQuoteRows = [];
  state.editingFieldQuoteId = "";
  state.fieldLeasePaymentRows = [];
  state.fieldLeaseAdjustmentRows = [];
  state.fieldLeasePaymentPresetRows = [];
  state.fieldLeaseProductQuoteRows = [];
  state.fieldLeaseLineQuoteRows = [];
  fieldLeaseManualProductQuoteKeys = new Set();
  renderFieldQuoteRows();
  renderFieldLeaseLineQuoteRows({}, true);
  renderFieldLeasePaymentPresetRows({});
  renderFieldLeasePaymentRows(0);
  renderFieldLeaseAdjustmentRows();
  updateFieldLeasePreview();
  setFieldLeaseMessage("");
}

function fieldLeasePaymentsTotal() {
  return (state.fieldLeasePaymentRows || []).reduce((sum, item) => sum + parseMoneyInput(item.importe || 0), 0);
}

function isFieldLeaseCommissionPayment(item) {
  const concept = String(item?.concepto || "").toUpperCase();
  return concept === "COMISION_COBRADA" || concept === "COMISION_DESCONTADA";
}

function isFieldLeaseSettledPayment(item) {
  const status = String(item?.estado || "").toUpperCase();
  return status !== "PENDIENTE" && status !== "ANULADO";
}

function fieldLeasePaymentTotals() {
  return (state.fieldLeasePaymentRows || []).reduce((acc, item) => {
    const amount = parseMoneyInput(item.importe || 0);
    acc.aplicado += amount;
    if (isFieldLeaseCommissionPayment(item)) acc.comision += amount;
    else acc.pagado += amount;
    return acc;
  }, { pagado: 0, comision: 0, aplicado: 0 });
}

function fieldLeaseHistoryAppliedAmount(item = {}) {
  const totals = (item.pagos || []).reduce((acc, payment) => {
    if (!isFieldLeaseSettledPayment(payment)) return acc;
    const amount = parseMoneyInput(payment.importe || 0);
    if (isFieldLeaseCommissionPayment(payment)) {
      acc.comision += amount;
      return acc;
    }
    const party = String(payment.parte || "").toUpperCase();
    if (party === "ARRENDADOR") acc.arrendador += amount;
    else if (party === "ARRENDATARIO") acc.arrendatario += amount;
    else acc.general += amount;
    return acc;
  }, { arrendador: 0, arrendatario: 0, general: 0, comision: 0 });
  const cuotaAplicada = Math.max(totals.arrendador, totals.arrendatario, totals.general);
  return cuotaAplicada + totals.comision;
}

function syncFieldPaymentCommissionShortcut(source = "") {
  const add = $("#field-payment-commission-add");
  const deduct = $("#field-payment-commission-deduct");
  const concept = $("#field-payment-concept");
  const party = $("#field-payment-party");
  const application = $("#field-payment-commission-application");
  const status = $("#field-payment-status");
  if (!add || !deduct) return;
  if (source === "ADD" && add.checked) {
    deduct.checked = false;
    if (concept) concept.value = "COMISION_COBRADA";
    if (party) party.value = "ARRENDATARIO";
    if (application) application.value = "SUMA_PAGADOR";
    if (status) status.value = "PENDIENTE";
  }
  if (source === "DEDUCT" && deduct.checked) {
    add.checked = false;
    if (concept) concept.value = "COMISION_DESCONTADA";
    if (party) party.value = "ARRENDADOR";
    if (application) application.value = "DESCUENTA_COBRADOR";
    if (status) status.value = "DESCONTADA";
  }
  if (!add.checked && !deduct.checked && application && application.value !== "FACTURA_APARTE") {
    application.value = "NO_APLICA";
  }
}

function syncFieldPaymentCommissionMode() {
  const mode = $("#field-payment-commission-mode")?.value || "NO_APLICA";
  const status = $("#field-payment-commission-status");
  const party = $("#field-payment-commission-party");
  if (!status) return;
  if (mode === "ARRENDADOR_DESCUENTA") status.value = "DESCONTADA";
  else if (mode === "FACTURA_APARTE") status.value = "FACTURADA";
  else if (mode === "ARRENDATARIO_PAGA") status.value = "PENDIENTE";
  if (party && mode === "ARRENDADOR_DESCUENTA") party.value = "ARRENDADOR";
  if (party && mode === "ARRENDATARIO_PAGA") party.value = "ARRENDATARIO";
}

function setFieldLeaseManualCommissionDisabled(disabled) {
  [
    "#field-payment-commission-mode",
    "#field-payment-commission-amount",
    "#field-payment-commission-bucket",
    "#field-payment-commission-party",
    "#field-payment-commission-status",
    "#field-payment-commission-reference"
  ].forEach((selector) => {
    const node = $(selector);
    if (node) node.disabled = Boolean(disabled);
  });
  const button = $("#field-payment-commission-register");
  if (button) {
    button.disabled = Boolean(disabled);
    button.textContent = disabled ? "Se registra desde el tilde" : "Registrar comision manual";
  }
}

function syncFieldLeaseManualCommissionPreview(selected = selectedFieldLeasePresetPayments()) {
  const note = $("#field-payment-commission-helper");
  const commissionRows = (selected || []).filter((item) => isFieldLeaseCommissionPayment(item));
  if (!commissionRows.length) {
    if (note?.dataset.preview === "1") {
      if ($("#field-payment-commission-mode")) $("#field-payment-commission-mode").value = "NO_APLICA";
      if ($("#field-payment-commission-amount")) $("#field-payment-commission-amount").value = "";
      if ($("#field-payment-commission-bucket")) $("#field-payment-commission-bucket").value = "GENERAL";
      if ($("#field-payment-commission-party")) $("#field-payment-commission-party").value = "ARRENDATARIO";
      if ($("#field-payment-commission-status")) $("#field-payment-commission-status").value = "PENDIENTE";
      if ($("#field-payment-commission-reference")) $("#field-payment-commission-reference").value = "";
    }
    if (note) {
      note.dataset.preview = "0";
      note.textContent = "Use este bloque solo para cargar una comision adicional/manual que no este en el listado de tilde.";
    }
    setFieldLeaseManualCommissionDisabled(false);
    return;
  }
  const total = commissionRows.reduce((sum, item) => sum + parseMoneyInput(item.importe || 0), 0);
  const first = commissionRows[0];
  const application = String(first.aplicacionComision || "").toUpperCase();
  const mode = application === "DESCUENTA_COBRADOR"
    ? "ARRENDADOR_DESCUENTA"
    : application === "FACTURA_APARTE"
      ? "FACTURA_APARTE"
      : "ARRENDATARIO_PAGA";
  if ($("#field-payment-commission-mode")) $("#field-payment-commission-mode").value = commissionRows.length === 1 ? mode : "NO_APLICA";
  if ($("#field-payment-commission-amount")) setMoneyInput("#field-payment-commission-amount", total);
  if ($("#field-payment-commission-bucket")) $("#field-payment-commission-bucket").value = commissionRows.length === 1 ? (first.comisionTipo || "GENERAL") : "GENERAL";
  if ($("#field-payment-commission-party")) $("#field-payment-commission-party").value = commissionRows.length === 1 ? (first.parte || "ARRENDATARIO") : "ARRENDATARIO";
  if ($("#field-payment-commission-status")) $("#field-payment-commission-status").value = commissionRows.length === 1 ? (first.estado || "PENDIENTE") : "PENDIENTE";
  if ($("#field-payment-commission-reference")) {
    $("#field-payment-commission-reference").value = commissionRows.length === 1
      ? (first.referencia || first.etiqueta || "")
      : `${commissionRows.length} comisiones seleccionadas`;
  }
  if (note) {
    note.dataset.preview = "1";
    note.textContent = "La comision marcada arriba se registra con Registrar seleccionados. Este bloque queda como vista previa para no duplicarla.";
  }
  setFieldLeaseManualCommissionDisabled(true);
}

function fieldLeasePaymentBalanceBase(totalDue = fieldLeaseCurrentInput().totalConComision) {
  return Number(totalDue || 0);
}

function fieldLeasePaymentConceptLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "PAGO_FACTURADO") return "Pago facturado / contrato";
  if (key === "PAGO_EFECTIVO") return "Pago efectivo";
  if (key === "COMISION_COBRADA") return "Comision cobrada";
  if (key === "COMISION_DESCONTADA") return "Comision descontada";
  if (key === "OTRO") return "Otro ajuste";
  return "Pago de cuota";
}

function fieldLeasePaymentPartyLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "ARRENDADOR") return "Arrendador";
  if (key === "ARRENDATARIO") return "Arrendatario";
  if (key === "AMBAS") return "Ambas partes";
  return "General";
}

function fieldLeaseCommissionApplicationLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "SUMA_PAGADOR") return "Se suma al que paga";
  if (key === "DESCUENTA_COBRADOR") return "Se descuenta al que cobra";
  if (key === "FACTURA_APARTE") return "Factura aparte";
  return "No aplica";
}

function fieldLeaseCommissionBucketLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "FACTURADO") return "sobre facturado";
  if (key === "EFECTIVO") return "sobre efectivo";
  return "general";
}

function fieldLeasePaymentCommissionDetail(value) {
  const key = String(value || "").toUpperCase();
  if (key === "SUMA_PAGADOR") return "Comision sumada";
  if (key === "DESCUENTA_COBRADOR") return "Comision descontada";
  if (key === "FACTURA_APARTE") return "Comision facturada aparte";
  return "-";
}

function fieldLeasePaymentCommissionFullDetail(item = {}) {
  const base = fieldLeasePaymentCommissionDetail(item.aplicacionComision);
  if (!isFieldLeaseCommissionPayment(item)) return base;
  return `${base} - ${fieldLeaseCommissionBucketLabel(item.comisionTipo)}`;
}

function fieldLeasePaymentStatusLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "FACTURADA") return "Facturada";
  if (key === "PAGADA") return "Pagada";
  if (key === "DESCONTADA") return "Descontada";
  if (key === "INFORMADA") return "Informada";
  return "Pendiente";
}

function fieldLeasePaymentAppliesToParty(item, party) {
  const itemParty = String(item?.parte || "GENERAL").toUpperCase();
  return itemParty === "GENERAL" || itemParty === "AMBAS" || itemParty === party;
}

function fieldLeasePaymentMatchesPartyRow(payment = {}, row = {}) {
  if (!fieldLeasePaymentAppliesToParty(payment, String(row.tipo || "").toUpperCase())) return false;
  const rowKey = fieldLeasePartyRowKey(row);
  if (payment.partyKey && String(payment.partyKey) === rowKey) return true;
  const reference = String(payment.referencia || "").toUpperCase();
  const name = String(row.nombre || "").trim().toUpperCase();
  return !!name && reference.includes(name);
}

function fieldLeasePartySummary(rows, baseTotal, party) {
  return (rows || []).reduce((acc, item) => {
    if (!fieldLeasePaymentAppliesToParty(item, party)) return acc;
    const amount = parseMoneyInput(item.importe || 0);
    const application = String(item.aplicacionComision || "NO_APLICA").toUpperCase();
    if (isFieldLeaseCommissionPayment(item)) {
      if (application === "DESCUENTA_COBRADOR" && party === "ARRENDADOR") acc.comisionDescontada += amount;
      else if (application === "SUMA_PAGADOR" && party === "ARRENDATARIO") acc.comisionSumada += amount;
      else if (application === "FACTURA_APARTE") acc.comisionFacturaAparte += amount;
      else acc.comisionInformada += amount;
    } else {
      acc.pagos += amount;
    }
    return acc;
  }, {
    base: Number(baseTotal || 0),
    pagos: 0,
    comisionSumada: 0,
    comisionDescontada: 0,
    comisionFacturaAparte: 0,
    comisionInformada: 0
  });
}

function fieldLeaseAdjustmentAllocationValue(row = {}, part = "TOTAL") {
  const key = String(part || "TOTAL").toUpperCase();
  if (key === "FACTURADO") return Number(row.facturado || 0);
  if (key === "EFECTIVO") return Number(row.efectivo || 0);
  return Number(row.totalCuota || 0);
}

function fieldLeaseAdjustmentPaymentPresets(calc = fieldLeaseCurrentInput()) {
  const rows = Array.isArray(calc.distribucionPartes) ? calc.distribucionPartes : [];
  const adjustments = Array.isArray(calc.ajustes) ? calc.ajustes : [];
  if (!rows.length || !adjustments.length) return [];
  const presets = [];
  adjustments.forEach((adjustment, adjustmentIndex) => {
    const status = String(adjustment.estado || "PENDIENTE").toUpperCase();
    if (status !== "PENDIENTE") return;
    const quotaDiff = parseMoneyInput(adjustment.diferencia || 0);
    const commissionDiff = parseMoneyInput(adjustment.diferenciaComision || 0);
    if (!quotaDiff && !commissionDiff) return;
    const part = String(adjustment.parte || "TOTAL").toUpperCase();
    const totalBase = rows.reduce((sum, row) => sum + fieldLeaseAdjustmentAllocationValue(row, part), 0);
    rows.forEach((row, rowIndex) => {
      const role = String(row.tipo || "").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR";
      const name = row.nombre || fieldLeasePaymentPartyLabel(role);
      const partyKey = fieldLeasePartyRowKey(row);
      const factor = totalBase ? fieldLeaseAdjustmentAllocationValue(row, part) / totalBase : 1 / rows.length;
      const quotaAmount = Math.abs(quotaDiff * factor);
      const commissionAmount = Math.abs(commissionDiff * factor);
      const adjustmentRef = [adjustment.motivo || "Reajuste", adjustment.referencia || ""].filter(Boolean).join(" - ");
      const adjustmentId = adjustment.id || `AJUSTE-${adjustmentIndex}`;
      if (quotaAmount > 0.01) {
        presets.push({
          id: `AJUSTE-CUOTA-${adjustmentId}-${partyKey || rowIndex}`,
          partyKey,
          concepto: "OTRO",
          parte: role,
          aplicacionComision: "NO_APLICA",
          estado: "PAGADA",
          medio: quotaDiff >= 0 ? (role === "ARRENDATARIO" ? "Transferencia" : "Ajuste") : "Ajuste",
          referencia: `${name} - ${adjustmentRef}`,
          importe: quotaAmount,
          comisionTipo: "",
          etiqueta: `${quotaDiff >= 0 ? "Diferencia de cuota" : "Descuento de cuota"} - ${name}`,
          detalle: `${fieldLeaseAdjustmentPartLabel(part)} por pago fuera de termino`
        });
      }
      if (commissionAmount > 0.01) {
        presets.push({
          id: `AJUSTE-COMISION-${adjustmentId}-${partyKey || rowIndex}`,
          partyKey,
          concepto: role === "ARRENDADOR" ? "COMISION_DESCONTADA" : "COMISION_COBRADA",
          parte: role,
          aplicacionComision: role === "ARRENDADOR" ? "DESCUENTA_COBRADOR" : "SUMA_PAGADOR",
          estado: role === "ARRENDADOR" ? "DESCONTADA" : "PENDIENTE",
          medio: role === "ARRENDADOR" ? "Descuento" : "Comision",
          referencia: `${name} - Diferencia comision - ${adjustmentRef}`,
          importe: commissionAmount,
          comisionTipo: part === "EFECTIVO" ? "EFECTIVO" : part === "FACTURADO" ? "FACTURADO" : "GENERAL",
          etiqueta: `${commissionDiff >= 0 ? "Diferencia de comision" : "Reduccion de comision"} - ${name}`,
          detalle: role === "ARRENDADOR" ? "Ajuste de comision a descontar" : "Ajuste de comision a cobrar"
        });
      }
    });
  });
  return presets;
}

function fieldLeaseQuickPaymentPresets(calc = fieldLeaseCurrentInput()) {
  const rows = Array.isArray(calc.distribucionPartes) ? calc.distribucionPartes : [];
  const regularPresets = rows.flatMap((row, index) => {
    const role = String(row.tipo || "").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR";
    const name = row.nombre || fieldLeasePaymentPartyLabel(role);
    const result = fieldLeaseMiniLedgerNet(row);
    const baseRef = name;
    const partyKey = fieldLeasePartyRowKey(row);
    const presets = [];
    if (Number(row.facturado || 0)) {
      presets.push({
        id: `FACTURADO-${partyKey || index}`,
        partyKey,
        concepto: "PAGO_FACTURADO",
        parte: role,
        aplicacionComision: "NO_APLICA",
        estado: "PAGADA",
        medio: "Transferencia",
        referencia: baseRef,
        importe: Number(row.facturado || 0),
        etiqueta: `Facturado / contrato - ${name}`,
        detalle: role === "ARRENDATARIO" ? "Transferencia del arrendatario por contrato" : "Transferencia al arrendador por contrato"
      });
    }
    if (Number(row.efectivo || 0)) {
      presets.push({
        id: `EFECTIVO-${partyKey || index}`,
        partyKey,
        concepto: "PAGO_EFECTIVO",
        parte: role,
        aplicacionComision: "NO_APLICA",
        estado: "PAGADA",
        medio: "Efectivo",
        referencia: baseRef,
        importe: Number(row.efectivo || 0),
        etiqueta: `Efectivo - ${name}`,
        detalle: role === "ARRENDATARIO" ? "Efectivo entregado por el arrendatario" : "Efectivo a pagar al arrendador"
      });
    }
    [
      ["GENERAL", "Comision general", Number(row.comisionGeneral || 0)],
      ["FACTURADO", "Comision sobre facturado", Number(row.comisionFacturado || 0)],
      ["EFECTIVO", "Comision sobre efectivo", Number(row.comisionEfectivo || 0)]
    ].forEach(([bucket, label, amount]) => {
      if (!amount) return;
      presets.push({
        id: `COMISION-${bucket}-${partyKey || index}`,
        partyKey,
        concepto: role === "ARRENDADOR" ? "COMISION_DESCONTADA" : "COMISION_COBRADA",
        parte: role,
        aplicacionComision: role === "ARRENDADOR" ? "DESCUENTA_COBRADOR" : "SUMA_PAGADOR",
      estado: role === "ARRENDADOR" ? "DESCONTADA" : "PENDIENTE",
      medio: role === "ARRENDADOR" ? "Descuento" : "Comision",
      referencia: `${baseRef} - ${label}`,
      importe: amount,
      comisionTipo: bucket,
      etiqueta: role === "ARRENDADOR" ? `${label} descontada - ${name}` : `${label} a cobrar - ${name}`,
      detalle: role === "ARRENDADOR" ? "Se descuenta al arrendador que cobra" : "Se suma al arrendatario que paga"
    });
    });
    return presets;
  });
  return regularPresets.concat(fieldLeaseAdjustmentPaymentPresets(calc));
}

function fieldLeasePaymentEquivalentToPreset(payment = {}, preset = {}) {
  if (payment.sourcePresetId && String(payment.sourcePresetId) === String(preset.id)) return true;
  const sameConcept = String(payment.concepto || "").toUpperCase() === String(preset.concepto || "").toUpperCase();
  const sameParty = String(payment.parte || "").toUpperCase() === String(preset.parte || "").toUpperCase();
  const sameApplication = String(payment.aplicacionComision || "NO_APLICA").toUpperCase() === String(preset.aplicacionComision || "NO_APLICA").toUpperCase();
  const sameCommissionType = String(payment.comisionTipo || "GENERAL").toUpperCase() === String(preset.comisionTipo || "GENERAL").toUpperCase();
  const sameAmount = Math.abs(parseMoneyInput(payment.importe || 0) - parseMoneyInput(preset.importe || 0)) < 0.01;
  const samePartyKey = preset.partyKey && payment.partyKey && String(payment.partyKey) === String(preset.partyKey);
  const referenceMatch = preset.referencia && String(payment.referencia || "").toUpperCase().includes(String(preset.referencia).toUpperCase());
  const directTenantMatch = String(preset.parte || "").toUpperCase() === "ARRENDATARIO" && !preset.partyKey;
  const looseTenantMatch = String(preset.parte || "").toUpperCase() === "ARRENDATARIO" && !payment.partyKey;
  if (sameConcept && sameParty && sameApplication && sameCommissionType && sameAmount && (directTenantMatch || looseTenantMatch)) return true;
  return sameConcept && sameParty && sameApplication && sameCommissionType && sameAmount && (samePartyKey || referenceMatch);
}

function filterRegisteredFieldLeasePresets(presets = []) {
  const payments = state.fieldLeasePaymentRows || [];
  return presets.filter((preset) => !payments.some((payment) => fieldLeasePaymentEquivalentToPreset(payment, preset)));
}

function renderFieldLeasePaymentPresetRows(calc = fieldLeaseCurrentInput()) {
  const body = $("#field-payment-preset-body");
  if (!body) return;
  let presets = [];
  try {
    presets = filterRegisteredFieldLeasePresets(fieldLeaseQuickPaymentPresets(calc));
  } catch (error) {
    presets = [];
  }
  state.fieldLeasePaymentPresetRows = presets;
  if ($("#field-payment-preset-summary")) {
    $("#field-payment-preset-summary").textContent = presets.length
      ? `${presets.length} item/s disponibles para registrar`
      : "Sin items disponibles";
  }
  body.innerHTML = presets.length
    ? presets.map((item, index) => `<tr>
        <td><input type="checkbox" data-field-payment-preset="${index}"></td>
        <td>${escapeHtml(item.etiqueta)}</td>
        <td>${escapeHtml(fieldLeasePaymentPartyLabel(item.parte))}</td>
        <td>${escapeHtml(item.detalle || "-")}</td>
        <td class="amount">${moneyValue(item.importe || 0)}</td>
      </tr>`).join("")
    : `<tr><td colspan="5">Complete o actualice el calculo para ver los items de pago disponibles.</td></tr>`;
  updateSelectedFieldLeasePresetPaymentAmount();
}

function selectedFieldLeasePresetPayments() {
  return Array.from(document.querySelectorAll("[data-field-payment-preset]:checked"))
    .map((input) => state.fieldLeasePaymentPresetRows[Number(input.dataset.fieldPaymentPreset)])
    .filter(Boolean);
}

function updateSelectedFieldLeasePresetPaymentAmount() {
  const selected = selectedFieldLeasePresetPayments();
  const total = selected.reduce((sum, preset) => sum + parseMoneyInput(preset.importe || 0), 0);
  if ($("#field-payment-amount")) {
    setMoneyInput("#field-payment-amount", total);
  }
  if ($("#field-payment-preset-summary")) {
    $("#field-payment-preset-summary").textContent = selected.length
      ? `${selected.length} item/s seleccionados - ${moneyValue(total)}`
      : (state.fieldLeasePaymentPresetRows || []).length
        ? `${state.fieldLeasePaymentPresetRows.length} item/s disponibles para registrar`
        : "Sin items disponibles";
  }
  syncFieldLeaseManualCommissionPreview(selected);
}

function addSelectedFieldLeasePresetPayments() {
  const selected = selectedFieldLeasePresetPayments();
  if (!selected.length) {
    setFieldLeaseMessage("Tilde al menos un item para registrar.", "error");
    return;
  }
  const date = $("#field-payment-date")?.value || new Date().toISOString().slice(0, 10);
  const defaultMethod = $("#field-payment-method")?.value || "Transferencia";
  const detail = String($("#field-payment-reference")?.value || "").trim();
  selected.forEach((preset) => {
    const isCommission = isFieldLeaseCommissionPayment(preset);
    state.fieldLeasePaymentRows.push({
      id: `${isCommission ? "COMISION" : "PAGO"}-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      sourcePresetId: preset.id,
      partyKey: preset.partyKey || "",
      fecha: date,
      concepto: preset.concepto,
      parte: preset.parte,
      aplicacionComision: preset.aplicacionComision,
      estado: preset.estado,
      medio: preset.medio || defaultMethod,
      referencia: [preset.referencia, detail].filter(Boolean).join(" - "),
      importe: preset.importe,
      comisionTipo: preset.comisionTipo || ""
    });
  });
  if ($("#field-payment-amount")) $("#field-payment-amount").value = "";
  renderFieldLeasePaymentRows(fieldLeaseCurrentInput().totalConComision);
  renderFieldLeasePaymentPresetRows(fieldLeaseCurrentInput());
  setFieldLeaseMessage("Items seleccionados registrados. Revise el detalle y guarde el calculo.", "ok");
}

function renderFieldLeasePaymentRows(totalDue = fieldLeaseCurrentInput().totalConComision) {
  const body = $("#field-payment-body");
  if (!body) return;
  const rows = state.fieldLeasePaymentRows || [];
  body.innerHTML = rows.length
    ? rows.map((item) => `<tr>
        <td>${escapeHtml(formatDisplayDate(parseAnyLocalDate(item.fecha)) || item.fecha || "-")}</td>
        <td>${escapeHtml(fieldLeasePaymentConceptLabel(item.concepto))}</td>
        <td>${escapeHtml(fieldLeasePaymentPartyLabel(item.parte))}</td>
        <td>${escapeHtml(fieldLeasePaymentCommissionFullDetail(item))}</td>
        <td>${escapeHtml(fieldLeasePaymentStatusLabel(item.estado))}</td>
        <td>${escapeHtml(item.medio || "-")}</td>
        <td>${escapeHtml(item.referencia || "-")}</td>
        <td class="amount">${moneyValue(item.importe || 0)}</td>
        <td><button type="button" class="small-button danger-button" data-field-payment-remove="${escapeHtml(item.id)}">Quitar</button></td>
      </tr>`).join("")
    : `<tr><td colspan="9">Sin pagos registrados para esta cuota.</td></tr>`;
  const totals = fieldLeasePaymentTotals();
  const balance = fieldLeasePaymentBalanceBase(totalDue) - totals.aplicado;
  if ($("#field-payment-paid")) $("#field-payment-paid").textContent = moneyValue(totals.pagado);
  if ($("#field-payment-commission")) $("#field-payment-commission").textContent = moneyValue(totals.comision);
  if ($("#field-payment-balance")) $("#field-payment-balance").textContent = moneyValue(balance);
}

function fieldLeaseAdjustmentPartLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "EFECTIVO") return "Efectivo";
  if (key === "TOTAL") return "Total cuota";
  return "Facturado / contrato";
}

function fieldLeaseAdjustmentStatusLabel(value) {
  const key = String(value || "").toUpperCase();
  if (key === "PAGADO") return "Pagado";
  if (key === "COMPENSADO") return "Compensado";
  if (key === "INFORMATIVO") return "Informativo";
  return "Pendiente";
}

function syncFieldLeaseAdjustmentDifference() {
  const originalAmount = parseMoneyInput($("#field-adjustment-original-amount")?.value || 0);
  const newAmount = parseMoneyInput($("#field-adjustment-new-amount")?.value || 0);
  const diffInput = $("#field-adjustment-difference");
  if (diffInput && originalAmount && newAmount) setMoneyInput("#field-adjustment-difference", newAmount - originalAmount);
  const originalCommission = parseMoneyInput($("#field-adjustment-original-commission")?.value || 0);
  const newCommission = parseMoneyInput($("#field-adjustment-new-commission")?.value || 0);
  const commissionDiffInput = $("#field-adjustment-commission-difference");
  if (commissionDiffInput && originalCommission && newCommission) setMoneyInput("#field-adjustment-commission-difference", newCommission - originalCommission);
}

function renderFieldLeaseAdjustmentRows() {
  const body = $("#field-adjustment-body");
  if (!body) return;
  const rows = state.fieldLeaseAdjustmentRows || [];
  if ($("#field-adjustment-summary")) {
    const totalDiff = rows.reduce((sum, item) => sum + parseMoneyInput(item.diferencia || 0), 0);
    const totalCommissionDiff = rows.reduce((sum, item) => sum + parseMoneyInput(item.diferenciaComision || 0), 0);
    $("#field-adjustment-summary").textContent = rows.length
      ? `${rows.length} ajuste/s - diferencia cuota ${moneyValue(totalDiff)} - diferencia comision ${moneyValue(totalCommissionDiff)}`
      : "Sin ajustes cargados";
  }
  body.innerHTML = rows.length
    ? rows.map((item) => `<tr>
        <td>${escapeHtml(formatDisplayDate(parseAnyLocalDate(item.fecha)) || item.fecha || "-")}</td>
        <td>${escapeHtml(fieldLeaseAdjustmentPartLabel(item.parte))}</td>
        <td>${escapeHtml(item.motivo || "-")}</td>
        <td class="amount">${moneyValue(item.promedioOriginal || 0)}</td>
        <td class="amount">${moneyValue(item.promedioNuevo || 0)}</td>
        <td class="amount">${moneyValue(item.importeOriginal || 0)}</td>
        <td class="amount">${moneyValue(item.importeReajustado || 0)}</td>
        <td class="amount">${moneyValue(item.diferencia || 0)}</td>
        <td class="amount">${moneyValue(item.comisionOriginal || 0)}</td>
        <td class="amount">${moneyValue(item.comisionReajustada || 0)}</td>
        <td class="amount">${moneyValue(item.diferenciaComision || 0)}</td>
        <td>${escapeHtml(fieldLeaseAdjustmentStatusLabel(item.estado))}</td>
        <td><button type="button" class="small-button danger-button" data-field-adjustment-remove="${escapeHtml(item.id)}">Quitar</button></td>
      </tr>`).join("")
    : `<tr><td colspan="13">Sin ajustes o reliquidaciones para esta cuota.</td></tr>`;
}

function addFieldLeaseAdjustmentRow() {
  const originalAmount = parseMoneyInput($("#field-adjustment-original-amount")?.value || 0);
  const newAmount = parseMoneyInput($("#field-adjustment-new-amount")?.value || 0);
  const manualDiff = parseMoneyInput($("#field-adjustment-difference")?.value || 0);
  const difference = manualDiff || (newAmount || originalAmount ? newAmount - originalAmount : 0);
  const originalCommission = parseMoneyInput($("#field-adjustment-original-commission")?.value || 0);
  const newCommission = parseMoneyInput($("#field-adjustment-new-commission")?.value || 0);
  const manualCommissionDiff = parseMoneyInput($("#field-adjustment-commission-difference")?.value || 0);
  const commissionDifference = manualCommissionDiff || (newCommission || originalCommission ? newCommission - originalCommission : 0);
  const reason = String($("#field-adjustment-reason")?.value || "").trim();
  if (!reason && !difference && !originalAmount && !newAmount && !originalCommission && !newCommission && !commissionDifference) {
    setFieldLeaseMessage("Cargue al menos un motivo o importes para registrar el ajuste.", "error");
    return;
  }
  state.fieldLeaseAdjustmentRows.push({
    id: `AJUSTE-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    fecha: $("#field-adjustment-date")?.value || new Date().toISOString().slice(0, 10),
    parte: $("#field-adjustment-part")?.value || "FACTURADO",
    motivo: reason || "Reajuste posterior de cuota",
    referencia: $("#field-adjustment-reference")?.value || "",
    promedioOriginal: parseMoneyInput($("#field-adjustment-original-quote")?.value || 0),
    promedioNuevo: parseMoneyInput($("#field-adjustment-new-quote")?.value || 0),
    importeOriginal: originalAmount,
    importeReajustado: newAmount,
    diferencia: difference,
    comisionOriginal: originalCommission,
    comisionReajustada: newCommission,
    diferenciaComision: commissionDifference,
    estado: $("#field-adjustment-status")?.value || "PENDIENTE",
    observaciones: $("#field-adjustment-notes")?.value || ""
  });
  ["#field-adjustment-reason", "#field-adjustment-reference", "#field-adjustment-original-quote", "#field-adjustment-new-quote", "#field-adjustment-original-amount", "#field-adjustment-new-amount", "#field-adjustment-difference", "#field-adjustment-original-commission", "#field-adjustment-new-commission", "#field-adjustment-commission-difference", "#field-adjustment-notes"].forEach((selector) => {
    const node = $(selector);
    if (node) node.value = "";
  });
  if ($("#field-adjustment-status")) $("#field-adjustment-status").value = "PENDIENTE";
  renderFieldLeaseAdjustmentRows();
  setFieldLeaseMessage("Ajuste agregado. Guarde el calculo para conservarlo.", "ok");
}

function addFieldLeasePaymentRow() {
  const amount = parseMoneyInput($("#field-payment-amount")?.value || 0);
  if (!amount) {
    setFieldLeaseMessage("Cargue un importe para registrar el pago de la cuota.", "error");
    return;
  }
  state.fieldLeasePaymentRows.push({
    id: `PAGO-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    fecha: $("#field-payment-date")?.value || new Date().toISOString().slice(0, 10),
    concepto: $("#field-payment-concept-simple")?.value || $("#field-payment-concept")?.value || "PAGO_CUOTA",
    parte: $("#field-payment-party-simple")?.value || $("#field-payment-party")?.value || "GENERAL",
    aplicacionComision: "NO_APLICA",
    estado: "PAGADA",
    medio: $("#field-payment-method")?.value || "Transferencia",
    referencia: $("#field-payment-reference")?.value || "",
    importe: amount
  });
  $("#field-payment-reference").value = "";
  $("#field-payment-amount").value = "";
  updateFieldLeasePreview();
  setFieldLeaseMessage("");
}

function addFieldLeaseCommissionRow() {
  const mode = $("#field-payment-commission-mode")?.value || "NO_APLICA";
  const amount = parseMoneyInput($("#field-payment-commission-amount")?.value || 0);
  if (mode === "NO_APLICA") {
    setFieldLeaseMessage("Seleccione como corresponde registrar la comision.", "error");
    return;
  }
  if (!amount) {
    setFieldLeaseMessage("Cargue el importe de la comision.", "error");
    return;
  }
  const isTenantPays = mode === "ARRENDATARIO_PAGA";
  const isLandlordDeduct = mode === "ARRENDADOR_DESCUENTA";
  const isInvoiceApart = mode === "FACTURA_APARTE";
  const selectedParty = $("#field-payment-commission-party")?.value || (isLandlordDeduct ? "ARRENDADOR" : "ARRENDATARIO");
  const commissionType = $("#field-payment-commission-bucket")?.value || "GENERAL";
  const statusField = $("#field-payment-commission-status");
  const status = statusField?.value || (isLandlordDeduct ? "DESCONTADA" : "PENDIENTE");
  const finalParty = isLandlordDeduct ? "ARRENDADOR" : isTenantPays ? "ARRENDATARIO" : selectedParty;
  const finalApplication = isLandlordDeduct ? "DESCUENTA_COBRADOR" : isInvoiceApart ? "FACTURA_APARTE" : "SUMA_PAGADOR";
  state.fieldLeasePaymentRows.push({
    id: `COMISION-CAMPO-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    fecha: $("#field-payment-date")?.value || new Date().toISOString().slice(0, 10),
    concepto: isLandlordDeduct ? "COMISION_DESCONTADA" : "COMISION_COBRADA",
    parte: finalParty,
    aplicacionComision: finalApplication,
    estado: status,
    medio: isLandlordDeduct ? "Descuento" : isInvoiceApart ? "Factura comision" : "Comision",
    referencia: [
      $("#field-payment-commission-reference")?.value || "",
      fieldLeaseCommissionBucketLabel(commissionType)
    ].filter(Boolean).join(" - "),
    importe: amount,
    comisionTipo: commissionType
  });
  if ($("#field-payment-commission-reference")) $("#field-payment-commission-reference").value = "";
  if ($("#field-payment-commission-amount")) $("#field-payment-commission-amount").value = "";
  if ($("#field-payment-commission-mode")) $("#field-payment-commission-mode").value = "NO_APLICA";
  if ($("#field-payment-commission-bucket")) $("#field-payment-commission-bucket").value = "GENERAL";
  if ($("#field-payment-commission-party")) $("#field-payment-commission-party").value = "ARRENDATARIO";
  if ($("#field-payment-commission-status")) $("#field-payment-commission-status").value = "PENDIENTE";
  updateFieldLeasePreview();
  setFieldLeaseMessage("");
}

function renderFieldLeases() {
  if (!$("#field-lease-body")) return;
  const rows = state.fieldLeases || [];
  $("#field-lease-summary").textContent = rows.length ? `${rows.length} calculo/s guardado/s.` : "Sin calculos cargados.";
  $("#field-lease-body").innerHTML = rows.length
    ? rows.map((item) => `<tr>
        <td>${escapeHtml(item.fecha || "-")}</td>
        <td>${escapeHtml(item.vencimiento || "-")}${item.vencimientoAgenda && item.vencimientoAgenda !== item.vencimiento
          ? `<br><small>Agenda: ${escapeHtml(item.vencimientoAgenda)}</small>` : ""}</td>
        <td>${escapeHtml(item.cliente || "-")}</td>
        <td>${escapeHtml(item.campo || "-")}</td>
        <td>${escapeHtml(item.cereal || "-")}</td>
        <td>${plainNumberValue(item.hectareas)}</td>
        <td>${moneyValue(item.totalConComision || item.totalPesos)}</td>
        <td>${moneyValue(fieldLeaseHistoryAppliedAmount(item))}</td>
        <td><button type="button" class="small-button" data-field-lease-open="${escapeHtml(item.id)}">Abrir</button> <button type="button" class="small-button" data-field-lease-print="${escapeHtml(item.id)}" data-field-lease-audience="GENERAL">Reporte</button> <button type="button" class="small-button" data-field-lease-receipt="${escapeHtml(item.id)}" data-field-lease-receipt-role="ARRENDADOR">Recibo arr.</button> <button type="button" class="small-button" data-field-lease-receipt="${escapeHtml(item.id)}" data-field-lease-receipt-role="ARRENDATARIO">Recibo arrendat.</button> <button type="button" class="small-button danger-button" data-field-lease-delete="${escapeHtml(item.id)}">Eliminar</button></td>
      </tr>${fieldLeaseHistoryPartyReceiptRow(item)}`).join("")
    : `<tr><td colspan="9">Sin calculos de arrendamiento cargados.</td></tr>`;
  updateFieldLeasePreview();
}

function fieldLeaseHistoryPartyReceiptRow(item = {}) {
  const rows = Array.isArray(item.distribucionPartes) ? item.distribucionPartes : [];
  const landlords = rows.filter((row) => String(row.tipo || "").toUpperCase() === "ARRENDADOR" && row.nombre);
  if (landlords.length <= 1) return "";
  const buttons = landlords.map((row) => `<button type="button" class="small-button" data-field-lease-party-receipt="${escapeHtml(item.id)}" data-field-party-key="${escapeHtml(fieldLeasePartyRowKey(row))}">Recibo ${escapeHtml(row.nombre)}</button>`).join(" ");
  return `<tr class="cc-detail-row"><td colspan="9"><strong>Recibos individuales arrendador:</strong> ${buttons}</td></tr>`;
}

function fieldDateValue(value) {
  const date = parseAnyLocalDate(value);
  if (!date || Number.isNaN(date.getTime())) return 0;
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function firstFieldContractValue(contract = {}, keys = []) {
  for (const key of keys) {
    const value = contract[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}

function fieldContractStartValue(contract = {}) {
  return firstFieldContractValue(contract, [
    "inicio",
    "fechaInicio",
    "fechaDesde",
    "vigenciaDesde",
    "vigenciaContratoDesde",
    "vigencia_contrato_desde",
    "vigencia contrato desde",
    "vigencia desde",
    "contratoDesde",
    "periodoDesde",
    "periodo desde",
    "desde",
    "start"
  ]);
}

function fieldContractEndValue(contract = {}) {
  return firstFieldContractValue(contract, [
    "fin",
    "fechaFin",
    "fechaHasta",
    "vigenciaHasta",
    "vigenciaContratoHasta",
    "vigencia_contrato_hasta",
    "vigencia contrato hasta",
    "vigencia hasta",
    "contratoHasta",
    "periodoHasta",
    "periodo hasta",
    "hasta",
    "end"
  ]);
}

function fieldContractFrequencyValue(contract = {}) {
  return firstFieldContractValue(contract, ["frecuencia", "frecuenciaBase", "frecuencia_base", "frecuencia base", "periodicidad", "formaPago", "forma_pago", "forma de pago"]) || "MENSUAL";
}

function fieldContractDueTextValue(contract = {}) {
  return firstFieldContractValue(contract, ["vencimientoHabitual", "vencimiento_habitual", "vencimiento habitual", "vencimientoBase", "vencimiento_base", "diaVencimiento", "dia_vencimiento", "diaVto", "dia_vto", "vencimientoTexto", "vencimiento"]);
}

function fieldContractFrequencyMonths(frequency) {
  const key = normalizeSearch(frequency || "");
  if (key.includes("trimestral")) return 3;
  if (key.includes("cuatrimestral")) return 4;
  if (key.includes("semestral")) return 6;
  if (key.includes("anual") || key.includes("unico")) return 12;
  return 1;
}

function addFieldMonths(date, months) {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  result.setMonth(result.getMonth() + Number(months || 0));
  return result;
}

function nextFieldBusinessDay(date) {
  const result = parseAnyLocalDate(date);
  if (!result) return null;
  const day = result.getDay();
  if (day === 6) result.setDate(result.getDate() + 2);
  if (day === 0) result.setDate(result.getDate() + 1);
  return result;
}

function fieldContractDueDay(contract = {}) {
  const text = String(fieldContractDueTextValue(contract) || "").trim();
  const numbers = text.match(/\d{1,2}/g) || [];
  const firstValid = numbers.map(Number).find((value) => value >= 1 && value <= 31);
  if (firstValid) return firstValid;
  const start = parseAnyLocalDate(fieldContractStartValue(contract));
  return start ? start.getDate() : 1;
}

function fieldContractDueDateForMonth(baseDate, dueDay) {
  const year = baseDate.getFullYear();
  const month = baseDate.getMonth();
  const lastDay = new Date(year, month + 1, 0).getDate();
  return nextFieldBusinessDay(new Date(year, month, Math.min(Math.max(Number(dueDay || 1), 1), lastDay)));
}

function fieldContractLabel(contract = {}) {
  return contract.nombre || [contract.arrendador, contract.arrendatario, contract.campo].filter(Boolean).join(" / ") || "Contrato sin nombre";
}

function normalizeFieldContractForAgenda(contract = {}) {
  return {
    ...contract,
    inicio: fieldContractStartValue(contract),
    fin: fieldContractEndValue(contract),
    frecuencia: fieldContractFrequencyValue(contract),
    vencimientoHabitual: fieldContractDueTextValue(contract)
  };
}

function isFieldContractUsableForAgenda(contract = {}) {
  return Boolean(
    contract
    && (contract.id || contract.nombre || contract.arrendador || contract.arrendatario || contract.campo)
    && (fieldContractStartValue(contract) || fieldContractDueManualRows(contract).length)
  );
}

function fieldContractsForDueAgenda() {
  const map = new Map();
  const add = (contract = {}) => {
    if (!isFieldContractUsableForAgenda(contract)) return;
    const normalized = normalizeFieldContractForAgenda(contract);
    const key = normalized.id || normalizeSearch([normalized.nombre, normalized.arrendador, normalized.arrendatario, normalized.campo].filter(Boolean).join("|"));
    if (!key) return;
    map.set(key, { ...(map.get(key) || {}), ...normalized });
  };
  (state.fieldContracts || []).forEach(add);
  add(state.activeFieldContract || {});
  add(fieldContractPayload());
  return Array.from(map.values());
}

function fieldContractDueManualRows(contract = {}) {
  const rows = Array.isArray(contract.cuotas) ? contract.cuotas.map(normalizeFieldContractInstallment) : [];
  const grouped = new Map();
  rows.forEach((row) => {
    if (!row.vencimiento) return;
    const adjustedDue = nextFieldBusinessDay(row.vencimiento) || row.vencimiento;
    const adjustedDueText = formatDateForInput(adjustedDue) || row.vencimiento;
    const key = `${row.numero || ""}|${adjustedDueText}`;
    const current = grouped.get(key) || {
      contract,
      dueDate: adjustedDueText,
      cuotaNumero: row.numero || "",
      cuotaTipo: "",
      cuotaDetalle: "",
      cuotaManualId: row.id || "",
      source: "MANUAL"
    };
    const typeLabel = fieldContractInstallmentTypeLabel(row.tipo);
    if (!String(current.cuotaTipo || "").includes(typeLabel)) {
      current.cuotaTipo = [current.cuotaTipo, typeLabel].filter(Boolean).join(" / ");
    }
    current.cuotaDetalle = [current.cuotaDetalle, row.detalle].filter(Boolean).join(" - ");
    grouped.set(key, current);
  });
  return Array.from(grouped.values());
}

function fieldContractDueRegularRows(contract = {}) {
  const frequency = fieldContractFrequencyValue(contract);
  const frequencyKey = normalizeSearch(frequency);
  if (frequencyKey.includes("manual")) return [];
  const start = parseAnyLocalDate(fieldContractStartValue(contract));
  const end = parseAnyLocalDate(fieldContractEndValue(contract));
  if (!start) return [];
  const interval = fieldContractFrequencyMonths(frequency);
  const dueDay = fieldContractDueDay(contract);
  const limit = end || addFieldMonths(start, frequencyKey.includes("unico") ? 0 : 24);
  const rows = [];
  let base = new Date(start.getFullYear(), start.getMonth(), 1);
  let number = 1;
  while (base <= limit && number <= 120) {
    const due = fieldContractDueDateForMonth(base, dueDay);
    if (due >= start && due <= limit) {
      rows.push({
        contract,
        dueDate: formatDateForInput(due),
        cuotaNumero: number,
        cuotaTipo: frequencyKey.includes("unico") ? "Unico pago" : fieldContractInstallmentTypeLabel("MIXTA"),
        cuotaDetalle: frequency,
        cuotaManualId: "",
        source: "FRECUENCIA"
      });
    }
    if (frequencyKey.includes("unico")) break;
    base = addFieldMonths(base, interval);
    number += 1;
  }
  return rows;
}

function fieldContractDueRows(contract = {}) {
  const frequencyKey = normalizeSearch(fieldContractFrequencyValue(contract));
  const manualRows = fieldContractDueManualRows(contract);
  const regularRows = fieldContractDueRegularRows(contract);
  if (frequencyKey.includes("manual")) return manualRows;
  const seen = new Set();
  return [...regularRows, ...manualRows].filter((row) => {
    const key = `${formatDateForInput(row.dueDate) || row.dueDate}|${row.cuotaNumero || ""}|${row.cuotaTipo || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function fieldLeaseContractMatchesDue(lease = {}, due = {}) {
  const contract = due.contract || {};
  if (contract.id && lease.contratoId) return String(contract.id) === String(lease.contratoId);
  const sameContract = normalizeSearch(lease.contrato || "") && normalizeSearch(lease.contrato || "") === normalizeSearch(contract.nombre || "");
  const sameFarm = normalizeSearch(lease.campo || "") && normalizeSearch(lease.campo || "") === normalizeSearch(contract.campo || "");
  const sameOwner = normalizeSearch(lease.cliente || "") && normalizeSearch(lease.cliente || "") === normalizeSearch(contract.arrendador || "");
  const sameTenant = normalizeSearch(lease.arrendatario || "") && normalizeSearch(lease.arrendatario || "") === normalizeSearch(contract.arrendatario || "");
  return sameContract || (sameFarm && (sameOwner || sameTenant));
}

function fieldLeaseDueMatchScore(lease = {}, due = {}) {
  const contract = due.contract || {};
  const leaseDue = formatDateForInput(nextFieldBusinessDay(lease.vencimientoAgenda || lease.vencimiento));
  const dueDate = formatDateForInput(due.dueDate);
  const dueInstallmentId = String(due.cuotaManualId || "");
  const leaseInstallmentId = String(lease.cuotaManualIdAgenda || lease.cuotaManualId || "");
  if (!fieldLeaseContractMatchesDue(lease, due) || !leaseDue || !dueDate) return 0;
  if (dueInstallmentId || leaseInstallmentId) {
    return dueInstallmentId
      && leaseInstallmentId
      && dueInstallmentId === leaseInstallmentId
      && leaseDue === dueDate
      ? lease.vencimientoAgenda ? 110 : 100
      : 0;
  }
  if (leaseDue === dueDate) return lease.vencimientoAgenda ? 110 : (contract.id && lease.contratoId ? 95 : 90);
  return 0;
}

function findLegacyFieldLeaseForDue(due, leases, usedLeaseIds) {
  const contract = due.contract || {};
  const dueDate = formatDateForInput(due.dueDate);
  if (!contract.id || !dueDate || due.source !== "FRECUENCIA" || due.cuotaManualId) return null;
  const candidates = leases.filter((lease) =>
    lease.id && !usedLeaseIds.has(String(lease.id)) && !lease.vencimientoAgenda && !lease.cuotaManualId
    && formatDateForInput(lease.fecha) === dueDate
    && formatDateForInput(lease.vencimiento).slice(0, 7) === dueDate.slice(0, 7)
    && (lease.contratoId ? String(lease.contratoId) === String(contract.id)
      : contract.nombre && contract.arrendador && contract.campo
        && normalizeSearch(lease.contrato) === normalizeSearch(contract.nombre)
        && normalizeSearch(lease.cliente) === normalizeSearch(contract.arrendador)
        && normalizeSearch(lease.campo) === normalizeSearch(contract.campo))
  );
  return candidates.length === 1 ? candidates[0] : null;
}

function fieldLeaseMatchesDue(lease = {}, due = {}) {
  return fieldLeaseDueMatchScore(lease, due) > 0;
}

function findFieldLeaseForDue(due = {}, usedLeaseIds = new Set()) {
  return (state.fieldLeases || [])
    .filter((lease) => !usedLeaseIds.has(String(lease.id || "")))
    .map((lease) => ({ lease, score: fieldLeaseDueMatchScore(lease, due) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)[0]?.lease || null;
}

function fieldDueStatus(due = {}, lease = null) {
  const today = dateOnly(new Date()).getTime();
  const dueTime = fieldDateValue(due.dueDate);
  if (!lease) return dueTime && dueTime < today ? "VENCIDA" : "PENDIENTE_CALCULO";
  const total = Number(lease.totalConComision || lease.totalPesos || 0);
  const applied = fieldLeaseHistoryAppliedAmount(lease);
  if (total && applied >= total - 0.01) return "PAGADA";
  if (applied > 0) return "PARCIAL";
  return "CALCULADA";
}

function fieldDueStatusLabel(status) {
  const key = String(status || "").toUpperCase();
  if (key === "PENDIENTE_CALCULO") return "Pendiente de calcular";
  if (key === "VENCIDA") return "Vencida sin calcular";
  if (key === "CALCULADA") return "Calculada / pendiente pago";
  if (key === "PARCIAL") return "Parcialmente pagada";
  if (key === "PAGADA") return "Pagada";
  return "-";
}

function fieldDueStatusClass(status) {
  const key = String(status || "").toUpperCase();
  if (key === "VENCIDA") return "danger";
  if (key === "PENDIENTE_CALCULO") return "warning";
  if (key === "PAGADA") return "ok";
  if (key === "PARCIAL") return "info";
  return "";
}

function fieldDueAgendaRows() {
  const dues = fieldContractsForDueAgenda().flatMap(fieldContractDueRows);
  const usedLeaseIds = new Set();
  const matches = dues.map((due) => {
    const lease = findFieldLeaseForDue(due, usedLeaseIds);
    if (lease?.id) usedLeaseIds.add(String(lease.id));
    return lease;
  });
  return dues.map((due, index) => {
    const lease = matches[index] || findLegacyFieldLeaseForDue(due, state.fieldLeases || [], usedLeaseIds);
    if (lease?.id) usedLeaseIds.add(String(lease.id));
    return {
      ...due,
      lease,
      status: fieldDueStatus(due, lease),
      importe: lease ? Number(lease.totalConComision || lease.totalPesos || 0) : 0,
      aplicado: lease ? fieldLeaseHistoryAppliedAmount(lease) : 0
    };
  });
}

function filteredFieldDueAgendaRows(agenda = fieldDueAgendaRows()) {
  const from = parseAnyLocalDate($("#field-due-from")?.value || "");
  const to = parseAnyLocalDate($("#field-due-to")?.value || "");
  const statusFilter = String($("#field-due-status")?.value || "TODOS").toUpperCase();
  const search = normalizeSearch($("#field-due-search")?.value || "");
  const fromTime = from ? dateOnly(from).getTime() : 0;
  const toTime = to ? dateOnly(to).getTime() : 0;
  return agenda
    .filter((row) => {
      const dueTime = fieldDateValue(row.dueDate);
      if (fromTime && dueTime < fromTime) return false;
      if (toTime && dueTime > toTime) return false;
      if (statusFilter !== "TODOS" && String(row.status || "").toUpperCase() !== statusFilter) return false;
      if (search) {
        const contract = row.contract || {};
        const text = normalizeSearch([
          contract.nombre,
          contract.campo,
          contract.arrendador,
          contract.arrendatario,
          fieldContractFrequencyValue(contract),
          row.cuotaTipo,
          row.cuotaDetalle
        ].filter(Boolean).join(" "));
        if (!text.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => fieldDateValue(a.dueDate) - fieldDateValue(b.dueDate) || normalizeSearch(fieldContractLabel(a.contract)).localeCompare(normalizeSearch(fieldContractLabel(b.contract))));
}

function renderFieldDueAgenda() {
  const body = $("#field-due-body");
  if (!body) return;
  const agenda = fieldDueAgendaRows();
  const rows = filteredFieldDueAgendaRows(agenda);
  const pending = rows.filter((row) => row.status === "PENDIENTE_CALCULO").length;
  const overdue = rows.filter((row) => row.status === "VENCIDA").length;
  const calculatedTotal = rows.reduce((sum, row) => sum + Number(row.importe || 0), 0);
  if ($("#field-due-count")) $("#field-due-count").textContent = String(rows.length);
  if ($("#field-due-pending-count")) $("#field-due-pending-count").textContent = String(pending);
  if ($("#field-due-overdue-count")) $("#field-due-overdue-count").textContent = String(overdue);
  if ($("#field-due-calculated-total")) $("#field-due-calculated-total").textContent = moneyValue(calculatedTotal);
  body.innerHTML = rows.length
    ? rows.map((row) => {
        const contract = row.contract || {};
        const parts = [contract.arrendador, contract.arrendatario].filter(Boolean).join(" / ");
        const statusClass = fieldDueStatusClass(row.status);
        const action = row.lease
          ? `<button type="button" class="small-button" data-field-due-open="${escapeHtml(row.lease.id)}">Abrir calculo</button>`
          : `<button type="button" class="small-button" data-field-due-calc="${escapeHtml(contract.id || "")}" data-field-due-date="${escapeHtml(formatDateForInput(row.dueDate))}" data-field-due-installment="${escapeHtml(row.cuotaManualId || "")}">Calcular cuota</button>`;
        return `<tr>
          <td>${escapeHtml(formatDisplayDate(parseAnyLocalDate(row.dueDate)) || row.dueDate || "-")}</td>
          <td><strong>${escapeHtml(fieldContractLabel(contract))}</strong><br><small>${escapeHtml(contract.campo || "-")}</small></td>
          <td>${escapeHtml(parts || "-")}</td>
          <td>${escapeHtml(row.cuotaNumero ? `Cuota ${row.cuotaNumero}` : "-")}<br><small>${escapeHtml([row.cuotaTipo, row.cuotaDetalle].filter(Boolean).join(" - ") || "-")}</small></td>
          <td><span class="status-pill ${statusClass}">${escapeHtml(fieldDueStatusLabel(row.status))}</span></td>
          <td class="amount">${row.importe ? moneyValue(row.importe) : "-"}</td>
          <td>${action}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="7">Sin vencimientos de Campos para los filtros seleccionados.</td></tr>`;
}

function openFieldDueCalculation(contractId = "", dueDate = "", installmentId = "") {
  const contract = (state.fieldContracts || []).find((item) => String(item.id) === String(contractId));
  if (!contract) {
    $("#field-due-message").textContent = "No se encontro el contrato para calcular la cuota.";
    $("#field-due-message").className = "form-message error";
    return;
  }
  const due = fieldDueAgendaRows().find((row) => String(row.contract.id) === String(contractId)
    && row.dueDate === dueDate && String(row.cuotaManualId || "") === String(installmentId));
  if (due?.lease) {
    fillFieldLeaseForm(due.lease, due);
    return;
  }
  resetFieldLeaseForm();
  useFieldContractInCalculation(contract);
  state.fieldLeaseAgendaDue = { contractId: String(contractId), date: formatDateForInput(dueDate), installmentId: String(installmentId) };
  if ($("#field-lease-id")) $("#field-lease-id").value = "";
  state.fieldLeasePaymentRows = [];
  state.fieldLeaseAdjustmentRows = [];
  if ($("#field-lease-due-date")) $("#field-lease-due-date").value = formatDateForInput(dueDate);
  if ($("#field-lease-date")) $("#field-lease-date").value = formatDateForInput(dueDate) || new Date().toISOString().slice(0, 10);
  if ($("#field-lease-installment") && installmentId) $("#field-lease-installment").value = installmentId;
  renderFieldLeasePaymentRows(0);
  renderFieldLeaseAdjustmentRows();
  updateFieldLeasePreview();
  showFieldsTab("calculo");
}

function findFieldContractForLease(item = {}) {
  const contracts = state.fieldContracts || [];
  if (item.contratoId) {
    const byId = contracts.find((contract) => String(contract.id) === String(item.contratoId));
    if (byId) return byId;
  }
  const leaseName = normalizeSearch(item.contrato || "");
  const leaseOwner = normalizeSearch(item.cliente || "");
  const leaseFarm = normalizeSearch(item.campo || "");
  return contracts.find((contract) => (
    leaseName && normalizeSearch(contract.nombre || "") === leaseName
  )) || contracts.find((contract) => (
    leaseFarm
    && normalizeSearch(contract.campo || "") === leaseFarm
    && (!leaseOwner || normalizeSearch(contract.arrendador || "") === leaseOwner)
  )) || contracts.find((contract) => (
    leaseName && normalizeSearch(fieldContractSearchLabel(contract)).includes(leaseName)
  )) || null;
}

function fillFieldLeaseForm(item, due = null) {
  if (!item) return;
  if (!due && !item.vencimientoAgenda) due = fieldDueAgendaRows().find((row) => row.lease?.id === item.id);
  clearFieldQuoteInputs();
  const relatedContract = findFieldContractForLease(item);
  state.fieldLeaseAgendaDue = (due || item.vencimientoAgenda) ? {
    contractId: String(due?.contract?.id || item.contratoId || relatedContract?.id || ""),
    date: formatDateForInput(due?.dueDate || item.vencimientoAgenda),
    installmentId: String(due?.cuotaManualId || item.cuotaManualIdAgenda || item.cuotaManualId || "")
  } : null;
  if (relatedContract) {
    fillFieldContractForm(relatedContract);
  } else {
    state.activeFieldContract = {
      id: item.contratoId || "",
      nombre: item.contrato || "",
      arrendador: item.cliente || "",
      arrendatario: item.arrendatario || "",
      campo: item.campo || "",
      inicio: item.contratoDesde || item.periodoDesde || "",
      fin: item.contratoHasta || item.periodoHasta || "",
      frecuencia: item.frecuencia || "MENSUAL",
      vencimientoHabitual: item.vencimientoHabitual || "",
      criterioCotizacion: item.criterioCotizacion || item.mercado || "",
      condiciones: item.observaciones || "",
      partes: Array.isArray(item.partes) ? item.partes : [],
      lineas: [
        ...(Array.isArray(item.facturadoAnualDetalle?.lineas) ? item.facturadoAnualDetalle.lineas : []),
        ...(Array.isArray(item.efectivoAnualDetalle?.lineas) ? item.efectivoAnualDetalle.lineas : [])
      ],
      cuotas: item.cuotaManual ? [item.cuotaManual] : []
    };
  }
  if ($("#field-lease-id")) $("#field-lease-id").value = item.id || "";
  $("#field-lease-contract").value = item.contrato || "";
  $("#field-lease-client").value = item.cliente || "";
  $("#field-lease-farm").value = item.campo || "";
  $("#field-lease-date").value = formatDateForInput(item.fecha);
  $("#field-lease-from").value = formatDateForInput(item.periodoDesde);
  $("#field-lease-to").value = formatDateForInput(item.periodoHasta);
  $("#field-lease-due-date").value = formatDateForInput(item.vencimiento);
  $("#field-lease-next-due").value = formatDateForInput(item.proximoVencimiento);
  $("#field-lease-cereal").value = item.cereal || "";
  $("#field-lease-market").value = item.mercado || "";
  $("#field-lease-unit").value = item.unidadCotizacion || "KG";
  $("#field-lease-currency").value = item.moneda || "ARS";
  setMoneyInput("#field-lease-price", item.cotizacion || item.cotizacionPesos || 0);
  setMoneyInput("#field-lease-exchange", item.tipoCambio || 0);
  if ($("#field-lease-commission-base")) $("#field-lease-commission-base").value = item.comisionBase || "NINGUNA";
  if ($("#field-lease-commission-rate")) $("#field-lease-commission-rate").value = item.comisionPorcentaje || "";
  if ($("#field-lease-commission-billed-rate")) $("#field-lease-commission-billed-rate").value = item.comisionFacturadoPorcentaje || "";
  if ($("#field-lease-commission-cash-rate")) $("#field-lease-commission-cash-rate").value = item.comisionEfectivoPorcentaje || "";
  $("#field-lease-notes").value = item.observaciones || "";
  state.fieldQuoteRows = Array.isArray(item.cotizaciones) ? item.cotizaciones : [];
  state.fieldLeaseProductQuoteRows = Array.isArray(item.productQuotes) ? item.productQuotes : [];
  fieldLeaseManualProductQuoteKeys = new Set((state.fieldLeaseProductQuoteRows || [])
    .filter((row) => row.manual && parseMoneyInput(row.cotizacion || 0) > 0)
    .map((row) => String(row.producto)));
  state.fieldLeaseLineQuoteRows = Array.isArray(item.lineQuotes) ? item.lineQuotes : [];
  state.fieldLeasePaymentRows = Array.isArray(item.pagos) ? item.pagos : [];
  state.fieldLeaseAdjustmentRows = Array.isArray(item.ajustes) ? item.ajustes : [];
  renderFieldLeaseInstallmentOptions(item.cuotaManualId || "");
  renderFieldQuoteRows();
  renderFieldLeaseLineQuoteRows(currentFieldContractForCalculation() || {}, true);
  renderFieldLeasePaymentRows(item.totalConComision || item.totalPesos || 0);
  renderFieldLeaseAdjustmentRows();
  if (state.fieldQuoteRows.length) syncFieldQuoteAverageToPrice();
  updateFieldLeasePreview();
  showFieldsTab("calculo");
}

async function saveFieldLease(event) {
  event.preventDefault();
  const submit = event.currentTarget.querySelector("button[type='submit']");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    updateFieldLeasePreview();
    const payload = fieldLeaseCurrentInput();
    const origin = state.fieldLeaseAgendaDue;
    if (origin) {
      if (String(payload.contratoId) !== origin.contractId || String(payload.cuotaManualId) !== origin.installmentId) {
        setFieldLeaseMessage("El contrato o la cuota no coinciden con el vencimiento abierto. Vuelva a abrir la cuota desde Vencimientos.", "error");
        return;
      }
      payload.vencimientoAgenda = origin.date;
      payload.cuotaManualIdAgenda = origin.installmentId;
    }
    if (!payload.cliente && !payload.contrato && !payload.campo) {
      setFieldLeaseMessage("Cargue al menos contrato, cliente o campo.", "error");
      return;
    }
    const missingRule = fieldLeaseMissingRuleMessage(payload);
    if (missingRule) {
      setFieldLeaseMessage(missingRule, "error");
      return;
    }
    const saved = await fetchJson("/api/campos/arrendamientos", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (saved.item?.id && $("#field-lease-id")) $("#field-lease-id").value = saved.item.id;
    state.fieldLeases = saved.items || [];
    renderFieldLeases();
    renderFieldDueAgenda();
    setFieldLeaseMessage("Calculo guardado correctamente.", "ok");
  } catch (error) {
    setFieldLeaseMessage(error.message, "error");
  } finally {
    submit.disabled = false;
  }
}

async function deleteFieldLease(id) {
  if (!window.confirm("Se eliminará este cálculo de arrendamiento. ¿Continuar?")) return;
  const saved = await fetchJson(`/api/campos/arrendamientos/${encodeURIComponent(id)}`, { method: "DELETE" });
  state.fieldLeases = saved.items || [];
  renderFieldLeases();
  renderFieldDueAgenda();
}

function fieldReportDate(value) {
  const date = parseAnyLocalDate(value);
  return date ? formatDisplayDate(date) : escapeHtml(value || "-");
}

function printFieldLeaseReport(item = fieldLeaseCurrentInput(), audience = "INTERNO") {
  const reportAudience = String(audience || "INTERNO").toUpperCase();
  const audienceRole = ["ARRENDADOR", "ARRENDATARIO"].includes(reportAudience) ? reportAudience : "";
  const isInternalReport = reportAudience === "INTERNO";
  const isGeneralReport = !isInternalReport && !audienceRole;
  const audienceLabel = isInternalReport ? "Interno" : audienceRole ? fieldContractPartyTypeLabel(audienceRole) : "General de cuota";
  const title = safePdfTitle(`Calculo_arrendamiento_${audienceLabel}`, item.cliente || item.campo || "campos", item.fecha || "");
  const popup = window.open("", "_blank", "width=1000,height=800");
  if (!popup) return;
  const cashTotal = Number(item.efectivoTotal || 0);
  const billedTotal = Number(item.facturadoTotal || 0);
  const commissionData = {
    generalTotal: Number(item.comisionGeneralImporte || 0),
    billedTotal: Number(item.comisionFacturadoImporte || 0),
    cashTotal: Number(item.comisionEfectivoImporte || 0),
    total: Number(item.comisionImporte || 0)
  };
  const commissionTotal = Number(commissionData.total || 0);
  const finalTotal = Number(item.totalConComision || item.totalPesos || 0);
  const distributionRowsData = Array.isArray(item.distribucionPartes) && item.distribucionPartes.length
    ? item.distribucionPartes
    : calculateFieldLeasePartyDistribution(
        Array.isArray(item.partes) && item.partes.length ? item.partes : fieldContractPartyRowsFromContract({
          arrendador: item.cliente,
          arrendatario: item.arrendatario
        }),
        billedTotal,
        cashTotal,
        commissionData
      );
  const visibleDistributionRows = isInternalReport || isGeneralReport
    ? distributionRowsData
    : distributionRowsData.filter((row) => String(row.tipo || "").toUpperCase() === audienceRole);
  const rawPaymentRowsData = Array.isArray(item.pagos) ? item.pagos : [];
  const paymentRowsData = isInternalReport
    ? rawPaymentRowsData
    : audienceRole ? rawPaymentRowsData.filter((payment) => fieldLeasePaymentAppliesToParty(payment, audienceRole)) : [];
  const visibleBilledTotal = isInternalReport || isGeneralReport ? billedTotal : visibleDistributionRows.reduce((sum, row) => sum + Number(row.facturado || 0), 0);
  const visibleCashTotal = isInternalReport || isGeneralReport ? cashTotal : visibleDistributionRows.reduce((sum, row) => sum + Number(row.efectivo || 0), 0);
  const visibleQuotaTotal = isInternalReport || isGeneralReport ? Number(item.totalPesos || 0) : visibleDistributionRows.reduce((sum, row) => sum + Number(row.totalCuota || 0), 0);
  const visibleCommissionTotal = isInternalReport ? commissionTotal : audienceRole ? visibleDistributionRows.reduce((sum, row) => sum + Number(row.comision || 0), 0) : 0;
  const visibleNetTotal = isInternalReport
    ? finalTotal
    : audienceRole ? visibleDistributionRows.reduce((sum, row) => sum + fieldLeaseMiniLedgerNet(row).neto, 0) : Number(item.totalPesos || 0);
  const paymentsTotals = paymentRowsData.reduce((acc, payment) => {
    const amount = parseMoneyInput(payment.importe || 0);
    acc.aplicado += amount;
    if (isFieldLeaseCommissionPayment(payment)) acc.comision += amount;
    else acc.pagado += amount;
    return acc;
  }, { pagado: 0, comision: 0, aplicado: 0 });
  const paymentsAppliedToBalance = isInternalReport || isGeneralReport
    ? paymentsTotals.aplicado
    : fieldLeaseAppliedAmountForBalance(paymentsTotals, audienceRole);
  const paymentBalance = visibleNetTotal - paymentsAppliedToBalance;
  const divisorText = item.frecuenciaDivisor && item.frecuenciaDivisor > 1
    ? `Importes de la cuota calculados sobre base anual / ${plainNumberValue(item.frecuenciaDivisor)}.`
    : "Importes calculados para el vencimiento informado.";
  const manualInstallment = item.cuotaManual || null;
  const manualInstallmentNote = manualInstallment
    ? `Cuota ${plainNumberValue(manualInstallment.numero || 0)} - ${fieldContractInstallmentTypeLabel(manualInstallment.tipo)}${manualInstallment.porcentaje ? ` - ${plainNumberValue(manualInstallment.porcentaje)}%` : ""}${manualInstallment.cantidadFija ? ` - ${plainNumberValue(manualInstallment.cantidadFija)} ${manualInstallment.unidadCantidad || "KG"}` : ""}${manualInstallment.importeFijo ? ` - ${moneyValue(manualInstallment.importeFijo)}` : ""}`
    : "";
  const mixedLineRows = [
    ...(Array.isArray(item.facturadoDetalle?.lineas) ? item.facturadoDetalle.lineas.map((line) => ({ ...line, bloque: "Facturado / contrato" })) : []),
    ...(Array.isArray(item.efectivoDetalle?.lineas) ? item.efectivoDetalle.lineas.map((line) => ({ ...line, bloque: "Efectivo" })) : [])
  ];
  const productQuoteRows = Array.isArray(item.productQuotes)
    ? item.productQuotes.filter((row) => parseMoneyInput(row.cotizacion || 0))
    : [];
  const hasProductSpecificQuoteContext = mixedLineRows.length > 0 || productQuoteRows.length > 0;
  const quoteRows = Array.isArray(item.cotizaciones) && item.cotizaciones.length
    ? item.cotizaciones.map((row) => `<tr><td>${fieldReportDate(row.fecha)}</td><td>${escapeHtml(row.mercado || "-")}</td><td>${escapeHtml(row.producto || "-")}</td><td class="amount">${escapeHtml(fieldQuoteDisplayValue(row))}</td></tr>`).join("")
    : `<tr><td colspan="4">Sin detalle de cotizaciones. Se informa la cotizacion/promedio cargado manualmente.</td></tr>`;
  const quoteGroups = new Map();
  (Array.isArray(item.cotizaciones) ? item.cotizaciones : []).forEach((row) => {
    const product = fieldContractLineProductKey(row.producto || "");
    if (!quoteGroups.has(product)) quoteGroups.set(product, []);
    quoteGroups.get(product).push(row);
  });
  const quoteGroupsBlock = quoteGroups.size
    ? Array.from(quoteGroups.entries()).map(([product, rows]) => {
        const quoteValues = rows.map((row) => parseMoneyInput(row.cotizacion || 0)).filter((value) => value > 0);
        const average = quoteValues.length ? quoteValues.reduce((sum, value) => sum + value, 0) / quoteValues.length : 0;
        return `<h3>${escapeHtml(fieldContractLineProductLabel(product))}</h3>
          <table><thead><tr><th>Fecha</th><th>Mercado</th><th>Producto</th><th>Cotizacion</th></tr></thead><tbody>
            ${rows.map((row) => `<tr><td>${fieldReportDate(row.fecha)}</td><td>${escapeHtml(row.mercado || "-")}</td><td>${escapeHtml(row.producto || "-")}</td><td class="amount">${escapeHtml(fieldQuoteDisplayValue(row))}</td></tr>`).join("")}
            <tr class="total"><td colspan="3">Promedio ${escapeHtml(fieldContractLineProductLabel(product))}${quoteValues.length !== rows.length ? ` (${quoteValues.length} cotizaciones con valor)` : ""}</td><td class="amount">${average ? moneyValue(average) : "-"}</td></tr>
          </tbody></table>`;
      }).join("")
    : productQuoteRows.length
      ? `<table><thead><tr><th>Producto / indice</th><th>Lineas que aplica</th><th>Unidad</th><th>Cotizacion aplicada</th></tr></thead><tbody>
          ${productQuoteRows.map((row) => `<tr><td>${escapeHtml(row.etiqueta || fieldContractLineProductLabel(row.producto))}</td><td>${plainNumberValue(row.lineas || 0)}</td><td>${String(row.unidad || "").toUpperCase() === "TN" ? "Por tonelada" : "Por kg"}</td><td class="amount">${moneyValue(row.cotizacion)}</td></tr>`).join("")}
        </tbody></table>`
      : hasProductSpecificQuoteContext
        ? `<table><tbody><tr><td>Contrato con lineas mixtas: las cotizaciones se informan por producto o indice en el detalle de lineas. No corresponde informar un promedio general unico.</td></tr></tbody></table>`
    : `<table><tbody>${quoteRows}<tr class="total"><td colspan="3">Promedio / cotizacion aplicada</td><td class="amount">${moneyValue(item.cotizacionPesos || item.cotizacion)}</td></tr></tbody></table>`;
  const quoteGridRows = hasProductSpecificQuoteContext
    ? `<span>Cotizaciones</span><strong>Por producto / indice</strong>
      <span>Detalle cotizacion</span><strong>Ver bloque de cotizaciones utilizadas</strong>`
    : `<span>Cotizacion por ${item.unidadCotizacion === "TN" ? "tonelada" : "kg"}</span><strong>${item.moneda === "USD" ? `USD ${plainNumberValue(item.cotizacion)} x TC ${moneyValue(item.tipoCambio)}` : moneyValue(item.cotizacion)}</strong>
      <span>Promedio aplicado</span><strong>${moneyValue(item.cotizacionPesos || item.cotizacion)}</strong>`;
  const componentRow = (label, detail, cssClass = "") => {
    const annualTotal = Number(detail?.totalAnual || 0);
    const cuotaTotal = Number(detail?.total || 0);
    const tons = detail?.toneladas ? `${plainNumberValue(detail.toneladas)} tn` : "-";
    return `<tr class="${cssClass}"><td>${label}</td><td>${escapeHtml(detail?.base || "-")}</td><td>${plainNumberValue(detail?.hectareas || 0)}</td><td>${plainNumberValue(detail?.tasa || 0)}</td><td>${plainNumberValue(detail?.cantidad || 0)} kg</td><td>${tons}</td><td class="amount">${moneyValue(annualTotal)}</td><td class="amount">${moneyValue(cuotaTotal)}</td></tr>`;
  };
  const lineQuantityText = (line) => String(line.unidadCalculo || "").toUpperCase() === "TN"
    ? `${plainNumberValue(line.toneladas || 0)} tn`
    : `${plainNumberValue(line.cantidad || 0)} kg`;
  const lineQuoteText = (line) => line.cotizacionAplicada
    ? `${moneyValue(line.cotizacionAplicada)} / ${String(line.unidadCalculo || "").toUpperCase() === "TN" ? "tn" : "kg"}`
    : "-";
  const mixedLinesBlock = mixedLineRows.length
    ? `<h2>Detalle de lineas mixtas</h2>
      <table><thead><tr><th>Bloque</th><th>Detalle</th><th>Has.</th><th>Base</th><th>Kg/ha o importe</th><th>Cantidad cuota</th><th>Cotizacion usada</th><th>Importe cuota</th></tr></thead><tbody>
        ${mixedLineRows.map((line) => `<tr${String(line.bloque || "").toUpperCase().includes("EFECTIVO") ? ' class="cash"' : ""}>
          <td>${escapeHtml(line.bloque || "-")}</td>
          <td>${escapeHtml(line.detalle || "-")}</td>
          <td>${plainNumberValue(line.hectareas || 0)}</td>
          <td>${escapeHtml(fieldContractBaseLabel(line.base))}</td>
          <td>${plainNumberValue(line.tasa || 0)}</td>
          <td>${lineQuantityText(line)}</td>
          <td class="amount">${lineQuoteText(line)}</td>
          <td class="amount">${moneyValue(line.total || 0)}</td>
        </tr>`).join("")}
      </tbody></table>`
    : "";
  const commissionRows = isInternalReport
    ? [
        item.comisionGeneralImporte ? `<tr><td>Comision general</td><td>${escapeHtml(item.comisionBase || "-")}</td><td>${plainNumberValue(item.comisionPorcentaje || 0)}%</td><td class="amount">${moneyValue(item.comisionBaseImporte || 0)}</td><td class="amount">${moneyValue(item.comisionGeneralImporte)}</td></tr>` : "",
        item.comisionFacturadoImporte ? `<tr><td>Comision sobre facturado</td><td>Facturado / contrato</td><td>${plainNumberValue(item.comisionFacturadoPorcentaje || 0)}%</td><td class="amount">${moneyValue(billedTotal)}</td><td class="amount">${moneyValue(item.comisionFacturadoImporte)}</td></tr>` : "",
        item.comisionEfectivoImporte ? `<tr><td>Comision sobre efectivo</td><td>Efectivo</td><td>${plainNumberValue(item.comisionEfectivoPorcentaje || 0)}%</td><td class="amount">${moneyValue(cashTotal)}</td><td class="amount">${moneyValue(item.comisionEfectivoImporte)}</td></tr>` : ""
      ].join("")
    : visibleCommissionTotal
      ? `<tr><td>Comision correspondiente a ${escapeHtml(audienceLabel.toLowerCase())}</td><td>${audienceRole === "ARRENDADOR" ? "Se descuenta al cobrador" : "Se suma al pagador"}</td><td>-</td><td class="amount">${moneyValue(visibleQuotaTotal)}</td><td class="amount">${moneyValue(visibleCommissionTotal)}</td></tr>`
      : "";
  const commissionBlock = commissionRows && !isGeneralReport
    ? `<h2>Comision</h2><table><thead><tr><th>Concepto</th><th>Aplica sobre</th><th>%</th><th>Base</th><th>Importe</th></tr></thead><tbody>${commissionRows}<tr class="total"><td colspan="4">Total comision</td><td class="amount">${moneyValue(visibleCommissionTotal)}</td></tr></tbody></table>`
    : "";
  const paymentRows = paymentRowsData.length
    ? paymentRowsData.map((payment) => {
        const cashPayment = /EFECTIVO/i.test([payment.concepto, payment.medio, payment.referencia].filter(Boolean).join(" "));
        return `<tr${cashPayment ? ' class="cash"' : ""}><td>${fieldReportDate(payment.fecha)}</td><td>${escapeHtml(fieldLeasePaymentConceptLabel(payment.concepto))}</td><td>${escapeHtml(fieldLeasePaymentPartyLabel(payment.parte))}</td><td>${escapeHtml(fieldLeasePaymentCommissionFullDetail(payment))}</td><td>${escapeHtml(fieldLeasePaymentStatusLabel(payment.estado))}</td><td>${escapeHtml(payment.medio || "-")}</td><td>${escapeHtml(payment.referencia || "-")}</td><td class="amount">${moneyValue(payment.importe || 0)}</td></tr>`;
      }).join("")
    : `<tr><td colspan="8">Sin pagos registrados para esta cuota.</td></tr>`;
  const adjustmentRowsData = Array.isArray(item.ajustes) ? item.ajustes : [];
  const adjustmentRows = adjustmentRowsData.length
    ? adjustmentRowsData.map((adjustment) => `<tr>
        <td>${fieldReportDate(adjustment.fecha)}</td>
        <td>${escapeHtml(fieldLeaseAdjustmentPartLabel(adjustment.parte))}</td>
        <td>${escapeHtml(adjustment.motivo || "-")}</td>
        <td>${escapeHtml(adjustment.referencia || "-")}</td>
        <td class="amount">${adjustment.promedioOriginal ? moneyValue(adjustment.promedioOriginal) : "-"}</td>
        <td class="amount">${adjustment.promedioNuevo ? moneyValue(adjustment.promedioNuevo) : "-"}</td>
        <td class="amount">${adjustment.importeOriginal ? moneyValue(adjustment.importeOriginal) : "-"}</td>
        <td class="amount">${adjustment.importeReajustado ? moneyValue(adjustment.importeReajustado) : "-"}</td>
        <td class="amount">${moneyValue(adjustment.diferencia || 0)}</td>
        <td class="amount">${adjustment.comisionOriginal ? moneyValue(adjustment.comisionOriginal) : "-"}</td>
        <td class="amount">${adjustment.comisionReajustada ? moneyValue(adjustment.comisionReajustada) : "-"}</td>
        <td class="amount">${moneyValue(adjustment.diferenciaComision || 0)}</td>
        <td>${escapeHtml(fieldLeaseAdjustmentStatusLabel(adjustment.estado))}</td>
      </tr>`).join("")
    : "";
  const adjustmentTotal = adjustmentRowsData.reduce((sum, adjustment) => sum + Number(adjustment.diferencia || 0), 0);
  const adjustmentCommissionTotal = adjustmentRowsData.reduce((sum, adjustment) => sum + Number(adjustment.diferenciaComision || 0), 0);
  const adjustmentBlock = adjustmentRowsData.length
    ? `<h2>Ajustes / reliquidaciones</h2>
      <table><thead><tr><th>Fecha</th><th>Parte ajustada</th><th>Motivo</th><th>Referencia</th><th>Prom. original</th><th>Prom. reajustado</th><th>Importe original</th><th>Importe reajustado</th><th>Diferencia cuota</th><th>Com. original</th><th>Com. reaj.</th><th>Dif. com.</th><th>Estado</th></tr></thead><tbody>
        ${adjustmentRows}
        <tr class="total"><td colspan="8">Diferencia total por ajustes</td><td class="amount">${moneyValue(adjustmentTotal)}</td><td colspan="2">Diferencia comision</td><td class="amount">${moneyValue(adjustmentCommissionTotal)}</td><td></td></tr>
      </tbody></table>`
    : "";
  const partyNetRows = visibleDistributionRows.length
    ? visibleDistributionRows.map((row) => {
        const result = fieldLeaseMiniLedgerNet(row);
        const role = String(row.tipo || "").toUpperCase();
        const roleShort = role === "ARRENDATARIO" ? "Arrendatario" : "Arrendador";
        const cuitCompact = String(row.cuit || "-").replace(/[^\d]/g, "") || "-";
        const criterionShort = Number(row.comision || 0)
          ? (role === "ARRENDATARIO" ? "Suma com." : "Desc. com.")
          : "-";
        return `<tr>
          <td>${escapeHtml(row.nombre || "-")}</td>
          <td>${escapeHtml(roleShort)}</td>
          <td class="nowrap">${escapeHtml(cuitCompact)}</td>
          <td class="amount">${plainNumberValue(row.porcentaje || 0)}%</td>
          <td class="amount">${moneyValue(row.facturado || 0)}</td>
          <td class="amount">${moneyValue(row.efectivo || 0)}</td>
          <td class="amount">${moneyValue(row.totalCuota || 0)}</td>
          <td class="amount">${moneyValue(row.comision || 0)}</td>
          <td>${escapeHtml(criterionShort)}</td>
          <td class="amount">${moneyValue(result.neto)}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="10">Sin partes cargadas para este reporte.</td></tr>`;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:12mm;color:#3d2d22;font-size:10.5px}
    header{display:flex;align-items:center;gap:16px;border-bottom:2px solid #7b5a32;padding-bottom:8px;margin-bottom:10px}
    img{width:185px;height:68px;object-fit:contain}
    h1{font-size:18px;margin:0 0 3px} h2{font-size:12px;margin:11px 0 5px;color:#3d2d22} p{margin:2px 0;font-size:10px}
    .muted{color:#7b5a32}.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:9px 0 10px}
    .box{border:1px solid #dbcbb8;background:#fffaf4;padding:7px;min-height:42px}.box span{display:block;font-size:9px;color:#7b5a32;text-transform:uppercase}.box strong{display:block;font-size:15px;margin-top:4px;color:#1f160f}
    .box.main{background:#fff3e8;border-color:#d4ac7a}.box.main strong{font-size:16px}
    .grid{display:grid;grid-template-columns:155px 1fr 155px 1fr;border:1px solid #dbcbb8;margin-bottom:8px}
    .grid span,.grid strong{border-bottom:1px solid #dbcbb8;padding:4px;font-size:9.5px}.grid span{background:#f8f2ea;color:#7b5a32}.grid strong{font-size:10px}
    table{width:100%;border-collapse:collapse;font-size:9.5px;margin-top:5px}th,td{border:1px solid #dbcbb8;padding:4px;text-align:left;vertical-align:top}th{background:#f8f2ea}.amount{text-align:right;font-weight:700;white-space:nowrap}
    .party-table{font-size:7.6px;table-layout:fixed}.party-table th,.party-table td{padding:2.5px}.party-table .party-name{width:22%}.party-table .party-role{width:8%}.party-table .party-cuit{width:9%}.party-table .party-percent{width:5%}.party-table .party-money{width:9.5%}.party-table .party-criterion{width:7%}.nowrap{white-space:nowrap}
    .total{background:#fff3e8;font-weight:700}.cash,.cash-row-soft{background:#fff8ed}.cash td,.cash-row-soft td{font-style:italic;font-weight:700}.note{border:1px solid #dbcbb8;padding:7px;margin-top:9px;font-size:9.5px;line-height:1.25}
    .print-actions{margin-top:14px}.print-actions button{padding:8px 12px}@media print{@page{size:A4 portrait;margin:9mm}body{margin:0}.print-actions{display:none}h2{break-after:avoid}table{break-inside:auto}tr{break-inside:avoid}}
  </style></head><body>
    <header><img src="${window.location.origin}/logo-hugo-pinna-horizontal.png"><div><h1>Calculo de arrendamiento - ${escapeHtml(audienceLabel)}</h1><p>Hugo Pinna - Contratos y Campos</p><p class="muted">${escapeHtml(item.cliente || "-")} / ${escapeHtml(item.arrendatario || "-")} | ${escapeHtml(item.campo || "-")} | Fecha de calculo: ${fieldReportDate(item.fecha)}</p></div></header>
    <section class="summary">
      <div class="box"><span>Vencimiento</span><strong>${fieldReportDate(item.vencimiento)}</strong></div>
      <div class="box"><span>Facturado / contrato</span><strong>${moneyValue(visibleBilledTotal)}</strong></div>
      <div class="box"><span>Efectivo</span><strong>${moneyValue(visibleCashTotal)}</strong></div>
      <div class="box main"><span>${visibleCommissionTotal ? "Neto con comision" : "Total cuota"}</span><strong>${moneyValue(visibleNetTotal)}</strong></div>
      ${isGeneralReport ? "" : `<div class="box"><span>Pagado</span><strong>${moneyValue(paymentsTotals.pagado)}</strong></div>
      <div class="box"><span>Comision/descuento</span><strong>${moneyValue(paymentsTotals.comision)}</strong></div>
      <div class="box main"><span>Saldo</span><strong>${moneyValue(paymentBalance)}</strong></div>`}
    </section>
    <div class="grid">
      <span>Contrato / referencia</span><strong>${escapeHtml(item.contrato || "-")}</strong>
      <span>Arrendador</span><strong>${escapeHtml(item.cliente || "-")}</strong>
      <span>Arrendatario</span><strong>${escapeHtml(item.arrendatario || "-")}</strong>
      <span>Campo</span><strong>${escapeHtml(item.campo || "-")}</strong>
      <span>Vigencia contrato</span><strong>${fieldReportDate(item.contratoDesde)} a ${fieldReportDate(item.contratoHasta)}</strong>
      <span>Fecha de calculo</span><strong>${fieldReportDate(item.fecha)}</strong>
      <span>Periodo de cuota</span><strong>${fieldReportDate(item.periodoDesde)} a ${fieldReportDate(item.periodoHasta)}</strong>
      <span>Vencimiento cuota</span><strong>${fieldReportDate(item.vencimiento)}</strong>
      <span>Cuota manual</span><strong>${escapeHtml(manualInstallmentNote || "No aplica")}</strong>
      <span>Detalle cuota</span><strong>${escapeHtml(manualInstallment?.detalle || "-")}</strong>
      <span>Proximo vencimiento</span><strong>${fieldReportDate(item.proximoVencimiento)}</strong>
      <span>Frecuencia</span><strong>${escapeHtml(item.frecuencia || "-")}${item.frecuenciaDivisor && item.frecuenciaDivisor > 1 ? ` (anual / ${plainNumberValue(item.frecuenciaDivisor)})` : ""}</strong>
      <span>Hectareas</span><strong>${plainNumberValue(item.hectareas)}</strong>
      <span>Producto / referencia</span><strong>${escapeHtml([item.cereal, item.mercado].filter(Boolean).join(" - ") || "-")}</strong>
      ${quoteGridRows}
      <span>Criterio</span><strong>${escapeHtml(divisorText)}</strong>
    </div>
    <h2>Detalle de calculo de la cuota</h2>
    <table><thead><tr><th>Bloque</th><th>Base</th><th>Has.</th><th>Kg/ha o importe</th><th>Kg anuales</th><th>Toneladas</th><th>Base anual</th><th>Importe cuota</th></tr></thead><tbody>
      ${componentRow("Facturado / contrato", item.facturadoDetalle || {})}
      ${cashTotal ? componentRow("Efectivo", item.efectivoDetalle || {}, "cash") : ""}
      <tr class="total"><td colspan="7">Total cuota</td><td class="amount">${moneyValue(item.totalPesos)}</td></tr>
    </tbody></table>
    ${mixedLinesBlock}
    <h2>Cotizaciones utilizadas</h2>
    ${quoteGroupsBlock}
    ${commissionBlock}
    ${adjustmentBlock}
    <h2>${isInternalReport || isGeneralReport ? "Distribucion por partes de la cuota" : `Resumen correspondiente a ${escapeHtml(audienceLabel.toLowerCase())}`}</h2>
    <table class="party-table"><thead><tr><th class="party-name">Parte</th><th class="party-role">Rol</th><th class="party-cuit">CUIT</th><th class="party-percent">%</th><th class="party-money">Fact.</th><th class="party-money">Efec.</th><th class="party-money">Total</th><th class="party-money">Com.</th><th class="party-criterion">Criterio</th><th class="party-money">Neto</th></tr></thead><tbody>
      ${partyNetRows}
    </tbody></table>
    ${item.observaciones ? `<div class="note"><strong>Observaciones</strong><br>${escapeHtml(item.observaciones)}</div>` : ""}
    ${isGeneralReport ? "" : `<h2>Pagos imputados a esta cuota</h2>
    <table><thead><tr><th>Fecha</th><th>Concepto</th><th>Parte</th><th>Detalle comision</th><th>Estado</th><th>Medio</th><th>Referencia</th><th>Importe aplicado</th></tr></thead><tbody>${paymentRows}<tr class="total"><td colspan="7">Total pagado</td><td class="amount">${moneyValue(paymentsTotals.pagado)}</td></tr><tr class="total"><td colspan="7">Comision/descuento registrado</td><td class="amount">${moneyValue(paymentsTotals.comision)}</td></tr><tr class="total"><td colspan="7">Total aplicado al saldo</td><td class="amount">${moneyValue(paymentsAppliedToBalance)}</td></tr><tr class="total"><td colspan="7">Saldo pendiente general</td><td class="amount">${moneyValue(paymentBalance)}</td></tr></tbody></table>`}
    <div class="print-actions"><button type="button" data-print-popup>Imprimir / guardar PDF</button></div>
  </body></html>`);
  finishPrintPopup(popup);
}

function printCurrentFieldLeaseReport(audience = "INTERNO") {
  try {
    updateFieldLeasePreview();
    const payload = fieldLeaseCurrentInput();
    const missingRule = fieldLeaseMissingRuleMessage(payload);
    if (missingRule) {
      setFieldLeaseMessage(missingRule, "error");
      return;
    }
    setFieldLeaseMessage("");
    printFieldLeaseReport(payload, audience);
  } catch (error) {
    setFieldLeaseMessage(error.message || "No se pudo generar el reporte del calculo.", "error");
  }
}

function fieldLeaseReceiptRowsForRole(item = {}, role = "ARRENDADOR", partyKey = "") {
  const billedTotal = Number(item.facturadoTotal || 0);
  const cashTotal = Number(item.efectivoTotal || 0);
  const commissionData = {
    generalTotal: Number(item.comisionGeneralImporte || 0),
    billedTotal: Number(item.comisionFacturadoImporte || 0),
    cashTotal: Number(item.comisionEfectivoImporte || 0),
    total: Number(item.comisionImporte || 0)
  };
  const distributionRows = Array.isArray(item.distribucionPartes) && item.distribucionPartes.length
    ? item.distribucionPartes
    : calculateFieldLeasePartyDistribution(
        fieldContractPartyRowsFromContract(item),
        billedTotal,
        cashTotal,
        commissionData
      );
  return distributionRows.filter((row) => {
    if (String(row.tipo || "").toUpperCase() !== role) return false;
    return partyKey ? fieldLeasePartyRowKey(row) === partyKey : true;
  });
}

function fieldLeaseReceiptPaymentRowsForRole(item = {}, role = "ARRENDADOR", rows = [], specificParty = false) {
  return (Array.isArray(item.pagos) ? item.pagos : []).filter((payment) => {
    if (!specificParty) return fieldLeasePaymentAppliesToParty(payment, role);
    if (!rows.length) return false;
    if (rows.some((row) => payment.partyKey && String(payment.partyKey) === fieldLeasePartyRowKey(row))) return true;
    if (String(role || "").toUpperCase() === "ARRENDADOR") {
      return rows.some((row) => {
        const reference = String(payment.referencia || "").toUpperCase();
        const name = String(row.nombre || "").trim().toUpperCase();
        return !!name && reference.includes(name);
      });
    }
    return fieldLeasePaymentAppliesToParty(payment, role);
  });
}

function fieldLeaseReceiptPdfTitle(item = {}, roleLabel = "Arrendador", rows = [], partyKey = "") {
  const partyName = partyKey && rows.length === 1 ? rows[0].nombre : "";
  const dueLabel = fieldReportDate(item.vencimiento || item.fecha || "");
  return safePdfTitle(
    "Recibo_arrendamiento",
    roleLabel,
    partyName,
    item.contrato || item.campo || "cuota",
    dueLabel ? `Vto_${dueLabel}` : ""
  );
}

function printFieldLeaseReceipt(item = fieldLeaseCurrentInput(), role = "ARRENDADOR", partyKey = "") {
  const receiptRole = String(role || "ARRENDADOR").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR";
  const roleLabel = fieldContractPartyTypeLabel(receiptRole);
  const popup = window.open("", "_blank");
  if (!popup) {
    setFieldLeaseMessage("El navegador bloqueo la ventana del recibo. Habilite ventanas emergentes.", "error");
    return;
  }
  const rows = fieldLeaseReceiptRowsForRole(item, receiptRole, partyKey);
  const receiptTitle = fieldLeaseReceiptPdfTitle(item, roleLabel, rows, partyKey);
  const payments = fieldLeaseReceiptPaymentRowsForRole(item, receiptRole, rows, !!partyKey);
  const totals = rows.reduce((acc, row) => {
    const result = fieldLeaseMiniLedgerNet(row);
    acc.facturado += Number(row.facturado || 0);
    acc.efectivo += Number(row.efectivo || 0);
    acc.totalCuota += Number(row.totalCuota || 0);
    acc.comisionFacturado += Number(row.comisionFacturado || 0);
    acc.comisionEfectivo += Number(row.comisionEfectivo || 0);
    acc.comision += Number(row.comision || 0);
    acc.neto += result.neto;
    return acc;
  }, { facturado: 0, efectivo: 0, totalCuota: 0, comisionFacturado: 0, comisionEfectivo: 0, comision: 0, neto: 0 });
  const paymentTotals = payments.reduce((acc, payment) => {
    const amount = parseMoneyInput(payment.importe || 0);
    acc.total += amount;
    const concept = String(payment.concepto || "").toUpperCase();
    if (isFieldLeaseCommissionPayment(payment)) acc.comision += amount;
    else if (concept === "PAGO_FACTURADO") acc.facturado += amount;
    else if (concept === "PAGO_EFECTIVO") acc.efectivo += amount;
    else acc.pagos += amount;
    return acc;
  }, { pagos: 0, facturado: 0, efectivo: 0, comision: 0, total: 0 });
  const paymentAppliedToBalance = fieldLeaseAppliedAmountForBalance(paymentTotals, receiptRole);
  const balance = totals.neto - paymentAppliedToBalance;
  const hasRecordedPayments = payments.length > 0;
  const receiptMainAmount = hasRecordedPayments ? paymentAppliedToBalance : totals.neto;
  const receiptMainLabel = receiptRole === "ARRENDADOR"
    ? "Importe efectivamente pagado en este recibo"
    : "Importe efectivamente cobrado en este recibo";
  const receiptMainNote = hasRecordedPayments
    ? "Segun pagos, descuentos y comisiones registrados para este comprobante."
    : "Importe informado antes de registrar pagos o descuentos.";
  const commissionGeneral = Math.max(totals.comision - totals.comisionFacturado - totals.comisionEfectivo, 0);
  const netFacturado = receiptRole === "ARRENDADOR"
    ? totals.facturado - totals.comisionFacturado
    : totals.facturado + totals.comisionFacturado;
  const netEfectivo = receiptRole === "ARRENDADOR"
    ? totals.efectivo - totals.comisionEfectivo
    : totals.efectivo + totals.comisionEfectivo;
  const netGeneral = receiptRole === "ARRENDADOR" ? -commissionGeneral : commissionGeneral;
  const commissionColumnLabel = receiptRole === "ARRENDADOR" ? "Comision descontada" : "Comision sumada";
  const netColumnLabel = receiptRole === "ARRENDADOR" ? "Neto que cobra" : "Total a pagar";
  const settlementRows = `
    <tr>
      <td>Contrato / facturado</td>
      <td class="amount">${moneyValue(totals.facturado)}</td>
      <td class="amount">${moneyValue(totals.comisionFacturado)}</td>
      <td class="amount">${moneyValue(netFacturado)}</td>
    </tr>
    <tr class="cash">
      <td>Efectivo</td>
      <td class="amount">${moneyValue(totals.efectivo)}</td>
      <td class="amount">${moneyValue(totals.comisionEfectivo)}</td>
      <td class="amount">${moneyValue(netEfectivo)}</td>
    </tr>
    ${commissionGeneral ? `<tr>
      <td>Comision general no asignada a bloque</td>
      <td class="amount">-</td>
      <td class="amount">${moneyValue(commissionGeneral)}</td>
      <td class="amount">${moneyValue(netGeneral)}</td>
    </tr>` : ""}
    <tr class="total">
      <td>Total de este recibo</td>
      <td class="amount">${moneyValue(totals.totalCuota)}</td>
      <td class="amount">${moneyValue(totals.comision)}</td>
      <td class="amount">${moneyValue(totals.neto)}</td>
    </tr>`;
  const paymentExplanation = receiptRole === "ARRENDADOR"
    ? "Para el arrendador, la comision se descuenta del importe que cobra. El saldo compara el neto contra los pagos reales registrados."
    : "Para el arrendatario, la comision se suma al importe que paga. El saldo compara el total a pagar contra los pagos registrados.";
  const partyRows = rows.length
    ? rows.map((row) => {
        const result = fieldLeaseMiniLedgerNet(row);
        return `<tr>
          <td>${escapeHtml(row.nombre || "-")}</td>
          <td class="nowrap">${escapeHtml(row.cuit || "-")}</td>
          <td class="amount">${plainNumberValue(row.porcentaje || 0)}%</td>
          <td class="amount">${moneyValue(row.facturado || 0)}</td>
          <td class="amount">${moneyValue(row.efectivo || 0)}</td>
          <td class="amount">${moneyValue(row.totalCuota || 0)}</td>
          <td class="amount">${moneyValue(row.comisionFacturado || 0)}</td>
          <td class="amount">${moneyValue(row.comisionEfectivo || 0)}</td>
          <td class="amount">${moneyValue(row.comision || 0)}</td>
          <td>${escapeHtml(result.criterio)}</td>
          <td class="amount">${moneyValue(result.neto)}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="11">Sin partes cargadas para ${escapeHtml(roleLabel.toLowerCase())}.</td></tr>`;
  const paymentRows = payments.length
    ? payments.map((payment) => {
        const cashPayment = /EFECTIVO/i.test([payment.concepto, payment.medio, payment.referencia].filter(Boolean).join(" "));
        return `<tr${cashPayment ? ' class="cash"' : ""}>
          <td>${fieldReportDate(payment.fecha)}</td>
          <td>${escapeHtml(fieldLeasePaymentConceptLabel(payment.concepto))}</td>
          <td>${escapeHtml(fieldLeasePaymentCommissionFullDetail(payment))}</td>
          <td>${escapeHtml(fieldLeasePaymentStatusLabel(payment.estado))}</td>
          <td>${escapeHtml(payment.medio || "-")}</td>
          <td>${escapeHtml(payment.referencia || "-")}</td>
          <td class="amount">${moneyValue(payment.importe || 0)}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="7">Sin pagos o descuentos registrados para esta parte.</td></tr>`;
  const commissionLabel = receiptRole === "ARRENDADOR" ? "Comision descontada" : "Comision a pagar / sumada";
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(receiptTitle)}</title><style>
    body{font-family:Arial,sans-serif;margin:12mm;color:#3d2d22;font-size:10.5px}
    header{display:flex;align-items:center;gap:16px;border-bottom:2px solid #7b5a32;padding-bottom:8px;margin-bottom:10px}
    img{width:185px;height:68px;object-fit:contain}
    h1{font-size:18px;margin:0 0 3px} h2{font-size:12px;margin:12px 0 5px;color:#3d2d22} p{margin:2px 0;font-size:10px}.muted{color:#7b5a32}
    .summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:9px 0 10px}.box{border:1px solid #dbcbb8;background:#fffaf4;padding:7px;min-height:42px}.box span{display:block;font-size:9px;color:#7b5a32;text-transform:uppercase}.box strong{display:block;font-size:15px;margin-top:4px;color:#1f160f}.box.main{background:#fff3e8;border-color:#d4ac7a}.box.main strong{font-size:16px}.receipt-total{border:2px solid #7b5a32;background:#fff3e8;padding:9px 11px;margin:9px 0 8px}.receipt-total span{display:block;font-size:10px;color:#7b5a32;text-transform:uppercase;font-weight:700}.receipt-total strong{display:block;font-size:21px;margin-top:3px;color:#1f160f}.receipt-total small{display:block;margin-top:3px;font-size:9px;color:#7b5a32}
    .grid{display:grid;grid-template-columns:150px 1fr 150px 1fr;border:1px solid #dbcbb8;margin-bottom:8px}.grid span,.grid strong{border-bottom:1px solid #dbcbb8;padding:4px;font-size:9.5px}.grid span{background:#f8f2ea;color:#7b5a32}.grid strong{font-size:10px}
    table{width:100%;border-collapse:collapse;font-size:9.5px;margin-top:5px}th,td{border:1px solid #dbcbb8;padding:4px;text-align:left;vertical-align:top}th{background:#f8f2ea}.amount{text-align:right;font-weight:700;white-space:nowrap}.nowrap{white-space:nowrap}.total{background:#fff3e8;font-weight:700}.cash td{font-style:italic;font-weight:700}.settlement-table{font-size:10px}.settlement-table th,.settlement-table td{padding:5px}.note{border:1px solid #dbcbb8;padding:7px;margin-top:9px;font-size:9.5px;line-height:1.25}.print-actions{margin-top:14px}.print-actions button{padding:8px 12px}
    @media print{@page{size:A4 portrait;margin:9mm}body{margin:0}.print-actions{display:none}tr{break-inside:avoid}h2{break-after:avoid}}
  </style></head><body>
    <header><img src="${window.location.origin}/logo-hugo-pinna-horizontal.png"><div><h1>Recibo de cuota - ${escapeHtml(roleLabel)}</h1><p>Hugo Pinna - Contratos y Campos</p><p class="muted">${escapeHtml(item.contrato || "-")} | ${escapeHtml(item.campo || "-")} | Vencimiento: ${fieldReportDate(item.vencimiento)}</p></div></header>
    <section class="receipt-total">
      <span>${escapeHtml(receiptMainLabel)}</span>
      <strong>${moneyValue(receiptMainAmount)}</strong>
      <small>${escapeHtml(receiptMainNote)}</small>
    </section>
    <section class="summary">
      <div class="box"><span>${receiptRole === "ARRENDADOR" ? "Neto facturado" : "Total facturado"}</span><strong>${moneyValue(netFacturado)}</strong></div>
      <div class="box"><span>${receiptRole === "ARRENDADOR" ? "Neto efectivo" : "Total efectivo"}</span><strong>${moneyValue(netEfectivo)}</strong></div>
      <div class="box"><span>${escapeHtml(commissionLabel)}</span><strong>${moneyValue(totals.comision)}</strong></div>
      <div class="box main"><span>Neto informado</span><strong>${moneyValue(totals.neto)}</strong></div>
      <div class="box"><span>Total cuota</span><strong>${moneyValue(totals.totalCuota)}</strong></div>
      <div class="box main"><span>Saldo</span><strong>${moneyValue(balance)}</strong></div>
    </section>
    <div class="grid">
      <span>Contrato</span><strong>${escapeHtml(item.contrato || "-")}</strong>
      <span>Campo</span><strong>${escapeHtml(item.campo || "-")}</strong>
      <span>Arrendador</span><strong>${escapeHtml(item.cliente || "-")}</strong>
      <span>Arrendatario</span><strong>${escapeHtml(item.arrendatario || "-")}</strong>
      <span>Vigencia contrato</span><strong>${fieldReportDate(item.contratoDesde)} a ${fieldReportDate(item.contratoHasta)}</strong>
      <span>Vencimiento cuota</span><strong>${fieldReportDate(item.vencimiento)}</strong>
      <span>Periodo de cuota</span><strong>${fieldReportDate(item.periodoDesde)} a ${fieldReportDate(item.periodoHasta)}</strong>
      <span>Fecha calculo</span><strong>${fieldReportDate(item.fecha)}</strong>
    </div>
    <h2>Resumen para ${escapeHtml(roleLabel.toLowerCase())}</h2>
    <table class="settlement-table"><thead><tr><th>Concepto</th><th>Importe bruto</th><th>${escapeHtml(commissionColumnLabel)}</th><th>${escapeHtml(netColumnLabel)}</th></tr></thead><tbody>${settlementRows}</tbody></table>
    <div class="note">${escapeHtml(paymentExplanation)}</div>
    <h2>Detalle correspondiente al ${escapeHtml(roleLabel.toLowerCase())}</h2>
    <table><thead><tr><th>Parte</th><th>CUIT</th><th>%</th><th>Facturado</th><th>Efectivo</th><th>Total cuota</th><th>Com. fact.</th><th>Com. efect.</th><th>Total com.</th><th>Criterio</th><th>Neto</th></tr></thead><tbody>${partyRows}<tr class="total"><td colspan="3">Total</td><td class="amount">${moneyValue(totals.facturado)}</td><td class="amount">${moneyValue(totals.efectivo)}</td><td class="amount">${moneyValue(totals.totalCuota)}</td><td class="amount">${moneyValue(totals.comisionFacturado)}</td><td class="amount">${moneyValue(totals.comisionEfectivo)}</td><td class="amount">${moneyValue(totals.comision)}</td><td></td><td class="amount">${moneyValue(totals.neto)}</td></tr></tbody></table>
    <h2>Pagos, descuentos o comisiones imputadas</h2>
    <table><thead><tr><th>Fecha</th><th>Concepto</th><th>Detalle comision</th><th>Estado</th><th>Medio</th><th>Referencia</th><th>Importe</th></tr></thead><tbody>${paymentRows}<tr class="total"><td colspan="6">Pagos por contrato / facturado</td><td class="amount">${moneyValue(paymentTotals.facturado)}</td></tr><tr class="total"><td colspan="6">Pagos en efectivo</td><td class="amount">${moneyValue(paymentTotals.efectivo)}</td></tr><tr class="total"><td colspan="6">Otros pagos registrados</td><td class="amount">${moneyValue(paymentTotals.pagos)}</td></tr><tr class="total"><td colspan="6">Comisiones / descuentos registrados</td><td class="amount">${moneyValue(paymentTotals.comision)}</td></tr><tr class="total"><td colspan="6">Total aplicado al saldo</td><td class="amount">${moneyValue(paymentAppliedToBalance)}</td></tr><tr class="total"><td colspan="6">Saldo de la parte</td><td class="amount">${moneyValue(balance)}</td></tr></tbody></table>
    ${item.observaciones ? `<div class="note"><strong>Observaciones</strong><br>${escapeHtml(item.observaciones)}</div>` : ""}
    <div class="print-actions"><button type="button" data-print-popup>Imprimir / guardar PDF</button></div>
  </body></html>`);
  finishPrintPopup(popup);
}

function printCurrentFieldLeaseReceipt(role = "ARRENDADOR") {
  try {
    updateFieldLeasePreview();
    const payload = fieldLeaseCurrentInput();
    const missingRule = fieldLeaseMissingRuleMessage(payload);
    if (missingRule) {
      setFieldLeaseMessage(missingRule, "error");
      return;
    }
    setFieldLeaseMessage("");
    printFieldLeaseReceipt(payload, role);
  } catch (error) {
    setFieldLeaseMessage(error.message || "No se pudo generar el recibo de la cuota.", "error");
  }
}

function printCurrentFieldLeasePartyReceipt(partyKey = "") {
  try {
    updateFieldLeasePreview();
    const payload = fieldLeaseCurrentInput();
    const row = (payload.distribucionPartes || []).find((item) => fieldLeasePartyRowKey(item) === partyKey);
    if (!row) {
      setFieldLeaseMessage("No se encontro la parte seleccionada para generar el recibo.", "error");
      return;
    }
    const missingRule = fieldLeaseMissingRuleMessage(payload);
    if (missingRule) {
      setFieldLeaseMessage(missingRule, "error");
      return;
    }
    setFieldLeaseMessage("");
    printFieldLeaseReceipt(payload, String(row.tipo || "ARRENDADOR").toUpperCase(), partyKey);
  } catch (error) {
    setFieldLeaseMessage(error.message || "No se pudo generar el recibo de la parte seleccionada.", "error");
  }
}

function renderMetrics() {
  $("#metric-clientes").textContent = state.clientes.length;
  $("#metric-operaciones").textContent = state.operaciones.length;
  $("#metric-movimientos").textContent = state.cuenta ? state.cuenta.movimientosExternos : "-";
  $("#metric-pagos").textContent = state.cuenta ? state.cuenta.pagosCobros : "-";
  renderDashboardDueLists();
}

function operationDateForPeriod(operation) {
  return parseDisplayDate(operation.fechaCarga || operation.fecha || operation.draftData?.fechaCarga || operation.draftData?.fecha);
}

function periodDestinationLabel(operation) {
  const destination = normalizeSearch(operation.destino || operation.draftData?.destino || "");
  const frigo = isFrigorificoIvaOperation(operation);
  if (destination.includes("faena") || frigo) return frigo ? "FAENA / FRIGORIFICO" : "FAENA";
  if (destination.includes("invernada")) return "INVERNADA";
  if (destination.includes("cria")) return "CRIA";
  if (destination.includes("reproduccion")) return "REPRODUCCION";
  return (operation.destino || operation.draftData?.destino || "Sin destino").toUpperCase();
}

async function renderPeriodStats() {
  clearTimeout(periodStatsTimer);
  const requestId = ++periodStatsRequestId;
  const from = parseInputDate($("#dashboard-period-from").value);
  const to = parseInputDate($("#dashboard-period-to").value);
  const typeFilter = normalizeSearch($("#period-type-filter").value);
  const destinationFilter = normalizeSearch($("#period-destination-filter").value);
  const categoryFilter = normalizeSearch($("#period-category-filter").value);
  const clientFilter = normalizeSearch($("#period-client-filter").value);
  const message = $("#period-message");
  const runButton = $("#dashboard-period-run");
  message.textContent = "Calculando periodo...";
  message.className = "form-message";
  runButton.disabled = true;
  runButton.textContent = "Calculando...";
  const details = await Promise.all(state.operaciones.map((operation) =>
    fetchJson(`/api/operaciones/${encodeURIComponent(operation.id)}`)
      .then((response) => ({ ...operation, ...(response.item || {}) }))
      .catch(() => operation)
  ));
  if (requestId !== periodStatsRequestId) return;
  const operations = details.filter((operation) => {
    if (operationSearchStatusInfo(operation).annulled) return false;
    const date = operationDateForPeriod(operation);
    if (!date) return false;
    date.setHours(0, 0, 0, 0);
    if (from && date < dateOnly(from)) return false;
    if (to && date > dateOnly(to)) return false;
    const typeText = normalizeSearch(operation.tipo || operation.draftData?.tipo || "");
    const destinationText = normalizeSearch(`${operation.destino || operation.draftData?.destino || ""} ${periodDestinationLabel(operation)}`);
    const clientText = normalizeSearch([
      operation.vendedor,
      operation.comprador,
      operation.consignataria,
      operation.draftData?.vendedor,
      operation.draftData?.comprador,
      operation.draftData?.consignataria
    ].filter(Boolean).join(" "));
    const lineText = normalizeSearch((operation.saleLines || []).map((line) => line.categoria).join(" "));
    if (typeFilter && !typeText.includes(typeFilter)) return false;
    if (destinationFilter && !destinationText.includes(destinationFilter)) return false;
    if (clientFilter && !clientText.includes(clientFilter)) return false;
    if (categoryFilter && !lineText.includes(categoryFilter)) return false;
    return true;
  });
  const categories = new Map();
  const destinations = new Map();
  const clients = new Map();
  let heads = 0;
  let kilos = 0;
  let sellerTotal = 0;
  operations.forEach((operation) => {
    const destination = periodDestinationLabel(operation);
    const client = operation.vendedor || operation.draftData?.vendedor || "Sin cliente";
    const lines = (operation.saleLines || []).filter((line) => !categoryFilter || normalizeSearch(line.categoria).includes(categoryFilter));
    const destinationCurrent = destinations.get(destination) || { heads: 0, kilos: 0, amount: 0, operations: new Set() };
    const clientCurrent = clients.get(client) || { heads: 0, kilos: 0, amount: 0, operations: new Set() };
    destinationCurrent.operations.add(operation.id);
    clientCurrent.operations.add(operation.id);
    lines.forEach((line) => {
      const category = line.categoria || "Sin categoria";
      const count = Number(line.cabezas || 0);
      const kg = Number(line.kgNetoVend || line.kgCalculoVend || line.kgBruto || 0);
      const amount = Number(line.importeVend || 0);
      heads += count;
      kilos += kg;
      sellerTotal += amount;
      destinationCurrent.heads += count;
      destinationCurrent.kilos += kg;
      destinationCurrent.amount += amount;
      clientCurrent.heads += count;
      clientCurrent.kilos += kg;
      clientCurrent.amount += amount;
      const current = categories.get(category) || { heads: 0, kilos: 0, amount: 0, operations: new Set() };
      current.heads += count;
      current.kilos += kg;
      current.amount += amount;
      current.operations.add(operation.id);
      categories.set(category, current);
    });
    destinations.set(destination, destinationCurrent);
    clients.set(client, clientCurrent);
  });
  const categoryRows = Array.from(categories.entries())
    .map(([categoria, item]) => ({ categoria, heads: item.heads, kilos: item.kilos, amount: item.amount, operations: item.operations.size }))
    .sort((a, b) => b.heads - a.heads || a.categoria.localeCompare(b.categoria, "es"));
  const destinationRows = Array.from(destinations.entries())
    .map(([destino, item]) => ({ destino, heads: item.heads, kilos: item.kilos, amount: item.amount, operations: item.operations.size }))
    .sort((a, b) => b.heads - a.heads || a.destino.localeCompare(b.destino, "es"));
  const clientRows = Array.from(clients.entries())
    .map(([cliente, item]) => ({ cliente, heads: item.heads, kilos: item.kilos, amount: item.amount, operations: item.operations.size }))
    .filter((row) => row.heads || row.kilos || row.amount)
    .sort((a, b) => b.heads - a.heads || a.cliente.localeCompare(b.cliente, "es"));
  $("#period-operations").textContent = operations.length;
  $("#period-heads").textContent = plainNumberValue(heads);
  $("#period-kilos").textContent = `${plainNumberValue(kilos)} kgs`;
  $("#period-seller-total").textContent = moneyValue(sellerTotal);
  $("#period-destination-body").innerHTML = destinationRows.length
    ? destinationRows.map((row) => `<tr><td>${escapeHtml(row.destino)}</td><td>${row.operations}</td><td>${plainNumberValue(row.heads)}</td><td>${plainNumberValue(row.kilos)} kgs</td><td>${moneyValue(row.amount)}</td></tr>`).join("")
    : `<tr><td colspan="5">Sin destinos para el periodo.</td></tr>`;
  $("#period-category-body").innerHTML = categoryRows.length
    ? categoryRows.map((row) => `<tr><td>${escapeHtml(row.categoria)}</td><td>${plainNumberValue(row.heads)}</td><td>${plainNumberValue(row.kilos)} kgs</td><td>${row.operations}</td><td>${moneyValue(row.amount)}</td></tr>`).join("")
    : `<tr><td colspan="5">Sin categorias para el periodo.</td></tr>`;
  $("#period-client-body").innerHTML = clientRows.length
    ? clientRows.map((row) => `<tr><td>${escapeHtml(row.cliente)}</td><td>${row.operations}</td><td>${plainNumberValue(row.heads)}</td><td>${plainNumberValue(row.kilos)} kgs</td><td>${moneyValue(row.amount)}</td></tr>`).join("")
    : `<tr><td colspan="5">Sin clientes para el periodo.</td></tr>`;
  message.textContent = operations.length ? "Periodo calculado." : "No hay operaciones en ese periodo.";
  message.className = `form-message ${operations.length ? "ok" : ""}`.trim();
  runButton.disabled = false;
  runButton.textContent = "Ver periodo";
}

function formatBackupDate(value) {
  if (!value) return "pendiente";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "pendiente" : date.toLocaleString("es-AR");
}

async function loadBackupAutomationStatus() {
  const backupNode = $("#automatic-backup-status");
  const restoreNode = $("#restore-test-status");
  if (!backupNode || !restoreNode) return;
  if (state.usuario?.rol !== "ADMIN") {
    backupNode.hidden = true;
    restoreNode.hidden = true;
    return;
  }
  try {
    const status = await fetchJson("/api/backup/status");
    if (!status.enabled) {
      backupNode.textContent = "Backup automático: pendiente de activar en el servidor.";
      restoreNode.textContent = "Prueba de restauración: pendiente de activar.";
      return;
    }
    backupNode.textContent = status.running
      ? "Backup automático cifrado: en proceso..."
      : status.lastBackupPath
        ? `Último backup cifrado: ${formatBackupDate(status.lastBackupAt || status.lastRunAt)}. Próximo control: ${formatBackupDate(status.nextRunAt)}.`
        : `Backup automático cifrado: programado. Próximo control: ${formatBackupDate(status.nextRunAt)}.`;
    restoreNode.textContent = status.lastError
      ? `Backups: requiere atención. ${status.lastError}`
      : status.lastRestoreTestOk === true
        ? `Última prueba de restauración: ${formatBackupDate(status.lastRestoreTestAt)}. Resultado correcto.`
        : "Prueba de restauración: se realizará con el primer backup y luego cada 7 días.";
    restoreNode.className = status.lastError ? "form-message error" : "subtle";
  } catch (error) {
    backupNode.textContent = "Backup automático: no se pudo consultar el estado.";
    restoreNode.textContent = error.message;
    restoreNode.className = "form-message error";
  }
}

function schedulePeriodStats() {
  clearTimeout(periodStatsTimer);
  periodStatsTimer = setTimeout(renderPeriodStats, 300);
}

function operationLineKilos(line) {
  return Number(line.kgNetoVend || line.kgCalculoVend || line.kgComp || line.kgBruto || 0);
}

function operationSearchDate(operation) {
  return parseDisplayDate(operation.fecha || operation.draftData?.fecha || operation.fechaCarga || operation.draftData?.fechaCarga);
}

function operationSearchStatusInfo(operation) {
  const liquidationStatus = normalizeSearch(operation.liquidacionEstado || operation.draftData?.liquidacionEstado);
  const operationStatus = normalizeSearch(operation.estado || operation.draftData?.estado);
  const hasAccountMovements = Boolean(operation.enCuentaCorriente)
    || (state.cuenta?.movimientos || []).some((movement) => String(movement.operacion || "") === String(operation.id || "") && String(movement.estado || "").toUpperCase() !== "ANULADO");
  const derivationReason = normalizeSearch(operation.motivoDerivacion || operation.draftData?.motivoDerivacion || operation.motivoAnulacion || operation.draftData?.motivoAnulacion);
  const annulledStatus = operationStatus.includes("anulada");
  const derived = operationStatus.includes("derivada")
    || (annulledStatus && derivationReason.includes("movimiento externo"));
  const annulled = annulledStatus && !derived;
  const confirmed = !annulled && !derived && (Boolean(operation.liquidacionConfirmada || operation.draftData?.liquidacionConfirmada)
    || hasAccountMovements
    || liquidationStatus.includes("confirmada")
    || liquidationStatus.includes("cerrada")
    || operationStatus.includes("confirmada")
    || operationStatus.includes("cerrada"));
  return {
    pending: !confirmed && !annulled && !derived,
    confirmed,
    annulled,
    derived,
    label: derived ? "Derivada a movimiento externo" : annulled ? "Anulada" : confirmed ? (hasAccountMovements ? "En cuenta corriente" : "Confirmada") : "Pendiente"
  };
}

function operationSearchBasicMatches(operation, filters) {
  const date = operationSearchDate(operation);
  if (!date) return false;
  date.setHours(0, 0, 0, 0);
  if (filters.from && date < dateOnly(filters.from)) return false;
  if (filters.to && date > dateOnly(filters.to)) return false;
  const statusInfo = operationSearchStatusInfo(operation);
  if (filters.status === "PENDIENTES" && !statusInfo.pending) return false;
  if (filters.status === "CONFIRMADAS" && !statusInfo.confirmed) return false;
  if (filters.status === "DERIVADAS" && !statusInfo.derived) return false;
  if (filters.status === "ANULADAS" && !statusInfo.annulled) return false;
  const clientText = normalizeSearch([
    operation.vendedor,
    operation.comprador,
    operation.consignataria,
    operation.draftData?.vendedor,
    operation.draftData?.comprador,
    operation.draftData?.consignataria
  ].filter(Boolean).join(" "));
  const typeText = normalizeSearch(`${operation.tipo || operation.draftData?.tipo || ""} ${operation.destino || operation.draftData?.destino || ""} ${periodDestinationLabel(operation)}`);
  const generalText = normalizeSearch([
    operation.id,
    operation.vendedor,
    operation.comprador,
    operation.consignataria,
    operation.tipo,
    operation.destino,
    operation.draftData?.minuta,
    operation.draftData?.condiciones
  ].filter(Boolean).join(" "));
  if (filters.client && !clientText.includes(filters.client)) return false;
  if (filters.type && !typeText.includes(filters.type)) return false;
  if (filters.text && !generalText.includes(filters.text)) return false;
  return true;
}

function operationSearchLineSummary(operation, categoryFilter = "") {
  const lines = (operation.saleLines || []).filter((line) => !categoryFilter || normalizeSearch(line.categoria).includes(categoryFilter));
  return lines.reduce((acc, line) => {
    const category = line.categoria || "Sin categoria";
    const heads = Number(line.cabezas || 0);
    acc.heads += heads;
    acc.kilos += operationLineKilos(line);
    acc.amount += Number(line.importeVend || 0);
    acc.categories.set(category, (acc.categories.get(category) || 0) + heads);
    return acc;
  }, { heads: 0, kilos: 0, amount: 0, categories: new Map() });
}

async function renderOperationSearch() {
  clearTimeout(operationSearchTimer);
  const requestId = ++operationSearchRequestId;
  const filters = {
    from: parseInputDate($("#operation-search-from").value),
    to: parseInputDate($("#operation-search-to").value),
    client: normalizeSearch($("#operation-search-client").value),
    type: normalizeSearch($("#operation-search-type").value),
    category: normalizeSearch($("#operation-search-category").value),
    status: $("#operation-search-status").value,
    text: normalizeSearch($("#operation-search-text").value)
  };
  const message = $("#operation-search-message");
  const runButton = $("#operation-search-run");
  message.textContent = "Buscando operaciones...";
  message.className = "form-message";
  runButton.disabled = true;
  runButton.textContent = "Buscando...";
  const coarseFilters = { ...filters, client: "", type: "", text: "" };
  const candidates = state.operaciones.filter((operation) => operationSearchBasicMatches(operation, coarseFilters));
  const details = await Promise.all(candidates.map((operation) =>
    fetchJson(`/api/operaciones/${encodeURIComponent(operation.id)}`)
      .then((response) => ({ ...operation, ...(response.item || {}) }))
      .catch(() => operation)
  ));
  if (requestId !== operationSearchRequestId) return;
  const rows = details
    .filter((operation) => operationSearchBasicMatches(operation, filters))
    .map((operation) => ({ operation, summary: operationSearchLineSummary(operation, filters.category) }))
    .filter((item) => !filters.category || item.summary.heads || item.summary.kilos || item.summary.amount)
    .sort((a, b) => {
      const dateA = operationSearchDate(a.operation)?.getTime() || 0;
      const dateB = operationSearchDate(b.operation)?.getTime() || 0;
      return dateB - dateA || String(b.operation.id || "").localeCompare(String(a.operation.id || ""), "es");
    });
  state.operationSearchRows = rows;
  state.operationSearchPage = 1;
  const totals = rows.reduce((acc, item) => {
    acc.heads += item.summary.heads;
    acc.kilos += item.summary.kilos;
    acc.amount += item.summary.amount;
    return acc;
  }, { heads: 0, kilos: 0, amount: 0 });
  $("#operation-search-count").textContent = rows.length;
  $("#operation-search-heads").textContent = plainNumberValue(totals.heads);
  $("#operation-search-kilos").textContent = `${plainNumberValue(totals.kilos)} kgs`;
  $("#operation-search-amount").textContent = moneyValue(totals.amount);
  renderOperationSearchPage();
  message.textContent = rows.length ? "Busqueda lista." : "No se encontraron operaciones.";
  message.className = `form-message ${rows.length ? "ok" : ""}`.trim();
  runButton.disabled = false;
  runButton.textContent = "Buscar";
}

function scheduleOperationSearch() {
  clearTimeout(operationSearchTimer);
  operationSearchTimer = setTimeout(renderOperationSearch, 300);
}

function renderOperationSearchPage() {
  const page = pageItems(state.operationSearchRows || [], state.operationSearchPage);
  state.operationSearchPage = page.current;
  $("#operation-search-body").innerHTML = page.total
    ? page.items.map(({ operation, summary }) => {
        const categories = Array.from(summary.categories.entries())
          .map(([name, heads]) => `${name}${heads ? ` (${plainNumberValue(heads)})` : ""}`)
          .join(", ");
        const statusInfo = operationSearchStatusInfo(operation);
        return `<tr>
          <td>${escapeHtml(operation.id || "-")}</td>
          <td>${escapeHtml(operation.fecha || operation.draftData?.fecha || operation.fechaCarga || "-")}</td>
          <td>${escapeHtml(`${operationTypeLabel(operation)} ${operation.destino || operation.draftData?.destino || ""}`.trim())}</td>
          <td>${escapeHtml(statusInfo.label)}</td>
          <td>${escapeHtml(operation.vendedor || operation.draftData?.vendedor || "-")}</td>
          <td>${escapeHtml(operation.comprador || operation.consignataria || operation.draftData?.comprador || operation.draftData?.consignataria || "-")}</td>
          <td>${escapeHtml(categories || "-")}</td>
          <td>${plainNumberValue(summary.heads)}</td>
          <td>${plainNumberValue(summary.kilos)} kgs</td>
          <td>${moneyValue(summary.amount)}</td>
          <td>${statusInfo.annulled ? '<span class="subtle">Sin acciones</span>' : statusInfo.derived ? `<div class="operation-row-actions"><span class="subtle">Registro comercial</span><button type="button" class="operation-action-button operation-action-view" data-view-derived-operation="${escapeHtml(operation.id)}" title="Ver carga original" aria-label="Ver carga original de la operacion ${escapeHtml(operation.id)}"><span aria-hidden="true">&#128065;</span></button><button type="button" class="operation-action-button operation-action-reactivate" data-reactivate-operation="${escapeHtml(operation.id)}" title="Reactivar operacion" aria-label="Reactivar operacion ${escapeHtml(operation.id)}"><span aria-hidden="true">&#8634;</span></button></div>` : `<button type="button" class="small-button" data-open-operation-search="${escapeHtml(operation.id)}">Abrir</button>`}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="11">No hay operaciones para los filtros aplicados.</td></tr>`;
  renderPagination("#operation-search-pagination", page, "operation-search");
}

function buyerSummaryParty(operation, side, allowConsignataria = false) {
  return operation[side] || operation.draftData?.[side]
    || (allowConsignataria && side === "comprador" ? operation.consignataria || operation.draftData?.consignataria : "") || "";
}

function buyerSummaryMatches(operation, { side, client, from, to }) {
  const status = operationSearchStatusInfo(operation);
  if (status.annulled || status.derived || !normalizeSearch(buyerSummaryParty(operation, side)).includes(client)) return false;
  const date = operationSearchDate(operation);
  if (!date) return !from && !to;
  return (!from || date >= from) && (!to || date <= to);
}

function buyerSummaryMetrics(operation, side = "comprador") {
  const seller = side === "vendedor";
  const lines = operation.saleLines || operation.draftData?.saleLines || [];
  const lineTotals = lines.reduce((acc, line) => {
    const calc = saleLineCalcValue(line, seller ? "vend" : "comp");
    const enteredNetKilos = Number((seller ? line.kgNetoVend : line.kgComp || line.kgNetoVend) || 0);
    const kilos = Number(calc.kgCalculo || enteredNetKilos || line.kgBruto || 0);
    const grossKilos = Number(line.kgBruto || kilos || 0);
    const wastePercent = Number((seller ? line.desbasteVend : line.desbasteComp || line.desbasteVend) || 0);
    const netKilos = enteredNetKilos || (grossKilos ? grossKilos * (1 - wastePercent / 100) : kilos);
    acc.heads += Number(line.cabezas || 0);
    acc.kilos += kilos;
    acc.grossKilos += grossKilos;
    acc.netKilos += netKilos;
    acc.gross += Number((seller ? line.importeVend : line.importeComp || line.importeVend) || 0);
    return acc;
  }, { heads: 0, kilos: 0, grossKilos: 0, netKilos: 0, gross: 0 });
  const grossKilos = lineTotals.grossKilos || lineTotals.kilos;
  const netKilos = lineTotals.netKilos || lineTotals.kilos;
  const wasteKilos = Math.max(0, grossKilos - netKilos);
  const wastePercent = grossKilos ? wasteKilos / grossKilos * 100 : 0;
  const liquidationConfirmed = operationSearchStatusInfo(operation).confirmed;
  const liquidation = liquidationConfirmed
    ? operation.draftData?.liquidacion || operation.liquidacion || {}
    : {};
  const gross = Number((seller ? liquidation.brutoVend : liquidation.brutoComp) || lineTotals.gross || operation.total || 0);
  const invoiced = liquidationConfirmed ? Number(liquidation.importeFacturado || 0) : gross;
  const provisionalIva = seller ? 0 : gross * BUYER_PROVISIONAL_IVA_RATE;
  const iva = liquidationConfirmed ? Number((seller ? liquidation.ivaProd : liquidation.ivaComp) || 0) : provisionalIva;
  const sellerAdjustment = (liquidation.efectivoProdTratamiento || operation.draftData?.efectivoProdTratamiento) === "AJUSTE_COMISION";
  const cashAmount = seller ? liquidation.efectivoProd : liquidation.efectivoComp;
  const cash = liquidationConfirmed && !(seller && sellerAdjustment) ? Number(cashAmount || 0) : 0;
  const cashWithIva = seller && cash && liquidation.efectivoConIvaProd != null ? Number(liquidation.efectivoConIvaProd) : cash;
  const settled = invoiced + cashWithIva;
  const totalWithIva = settled + iva;
  return {
    ...lineTotals,
    grossKilos,
    netKilos,
    wasteKilos,
    wastePercent,
    gross,
    invoiced,
    iva,
    cash: cashWithIva,
    settled,
    totalWithIva,
    difference: gross - invoiced - cash,
    price: lineTotals.kilos ? gross / lineTotals.kilos : 0,
    liquidationConfirmed
  };
}

function buyerSummaryTotals(rows) {
  return rows.reduce((acc, row) => {
    const { metrics } = row;
    acc.operations += 1;
    acc.heads += metrics.heads;
    acc.kilos += metrics.kilos;
    acc.grossKilos += metrics.grossKilos;
    acc.netKilos += metrics.netKilos;
    acc.wasteKilos += metrics.wasteKilos;
    acc.gross += metrics.gross;
    acc.invoiced += metrics.invoiced;
    acc.iva += metrics.iva;
    acc.cash += metrics.cash;
    acc.settled += metrics.settled;
    acc.totalWithIva += metrics.totalWithIva;
    acc.difference += metrics.difference;
    acc.confirmedOperations += metrics.liquidationConfirmed ? 1 : 0;
    acc.provisionalOperations += metrics.liquidationConfirmed ? 0 : 1;
    return acc;
  }, { operations: 0, heads: 0, kilos: 0, grossKilos: 0, netKilos: 0, wasteKilos: 0, gross: 0, invoiced: 0, iva: 0, cash: 0, settled: 0, totalWithIva: 0, difference: 0, confirmedOperations: 0, provisionalOperations: 0 });
}

function buyerSummaryWasteLabel(metrics) {
  const grossKilos = Number(metrics?.grossKilos || 0);
  const wasteKilos = Number(metrics?.wasteKilos || 0);
  const percent = grossKilos ? wasteKilos / grossKilos * 100 : 0;
  const numberOptions = { minimumFractionDigits: 0, maximumFractionDigits: 2 };
  return `${wasteKilos.toLocaleString("es-AR", numberOptions)} kg (${percent.toLocaleString("es-AR", numberOptions)}%)`;
}

function selectedBuyerSummaryRows() {
  return (state.buyerSummaryRows || []).filter((row) => row.selected);
}

function buyerSummaryGroups(rows, mode) {
  const groups = new Map();
  rows.forEach((row) => {
    const date = mode === "FECHAS" ? operationSearchDate(row.operation) : null;
    const label = mode === "FECHAS" ? formatDisplayDate(date) || "Sin fecha" : String(row.troop || "").trim() || "Sin identificar";
    if (!groups.has(label)) groups.set(label, { label, items: [], order: date?.getTime() ?? Infinity });
    groups.get(label).items.push(row);
  });
  return [...groups.values()]
    .map((group) => ({ ...group, totals: buyerSummaryTotals(group.items) }))
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, "es", { numeric: true }));
}

function buyerSummaryDifferenceClass(value) {
  return Math.abs(Number(value || 0)) <= 0.02 ? "buyer-summary-ok" : "buyer-summary-warning";
}

function renderBuyerSummary() {
  const side = $("#buyer-summary-side").value;
  const mode = $("#buyer-summary-mode").value;
  const counterpart = side === "vendedor" ? "comprador" : "vendedor";
  const counterpartLabel = side === "vendedor" ? "Comprador / consignataria" : "Vendedor";
  $("#buyer-summary-client").placeholder = `Buscar ${side}`;
  $("#buyer-summary-kilos-label").textContent = `Kilos ${side}`;
  $("#buyer-summary-counterpart-label").textContent = counterpartLabel;
  $("#buyer-summary-gross-label").textContent = `Importe ${side}`;
  $("#buyer-summary-total-label").textContent = `Total ${side} con IVA`;
  $("#buyer-summary-group-total-label").textContent = `Total ${side}`;
  $("#buyer-summary-print").textContent = `PDF ${side}`;
  const rows = state.buyerSummaryRows || [];
  const selected = selectedBuyerSummaryRows();
  const totals = buyerSummaryTotals(selected);
  $("#buyer-summary-body").innerHTML = rows.length
    ? rows.map((row) => {
        const operation = row.operation;
        const metrics = row.metrics;
        return `<tr class="${buyerSummaryDifferenceClass(metrics.difference)}">
          <td><input type="checkbox" data-buyer-summary-select="${escapeHtml(operation.id)}" ${row.selected ? "checked" : ""}></td>
          <td>${mode === "FECHAS" ? escapeHtml(row.troop) : `<input class="buyer-summary-troop-input" data-buyer-summary-troop="${escapeHtml(operation.id)}" value="${escapeHtml(row.troop)}" aria-label="Tropa de ${escapeHtml(operation.id)}">`}</td>
          <td>${escapeHtml(operation.id || "-")}</td>
          <td>${escapeHtml(operation.fecha || operation.draftData?.fecha || "-")}</td>
          <td>${escapeHtml(buyerSummaryParty(operation, counterpart, true) || "-")}</td>
          <td>${plainNumberValue(metrics.heads)}</td>
          <td>${plainNumberValue(metrics.grossKilos)} kgs</td>
          <td>${buyerSummaryWasteLabel(metrics)}</td>
          <td>${plainNumberValue(metrics.netKilos)} kgs</td>
          <td>${moneyValue(metrics.price)}</td>
          <td>${moneyValue(metrics.gross)}</td>
          <td>${moneyValue(metrics.invoiced)}</td>
          <td>${moneyValue(metrics.iva)}</td>
          <td>${moneyValue(metrics.cash)}</td>
          <td>${moneyValue(metrics.totalWithIva)}</td>
          <td class="${buyerSummaryDifferenceClass(metrics.difference)}">${moneyValue(metrics.difference)}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="16">Busque un ${side} para seleccionar las operaciones.</td></tr>`;
  renderBuyerSummaryGroups(selected, mode);
  $("#buyer-summary-count").textContent = totals.operations;
  $("#buyer-summary-heads").textContent = plainNumberValue(totals.heads);
  $("#buyer-summary-kilos").textContent = `${plainNumberValue(totals.netKilos)} kgs`;
  $("#buyer-summary-gross").textContent = moneyValue(totals.gross);
  $("#buyer-summary-settled").textContent = moneyValue(totals.settled);
  $("#buyer-summary-difference").textContent = moneyValue(totals.difference);
  $("#buyer-summary-difference").className = buyerSummaryDifferenceClass(totals.difference);
  $("#buyer-summary-print").disabled = !selected.length;
}

function renderBuyerSummaryGroups(rows = selectedBuyerSummaryRows(), mode = $("#buyer-summary-mode").value) {
  const groups = buyerSummaryGroups(rows, mode);
  $("#buyer-summary-group-title").textContent = mode === "FECHAS" ? "Control por fecha" : "Control por tropa";
  $("#buyer-summary-group-label").textContent = mode === "FECHAS" ? "Fecha" : "Tropa";
  $("#buyer-summary-groups-body").innerHTML = groups.length
    ? groups.map((group) => `<tr class="${buyerSummaryDifferenceClass(group.totals.difference)}">
        <td>${escapeHtml(group.label)}</td>
        <td>${group.totals.operations}</td>
        <td>${plainNumberValue(group.totals.heads)}</td>
        <td>${plainNumberValue(group.totals.grossKilos)} kgs</td>
        <td>${buyerSummaryWasteLabel(group.totals)}</td>
        <td>${plainNumberValue(group.totals.netKilos)} kgs</td>
        <td>${moneyValue(group.totals.kilos ? group.totals.gross / group.totals.kilos : 0)}</td>
        <td>${moneyValue(group.totals.gross)}</td>
        <td>${moneyValue(group.totals.invoiced)}</td>
        <td>${moneyValue(group.totals.iva)}</td>
        <td>${moneyValue(group.totals.cash)}</td>
        <td>${moneyValue(group.totals.totalWithIva)}</td>
        <td class="${buyerSummaryDifferenceClass(group.totals.difference)}">${moneyValue(group.totals.difference)}</td>
      </tr>`).join("")
    : `<tr><td colspan="13">Sin operaciones seleccionadas.</td></tr>`;
}

const buyerSummaryFilterIds = ["side", "client", "from", "to"];

async function loadBuyerSummaryOperations({ preserveSelection = false } = {}) {
  const readFilters = () => buyerSummaryFilterIds.map((id) => $(`#buyer-summary-${id}`).value);
  const initial = readFilters();
  const [side, clientText, fromText, toText] = initial;
  const filtersChanged = () => readFilters().some((value, i) => value !== initial[i]);
  const client = normalizeSearch(clientText);
  const message = $("#buyer-summary-message");
  if (!client) {
    message.textContent = `Ingrese el ${side} para buscar sus operaciones.`;
    message.className = "form-message error";
    return;
  }
  const from = parseInputDate(fromText);
  const to = parseInputDate(toText);
  const filters = { side, client, from: from && dateOnly(from), to: to && dateOnly(to) };
  const button = $("#buyer-summary-load");
  if (button.disabled) return;
  const previous = new Map(preserveSelection ? state.buyerSummaryRows.map((row) => [String(row.operation.id), row]) : []);
  button.disabled = true;
  state.buyerSummaryRows = [];
  renderBuyerSummary();
  button.textContent = "Buscando...";
  message.textContent = "Leyendo las planillas cargadas...";
  message.className = "form-message";
  try {
    const candidates = state.operaciones.filter((operation) => buyerSummaryMatches(operation, filters));
    const details = await Promise.all(candidates.map((operation) =>
      fetchJson(`/api/operaciones/${encodeURIComponent(operation.id)}`)
        .then((response) => ({ ...operation, ...(response.item || {}) }))
        .catch(() => operation)
    ));
    if (filtersChanged()) return;
    state.buyerSummaryRows = details.filter((operation) => buyerSummaryMatches(operation, filters))
      .map((operation) => {
        const prior = previous.get(String(operation.id));
        return { operation, metrics: buyerSummaryMetrics(operation, side), selected: prior?.selected ?? !preserveSelection, troop: prior?.troop ?? "1" };
      })
      .sort((a, b) => (operationSearchDate(a.operation)?.getTime() || 0) - (operationSearchDate(b.operation)?.getTime() || 0));
    renderBuyerSummary();
    message.textContent = state.buyerSummaryRows.length
      ? `${state.buyerSummaryRows.length} operacion/es encontradas.`
      : `No se encontraron operaciones del ${side} en ese periodo.`;
    message.className = `form-message ${state.buyerSummaryRows.length ? "ok" : ""}`.trim();
  } catch (error) {
    if (filtersChanged()) return;
    message.textContent = error.message;
    message.className = "form-message error";
  } finally {
    button.disabled = false;
    button.textContent = "Buscar operaciones";
  }
}

function buyerSummaryCounterpartGroups(rows, counterpart) {
  const groups = new Map();
  rows.forEach((row) => {
    const name = buyerSummaryParty(row.operation, counterpart, true) || `Sin ${counterpart}`;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  });
  return Array.from(groups.entries())
    .map(([name, items]) => ({ name, totals: buyerSummaryTotals(items) }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

function printBuyerSummary() {
  const rows = selectedBuyerSummaryRows();
  if (!rows.length) return;
  const mode = $("#buyer-summary-mode").value;
  const side = $("#buyer-summary-side").value;
  const seller = side === "vendedor";
  const counterpart = seller ? "comprador" : "vendedor";
  const counterpartLabel = seller ? "Comprador / consignataria" : "Vendedor";
  const groupTitle = (group) => mode === "FECHAS" ? group.label : `Tropa ${group.label}`;
  const groups = buyerSummaryGroups(rows, mode);
  const counterpartGroups = buyerSummaryCounterpartGroups(rows, counterpart);
  const totals = buyerSummaryTotals(rows);
  const client = $("#buyer-summary-client").value.trim() || buyerSummaryParty(rows[0].operation, side) || (seller ? "Vendedor" : "Comprador");
  const sellerNote = seller
    ? "Importes comerciales antes de descuentos, no equivalen al saldo pendiente. " + (totals.provisionalOperations
        ? "Para las operaciones sin liquidacion, el importe se presenta como facturado provisorio, sin estimar IVA ni efectivo." : "")
    : "";
  const period = [$("#buyer-summary-from").value, $("#buyer-summary-to").value].filter(Boolean).join(" a ") || "Periodo seleccionado";
  const operationRows = (items) => items.map((row) => {
    const operation = row.operation;
    const metrics = row.metrics;
    return `<tr><td>${escapeHtml(operation.id || "-")}${seller && !metrics.liquidationConfirmed ? " (provisoria)" : ""}</td><td>${escapeHtml(operation.fecha || operation.draftData?.fecha || "-")}</td><td>${escapeHtml(buyerSummaryParty(operation, counterpart, true) || "-")}</td><td class="amount">${plainNumberValue(metrics.heads)}</td><td class="amount">${plainNumberValue(metrics.grossKilos)}</td><td class="amount">${buyerSummaryWasteLabel(metrics)}</td><td class="amount">${plainNumberValue(metrics.netKilos)}</td><td class="amount">${moneyValue(metrics.price)}</td><td class="amount">${moneyValue(metrics.gross)}</td><td class="amount">${moneyValue(metrics.invoiced)}</td><td class="amount">${moneyValue(metrics.iva)}</td><td class="amount">${moneyValue(metrics.cash)}</td><td class="amount">${moneyValue(metrics.totalWithIva)}</td></tr>`;
  }).join("");
  const groupSections = groups.map((group) => `<section><h2>${escapeHtml(groupTitle(group))}</h2><table><thead><tr><th>Operacion</th><th>Fecha</th><th>${counterpartLabel}</th><th>Cabezas</th><th>Kg brutos</th><th>Desbaste</th><th>Kg netos</th><th>Precio prom.</th><th>Importe base</th><th>Facturado</th><th>IVA</th><th>Efectivo</th><th>Total ${side}</th></tr></thead><tbody>${operationRows(group.items)}<tr class="total"><td colspan="3">Total ${escapeHtml(groupTitle(group))}</td><td class="amount">${plainNumberValue(group.totals.heads)}</td><td class="amount">${plainNumberValue(group.totals.grossKilos)}</td><td class="amount">${buyerSummaryWasteLabel(group.totals)}</td><td class="amount">${plainNumberValue(group.totals.netKilos)}</td><td class="amount">${moneyValue(group.totals.kilos ? group.totals.gross / group.totals.kilos : 0)}</td><td class="amount">${moneyValue(group.totals.gross)}</td><td class="amount">${moneyValue(group.totals.invoiced)}</td><td class="amount">${moneyValue(group.totals.iva)}</td><td class="amount">${moneyValue(group.totals.cash)}</td><td class="amount">${moneyValue(group.totals.totalWithIva)}</td></tr></tbody></table></section>`).join("");
  const provisionalSections = groups.map((group) => {
    const groupAverage = group.totals.heads ? group.totals.netKilos / group.totals.heads : 0;
    const groupPrice = group.totals.kilos ? group.totals.gross / group.totals.kilos : 0;
    const operationIds = group.items.map((row) => row.operation.id).filter(Boolean).join(" / ");
    const settlementTitle = group.totals.provisionalOperations
      ? group.totals.confirmedOperations
        ? "Composicion combinada: provisoria y confirmada"
        : "Composicion provisoria - 100% facturado"
      : "Composicion segun liquidaciones confirmadas";
    const settlementNote = group.totals.provisionalOperations
      ? seller ? `<p class="muted">En las operaciones sin liquidacion, el importe es provisorio y no incluye una estimacion de IVA ni de efectivo.</p>` : `<p class="muted">En las operaciones sin liquidacion confirmada se calcula provisoriamente todo facturado, IVA ${plainNumberValue(BUYER_PROVISIONAL_IVA_RATE * 100)}% y efectivo $ 0,00. Al confirmar cada liquidacion, esta composicion se actualiza automaticamente.</p>`
      : "";
    const settlement = `<h3>${settlementTitle}</h3><table class="compact"><thead><tr><th>Facturado neto</th><th>IVA</th><th>Efectivo</th><th>${seller ? "Total antes de descuentos" : "Total a abonar"}</th></tr></thead><tbody><tr><td class="amount">${moneyValue(group.totals.invoiced)}</td><td class="amount">${moneyValue(group.totals.iva)}</td><td class="amount">${moneyValue(group.totals.cash)}</td><td class="amount total">${moneyValue(group.totals.totalWithIva)}</td></tr></tbody></table>${settlementNote}`;
    return `<section class="provisional-sheet"><h2>Tropa ${escapeHtml(group.label)}</h2><p class="muted">Operaciones incluidas: ${escapeHtml(operationIds || plainNumberValue(group.totals.operations))}</p><div class="provisional-total"><div><span>Animales</span><strong>${plainNumberValue(group.totals.heads)}</strong></div><div><span>Kilos brutos totales</span><strong>${plainNumberValue(group.totals.grossKilos)} kg</strong></div><div><span>Desbaste</span><strong>${buyerSummaryWasteLabel(group.totals)}</strong></div><div><span>Kilos netos</span><strong>${plainNumberValue(group.totals.netKilos)} kg</strong></div><div><span>Promedio neto</span><strong>${plainNumberValue(groupAverage)} kg/cab</strong></div><div><span>Precio ${side}</span><strong>${moneyValue(groupPrice)} / kg</strong></div><div class="main"><span>Importe total de la hacienda</span><strong>${moneyValue(group.totals.gross)}</strong></div></div>${settlement}</section>`;
  }).join("");
  const counterpartRows = counterpartGroups.map((party) => `<tr><td>${escapeHtml(party.name)}</td><td class="amount">${plainNumberValue(party.totals.heads)}</td><td class="amount">${plainNumberValue(party.totals.kilos)}</td><td class="amount">${moneyValue(party.totals.gross)}</td><td class="amount">${moneyValue(party.totals.invoiced)}</td><td class="amount">${moneyValue(party.totals.iva)}</td><td class="amount">${moneyValue(party.totals.cash)}</td><td class="amount">${moneyValue(party.totals.totalWithIva)}</td></tr>`).join("");
  const consolidated = `<section><h2>Composicion consolidada</h2><table><thead><tr><th>${seller ? counterpartLabel : "Vendedor / beneficiario"}</th><th>Cabezas</th><th>Kilos</th><th>Importe base</th><th>Facturado</th><th>IVA</th><th>Efectivo</th><th>Total ${side}</th></tr></thead><tbody>${counterpartRows}<tr class="total"><td>Total general</td><td class="amount">${plainNumberValue(totals.heads)}</td><td class="amount">${plainNumberValue(totals.kilos)}</td><td class="amount">${moneyValue(totals.gross)}</td><td class="amount">${moneyValue(totals.invoiced)}</td><td class="amount">${moneyValue(totals.iva)}</td><td class="amount">${moneyValue(totals.cash)}</td><td class="amount">${moneyValue(totals.totalWithIva)}</td></tr></tbody></table></section>`;
  const popup = window.open("", "_blank", "width=1250,height=850");
  if (!popup) return;
  const filename = safePdfTitle(`Resumen_${side}`, client, new Date().toISOString().slice(0, 10));
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(filename)}</title><style>
    body{font-family:Arial,sans-serif;margin:9mm;color:#173632;font-size:9px}header{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #173632;padding-bottom:7px}header img{width:68px;height:68px;object-fit:contain;background:#173632;border-radius:5px;padding:4px}h1{font-size:18px;margin:0 0 4px}h2{font-size:11px;margin:12px 0 4px;text-transform:uppercase}h3{font-size:10px;margin:10px 0 4px}.muted{color:#52706b;margin:2px 0}.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:9px 0}.box{border:1px solid #cbd7d4;background:#edf3f1;padding:6px}.box span,.provisional-total span{display:block;color:#52706b;font-size:8px;text-transform:uppercase}.box strong,.provisional-total strong{display:block;font-size:14px;margin-top:3px}.provisional-sheet{border-top:2px solid #173632;margin-top:12px;padding-top:4px}.provisional-total{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:7px 0 9px}.provisional-total>div{border:1px solid #cbd7d4;background:#edf3f1;padding:8px}.provisional-total .main{background:#e8f2ee;border-color:#52706b;grid-column:span 2}.provisional-total .main strong{font-size:16px}table{width:100%;border-collapse:collapse;margin-top:4px;font-size:8px}table.compact{max-width:760px}th,td{border:1px solid #cbd7d4;padding:3px;text-align:left;vertical-align:top}th{background:#edf3f1}.amount{text-align:right;white-space:nowrap}.total{font-weight:700;background:#edf3f1}.buyer-summary-ok{color:#087a55;font-weight:700}.buyer-summary-warning{color:#a1261c;font-weight:700}.control{border:2px solid #173632;padding:8px;margin-top:12px;display:flex;justify-content:space-between;align-items:center}.control strong{font-size:17px}.note{margin-top:10px;color:#52706b;font-size:8px}.actions{margin-top:14px}@media print{@page{size:A4 landscape;margin:7mm}body{margin:0}.actions{display:none}section{break-inside:avoid}tr{break-inside:avoid}}
  </style></head><body><header><div><h1>${mode === "PROVISORIA" ? `Planilla provisoria para ${side}` : `Resumen de operaciones para ${side}`}</h1><p><strong>${escapeHtml(client)}</strong></p><p class="muted">${escapeHtml(period)} | Emitido ${escapeHtml(new Date().toLocaleDateString("es-AR"))}</p></div><img src="${window.location.origin}/logo-espinosa-blanco.png"></header><div class="summary"><div class="box"><span>Operaciones</span><strong>${totals.operations}</strong></div><div class="box"><span>Cabezas</span><strong>${plainNumberValue(totals.heads)}</strong></div><div class="box"><span>Kilos</span><strong>${plainNumberValue(totals.kilos)}</strong></div><div class="box"><span>Importe base</span><strong>${moneyValue(totals.gross)}</strong></div></div>${mode === "PROVISORIA" ? provisionalSections : mode !== "TOTAL" ? groupSections : ""}${["PROVISORIA", "TROPAS", "FECHAS"].includes(mode) ? "" : consolidated}<p class="note">${seller ? sellerNote : mode === "PROVISORIA" ? "Planilla provisoria sujeta a las liquidaciones y comprobantes definitivos. Los importes se presentan consolidados por tropa y no exponen controles internos." : "El IVA se informa por separado y se suma al total financiero del comprador. El documento no incluye controles ni diferencias de uso interno."}</p><div class="actions"><button type="button" data-print-popup>Imprimir / guardar PDF</button></div></body></html>`);
  finishPrintPopup(popup);
  popup.focus();
}

function movementDateForRealCommission(movement) {
  return parseDisplayDate(movement?.fecha) || parseDisplayDate(movement?.vencimiento) || null;
}

function isRealClientCommissionMovement(movement) {
  if (String(movement?.origen || "").toUpperCase() !== "COMISION") return false;
  if (movement?.paymentId) return false;
  if (normalizeSearch(movement?.concepto).includes("comisionista")) return false;
  return true;
}

function realCommissionRowsForFilters() {
  if (!state.cuenta) return [];
  const from = parseInputDate($("#real-commission-from").value);
  const to = parseInputDate($("#real-commission-to").value);
  const clientQuery = normalizeSearch($("#real-commission-client").value);
  const status = $("#real-commission-status").value;
  const kind = $("#real-commission-kind").value;
  const words = clientQuery.split(" ").filter(Boolean);
  return (state.cuenta.movimientos || [])
    .filter(isRealClientCommissionMovement)
    .map((movement) => ({ ...movement, commissionDate: movementDateForRealCommission(movement), commissionKind: commissionKind(movement) }))
    .filter((movement) => {
      if (!movement.commissionDate) return false;
      const date = dateOnly(movement.commissionDate);
      if (from && date < dateOnly(from)) return false;
      if (to && date > dateOnly(to)) return false;
      if (status !== "TODOS" && String(movement.estado || "").toUpperCase() !== status) return false;
      if (kind === "FACTURADO" && movement.commissionKind !== "facturado") return false;
      if (kind === "EFECTIVO" && movement.commissionKind !== "efectivo") return false;
      if (words.length) {
        const haystack = normalizeSearch(`${movement.cliente || ""} ${movement.contraparte || ""} ${movement.consignataria || ""} ${movement.comprobante || ""} ${movement.concepto || ""}`);
        if (!words.every((word) => haystack.includes(word))) return false;
      }
      return true;
    })
    .sort((a, b) => (b.commissionDate?.getTime() || 0) - (a.commissionDate?.getTime() || 0) || String(a.cliente || "").localeCompare(String(b.cliente || ""), "es"));
}

function renderRealCommissionSummary() {
  if (!state.cuenta || !$("#real-commission-detail-body")) return;
  const rows = realCommissionRowsForFilters();
  const byClient = new Map();
  let facturado = 0;
  let efectivo = 0;
  rows.forEach((movement) => {
    const amount = Number(movement.importe || 0);
    const client = movement.cliente || "Sin cliente";
    const current = byClient.get(client) || { cliente: client, facturado: 0, efectivo: 0, total: 0 };
    if (movement.commissionKind === "efectivo") {
      efectivo += amount;
      current.efectivo += amount;
    } else {
      facturado += amount;
      current.facturado += amount;
    }
    current.total += amount;
    byClient.set(client, current);
  });
  const total = facturado + efectivo;
  const clientRows = [...byClient.values()]
    .filter((row) => Math.abs(row.total) > 0.01)
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.cliente.localeCompare(b.cliente, "es"));
  $("#real-commission-facturado").textContent = moneyValue(facturado);
  $("#real-commission-facturado").className = amountClass(facturado);
  $("#real-commission-efectivo").textContent = moneyValue(efectivo);
  $("#real-commission-efectivo").className = amountClass(efectivo);
  $("#real-commission-total").textContent = moneyValue(total);
  $("#real-commission-total").className = amountClass(total);
  $("#real-commission-count").textContent = rows.length;
  $("#real-commission-client-body").innerHTML = clientRows.length
    ? clientRows.map((row) => `<tr><td>${escapeHtml(row.cliente)}</td><td class="${amountClass(row.facturado)}">${row.facturado ? moneyValue(row.facturado) : "-"}</td><td class="${amountClass(row.efectivo)}">${row.efectivo ? moneyValue(row.efectivo) : "-"}</td><td class="${amountClass(row.total)}">${moneyValue(row.total)}</td></tr>`).join("")
    : `<tr><td colspan="4">Sin comisiones reales para estos filtros.</td></tr>`;
  $("#real-commission-detail-body").innerHTML = rows.length
    ? rows.slice(0, 200).map((movement) => {
        const amount = Number(movement.importe || 0);
        return `<tr class="${movement.commissionKind === "efectivo" ? "movement-cash" : ""}">
          <td>${escapeHtml(formatDisplayDate(movement.commissionDate))}</td>
          <td>${escapeHtml(movement.cliente || "-")}</td>
          <td>${movement.commissionKind === "efectivo" ? "Sobre efectivo" : "Sobre facturado"}</td>
          <td>${escapeHtml(movement.comprobante || "-")}</td>
          <td class="${amountClass(amount)}">${moneyValue(amount)}</td>
          <td>${escapeHtml(movement.estado || "-")}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="6">Sin detalle para estos filtros.</td></tr>`;
  $("#real-commission-message").textContent = rows.length
    ? "Resumen calculado con comisiones reales de cuenta corriente."
    : "No hay comisiones reales en el periodo seleccionado.";
  $("#real-commission-message").className = `form-message ${rows.length ? "ok" : ""}`.trim();
}

function amountClass(value) {
  return Number(value || 0) < 0 ? "amount-negative" : "amount-positive";
}

function dayDiffFromToday(value) {
  const due = parseFlexibleDate(value);
  if (!due) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);
  return Math.round((due.getTime() - today.getTime()) / 86400000);
}

function dashboardDueRow(movement, mode) {
  const amount = Math.sign(Number(movement.importe || 0)) * Number(movement.importePendiente ?? Math.abs(Number(movement.importe || 0)));
  if (mode === "today") {
    return `<tr><td>${escapeHtml(movement.cliente || "-")}</td><td>${escapeHtml(currentAccountDueDetailText(movement))}</td><td class="${amountClass(amount)}">${moneyValue(amount)}</td></tr>`;
  }
  return `<tr><td>${escapeHtml(movement.vencimiento || "-")}</td><td>${escapeHtml(`${movement.cliente || "-"} - ${currentAccountDueDetailText(movement)}`)}</td><td class="${amountClass(amount)}">${moneyValue(amount)}</td></tr>`;
}

function renderDashboardDueLists() {
  if (!state.cuenta) return;
  const due = (state.cuenta.vencimientos || [])
    .filter((movement) => !["IMPUTADO", "ANULADO"].includes(String(movement.estado || "").toUpperCase()))
    .map((movement) => ({ ...movement, days: dayDiffFromToday(movement.vencimiento) }))
    .filter((movement) => movement.days !== null)
    .sort((a, b) => a.days - b.days || String(a.cliente || "").localeCompare(String(b.cliente || ""), "es"));
  const today = due.filter((movement) => movement.days === 0);
  const week = due.filter((movement) => movement.days >= 0 && movement.days <= 7);
  $("#dashboard-due-today-count").textContent = `${today.length} pendiente/s`;
  $("#dashboard-due-week-count").textContent = `${week.length} pendiente/s`;
  $("#dashboard-due-today-body").innerHTML = today.length
    ? today.slice(0, 8).map((movement) => dashboardDueRow(movement, "today")).join("")
    : `<tr><td colspan="3">Sin vencimientos para hoy.</td></tr>`;
  $("#dashboard-due-week-body").innerHTML = week.length
    ? week.slice(0, 10).map((movement) => dashboardDueRow(movement, "week")).join("")
    : `<tr><td colspan="3">Sin vencimientos esta semana.</td></tr>`;
  renderDashboardPendingList();
  renderMobileSummary();
}

function renderDashboardPendingList() {
  if (!state.cuenta || !$("#dashboard-pending-body")) return;
  const today = dateOnly(new Date()).getTime();
  const pending = (state.cuenta.movimientos || [])
    .filter((movement) => !movement.paymentId)
    .filter((movement) => !["IMPUTADO", "ANULADO"].includes(String(movement.estado || "").toUpperCase()))
    .map((movement) => ({ ...movement, pendienteFirmado: signedPendingAmount(movement), dueDate: parseFlexibleDate(movement.vencimiento) }))
    .filter((movement) => movement.dueDate && dateOnly(movement.dueDate).getTime() < today)
    .filter((movement) => Math.abs(movement.pendienteFirmado) > 0.01)
    .sort((a, b) => {
      const dateA = a.dueDate?.getTime() || Number.MAX_SAFE_INTEGER;
      const dateB = b.dueDate?.getTime() || Number.MAX_SAFE_INTEGER;
      return dateA - dateB || Math.abs(b.pendienteFirmado) - Math.abs(a.pendienteFirmado);
    });
  const positive = pending
    .filter((movement) => movement.pendienteFirmado > 0)
    .reduce((sum, movement) => sum + movement.pendienteFirmado, 0);
  const negative = pending
    .filter((movement) => movement.pendienteFirmado < 0)
    .reduce((sum, movement) => sum + movement.pendienteFirmado, 0);
  const net = positive + negative;
  $("#dashboard-pending-count").textContent = `${pending.length} vencido/s`;
  $("#dashboard-pending-positive").textContent = moneyValue(positive);
  $("#dashboard-pending-positive").className = amountClass(positive);
  $("#dashboard-pending-negative").textContent = moneyValue(negative);
  $("#dashboard-pending-negative").className = amountClass(negative);
  $("#dashboard-pending-net").textContent = moneyValue(net);
  $("#dashboard-pending-net").className = amountClass(net);
  $("#dashboard-pending-body").innerHTML = pending.length
    ? pending.map((movement) => `
        <tr class="${isCashMovement(movement) ? "movement-cash" : ""} dashboard-open-row" data-dashboard-open-movement="${escapeHtml(movement.id || "")}" title="Doble click para abrir el origen">
          <td>${escapeHtml(movement.vencimiento || "-")}</td>
          <td>${escapeHtml(movement.cliente || "-")}</td>
          <td>${escapeHtml(currentAccountDueDetailText(movement))}</td>
          <td>${escapeHtml(movement.comprobante || "-")}</td>
          <td>${escapeHtml(movement.operacion || "-")}</td>
          <td class="${amountClass(movement.pendienteFirmado)}">${moneyValue(movement.pendienteFirmado)}</td>
          <td><button type="button" class="small-button" data-dashboard-open-movement="${escapeHtml(movement.id || "")}">Abrir</button></td>
        </tr>
      `).join("")
    : `<tr><td colspan="7">Sin pendientes vencidos.</td></tr>`;
}

async function openDashboardPendingMovement(movementId) {
  const movement = (state.cuenta?.movimientos || []).find((item) => String(item.id) === String(movementId));
  if (!movement) return;
  if (movement.operacion) {
    setView("operaciones");
    await openSale(movement.operacion, "report");
    return;
  }
  setView("cuenta");
  $("#cc-client-search").value = movement.cliente || "";
  $("#cc-status-filter").value = "TODOS";
  $("#cc-concept-filter").value = "TODOS";
  setCurrentAccountTab("estado");
  renderCuentaCorriente();
  $("#cuenta")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function signedPendingAmount(movement) {
  return Math.sign(Number(movement.importe || 0)) * Number(movement.importePendiente ?? Math.abs(Number(movement.importe || 0)));
}

function mobileMovementCard(movement, showDate = false) {
  const amount = signedPendingAmount(movement);
  return `
    <article class="mobile-list-item ${isCashMovement(movement) ? "movement-cash" : ""}">
      <div>
        <strong>${escapeHtml(movement.cliente || "-")}</strong>
        <span>${escapeHtml(currentAccountDueDetailText(movement))}</span>
        ${showDate ? `<small>Vto. ${escapeHtml(movement.vencimiento || "-")}</small>` : ""}
      </div>
      <b class="${amountClass(amount)}">${moneyValue(amount)}</b>
    </article>`;
}

function renderMobileSummary() {
  if (!state.cuenta || !$("#mobile-due-today-list")) return;
  const pending = (state.cuenta.movimientos || [])
    .filter((movement) => !movement.paymentId && !["IMPUTADO", "ANULADO"].includes(String(movement.estado || "").toUpperCase()));
  const due = (state.cuenta.vencimientos || [])
    .filter((movement) => !["IMPUTADO", "ANULADO"].includes(String(movement.estado || "").toUpperCase()))
    .map((movement) => ({ ...movement, days: dayDiffFromToday(movement.vencimiento) }))
    .filter((movement) => movement.days !== null)
    .sort((a, b) => a.days - b.days || String(a.cliente || "").localeCompare(String(b.cliente || ""), "es"));
  const today = due.filter((movement) => movement.days === 0);
  const week = due.filter((movement) => movement.days >= 0 && movement.days <= 7);
  const todayTotal = today.reduce((sum, movement) => sum + signedPendingAmount(movement), 0);
  const weekTotal = week.reduce((sum, movement) => sum + signedPendingAmount(movement), 0);

  const balances = new Map();
  const commissions = new Map();
  pending.forEach((movement) => {
    balances.set(movement.cliente, (balances.get(movement.cliente) || 0) + signedPendingAmount(movement));
    if (String(movement.origen || "").toUpperCase() === "COMISION") {
      commissions.set(movement.cliente, (commissions.get(movement.cliente) || 0) + signedPendingAmount(movement));
    }
  });
  const balanceRows = [...balances.entries()]
    .map(([cliente, saldo]) => ({ cliente, saldo }))
    .filter((item) => Math.abs(item.saldo) > 0.01)
    .sort((a, b) => Math.abs(b.saldo) - Math.abs(a.saldo))
    .slice(0, 8);
  const commissionRows = [...commissions.entries()]
    .map(([cliente, saldo]) => ({ cliente, saldo }))
    .filter((item) => Math.abs(item.saldo) > 0.01)
    .sort((a, b) => Math.abs(b.saldo) - Math.abs(a.saldo))
    .slice(0, 8);
  const commissionTotal = [...commissions.values()].reduce((sum, amount) => sum + Number(amount || 0), 0);

  $("#mobile-due-today-total").textContent = moneyValue(todayTotal);
  $("#mobile-due-today-total").className = amountClass(todayTotal);
  $("#mobile-due-today-count").textContent = `${today.length} vencimiento${today.length === 1 ? "" : "s"}`;
  $("#mobile-due-week-total").textContent = moneyValue(weekTotal);
  $("#mobile-due-week-total").className = amountClass(weekTotal);
  $("#mobile-due-week-count").textContent = `${week.length} vencimiento${week.length === 1 ? "" : "s"}`;
  $("#mobile-commission-total").textContent = moneyValue(commissionTotal);
  $("#mobile-commission-total").className = amountClass(commissionTotal);
  $("#mobile-today-label").textContent = new Date().toLocaleDateString("es-AR");
  $("#mobile-week-label").textContent = "Proximos 7 dias";
  $("#mobile-due-today-list").innerHTML = today.length
    ? today.slice(0, 8).map((movement) => mobileMovementCard(movement)).join("")
    : `<p class="empty-mobile">Sin vencimientos para hoy.</p>`;
  $("#mobile-due-week-list").innerHTML = week.length
    ? week.slice(0, 10).map((movement) => mobileMovementCard(movement, true)).join("")
    : `<p class="empty-mobile">Sin vencimientos esta semana.</p>`;
  $("#mobile-balance-list").innerHTML = balanceRows.length
    ? balanceRows.map((item) => `<article class="mobile-list-item"><div><strong>${escapeHtml(item.cliente)}</strong><span>Saldo pendiente</span></div><b class="${amountClass(item.saldo)}">${moneyValue(item.saldo)}</b></article>`).join("")
    : `<p class="empty-mobile">Sin saldos pendientes.</p>`;
  $("#mobile-commission-list").innerHTML = commissionRows.length
    ? commissionRows.map((item) => `<article class="mobile-list-item"><div><strong>${escapeHtml(item.cliente)}</strong><span>Comision pendiente</span></div><b class="${amountClass(item.saldo)}">${moneyValue(item.saldo)}</b></article>`).join("")
    : `<p class="empty-mobile">Sin comisiones pendientes.</p>`;
}

function isCashMovement(movement) {
  const detail = commissionistDetailFromObservation(movement?.observacion);
  const detailHasCash = Array.isArray(detail?.items) && detail.items.some(isCashDetailRow);
  return detailHasCash || normalizeSearch(`${movement?.concepto || ""} ${movement?.comprobante || ""} ${movement?.origen || ""}`).includes("efectivo");
}

function isPriceDifferenceCommissionAdjustment(movement) {
  return String(movement?.tipoAjuste || "").toUpperCase() === "DIFERENCIA_PRECIO_COMISION";
}

function isCurrentAccountCashBalance(movement) {
  const origin = String(movement.origen || "").toUpperCase();
  const concept = normalizeSearch(movement.concepto);
  return ["OPERACION", "EXTERNO"].includes(origin) && !movement.paymentId && !movement.tipoAjuste
    && /\befectivo\b/.test(concept) && !/\bcomision(?:es)?\b/.test(concept);
}

function commissionPriceAdjustmentBreakdownRow(movement, colspan = 9) {
  if (String(movement?.tipoDesglose || "").toUpperCase() !== "COMISION_VENDEDOR_TOTAL") return "";
  const total = Number(movement.comisionTotal || movement.importe || 0);
  const adjustment = Number(movement.ajusteCompensado || 0);
  const pending = Number(movement.importePendiente ?? movement.diferenciaFacturar ?? Math.max(total - adjustment, 0));
  return `<tr class="cc-detail-row commission-adjustment-detail"><td colspan="${colspan}"><strong>Detalle de comision:</strong> Total ${moneyValue(total)} | Ajuste de precio compensado ${moneyValue(adjustment)} | <strong>Diferencia a facturar ${moneyValue(pending)}</strong></td></tr>`;
}

function movementDueKind(movement) {
  if (isPriceDifferenceCommissionAdjustment(movement)) return "Ajuste de precio";
  if (isCashMovement(movement)) return "Efectivo";
  if (String(movement?.origen || "").toUpperCase() === "FACTURACION_PARCIAL") return "Facturacion parcial";
  if (String(movement?.origen || "").toUpperCase() === "COMISION") return "Comision";
  if (normalizeSearch(movement?.concepto || "").includes("mercado agroganadero")) return "Mercado";
  if (String(movement?.origen || "").toUpperCase() === "EXTERNO") return "Externo";
  return "Factura / liquidacion";
}

function operationBusinessText(movement) {
  const pieces = [];
  const type = [movement?.tipoOperacion, movement?.destinoOperacion].filter(Boolean).join(" ");
  if (type) pieces.push(type);
  if (movement?.vendedor) pieces.push(`V: ${movement.vendedor}`);
  if (movement?.comprador) pieces.push(`C: ${movement.comprador}`);
  if (movement?.consignataria) pieces.push(`Consig.: ${movement.consignataria}`);
  if (!pieces.length && movement?.contraparte) pieces.push(`Por ${movement.contraparte}`);
  return pieces.join(" | ");
}

function currentAccountDueDetailText(movement) {
  const kind = movementDueKind(movement);
  const business = operationBusinessText(movement);
  const receipt = movement?.comprobante ? ` - ${movement.comprobante}` : "";
  const classification = [
    movement?.cuentaAsociada ? `Cuenta: ${movement.cuentaAsociada}` : "",
    movement?.tipoOrigen ? `Origen: ${movement.tipoOrigen}` : ""
  ].filter(Boolean).join(" | ");
  return `${kind}${business ? ` - ${business}` : movement?.concepto ? ` - ${movement.concepto}` : ""}${receipt}${classification ? ` | ${classification}` : ""}`;
}

function movementAccountEntities(movement) {
  const entities = [movement.cliente];
  const isConsigneeOwnMovement = String(movement.origen || "").toUpperCase() === "CONSIGNATARIA";
  if (movement.consignatariaCuenta || isConsigneeOwnMovement) {
    entities.push(movement.consignataria || movement.cliente);
  }
  return entities.map(normalizeSearch).filter(Boolean);
}

function getExactCurrentAccountClient(query) {
  if (!query) return "";
  return (state.cuenta.movimientos || []).some((movement) => movementAccountEntities(movement).includes(query)) ? query : "";
}

function getExactCurrentAccountConsignee(query) {
  if (!query) return "";
  return (state.cuenta.movimientos || []).some((movement) => movementConsigneeKey(movement) === query || movementCommissionistAccountKey(movement) === query) ? query : "";
}

function getExactCurrentAccountCommissionist(query) {
  if (!query) return "";
  return (state.cuenta.movimientos || []).some((movement) => movementCommissionistAccountKey(movement) === query) ? query : "";
}

function movementConsigneeKey(movement) {
  const isConsigneeOwnMovement = String(movement.origen || "").toUpperCase() === "CONSIGNATARIA";
  if (!movement.consignatariaCuenta && !isConsigneeOwnMovement && !isConsigneeLinkedPending(movement)) return "";
  return normalizeSearch(movement.consignataria || movement.cliente);
}

function isConsigneeBuyerReceivable(movement) {
  const origin = String(movement.origen || "").toUpperCase();
  const status = String(movement.estado || "").toUpperCase();
  const settledParty = String(movement.parteLiquidadaVencimiento || "").toUpperCase();
  const amount = pendingSignedAmount(movement);
  const operationType = normalizeSearch(movement.tipoOperacion);
  return Boolean(movement.operacion && movement.consignataria && movement.comprador && !movement.paymentId && !movement.tipoAjuste)
    && (operationType.includes("consignada") || operationType.includes("anticipada"))
    && (origin === "OPERACION" || origin === "FACTURACION_PARCIAL")
    && (status === "PENDIENTE" || status === "PARCIAL")
    && amount > 0 && normalizeSearch(movement.cliente) === normalizeSearch(movement.comprador)
    && (movement.consignatariaCuenta || settledParty === "VENDEDOR");
}

function isConsigneeLinkedPending(movement) {
  return !movement.consignatariaCuenta && isConsigneeBuyerReceivable(movement);
}

function consigneeBuyerReceivableTotal(rows) {
  return rows.reduce((total, movement) => total
    + (isConsigneeBuyerReceivable(movement) ? Math.round(pendingSignedAmount(movement) * 100) : 0), 0) / 100;
}

function isConsigneeOwnCharge(movement) {
  return String(movement?.origen || "").toUpperCase() === "CONSIGNATARIA";
}

function isConsigneeInformationalDue(movement) {
  return Boolean(movement?.consignatariaCuenta) && !isConsigneeOwnCharge(movement);
}

function isCommissionPendingMovement(movement, viewMode = "CLIENTE") {
  if (viewMode === "CONSIGNATARIA") {
    return !isConsigneeBuyerReceivable(movement) && (isConsigneeOwnCharge(movement) || Boolean(movementCommissionistAccountKey(movement)));
  }
  if (viewMode === "COMISIONISTA") {
    if (isCommissionistSourceOperation(movement)) return !isCommissionistSourceLiquidated(movement);
    return Boolean(commissionistDetailFromObservation(movement?.observacion));
  }
  return String(movement?.origen || "").toUpperCase() === "COMISION";
}

function commissionKind(movement) {
  const detail = commissionistDetailFromObservation(movement?.observacion);
  const explicitKind = normalizeSearch(detail?.tipoComision || movement?.tipoComision || "");
  if (explicitKind === "efectivo") return "efectivo";
  if (explicitKind === "facturado") return "facturado";
  const text = normalizeSearch(`${movement?.concepto || ""} ${movement?.comprobante || ""} ${movement?.observacion || ""}`);
  return text.includes("efectivo") ? "efectivo" : "facturado";
}

function commissionKindLabel(movement) {
  return commissionKind(movement) === "efectivo" ? "Sobre efectivo" : "Sobre facturado";
}

function sameCommissionInvoiceMovement(movement, item, invoice) {
  if (!movement || !item) return false;
  if (String(movement.id || "") === String(item.movementId || item.id || "")) return true;
  if (invoice?.cliente && normalizeAccountName(movement.cliente) !== normalizeAccountName(invoice.cliente)) return false;
  const itemAmount = Number(item.importe || 0);
  const movementAmount = Number(movement.importePendiente ?? Math.abs(Number(movement.importe || 0)));
  if (itemAmount && Math.abs(Math.abs(movementAmount) - Math.abs(itemAmount)) > 0.01) return false;
  const sameOperation = item.operacion && movement.operacion && String(item.operacion) === String(movement.operacion);
  const sameReceipt = item.comprobante && movement.comprobante && normalizeSearch(item.comprobante) === normalizeSearch(movement.comprobante);
  const sameConcept = item.concepto && movement.concepto && normalizeSearch(item.concepto) === normalizeSearch(movement.concepto);
  return Boolean((sameOperation && sameReceipt) || (sameOperation && sameConcept) || (sameReceipt && sameConcept));
}

function applyCommissionInvoiceMarks(cuenta) {
  if (!cuenta || !Array.isArray(cuenta.movimientos)) return cuenta;
  const invoices = Array.isArray(cuenta.commissionInvoices) ? cuenta.commissionInvoices.filter((invoice) => !invoice.anulado) : [];
  invoices.forEach((invoice) => {
    (invoice.movimientos || []).forEach((item) => {
      const movement = cuenta.movimientos.find((candidate) => sameCommissionInvoiceMovement(candidate, item, invoice));
      if (!movement) return;
      movement.facturaComisionId = invoice.id;
      movement.facturaComision = invoice.numero;
      movement.fechaFacturaComision = invoice.fecha;
      movement.estadoFacturacionComision = "FACTURADO";
      movement.detalleFacturaComision = item.detalleComisionista || null;
    });
  });
  return cuenta;
}

function commissionSplitSummary(movements, viewMode = "CLIENTE") {
  const byClient = new Map();
  (movements || []).forEach((movement) => {
    const status = String(movement?.estado || "").toUpperCase();
    const commissionistSource = viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
    if (movement?.paymentId || status === "ANULADO") return;
    if (status === "IMPUTADO" && !commissionistSource) return;
    if (viewMode !== "COMISIONISTA" && (movement?.facturaComisionId || movement?.facturaComision)) return;
    if (!isCommissionPendingMovement(movement, viewMode)) return;
    const client = movement?.cliente || "Sin cliente";
    const row = byClient.get(client) || { cliente: client, facturado: 0, efectivo: 0, total: 0 };
    const amount = viewMode === "COMISIONISTA"
      ? isCommissionistSourceOperation(movement)
        ? Number(movement.importeComision || 0)
        : Math.abs(pendingSignedAmount(movement))
      : pendingSignedAmount(movement);
    if (commissionKind(movement) === "efectivo") row.efectivo += amount;
    else row.facturado += amount;
    row.total += amount;
    byClient.set(client, row);
  });
  return [...byClient.values()]
    .filter((row) => Math.abs(row.total) > 0.01 || Math.abs(row.facturado) > 0.01 || Math.abs(row.efectivo) > 0.01)
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.cliente.localeCompare(b.cliente));
}

function commissionSplitTotals(rows) {
  return (rows || []).reduce((totals, row) => ({
    facturado: totals.facturado + Number(row.facturado || 0),
    efectivo: totals.efectivo + Number(row.efectivo || 0),
    total: totals.total + Number(row.total || 0)
  }), { facturado: 0, efectivo: 0, total: 0 });
}

function clientCommissionInvoiceRows(words = [], exactClient = "") {
  if (!state.cuenta) return [];
  const query = normalizeSearch($("#cc-client-search")?.value || "");
  if (!query) return [];
  return (state.cuenta.movimientos || [])
    .filter((movement) => {
      const status = String(movement?.estado || "").toUpperCase();
      if (movement?.paymentId || status === "IMPUTADO" || status === "ANULADO") return false;
      if (movement?.facturaComisionId || movement?.facturaComision) return false;
      if (!isCommissionPendingMovement(movement, "CLIENTE")) return false;
      if (!matchesCurrentAccountClientSearch(movement, words, exactClient)) return false;
      return signedPendingAmount(movement) > 0.01;
    })
    .sort((a, b) => {
      const dateA = parseDisplayDate(a.vencimiento || a.fecha)?.getTime() || 0;
      const dateB = parseDisplayDate(b.vencimiento || b.fecha)?.getTime() || 0;
      return dateA - dateB || String(a.cliente || "").localeCompare(String(b.cliente || ""), "es");
    });
}

function refreshClientCommissionInvoiceSummary() {
  const selected = $all("[data-cc-commission-invoice-row]:checked");
  const total = selected.reduce((sum, checkbox) => sum + Number(checkbox.dataset.ccPending || 0), 0);
  const countNode = $("#cc-commission-invoice-count");
  if (!countNode) return;
  if (selected.length) {
    countNode.textContent = `${selected.length} seleccionada/s - ${moneyValue(total)}`;
  }
}

function renderClientCommissionInvoicePanel(rows) {
  const panel = $("#cc-commission-invoice-panel");
  if (!panel) return;
  const viewMode = $("#cc-view-mode")?.value || "CLIENTE";
  panel.hidden = viewMode !== "CLIENTE";
  if (panel.hidden) return;
  const query = ($("#cc-client-search")?.value || "").trim();
  const countNode = $("#cc-commission-invoice-count");
  const body = $("#cc-commission-invoice-body");
  if (!body || !countNode) return;
  countNode.textContent = rows.length
    ? `${rows.length} comision/es disponibles`
    : query
      ? "Sin comisiones pendientes para facturar"
      : "Busque un cliente";
  body.innerHTML = rows.length
    ? rows.map((movement) => {
        const pending = Math.abs(Number(movement.importePendiente ?? movement.importe ?? 0));
        const kind = commissionKind(movement) === "efectivo" ? "Sobre efectivo" : "Sobre facturado";
        return `
          <tr>
            <td><input type="checkbox" data-cc-commission-invoice-row="${escapeHtml(movement.id)}" data-cc-pending="${pending}"></td>
            <td>${escapeHtml(movement.vencimiento || movement.fecha || "-")}</td>
            <td>${escapeHtml(movement.cliente || "-")}</td>
            <td>${escapeHtml(kind)}${movement.concepto ? `<br><small>${escapeHtml(movement.concepto)}</small>` : ""}</td>
            <td>${escapeHtml(movement.comprobante || "-")}</td>
            <td>${moneyValue(pending)}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="6">${query ? "No hay comisiones pendientes sin facturar para este cliente." : "Busque un cliente para seleccionar comisiones."}</td></tr>`;
}

function currentAccountConceptText(movement, viewMode) {
  const invoiceSuffix = movement.facturaComision ? ` | Factura comision: ${movement.facturaComision}` : "";
  if (viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement)) {
    return `Operacion origen de comision - ${commissionKindLabel(movement)} - ${movement.concepto || "-"}${movement.baseComision ? ` - Base ${moneyValue(movement.baseComision)}` : ""}${movement.porcComision ? ` - ${plainNumberValue(movement.porcComision)}%` : ""}`;
  }
  if (viewMode !== "CONSIGNATARIA") return `${movement.concepto || "-"}${invoiceSuffix}`;
  if (isConsigneeOwnCharge(movement)) {
    return `Comision / diferencia pendiente de Gonzalo Espinosa${movement.contraparte ? ` - por ${movement.contraparte}` : ""}${invoiceSuffix}`;
  }
  if (isConsigneeBuyerReceivable(movement)) {
    return `A recibir via consignataria - ${movement.concepto || "-"}`;
  }
  if (isConsigneeInformationalDue(movement)) {
    const action = Number(movement.importe || 0) < 0 ? "La consignataria debe pagar a" : "La consignataria debe cobrar de";
    return `${action} ${movement.cliente || "-"} - ${movement.concepto || "-"}${invoiceSuffix}`;
  }
  return `${movement.concepto || "-"}${invoiceSuffix}`;
}

function movementCommissionistKey(movement) {
  const directCommissionist = normalizeSearch(movement.comisionista || "");
  if (directCommissionist) return directCommissionist;
  const detail = commissionistDetailFromObservation(movement.observacion);
  const detailCommissionist = normalizeSearch(detail?.comisionista || "");
  if (detailCommissionist) return detailCommissionist;
  if (normalizeSearch(movement.concepto).includes("comisionista")) return normalizeSearch(movement.cliente);
  return "";
}

function isCommissionistClientName(name) {
  const key = normalizeSearch(name);
  if (!key) return false;
  return (state.clientes || []).some((client) => {
    const type = normalizeSearch(client.tipo);
    return normalizeSearch(client.nombre) === key && (type === "comisionista" || type === "consignataria");
  });
}

function movementCommissionistAccountKey(movement) {
  const directCommissionist = normalizeSearch(movement.comisionista || "");
  if (directCommissionist) return directCommissionist;
  const detail = commissionistDetailFromObservation(movement.observacion);
  const detailCommissionist = normalizeSearch(detail?.comisionista || "");
  if (detailCommissionist) return detailCommissionist;
  if (normalizeSearch(movement.concepto).includes("comisionista")) return normalizeSearch(movement.cliente);
  if (movement.paymentId && isCommissionistClientName(movement.cliente)) return normalizeSearch(movement.cliente);
  return "";
}

function isCommissionistSourceOperation(movement) {
  return Boolean(normalizeSearch(movement?.comisionista || ""))
    && String(movement?.origen || "").toUpperCase() === "EXTERNO"
    && !commissionistDetailFromObservation(movement?.observacion)
    && !normalizeSearch(movement?.concepto || "").includes("comisionista");
}

function isCommissionistSourceLiquidated(movement) {
  if (!isCommissionistSourceOperation(movement)) return false;
  const key = normalizeSearch(movement.comisionista || "");
  const id = String(movement.id || "");
  const receiptKey = [
    normalizeSearch(movement.comprobante || ""),
    normalizeSearch(movement.cliente || ""),
    normalizeSearch(movement.fecha || movement.vencimiento || "")
  ].join("|");
  return (state.cuenta?.movimientos || []).some((candidate) => {
    const detail = commissionistDetailFromObservation(candidate.observacion);
    if (!detail || normalizeSearch(detail.comisionista || "") !== key) return false;
    return (Array.isArray(detail.items) ? detail.items : []).some((item) => {
      if (String(item.id || "") === id) return true;
      const itemReceiptKey = [
        normalizeSearch(item.comprobante || ""),
        normalizeSearch(item.vendedor || ""),
        normalizeSearch(item.fecha || "")
      ].join("|");
      return itemReceiptKey === receiptKey;
    });
  });
}

function currentAccountMovementStatusForDisplay(movement, viewMode) {
  if (viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement)) {
    return isCommissionistSourceLiquidated(movement) ? "Comision liquidada" : "Pendiente de liquidar";
  }
  return movement.estado || "-";
}

function currentAccountMovementStatusFilterValue(movement, viewMode) {
  if (viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement)) {
    return isCommissionistSourceLiquidated(movement) ? "IMPUTADO" : "PENDIENTE";
  }
  return String(movement.estado || "").toUpperCase();
}

function matchesCurrentAccountMovementStatus(movement, viewMode, filter) {
  if (filter === "TODOS") return true;
  const status = currentAccountMovementStatusFilterValue(movement, viewMode);
  return status === filter || (filter === "PENDIENTE" && status === "PARCIAL");
}

function currentAccountBalanceMovements(movements, viewMode) {
  if (viewMode === "CONSIGNATARIA") {
    return (movements || [])
      .filter((movement) => !isConsigneeBuyerReceivable(movement))
      .filter((movement) => !movement.facturaComisionId && !movement.facturaComision)
      .filter((movement) => isConsigneeOwnCharge(movement) || movementCommissionistAccountKey(movement));
  }
  if (viewMode === "COMISIONISTA") {
    return (movements || [])
      .filter((movement) => !isCommissionistSourceOperation(movement))
      .filter((movement) => !movement.paymentId);
  }
  return movements || [];
}

function matchesCurrentAccountClientSearch(movement, words, exactClient = "") {
  if (exactClient) return movementAccountEntities(movement).includes(exactClient);
  if (!words.length) return true;
  const haystack = normalizeSearch(`${movement.cliente} ${movement.contraparte || ""} ${movement.consignataria || ""} ${movement.comprobante} ${movement.concepto}`);
  return words.every((word) => haystack.includes(word));
}

function matchesCurrentAccountConsigneeSearch(movement, words, exactConsignee = "") {
  const consignee = movementConsigneeKey(movement);
  const commissionistAccount = movementCommissionistAccountKey(movement);
  if (exactConsignee) return consignee === exactConsignee || commissionistAccount === exactConsignee;
  if (!words.length) return true;
  const haystack = normalizeSearch(`${movement.consignataria || ""} ${movement.cliente || ""} ${movement.contraparte || ""} ${movement.comprobante || ""} ${movement.concepto || ""}`);
  return words.every((word) => haystack.includes(word));
}

function matchesCurrentAccountCommissionistSearch(movement, words, exactCommissionist = "") {
  const commissionist = movementCommissionistAccountKey(movement);
  if (exactCommissionist) return commissionist === exactCommissionist;
  if (!words.length) return Boolean(commissionist);
  if (!commissionist) return false;
  const detail = commissionistDetailFromObservation(movement.observacion);
  const haystack = normalizeSearch(`${commissionist} ${detail?.comisionista || ""} ${movement.comisionista || ""}`);
  return words.every((word) => haystack.includes(word));
}

function currentAccountKeywordText(movement) {
  const detail = commissionistDetailFromObservation(movement.observacion);
  const detailText = detail
    ? [
        detail.comisionista,
        detail.periodoDesde,
        detail.periodoHasta,
        ...(Array.isArray(detail.items) ? detail.items.flatMap((item) => [
          item.id,
          item.origen,
          item.vendedor,
          item.comprador,
          item.comprobante
        ]) : [])
      ].filter(Boolean).join(" ")
    : "";
  return normalizeSearch([
    movement.id,
    movement.paymentId,
    movement.operacion,
    movement.cliente,
    movement.contraparte,
    movement.vendedor,
    movement.comprador,
    movement.consignataria,
    movement.comisionista,
    movement.consignatariaCuenta,
    movement.concepto,
    movement.comprobante,
    movement.facturaComision,
    movement.observacion,
    movement.cuentaAsociada,
    movement.tipoOrigen,
    detailText
  ].filter(Boolean).join(" "));
}

function matchesCurrentAccountKeyword(movement, words) {
  if (!words?.length) return true;
  const headsIndex = words.findIndex((word, index) => /^\d+$/.test(word) && /^(?:cabezas?|animales|animal|cab\.?)$/.test(words[index + 1] || ""));
  if (headsIndex !== -1) {
    const heads = currentAccountOperationHeads(movement);
    if (!heads || heads !== Number(words[headsIndex])) return false;
  }
  const haystack = currentAccountKeywordText(movement);
  return words.every((word, index) => (headsIndex !== -1 && (index === headsIndex || index === headsIndex + 1)) || haystack.includes(word));
}

function currentAccountOperationType(movement) {
  const text = normalizeSearch(`${movement.tipoOperacion || ""} ${movement.tipo || ""} ${movement.concepto || ""}`);
  if (text.includes("consignada")) return "CONSIGNADA";
  if (text.includes("directa")) return "DIRECTA";
  return "";
}

function matchesCurrentAccountOperationType(movement, filter) {
  if (!filter || filter === "TODOS") return true;
  return currentAccountOperationType(movement) === filter;
}

function commissionistDetailFromObservation(observation) {
  const text = String(observation || "").trim();
  if (!text.startsWith("COMISIONISTA_DETALLE:")) return null;
  try {
    return JSON.parse(text.slice("COMISIONISTA_DETALLE:".length));
  } catch (error) {
    return null;
  }
}

function commissionistOperationNumbers(movement, detail) {
  const items = Array.isArray(detail?.items) ? detail.items : [];
  return [...new Set([movement.operacion, ...items.map((item) => item?.operacion || item?.id)]
    .map((value) => String(value || "").trim())
    .filter((value) => /^\d{4}-\d{4,}$/.test(value)))];
}

function commissionistOperationButtonHtml(number) {
  const id = escapeHtml(number);
  return `<button type="button" class="small-button" data-commissionist-open-operation="${id}" aria-label="Ver operacion ${id}">${id}</button>`;
}

function commissionistOperationNumbersHtml(numbers) {
  const buttons = numbers.map(commissionistOperationButtonHtml);
  if (buttons.length <= 3) return buttons.join("<br>") || "-";
  return `${buttons[0]}<details><summary>${buttons.length - 1} mas</summary>${buttons.slice(1).join("<br>")}</details>`;
}

async function openCommissionistOperation(button) {
  if (state.commissionistOperationOpening) return;
  const operationId = button.dataset.commissionistOpenOperation;
  const origin = { button, scrollY: window.scrollY };
  state.commissionistOperationOpening = true;
  button.disabled = true;
  try {
    await openSale(operationId);
    if (state.vista !== "comisionistas") return;
    state.commissionistOperationReturn = origin;
    setView("operaciones");
    $("#operation-return-commissionist").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (error) {
    if (state.vista === "comisionistas") window.alert(`No se pudo abrir la operacion ${operationId}. ${error.message}`);
  } finally {
    state.commissionistOperationOpening = false;
    button.disabled = false;
  }
}

function commissionistDetailSubtotals(rows) {
  return rows.reduce((totals, row) => {
    const bucket = isCashDetailRow(row) ? "efectivo" : "facturado";
    totals[bucket].base += Number(row.base || 0);
    totals[bucket].comision += Number(row.comision || 0);
    totals[bucket].items += 1;
    return totals;
  }, {
    facturado: { base: 0, comision: 0, items: 0 },
    efectivo: { base: 0, comision: 0, items: 0 }
  });
}

function commissionistDetailSubtotalHtml(subtotals) {
  return `
    <div class="commissionist-subtotals">
      <div><span>A facturar</span><strong>${moneyValue(subtotals.facturado.comision)}</strong><small>Base ${moneyValue(subtotals.facturado.base)} - ${subtotals.facturado.items} item/s</small></div>
      <div><span>A cobrar en efectivo</span><strong>${moneyValue(subtotals.efectivo.comision)}</strong><small>Base ${moneyValue(subtotals.efectivo.base)} - ${subtotals.efectivo.items} item/s</small></div>
    </div>`;
}

function commissionistDetailHtml(detail) {
  const rows = Array.isArray(detail.items) ? detail.items : [];
  if (!rows.length) return "";
  const subtotals = commissionistDetailSubtotals(rows);
  return `
    <div class="cc-commissionist-detail">
      <strong>Detalle comisionista: ${escapeHtml(detail.comisionista || "-")} - ${escapeHtml(detail.porcentaje || "0")}%</strong>
      <span>Importe bruto ${moneyValue(detail.base)} | Comision ${moneyValue(detail.comision)}</span>
      ${commissionistDetailSubtotalHtml(subtotals)}
      <table>
        <thead><tr><th>Origen</th><th>Fecha</th><th>Operacion / mov.</th><th>Comprobante</th><th>Importe bruto</th><th>%</th><th>Comision</th></tr></thead>
        <tbody>${rows.map((row) => `<tr class="${isCashDetailRow(row) ? "movement-cash" : ""}"><td>${escapeHtml(row.origen || "-")}</td><td>${escapeHtml(row.fecha || "-")}</td><td>${escapeHtml(row.id || "-")}</td><td>${escapeHtml(row.comprobante || "-")}</td><td>${moneyValue(row.base)}</td><td>${row.porcentaje ? escapeHtml(row.porcentaje) : "-"}</td><td>${moneyValue(row.comision)}</td></tr>`).join("")}</tbody>
      </table>
    </div>`;
}

function commissionistStatusRows(commissionistName = $("#commissionist-client")?.value || "") {
  const key = normalizeSearch(commissionistName);
  if (!key || !state.cuenta) return [];
  return (state.cuenta.movimientos || [])
    .filter((movement) => !movement.paymentId)
    .filter((movement) => commissionistAccountMovementApplies(movement, commissionistName)
      || normalizeSearch(movement.cliente) === key
      || normalizeSearch(commissionistDetailFromObservation(movement.observacion)?.comisionista) === key)
    .filter((movement) => commissionistAccountMovementApplies(movement, commissionistName)
      || normalizeSearch(movement.concepto).includes("comisionista")
      || commissionistDetailFromObservation(movement.observacion))
    .map((movement) => {
      const detail = commissionistDetailFromObservation(movement.observacion);
      const subtotals = detail ? commissionistDetailSubtotals(detail.items || []) : {
        facturado: { comision: Math.abs(Number(movement.importe || 0)), base: 0, items: 0 },
        efectivo: { comision: 0, base: 0, items: 0 }
      };
      const total = Math.abs(Number(movement.importe || 0)) || Math.abs(Number(subtotals.facturado.comision || 0) + Number(subtotals.efectivo.comision || 0));
      const pending = Number(movement.importePendiente ?? total);
      const paid = Math.max(total - Math.abs(pending), 0);
      const isGeneratedCommissionistMovement = Boolean(detail)
        || normalizeSearch(movement.concepto || "").includes("comisionista");
      return {
        id: movement.id,
        fecha: movement.fecha || movement.vencimiento || "",
        operationNumbers: commissionistOperationNumbers(movement, detail),
        comprobante: movement.facturaComision
          ? `${movement.facturaComision} (${movement.comprobante || "-"})`
          : movement.comprobante || (detail?.periodoDesde && detail?.periodoHasta ? `${detail.periodoDesde} / ${detail.periodoHasta}` : "-"),
        facturado: Number(subtotals.facturado.comision || 0),
        efectivo: Number(subtotals.efectivo.comision || 0),
        total,
        pending: Math.abs(pending),
        paid,
        estado: movement.facturaComision ? `FACTURADO - ${movement.estado || "PENDIENTE"}` : `SIN FACTURAR - ${movement.estado || "PENDIENTE"}`,
        canDelete: isGeneratedCommissionistMovement && canEditExternalMovement(movement)
      };
    })
    .sort((a, b) => (parseDisplayDate(b.fecha)?.getTime() || 0) - (parseDisplayDate(a.fecha)?.getTime() || 0));
}

function renderCommissionistStatus() {
  if (!$("#commissionist-status-body")) return;
  const rows = commissionistStatusRows();
  const totals = rows.reduce((acc, row) => {
    const pendingRatio = row.total ? row.pending / row.total : 0;
    acc.pendingFacturado += row.facturado * pendingRatio;
    acc.pendingEfectivo += row.efectivo * pendingRatio;
    acc.pending += row.pending;
    acc.paid += row.paid;
    return acc;
  }, { pendingFacturado: 0, pendingEfectivo: 0, pending: 0, paid: 0 });
  $("#commissionist-pending-invoiced").textContent = moneyValue(totals.pendingFacturado);
  $("#commissionist-pending-cash").textContent = moneyValue(totals.pendingEfectivo);
  $("#commissionist-pending-total").textContent = moneyValue(totals.pending);
  $("#commissionist-paid-total").textContent = moneyValue(totals.paid);
  $("#commissionist-status-summary").textContent = rows.length ? `${rows.length} liquidacion/es encontradas` : "Sin movimientos para ese comisionista";
  $("#commissionist-status-body").innerHTML = rows.length
    ? rows.map((row) => `<tr>
        <td>${escapeHtml(row.fecha || "-")}</td>
        <td>${escapeHtml(row.comprobante || "-")}</td>
        <td>${commissionistOperationNumbersHtml(row.operationNumbers)}</td>
        <td class="amount">${moneyValue(row.facturado)}</td>
        <td class="amount">${moneyValue(row.efectivo)}</td>
        <td class="amount">${moneyValue(row.total)}</td>
        <td class="amount ${row.pending > 0.01 ? "negative" : "positive"}">${moneyValue(row.pending)}</td>
        <td>${escapeHtml(row.pending > 0.01 ? row.estado : "PAGADO")}</td>
        <td>${row.canDelete ? `<button type="button" class="small-button danger-button" data-commissionist-status-delete="${escapeHtml(row.id)}">Anular</button>` : "-"}</td>
      </tr>`).join("")
    : `<tr><td colspan="9">Seleccione un comisionista para ver su estado.</td></tr>`;
}

function isCashDetailRow(row) {
  return normalizeSearch(`${row?.origen || ""} ${row?.comprobante || ""} ${row?.comprador || ""} ${row?.concepto || ""}`).includes("efectivo");
}

function canEditExternalMovement(movement) {
  const origin = String(movement?.origen || "").toUpperCase();
  const id = String(movement?.id || "");
  const isExternalId = id.startsWith("EXT-");
  const isExternalOrigin = origin === "EXTERNO" || origin === "COMISION";
  return Boolean(id) && (isExternalId || isExternalOrigin) && !movement.paymentId && !movement.operacion;
}

function externalMovementActions(movement) {
  return canEditExternalMovement(movement)
    ? `<button type="button" class="small-button" data-cc-edit-external="${escapeHtml(movement.id)}">Editar</button> <button type="button" class="small-button danger-button" data-cc-delete-external="${escapeHtml(movement.id)}">Eliminar</button>`
    : "";
}

function currentAccountQuickPaymentButton(movement) {
  if (!movement || movement.paymentId) return "";
  const viewMode = $("#cc-view-mode")?.value || "";
  if (viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement)) return "";
  if (viewMode === "CONSIGNATARIA" && isConsigneeLinkedPending(movement)) return "";
  const status = String(movement.estado || "").toUpperCase();
  if (status === "IMPUTADO" || status === "ANULADO") return "";
  const amount = pendingSignedAmount(movement);
  if (Math.abs(amount) <= 0.01) return "";
  const label = amount < 0 ? "Registrar pago" : "Registrar cobro";
  return `<button type="button" class="small-button" data-cc-quick-payment="${escapeHtml(movement.id)}">${label}</button>`;
}

function renderCurrentAccountClassificationOptions() {
  const movements = state.cuenta?.movimientos || [];
  const accounts = new Set();
  const origins = new Set(["Remate", "Venta a feria", "Venta directa", "Adelanto", "Flete"]);
  movements.forEach((movement) => {
    if (String(movement.cuentaAsociada || "").trim()) accounts.add(String(movement.cuentaAsociada).trim());
    if (String(movement.tipoOrigen || "").trim()) origins.add(String(movement.tipoOrigen).trim());
  });
  (state.cuenta?.pagos || []).forEach((payment) => {
    if (String(payment.cuentaAsociada || "").trim()) accounts.add(String(payment.cuentaAsociada).trim());
    if (String(payment.tipoOrigen || "").trim()) origins.add(String(payment.tipoOrigen).trim());
  });
  const render = (selector, values) => {
    const node = $(selector);
    if (!node) return;
    node.innerHTML = Array.from(values)
      .sort((a, b) => a.localeCompare(b, "es"))
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join("");
  };
  render("#cc-associated-account-list", accounts);
  render("#cc-origin-type-list", origins);
}

function renderAssociatedAccountBalances({ viewMode, words, exactClient, associatedAccountFilter, originTypeFilter }) {
  const panel = $("#cc-associated-balance-panel");
  const body = $("#cc-associated-balance-body");
  const totalNode = $("#cc-associated-balance-total");
  if (!panel || !body || !totalNode) return;
  if (viewMode !== "CLIENTE") {
    panel.hidden = true;
    return;
  }
  const groups = new Map();
  const addBalance = ({ client, account, origin, amount }) => {
    if (!Number(amount)) return;
    const key = [normalizeSearch(client), normalizeSearch(account), normalizeSearch(origin)].join("|");
    const row = groups.get(key) || { client, account, origin, balance: 0 };
    row.balance += Number(amount);
    groups.set(key, row);
  };
  (state.cuenta?.movimientos || [])
    .filter((movement) => String(movement.estado || "").toUpperCase() !== "ANULADO")
    .filter((movement) => !movement.paymentId)
    .filter((movement) => movement.cuentaAsociada || movement.tipoOrigen)
    .filter((movement) => matchesCurrentAccountClientSearch(movement, words, exactClient))
    .filter((movement) => !associatedAccountFilter || normalizeSearch(movement.cuentaAsociada || "").includes(associatedAccountFilter))
    .filter((movement) => !originTypeFilter || normalizeSearch(movement.tipoOrigen || "").includes(originTypeFilter))
    .forEach((movement) => {
      const client = movement.cliente || "Sin cliente";
      const account = movement.cuentaAsociada || "Sin cuenta informada";
      const origin = movement.tipoOrigen || "Sin origen informado";
      addBalance({ client, account, origin, amount: signedPendingAmount(movement) });
    });
  (state.cuenta?.pagos || [])
    .filter((payment) => !payment.anulado && Number(payment.saldoFavorDisponible ?? payment.saldoFavor ?? 0) > 0.01)
    .filter((payment) => payment.cuentaAsociada || payment.tipoOrigen)
    .filter((payment) => matchesCurrentAccountClientSearch(payment, words, exactClient))
    .filter((payment) => !associatedAccountFilter || normalizeSearch(payment.cuentaAsociada || "").includes(associatedAccountFilter))
    .filter((payment) => !originTypeFilter || normalizeSearch(payment.tipoOrigen || "").includes(originTypeFilter))
    .forEach((payment) => {
      const type = String(payment.tipo || "").toUpperCase();
      const sign = type === "PAGO" ? 1 : type === "COBRO" ? -1 : 0;
      if (!sign) return;
      addBalance({
        client: payment.cliente || "Sin cliente",
        account: payment.cuentaAsociada || "Sin cuenta informada",
        origin: payment.tipoOrigen || "Sin origen informado",
        amount: sign * Math.abs(Number(payment.saldoFavorDisponible ?? payment.saldoFavor ?? 0))
      });
    });
  const rows = [...groups.values()]
    .filter((row) => Math.abs(row.balance) > 0.01)
    .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.account.localeCompare(b.account, "es"));
  panel.hidden = !rows.length;
  if (!rows.length) {
    body.innerHTML = "";
    totalNode.textContent = "Sin saldos asociados";
    return;
  }
  const total = rows.reduce((sum, row) => sum + row.balance, 0);
  totalNode.textContent = `Saldo asociado ${moneyValue(total)}`;
  body.innerHTML = rows.map((row) => `<tr>
    <td>${escapeHtml(row.client)}</td>
    <td><strong>${escapeHtml(row.account)}</strong></td>
    <td>${escapeHtml(row.origin)}</td>
    <td class="${row.balance > 0 ? "positive" : "negative"}">${row.balance > 0 ? "A recuperar / cobrar" : "Disponible / a pagar"}</td>
    <td class="amount ${row.balance > 0 ? "positive" : "negative"}">${moneyValue(Math.abs(row.balance))}</td>
  </tr>`).join("");
}

function currentAccountOverpaymentRows(payments, { viewMode, words, exactClient, associatedAccountFilter, originTypeFilter }) {
  if (viewMode !== "CLIENTE" || !words.length) return [];
  return payments.filter((payment) => !payment.anulado && payment.tipo === "COBRO" && Number(payment.saldoFavor) > 0
    && matchesCurrentAccountClientSearch(payment, words, exactClient)
    && (!associatedAccountFilter || normalizeSearch(payment.cuentaAsociada).includes(associatedAccountFilter))
    && (!originTypeFilter || normalizeSearch(payment.tipoOrigen).includes(originTypeFilter)));
}

function currentAccountAdvanceAvailable(payment) {
  return Number(payment.saldoFavorDisponible ?? payment.saldoFavor ?? 0);
}

function currentAccountNetToPay(rows, payments, { viewMode, exactClient, associatedAccountFilter, originTypeFilter }) {
  if (viewMode !== "CLIENTE" || !exactClient) return null;
  const due = rows.filter((row) => !row.paymentId && row.estado !== "ANULADO" && row.estado !== "IMPUTADO"
    && normalizeSearch(row.cliente) === exactClient && signedPendingAmount(row) > 0);
  const advances = currentAccountOverpaymentRows(payments, {
    viewMode, exactClient, words: [exactClient], associatedAccountFilter, originTypeFilter
  });
  if (!advances.length) return null;
  const usable = advances.filter((receipt) => {
    const account = normalizeSearch(receipt.cuentaAsociada);
    const origin = normalizeSearch(receipt.tipoOrigen);
    // A credit assigned to a specific account or origin must not offset a different business.
    if (!due.length) return (!account || account === associatedAccountFilter) && (!origin || origin === originTypeFilter);
    return due.every((row) => (!account || account === normalizeSearch(row.cuentaAsociada))
      && (!origin || origin === normalizeSearch(row.tipoOrigen)));
  });
  const gross = due.reduce((sum, row) => sum + Math.round(signedPendingAmount(row) * 100), 0);
  const credit = usable.reduce((sum, row) => sum + Math.round(currentAccountAdvanceAvailable(row) * 100), 0);
  return { gross: gross / 100, credit: credit / 100, net: Math.max(0, gross - credit) / 100 };
}

function currentAccountNetToPayHtml(summary) {
  if (!summary) return "";
  return `<div><span>Pendiente bruto a pagar</span><strong>${moneyValue(summary.gross)}</strong></div>
    <div><span>Saldo a favor aplicable</span><strong>${moneyValue(summary.credit)}</strong></div>
    <div class="net-card"><span>Neto a pagar</span><strong>${moneyValue(summary.net)}</strong></div>`;
}

function renderCurrentAccountOverpayments(filters) {
  const rows = currentAccountOverpaymentRows(state.cuenta.pagos || [], filters);
  $("#cc-overpayment-panel").hidden = !rows.length;
  const cents = rows.reduce((sum, row) => sum + Math.round(currentAccountAdvanceAvailable(row) * 100), 0);
  $("#cc-overpayment-total").textContent = `Disponible: ${moneyValue(cents / 100)}`;
  $("#cc-overpayment-body").innerHTML = rows.map((row) => `<tr>
    <td>${escapeHtml(row.fecha || "-")}</td><td>${escapeHtml(row.cliente || "-")}</td>
    <td><strong>${escapeHtml(row.id)}</strong></td><td>${escapeHtml(row.cuentaAsociada || "-")}</td>
    <td class="amount">${moneyValue(row.saldoFavor)}</td>
    <td class="amount">${moneyValue(currentAccountAdvanceAvailable(row))}</td>
    <td>${(row.usosSaldoFavor || []).map((item) => `${escapeHtml(item.recibo)}: ${moneyValue(item.importe)}`).join("<br>") || "-"}</td>
    <td><button type="button" class="small-button" data-cc-overpayment-receipt="${escapeHtml(row.id)}">Ver recibo</button></td>
  </tr>`).join("");
}

function renderCuentaCorriente() {
  if (!state.cuenta) return;
  renderCurrentAccountClassificationOptions();
  const query = normalizeSearch($("#cc-client-search").value);
  const keywordWords = normalizeSearch($("#cc-keyword-filter")?.value || "").split(" ").filter(Boolean);
  const viewMode = $("#cc-view-mode").value;
  const statusFilter = $("#cc-status-filter").value;
  const conceptSelect = $("#cc-concept-filter");
  const buyerReceivableOption = conceptSelect.querySelector('option[value="COBRO_CONSIGNATARIA"]');
  buyerReceivableOption.hidden = buyerReceivableOption.disabled = viewMode !== "CONSIGNATARIA";
  if (buyerReceivableOption.disabled && conceptSelect.value === "COBRO_CONSIGNATARIA") conceptSelect.value = "TODOS";
  const conceptFilter = conceptSelect.value;
  const cashOnly = $("#cc-due-cash-only");
  cashOnly.checked = conceptFilter === "EFECTIVO";
  const dueStatus = $("#cc-due-period-status").value;
  const operationTypeFilter = $("#cc-operation-type-filter")?.value || "TODOS";
  const dueFilter = $("#cc-due-filter").value;
  const dateFrom = parseInputDate($("#cc-date-from").value);
  const dateTo = parseInputDate($("#cc-date-to").value);
  const associatedAccountFilter = normalizeSearch($("#cc-associated-account-filter")?.value || "");
  const originTypeFilter = normalizeSearch($("#cc-origin-type-filter")?.value || "");
  const duePanelRange = getCurrentAccountDuePanelRange();
  const words = query.split(" ").filter(Boolean);
  renderCommissionCreditNotes(words);
  const exactClient = viewMode === "CLIENTE" ? getExactCurrentAccountClient(query) : "";
  const exactConsignee = viewMode === "CONSIGNATARIA" ? getExactCurrentAccountConsignee(query) : "";
  const exactCommissionist = viewMode === "COMISIONISTA" ? getExactCurrentAccountCommissionist(query) : "";
  const allMovements = state.cuenta.movimientos || [];
  const movements = allMovements.filter((movement) => {
    const matchesEntity = viewMode === "CONSIGNATARIA"
      ? matchesCurrentAccountConsigneeSearch(movement, words, exactConsignee)
      : viewMode === "COMISIONISTA"
        ? matchesCurrentAccountCommissionistSearch(movement, words, exactCommissionist)
        : matchesCurrentAccountClientSearch(movement, words, exactClient);
    if (!matchesEntity) return false;
    if (!matchesCurrentAccountMovementStatus(movement, viewMode, statusFilter)) return false;
    if (conceptFilter === "COBRO_CONSIGNATARIA" && !isConsigneeBuyerReceivable(movement)) return false;
    if (conceptFilter === "EFECTIVO" && !isCurrentAccountCashBalance(movement)) return false;
    if (conceptFilter === "COMISION") {
      const commissionistSource = viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
      if (!isCommissionPendingMovement(movement, viewMode) || (String(movement.estado || "").toUpperCase() === "IMPUTADO" && !commissionistSource)) return false;
    }
    if (!matchesCurrentAccountOperationType(movement, operationTypeFilter)) return false;
    if (!matchesCurrentAccountKeyword(movement, keywordWords)) return false;
    if (associatedAccountFilter && !normalizeSearch(movement.cuentaAsociada || "").includes(associatedAccountFilter)) return false;
    if (originTypeFilter && !normalizeSearch(movement.tipoOrigen || "").includes(originTypeFilter)) return false;
    if (!matchesCurrentAccountDateRange(movement, dateFrom, dateTo)) return false;
    return matchesCurrentAccountDueFilter(movement, dueFilter);
  });
  const balanceMovements = currentAccountBalanceMovements(movements, viewMode);
  const balance = statusFilter === "PENDIENTE" || viewMode === "CONSIGNATARIA" || viewMode === "COMISIONISTA"
    ? balanceMovements.reduce((sum, movement) => sum + pendingSignedAmount(movement), 0)
    : balanceMovements.reduce((sum, movement) => sum + Number(movement.importe || 0), 0);
  const selectedClient = words.length ? $("#cc-client-search").value.trim() : (viewMode === "CONSIGNATARIA" ? "Todas las consignatarias" : viewMode === "COMISIONISTA" ? "Todos los comisionistas" : "Todos");

  $("#cc-selected-client").textContent = selectedClient || "Todos";
  const balanceLabel = document.querySelector("#cc-selected-balance")?.previousElementSibling;
  if (balanceLabel) balanceLabel.textContent = viewMode === "CONSIGNATARIA"
    ? "Comisiones pendientes"
    : viewMode === "COMISIONISTA"
      ? "Saldo comisionista"
      : "Saldo";
  $("#cc-selected-balance").textContent = moneyValue(balance);
  $("#cc-selected-balance").className = amountClass(balance);
  $("#cc-consignee-receivable-card").hidden = viewMode !== "CONSIGNATARIA" || conceptFilter === "COMISION";
  $("#cc-consignee-receivable-total").textContent = moneyValue(consigneeBuyerReceivableTotal(movements));
  $("#cc-selected-count").textContent = movements.length;
  const accountScope = { viewMode, words, exactClient, associatedAccountFilter, originTypeFilter };
  renderCurrentAccountOverpayments(accountScope);
  const netToPay = currentAccountNetToPay(movements, state.cuenta.pagos || [], accountScope);
  $("#cc-selected-balance").parentElement.hidden = conceptFilter === "COBRO_CONSIGNATARIA" || Boolean(netToPay);
  const netSummary = $("#cc-net-to-pay-summary");
  netSummary.hidden = !netToPay;
  netSummary.innerHTML = currentAccountNetToPayHtml(netToPay);
  renderAssociatedAccountBalances({ viewMode, words, exactClient, associatedAccountFilter, originTypeFilter });
  renderClientFundsSummary(viewMode === "CLIENTE" ? exactClient : "");
  const commissionRows = commissionSplitSummary(movements, viewMode);
  const commissionTotals = commissionSplitTotals(commissionRows);
  const commissionPanel = $("#cc-commission-summary-panel");
  if (commissionPanel) commissionPanel.hidden = !commissionRows.length;
  if ($("#cc-commission-summary-count")) {
    $("#cc-commission-summary-count").textContent = commissionRows.length
      ? `${commissionRows.length} cliente/s - Total ${moneyValue(commissionTotals.total)}`
      : "Sin comisiones pendientes";
  }
  if ($("#cc-commission-summary-body")) {
    $("#cc-commission-summary-body").innerHTML = commissionRows.length
      ? commissionRows.map((row) => `
          <tr>
            <td>${escapeHtml(row.cliente)}</td>
            <td class="${amountClass(row.facturado)}">${Math.abs(row.facturado) > 0.01 ? moneyValue(row.facturado) : "-"}</td>
            <td class="${amountClass(row.efectivo)}">${Math.abs(row.efectivo) > 0.01 ? moneyValue(row.efectivo) : "-"}</td>
            <td class="${amountClass(row.total)}">${moneyValue(row.total)}</td>
          </tr>
        `).join("") + `
          <tr>
            <th>Total</th>
            <th class="${amountClass(commissionTotals.facturado)}">${moneyValue(commissionTotals.facturado)}</th>
            <th class="${amountClass(commissionTotals.efectivo)}">${moneyValue(commissionTotals.efectivo)}</th>
            <th class="${amountClass(commissionTotals.total)}">${moneyValue(commissionTotals.total)}</th>
          </tr>
        `
      : `<tr><td colspan="4">Sin comisiones pendientes para esta busqueda.</td></tr>`;
  }
  renderClientCommissionInvoicePanel(clientCommissionInvoiceRows(words, exactClient));
  $("#cc-due-title").textContent = viewMode === "CONSIGNATARIA" ? "Vencimientos de clientes y comisiones" : "Vencimientos pendientes";
  $("#cc-due-subtitle").textContent = viewMode === "CONSIGNATARIA"
    ? "Incluye vencimientos vinculados como informativos, separados de las comisiones pendientes."
    : "Ordenados por fecha de vencimiento.";

  const imputationsByMovement = currentAccountImputationsByMovement();
  const operationsLayout = viewMode === "CLIENTE" && $("#cc-account-layout").value === "OPERACIONES";
  $("#cc-layout-toolbar").hidden = viewMode !== "CLIENTE";
  $("#cc-movement-list").hidden = operationsLayout;
  $("#cc-operation-list").hidden = !operationsLayout;
  if (operationsLayout) {
    renderCurrentAccountOperationList(movements, allMovements, words);
  }
  $("#cc-movements-body").innerHTML = operationsLayout ? "" : movements.length
    ? movements.slice(0, 200).map((movement) => {
        const detail = commissionistDetailFromObservation(movement.observacion);
        const payment = movement.paymentId
          ? (state.cuenta.pagos || []).find((item) => item.id === movement.paymentId)
          : null;
        const baseActions = movement.paymentId
          ? `${currentAccountReceiptViewButtons(payment || { id: movement.paymentId })} <button type="button" class="small-button" data-cc-payment-print="${escapeHtml(movement.paymentId)}">Imprimir/PDF</button>${payment?.rectificacion || movement.estado === "ANULADO" ? "" : ` ${payment?.tipo === "PAGO" && payment.instrumentos?.some(canReplaceCurrentAccountCheque) ? `<button type="button" class="small-button" data-cc-replace-cheques="${escapeHtml(movement.paymentId)}">Rectificar e-cheqs</button> ` : ""}<button type="button" class="small-button danger-button" data-cc-payment-cancel="${escapeHtml(movement.paymentId)}">Anular</button>`}`
          : movement.operacion
            ? `<button type="button" class="small-button" data-cc-operation-report="${escapeHtml(movement.operacion)}">Ver comprobante</button>`
            : externalMovementActions(movement);
        const quickAction = currentAccountQuickPaymentButton(movement);
        const amountDisplay = currentAccountScreenAmountForDisplay(movement, payment, viewMode);
        const imputationRows = currentAccountImputationRowsHtml(movement, imputationsByMovement.get(String(movement.id)) || [], 9);
        return `
        <tr class="${isCashMovement(movement) ? "movement-cash" : ""} ${isPriceDifferenceCommissionAdjustment(movement) ? "movement-adjustment" : ""} ${movement.estado === "ANULADO" ? "movement-cancelled" : ""}">
          <td>${escapeHtml(movement.fecha || "-")}</td>
          <td>${escapeHtml(movement.vencimiento || "-")}</td>
          <td>${escapeHtml(movement.cliente || "-")}</td>
          <td>${escapeHtml(viewMode === "CONSIGNATARIA" && isConsigneeBuyerReceivable(movement)
            ? currentAccountConceptText(movement, viewMode) : currentAccountMovementConceptForDisplay(movement, payment))}</td>
          <td>${currentAccountVoucherCell(movement, payment)}</td>
          <td>${currentAccountOperationCell(movement, null, viewMode)}</td>
          <td class="${amountDisplay.className}">${amountDisplay.text}</td>
          <td>${escapeHtml(currentAccountMovementStatusForDisplay(movement, viewMode))}</td>
          <td>${quickAction}${quickAction && baseActions ? " " : ""}${baseActions}${documentActionButtons(movement)}</td>
        </tr>
        ${compensationSummaryTableRow(payment, 9)}
        ${imputationRows}
        ${commissionPriceAdjustmentBreakdownRow(movement, 9)}
        ${detail ? `<tr class="cc-detail-row"><td colspan="9">${commissionistDetailHtml(detail)}</td></tr>` : ""}
      `;
      }).join("")
    : `<tr><td colspan="9">Sin movimientos para esta busqueda.</td></tr>`;

  const dueSource = viewMode === "COMISIONISTA" ? (state.cuenta.movimientos || []) : (state.cuenta.vencimientos || []);
  const due = dueSource.filter((movement) => {
    const commissionistSource = viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
    if (commissionistSource) {
      if (isCommissionistSourceLiquidated(movement)) return false;
      if (Math.abs(Number(movement.importeComision || 0)) <= 0.01) return false;
    } else {
      if (Math.abs(signedPendingAmount(movement)) <= 0.01) return false;
      if (movement.paymentId || ["IMPUTADO", "ANULADO"].includes(movement.estado)) return false;
    }
    const matchesEntity = viewMode === "CONSIGNATARIA"
      ? matchesCurrentAccountConsigneeSearch(movement, words, exactConsignee)
      : viewMode === "COMISIONISTA"
        ? matchesCurrentAccountCommissionistSearch(movement, words, exactCommissionist)
        : matchesCurrentAccountClientSearch(movement, words, exactClient);
    if (!matchesEntity) return false;
    if (conceptFilter === "COBRO_CONSIGNATARIA" && (!isConsigneeBuyerReceivable(movement)
      || !matchesCurrentAccountMovementStatus(movement, viewMode, statusFilter))) return false;
    if (conceptFilter === "COMISION" && !isCommissionPendingMovement(movement, viewMode)) return false;
    if (conceptFilter === "EFECTIVO" && !isCurrentAccountCashBalance(movement)) return false;
    if (!matchesCurrentAccountOperationType(movement, operationTypeFilter)) return false;
    if (!matchesCurrentAccountKeyword(movement, keywordWords)) return false;
    if (associatedAccountFilter && !normalizeSearch(movement.cuentaAsociada || "").includes(associatedAccountFilter)) return false;
    if (originTypeFilter && !normalizeSearch(movement.tipoOrigen || "").includes(originTypeFilter)) return false;
    return matchesCurrentAccountDuePeriod(movement, duePanelRange, dueStatus);
  });
  const shownDue = due.slice(0, 80);
  state.currentAccountExport = {
    movements, due, allMovements, payments: state.cuenta.pagos || [], viewMode, operationsLayout, words, selectedClient, balance, conceptFilter, dueStatus,
    netToPay, accountScope,
    operationRange: { from: dateFrom, to: dateTo },
    dueRange: duePanelRange
  };
  renderCurrentAccountDueSummary(due, shownDue.length, selectedClient, duePanelRange);
  $("#cc-due-body").innerHTML = shownDue.length
    ? shownDue.map((movement) => {
      const amountDisplay = currentAccountMovementAmountForDisplay(movement, null);
      return `
        <tr class="${isCashMovement(movement) ? "movement-cash" : ""} ${isPriceDifferenceCommissionAdjustment(movement) ? "movement-adjustment" : ""}">
          <td>${escapeHtml(movement.vencimiento || "-")}${currentAccountDueIsOverdue(movement.vencimiento) ? '<br><small class="subtle">Vencido</small>' : ""}</td>
          <td>${escapeHtml(movement.cliente || "-")}</td>
          <td>${escapeHtml(currentAccountConceptText(movement, viewMode))}</td>
          <td>${escapeHtml(movement.comprobante || "-")}</td>
          <td>${currentAccountOperationCell(movement, null, viewMode)}</td>
          <td class="${amountDisplay.className}">${amountDisplay.text}</td>
          <td>${currentAccountQuickPaymentButton(movement)}${externalMovementActions(movement)}</td>
        </tr>
      `;
    }).join("")
    : `<tr><td colspan="7">Sin vencimientos pendientes para esta busqueda.</td></tr>`;
}

function parseInputDate(value) {
  const text = String(value || "");
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function matchesCurrentAccountDateRange(movement, from, to) {
  if (!from && !to) return true;
  const date = parseDisplayDate(movement.fecha || movement.vencimiento);
  if (!date) return false;
  date.setHours(0, 0, 0, 0);
  if (from) {
    from.setHours(0, 0, 0, 0);
    if (date < from) return false;
  }
  if (to) {
    to.setHours(0, 0, 0, 0);
    if (date > to) return false;
  }
  return true;
}

function matchesCurrentAccountDueFilter(movement, filter) {
  if (!filter || filter === "TODOS") return true;
  if (String(movement.estado || "").toUpperCase() === "IMPUTADO" && !isCommissionistSourceOperation(movement)) return false;
  const due = parseDisplayDate(movement.vencimiento);
  if (!due) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);
  const days = Math.round((due.getTime() - today.getTime()) / 86400000);
  if (filter === "VENCIDOS") return days < 0;
  return days >= 0 && days <= Number(filter);
}

function populateCurrentAccountClients() {
  const consignees = Array.from(new Set((state.cuenta?.movimientos || [])
    .map((movement) => {
      const isConsigneeOwnMovement = String(movement.origen || "").toUpperCase() === "CONSIGNATARIA";
      return movement.consignatariaCuenta || isConsigneeOwnMovement ? movement.consignataria || movement.cliente : "";
    })
    .filter(Boolean)))
    .sort((a, b) => a.localeCompare(b, "es"));
  const names = Array.from(new Set([
    ...state.clientes.map((client) => client.nombre),
    ...consignees
  ].filter(Boolean))).sort((a, b) => a.localeCompare(b, "es"));
  $("#cc-client-list").innerHTML = names
    .map((name) => `<option value="${escapeHtml(name)}"></option>`)
    .join("");
}

function populateCommissionistClients() {
  const commissionistTypes = new Set(["comisionista", "consignataria"]);
  const usedAsCommissionist = (state.cuenta?.movimientos || [])
    .map((movement) => movement.comisionista)
    .filter(Boolean);
  const names = Array.from(new Set([
    ...state.clientes
      .filter((client) => commissionistTypes.has(normalizeSearch(client.tipo)))
      .map((client) => client.nombre),
    ...usedAsCommissionist
  ].filter(Boolean))).sort((a, b) => a.localeCompare(b, "es"));
  $("#commissionist-client-list").innerHTML = names
    .map((name) => `<option value="${escapeHtml(name)}"></option>`)
    .join("");
}

async function reloadCurrentAccount() {
  const version = accountDataVersion;
  const account = await fetchJson("/api/cuenta-corriente/resumen", { cache: "no-store" });
  if (version < loadedAccountVersion) return;
  state.cuenta = applyCommissionInvoiceMarks(account);
  loadedAccountVersion = version;
  renderMetrics();
  renderCuentaCorriente();
}

async function refreshCurrentAccountView(event) {
  const button = event.currentTarget;
  if (button.disabled) return;
  const status = $("#cc-refresh-status");
  button.disabled = true;
  status.textContent = "Actualizando...";
  try {
    await reloadCurrentAccount();
    status.textContent = "Cuenta actualizada.";
  } catch (error) {
    status.textContent = `No se pudo actualizar: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

function renderCommissionCreditNotes(words) {
  const panel = $("#cc-commission-credit-panel");
  const invoices = words.length ? (state.cuenta.commissionInvoices || []).filter((invoice) =>
    words.every((word) => normalizeSearch(invoice.cliente).includes(word))
    && (invoice.admiteNotaCredito || invoice.notasCredito?.length)
  ) : [];
  panel.hidden = !invoices.length;
  if (!invoices.some((invoice) => String(invoice.id) === $("#cc-commission-credit-invoice").value)) {
    $("#cc-commission-credit-form").hidden = true;
  }
  $("#cc-commission-credit-body").innerHTML = invoices.map((invoice) => `
    <tr>
      <td>${escapeHtml(invoice.cliente)}</td>
      <td>${escapeHtml(invoice.numero)}</td>
      <td>${escapeHtml(invoice.fecha)}</td>
      <td>${moneyValue(invoice.total)}</td>
      <td>${invoice.notasCredito.length ? `<details><summary>${moneyValue(invoice.importeNotasCredito)}</summary>
        ${invoice.notasCredito.map((note) => `<div>${escapeHtml(note.numero)} &middot; ${escapeHtml(note.fecha)} &middot; ${moneyValue(note.importeAplicado)}${note.importeAplicado !== note.importe ? ` (emitido: ${moneyValue(note.importe)})` : ""}</div>`).join("")}</details>` : "-"}</td>
      <td>${invoice.importeOtrasImputaciones == null ? "-" : moneyValue(invoice.importeOtrasImputaciones)}</td>
      <td><strong>${invoice.saldoPendiente == null ? "-" : moneyValue(invoice.saldoPendiente)}</strong></td>
      <td>${state.usuario?.rol === "ADMIN" && invoice.saldoPendiente > 0 ? `<button type="button" class="small-button" data-commission-credit-invoice="${escapeHtml(invoice.id)}">Aplicar NC</button>` : ""}</td>
    </tr>`).join("");
}

function openCommissionCreditNote(invoiceId) {
  const invoice = (state.cuenta?.commissionInvoices || []).find((item) => String(item.id) === invoiceId);
  if (!invoice?.saldoPendiente) return;
  const form = $("#cc-commission-credit-form");
  form.reset();
  $("#cc-commission-credit-invoice").value = invoiceId;
  $("#cc-commission-credit-title").textContent = `Nota de credito para factura ${invoice.numero}`;
  $("#cc-commission-credit-date").value = formatDateForInput(new Date());
  $("#cc-commission-credit-message").textContent = "";
  form.hidden = false;
  $("#cc-commission-credit-number").focus();
}

async function saveCommissionCreditNote(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector("button[type='submit']");
  const message = $("#cc-commission-credit-message");
  const invoiceId = $("#cc-commission-credit-invoice").value;
  if (submit.disabled || !invoiceId) return;
  submit.disabled = true;
  try {
    await fetchJson(`/api/comisiones/facturas/${encodeURIComponent(invoiceId)}/notas-credito`, {
      method: "POST",
      body: JSON.stringify({
        numero: $("#cc-commission-credit-number").value,
        fecha: $("#cc-commission-credit-date").value,
        importe: parseMoneyInput($("#cc-commission-credit-amount").value)
      })
    });
    form.hidden = true;
    await reloadCurrentAccount();
    message.textContent = "Nota de credito aplicada a la factura.";
    message.className = "form-message ok";
  } catch (error) {
    message.textContent = error.message;
    message.className = "form-message error";
  } finally {
    submit.disabled = false;
  }
}

function openCurrentAccountPanel(panelId) {
  $("#cc-external-panel").hidden = panelId !== "#cc-external-panel";
  $("#cc-payment-panel").hidden = panelId !== "#cc-payment-panel";
  const today = new Date().toISOString().slice(0, 10);
  if (panelId === "#cc-external-panel") {
    state.editingExternalMovementId = "";
    $("#cc-external-title").textContent = "Movimiento externo";
    $("#cc-save-external").textContent = "Guardar movimiento externo";
    $("#cc-external-message").textContent = "";
    $("#cc-external-message").className = "form-message";
    $("#cc-external-client").value = $("#cc-client-search").value;
    $("#cc-external-direction").value = "PAGAR";
    $("#cc-external-concept").value = "Venta MAG";
    $("#cc-external-receipt").value = "";
    $("#cc-external-date").value = today;
    $("#cc-external-due").value = today;
    setMoneyInput("#cc-external-amount", 0);
    setMoneyInput("#cc-external-mag-net", 0);
    setMoneyInput("#cc-external-mag-iva", 0);
    $("#cc-external-multiple-due").checked = false;
    $("#cc-external-due-panel").hidden = true;
    $("#cc-external-due-date").value = today;
    setMoneyInput("#cc-external-due-amount", 0);
    state.externalDueRows = [];
    state.editingExternalDueRowId = "";
    $("#cc-external-commissionist").value = "";
    setMoneyInput("#cc-external-commission-base", 0);
    $("#cc-external-commission-percent").value = "";
    setMoneyInput("#cc-external-commission-amount", 0);
    $("#cc-external-associated-account").value = $("#cc-associated-account-filter")?.value || "";
    $("#cc-external-origin-type").value = $("#cc-origin-type-filter")?.value || "";
    syncExternalConceptFields();
    renderExternalDueRows();
  } else {
    $("#cc-payment-client").value = $("#cc-client-search").value;
    $("#cc-payment-type").value = openCurrentAccountSuggestedPaymentType($("#cc-payment-client").value);
    $("#cc-payment-date").value = today;
    currentAccountCollectionAmountManual = false;
    setMoneyInput("#cc-payment-amount", 0);
    $("#cc-payment-reference").value = "";
    $("#cc-payment-notes").value = "";
    $("#cc-payment-associated-account").value = $("#cc-associated-account-filter")?.value || "";
    $("#cc-payment-origin-type").value = $("#cc-origin-type-filter")?.value || "";
    currentPaymentInstruments = [];
    $("#cc-instrument-date").value = today;
    setMoneyInput("#cc-instrument-amount", 0);
    $("#cc-counterparty-enabled").checked = false;
    $("#cc-counterparty-panel").hidden = true;
    $("#cc-counterparty-client").value = "";
    $("#cc-counterparty-type").value = $("#cc-payment-type").value === "PAGO" ? "COBRO" : "PAGO";
    syncCurrentAccountPaymentMode();
    renderCurrentAccountInstruments();
    renderCurrentAccountImputations();
    renderCurrentAccountCounterpartyImputations();
  }
}

function openCurrentAccountOpenMovementsForClient(clientName) {
  const client = normalizeAccountName(clientName);
  if (!client) return [];
  return (state.cuenta?.movimientos || [])
    .filter((movement) => normalizeAccountName(movement.cliente) === client)
    .filter((movement) => !movement.paymentId)
    .filter((movement) => {
      const status = String(movement.estado || "").toUpperCase();
      return status !== "IMPUTADO" && status !== "ANULADO";
    });
}

function openCurrentAccountSuggestedPaymentType(clientName) {
  const movements = openCurrentAccountOpenMovementsForClient(clientName);
  const hasPayableToClient = movements.some((movement) => pendingSignedAmount(movement) < -0.01);
  if (hasPayableToClient) return "PAGO";
  const hasReceivableFromClient = movements.some((movement) => pendingSignedAmount(movement) > 0.01);
  return hasReceivableFromClient ? "COBRO" : $("#cc-payment-type").value;
}

function selectCurrentAccountImputationForMovement(movementId) {
  const id = String(movementId || "");
  const boxes = $all("[data-cc-impute], [data-cc-impute-group]");
  let found = false;
  boxes.forEach((box) => {
    let matches = String(box.dataset.ccImpute || "") === id;
    if (!matches && box.dataset.ccGroupItems) {
      try {
        const items = JSON.parse(decodeURIComponent(box.dataset.ccGroupItems));
        matches = Array.isArray(items) && items.some((item) => String(item.movementId || "") === id);
      } catch (error) {
        matches = false;
      }
    }
    box.checked = matches;
    if (matches) found = true;
  });
  refreshPrimaryImputationSummary();
  return found;
}

function openCurrentAccountQuickPayment(movementId) {
  const movement = (state.cuenta?.movimientos || []).find((item) => String(item.id || "") === String(movementId || ""));
  if (!movement) return;
  const signed = pendingSignedAmount(movement);
  if (Math.abs(signed) <= 0.01) return;
  openCurrentAccountPanel("#cc-payment-panel");
  $("#cc-payment-client").value = movement.cliente || "";
  $("#cc-payment-type").value = signed < 0 ? "PAGO" : "COBRO";
  $("#cc-counterparty-type").value = $("#cc-payment-type").value === "PAGO" ? "COBRO" : "PAGO";
  setMoneyInput("#cc-payment-amount", Math.abs(signed));
  $("#cc-payment-reference").value = movement.comprobante || movement.operacion || "";
  $("#cc-payment-notes").value = movement.operacion ? `Movimiento ${movement.operacion}` : "";
  $("#cc-payment-associated-account").value = movement.cuentaAsociada || movement.consignataria || "";
  $("#cc-payment-origin-type").value = movement.tipoOrigen || movement.destinoOperacion || "";
  syncCurrentAccountPaymentMode();
  renderCurrentAccountImputations();
  renderCurrentAccountCounterpartyImputations();
  const selected = selectCurrentAccountImputationForMovement(movement.id);
  if (!selected) {
    $("#cc-payment-message").textContent = "No se pudo marcar automaticamente el movimiento. Revisá si corresponde Pago o Cobro y seleccionalo manualmente.";
    $("#cc-payment-message").className = "form-message error";
  } else {
    $("#cc-payment-message").textContent = "Movimiento seleccionado para imputar.";
    $("#cc-payment-message").className = "form-message success";
  }
  $("#cc-payment-panel").scrollIntoView({ behavior: "smooth", block: "start" });
}

function syncCurrentAccountPaymentMode() {
  const type = $("#cc-payment-type").value;
  const isCompensation = type === "COMPENSACION";
  const isFund = type === "FONDO";
  const config = {
    COBRO: {
      title: "Registrar cobro recibido",
      text: "Usalo cuando recibis dinero del cliente. Imputa movimientos positivos a cobrar.",
      imputation: "Imputar movimientos a cobrar"
    },
    PAGO: {
      title: "Registrar pago realizado",
      text: "Usalo cuando pagas dinero al cliente. Permite descontar gastos o comisiones en el mismo comprobante.",
      imputation: "Imputar liquidaciones a pagar / descontar gastos"
    },
    COMPENSACION: {
      title: "Aplicar saldo disponible",
      text: "Usalo para pagar gastos o saldos pendientes con dinero que el cliente ya tiene disponible.",
      imputation: "Seleccionar gastos o pagos a aplicar"
    },
    FONDO: {
      title: "Registrar fondos recibidos directamente por el cliente",
      text: "Toma una transferencia o instrumento de un pago ya registrado y lo controla como dinero disponible, sin duplicar el cobro ni modificar nuevamente la cuenta corriente.",
      imputation: "Sin imputaciones en este paso"
    }
  }[type] || {};
  $("#cc-payment-title").textContent = config.title || "Registrar pago / cobro";
  $("#cc-payment-mode-help").innerHTML = `<strong>${escapeHtml(config.title || "")}</strong><span>${escapeHtml(config.text || "")}</span>`;
  $("#cc-imputation-title").textContent = config.imputation || "Imputar pendientes";
  $("#cc-instrument-panel").hidden = isCompensation || isFund;
  $("#cc-compensation-panel").hidden = !isCompensation;
  $("#cc-fund-panel").hidden = !isFund;
  $("#cc-imputation-panel").hidden = isFund;
  $(".cc-counterparty-option").hidden = isCompensation || isFund;
  $("#cc-discount-only").closest("label").hidden = isCompensation || isFund;
  $("#cc-payment-method").closest("label").hidden = false;
  $("#cc-payment-method").closest("label").childNodes[0].textContent = isCompensation ? "Medio utilizado" : isFund ? "Medio recibido por el cliente" : "Medio";
  $("#cc-payment-reference").closest("label").childNodes[0].textContent = isCompensation ? "Referencia de la aplicacion" : isFund ? "Referencia del ingreso" : "Referencia";
  $("#cc-payment-amount").readOnly = isCompensation;
  $("#cc-payment-amount").closest("label").childNodes[0].textContent = isCompensation ? "Saldo aplicado / control" : isFund ? "Importe disponible recibido" : "Importe";
  $("#cc-save-payment").textContent = isCompensation ? "Guardar aplicacion" : isFund ? "Guardar saldo disponible" : "Guardar pago / cobro";
  $("#cc-save-payment-receipt").textContent = isCompensation ? "Guardar y generar comprobante de aplicacion" : isFund ? "Guardar y generar comprobante de fondos" : "Guardar y generar comprobante";
  if (isCompensation || isFund) {
    $("#cc-counterparty-enabled").checked = false;
    $("#cc-counterparty-panel").hidden = true;
    currentPaymentInstruments = [];
    renderCurrentAccountInstruments();
  }
  if (isFund) renderFundSourceOptions();
  renderCompensationBalancePreview();
}

function isFundLedgerPayment(payment) {
  return payment?.tipo === "COMPENSACION" || payment?.tipo === "FONDO";
}

function fundSourceCandidates(clientName) {
  const client = normalizeAccountName(clientName);
  if (!client) return [];
  const used = new Set((state.cuenta?.pagos || [])
    .filter((payment) => payment.tipo === "FONDO" && !payment.anulado)
    .map((payment) => `${payment.sourcePaymentId || ""}|${payment.sourceInstrumentId || ""}`));
  return (state.cuenta?.pagos || [])
    .filter((payment) => payment.tipo === "PAGO" && !payment.anulado && normalizeAccountName(payment.cliente) === client)
    .flatMap((payment) => {
      const instruments = payment.instrumentos?.length
        ? payment.instrumentos
        : [{ id: "PAYMENT", medio: payment.medio, fecha: payment.fecha, referencia: payment.referencia, importe: payment.importe }];
      const sourceDetail = (payment.imputaciones || [])[0];
      const sourceLabel = [sourceDetail?.comprobante, sourceDetail?.concepto].filter(Boolean).join(" - ");
      return instruments
        .filter((instrument) => Number(instrument.importe || 0) > 0.01)
        .filter((instrument) => !used.has(`${payment.id}|${instrument.id || "PAYMENT"}`))
        .map((instrument) => ({
          key: `${payment.id}|${instrument.id || "PAYMENT"}`,
          paymentId: payment.id,
          instrumentId: instrument.id || "PAYMENT",
          paymentDate: payment.fecha || "",
          date: instrument.fecha || payment.fecha || "",
          method: instrument.medio || payment.medio || "Transferencia",
          reference: instrument.referencia || payment.referencia || "",
          amount: Number(instrument.importe || 0),
          label: sourceLabel || payment.referencia || payment.id
        }));
    });
}

function selectedFundSource() {
  const key = $("#cc-fund-source")?.value || "";
  return fundSourceCandidates($("#cc-payment-client")?.value || "").find((item) => item.key === key) || null;
}

function syncSelectedFundSource() {
  const source = selectedFundSource();
  if (!source) return;
  setMoneyInput("#cc-payment-amount", source.amount);
  $("#cc-payment-method").value = Array.from($("#cc-payment-method").options).some((option) => option.value === source.method)
    ? source.method
    : "Otro";
  $("#cc-payment-reference").value = [source.paymentId, source.reference].filter(Boolean).join(" - ");
  $("#cc-payment-date").value = dateToInput(source.date || source.paymentDate) || $("#cc-payment-date").value;
  $("#cc-fund-origin-label").value = `${source.label} - ${source.method}`;
  $("#cc-fund-source-help").textContent = `${source.paymentId} · ${source.method} · ${moneyValue(source.amount)}. Se controlara como dinero recibido directamente por el cliente.`;
}

function renderFundSourceOptions() {
  const select = $("#cc-fund-source");
  if (!select) return;
  const current = select.value;
  const rows = fundSourceCandidates($("#cc-payment-client")?.value || "");
  select.innerHTML = rows.length
    ? rows.map((item) => `<option value="${escapeHtml(item.key)}">${escapeHtml(item.paymentId)} - ${escapeHtml(item.method)} - ${moneyValue(item.amount)} - ${escapeHtml(item.label)}</option>`).join("")
    : `<option value="">Sin transferencias o instrumentos disponibles</option>`;
  if (rows.some((item) => item.key === current)) select.value = current;
  if (rows.length) syncSelectedFundSource();
  else {
    setMoneyInput("#cc-payment-amount", 0);
    $("#cc-fund-origin-label").value = "";
    $("#cc-fund-source-help").textContent = "No hay instrumentos disponibles: deben pertenecer a un pago vigente del cliente y no estar asociados a otro saldo.";
  }
}

function compensationAvailableBalanceForClient(clientName) {
  const client = normalizeAccountName(clientName);
  if (!client) return 0;
  return (state.cuenta?.pagos || [])
    .filter((payment) => isFundLedgerPayment(payment) && !payment.anulado && normalizeAccountName(payment.cliente) === client)
    .reduce((sum, payment) => sum + compensationSignedAmount(payment), 0);
}

function compensationOriginFromPayment(payment) {
  if (!isFundLedgerPayment(payment)) return null;
  if (payment.compensationOriginId) {
    return {
      id: String(payment.compensationOriginId),
      label: payment.compensationOriginLabel || `Saldo ${payment.compensationOriginId}`
    };
  }
  const source = (payment.imputaciones || []).find((item) => Number(item.importeOriginalFirmado ?? 0) < 0);
  if (source) {
    return {
      id: String(source.movementId),
      label: `${source.comprobante || "Liquidacion cobrada por fuera"} - ${source.concepto || source.movementId}`
    };
  }
  if (payment.tipo === "FONDO") return { id: String(payment.id), label: payment.referencia || `Fondos ${payment.id}` };
  return { id: "GENERAL", label: "Saldo general anterior sin origen identificado" };
}

function compensationOriginsForClient(clientName, includeClosed = false) {
  const client = normalizeAccountName(clientName);
  const groups = new Map();
  (state.cuenta?.pagos || [])
    .filter((payment) => isFundLedgerPayment(payment) && !payment.anulado && normalizeAccountName(payment.cliente) === client)
    .forEach((payment) => {
      const origin = compensationOriginFromPayment(payment);
      if (!origin) return;
      if (!groups.has(origin.id)) groups.set(origin.id, { ...origin, balance: 0, received: 0, applied: 0, entries: [] });
      const row = groups.get(origin.id);
      const signed = compensationSignedAmount(payment);
      row.balance += signed;
      if (signed > 0) row.received += signed;
      if (signed < 0) row.applied += Math.abs(signed);
      row.entries.push(payment);
      if ((!row.label || row.id === "GENERAL") && origin.label) row.label = origin.label;
    });
  return Array.from(groups.values()).filter((item) => includeClosed || Math.abs(item.balance) > 0.01);
}

function selectedCompensationOpeningOrigin() {
  const checkbox = $all("[data-cc-impute]:checked")
    .find((item) => Number(item.dataset.ccSignedPending || 0) < -0.01);
  if (!checkbox) return null;
  return {
    id: checkbox.dataset.ccImpute || checkbox.dataset.ccCounterpartyImpute,
    label: `${checkbox.dataset.ccComprobante || "Liquidacion cobrada por fuera"} - ${checkbox.dataset.ccConcepto || ""}`.trim()
  };
}

function selectedCompensationOrigin() {
  const opening = selectedCompensationOpeningOrigin();
  if (opening) return opening;
  const selectedId = $("#cc-comp-origin")?.value || "";
  const found = compensationOriginsForClient($("#cc-payment-client").value).find((item) => item.id === selectedId);
  return found || null;
}

function planSelectedCompensation(rows, origin) {
  if (!String(origin?.id || "").startsWith("FONDO:") || rows.some((row) => row.signedPending < 0)) {
    return { applications: compensationImputationRows(rows), signed: compensationAppliedSignedTotal(rows), fromFund: false };
  }
  const dates = new Map((state.cuenta?.movimientos || []).map((movement) => [
    String(movement.id), parseAnyLocalDate(movement.vencimiento || movement.fecha)?.getTime() ?? Infinity
  ]));
  const ordered = [...rows].sort((a, b) =>
    (dates.get(String(a.movementId)) ?? Infinity) - (dates.get(String(b.movementId)) ?? Infinity));
  let available = Math.max(0, Math.round(Number(origin.balance || 0) * 100));
  const applications = ordered.flatMap((row) => {
    const cents = Math.min(available, Math.round(row.pending * 100));
    available -= cents;
    return cents > 0 ? [{ movementId: row.movementId, importe: cents / 100 }] : [];
  });
  const signed = applications.reduce((sum, row) => sum + Math.round(row.importe * 100), 0) / 100;
  return { applications, signed, fromFund: true };
}

function renderCompensationBalancePreview() {
  if (!$("#cc-compensation-panel") || $("#cc-payment-type").value !== "COMPENSACION") return;
  const origins = compensationOriginsForClient($("#cc-payment-client").value);
  const opening = selectedCompensationOpeningOrigin();
  const select = $("#cc-comp-origin");
  if (select) {
    const current = select.value;
    select.innerHTML = opening
      ? `<option value="${escapeHtml(opening.id)}">Nuevo saldo: ${escapeHtml(opening.label)}</option>`
      : origins.length
        ? origins.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)} - disponible ${moneyValue(item.balance)}</option>`).join("")
        : `<option value="">Sin saldos disponibles por origen</option>`;
    if (!opening && origins.some((item) => item.id === current)) select.value = current;
  }
  const origin = selectedCompensationOrigin();
  const before = opening ? 0 : (origin?.balance ?? compensationAvailableBalanceForClient($("#cc-payment-client").value));
  const rows = selectedCurrentAccountImputationRows("[data-cc-impute]:checked, [data-cc-impute-group]:checked");
  const plan = planSelectedCompensation(rows, origin);
  const selected = plan.signed;
  const after = before - selected;
  const selectedDisplay = opening ? after : selected;
  $("#cc-comp-balance-before").textContent = moneyValue(before);
  $("#cc-comp-balance-before").className = amountClass(before);
  $("#cc-comp-selected-label").textContent = opening ? "Disponible que se genera con esta liquidacion" : "Gastos / pagos aplicados ahora";
  $("#cc-comp-selected").textContent = moneyValue(selectedDisplay);
  $("#cc-comp-selected").className = amountClass(selectedDisplay);
  $("#cc-comp-balance-after").textContent = moneyValue(after);
  $("#cc-comp-balance-after").className = amountClass(after);
  const appliedById = new Map(plan.applications.map((item) => [String(item.movementId), item.importe]));
  $all("[data-cc-impute]").forEach((checkbox) => {
    const preview = checkbox.closest("tr")?.querySelector("[data-cc-fund-preview]");
    if (!preview) return;
    preview.hidden = !plan.fromFund || !checkbox.checked;
    if (!preview.hidden) {
      const applied = appliedById.get(checkbox.dataset.ccImpute) || 0;
      const balance = Math.max(0, Number(checkbox.dataset.ccPending) - applied);
      preview.textContent = `Se aplica ${moneyValue(applied)} | Queda ${moneyValue(balance)}`;
    }
  });
  if (plan.fromFund) {
    const pending = rows.reduce((sum, row) => sum + Math.round(row.pending * 100), 0) / 100 - selected;
    if (rows.length) $("#cc-imputation-summary").textContent = `A aplicar ${moneyValue(selected)} | Queda pendiente ${moneyValue(pending)}`;
    setMoneyInput("#cc-payment-amount", selected);
  }
}

function fundEntryDescription(payment) {
  if (payment.tipo === "FONDO") return `Ingreso disponible · ${payment.medio || "-"}`;
  return compensationSignedAmount(payment) < 0
    ? `Aplicacion de fondos · ${payment.medio || "-"}`
    : `Saldo cobrado por fuera · ${payment.medio || "-"}`;
}

function renderClientFundsSummary(clientName) {
  const panel = $("#cc-funds-summary-panel");
  const body = $("#cc-funds-summary-body");
  if (!panel || !body) return;
  const client = normalizeAccountName(clientName);
  const rows = client ? compensationOriginsForClient(clientName, true) : [];
  panel.hidden = !rows.length;
  const total = rows.reduce((sum, item) => sum + Number(item.balance || 0), 0);
  $("#cc-funds-summary-total").textContent = `Disponible ${moneyValue(total)}`;
  body.innerHTML = rows.length
    ? rows.map((item) => {
        const history = [...item.entries].sort((a, b) => (parseDisplayDate(a.fecha)?.getTime() || 0) - (parseDisplayDate(b.fecha)?.getTime() || 0));
        const originEntry = history.find((entry) => compensationSignedAmount(entry) > 0);
        const canCancelOrigin = originEntry?.tipo === "FONDO" && item.applied <= 0.01;
        const historyRows = history.map((entry) => {
          const signed = compensationSignedAmount(entry);
          return `<tr><td>${escapeHtml(entry.fecha || "-")}</td><td>${escapeHtml(entry.id || "-")}</td><td>${escapeHtml(fundEntryDescription(entry))}</td><td>${escapeHtml(entry.referencia || "-")}</td><td class="${amountClass(signed)}">${signed < 0 ? "-" : ""}${moneyValue(Math.abs(signed))}</td><td><button type="button" class="small-button" data-cc-fund-receipt="${escapeHtml(entry.id)}">Ver</button>${entry.tipo === "COMPENSACION" ? ` <button type="button" class="small-button danger-button" data-cc-fund-cancel="${escapeHtml(entry.id)}">Anular</button>` : ""}</td></tr>`;
        }).join("");
        return `<tr><td><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(originEntry?.sourcePaymentId || originEntry?.id || "")}</small></td><td class="amount positive">${moneyValue(item.received)}</td><td class="amount negative">${moneyValue(item.applied)}</td><td class="amount ${amountClass(item.balance)}">${moneyValue(item.balance)}</td><td>${originEntry ? `<button type="button" class="small-button" data-cc-fund-receipt="${escapeHtml(originEntry.id)}">Comprobante</button>` : "-"}${canCancelOrigin ? ` <button type="button" class="small-button danger-button" data-cc-fund-cancel="${escapeHtml(originEntry.id)}">Anular origen</button>` : ""}</td></tr><tr class="cc-detail-row"><td colspan="5"><details><summary>Ver movimientos del fondo (${history.length})</summary><table class="nested-table"><thead><tr><th>Fecha</th><th>Comprobante</th><th>Movimiento</th><th>Referencia</th><th>Importe</th><th></th></tr></thead><tbody>${historyRows}</tbody></table></details></td></tr>`;
      }).join("")
    : `<tr><td colspan="5">Sin fondos disponibles registrados.</td></tr>`;
}

function externalMovementBaseId(id) {
  return String(id || "").replace(/-(NETO(?:-\d+)?|IVA|VTO-\d+)$/i, "");
}

function isExternalMagSale() {
  return normalizeSearch($("#cc-external-concept").value) === "venta mag";
}

function syncExternalConceptFields() {
  const isMag = isExternalMagSale();
  $("#cc-external-mag-panel").hidden = !isMag;
  $("#cc-external-amount-wrap").hidden = isMag;
  $("#cc-external-multiple-due").closest(".cc-subpanel").hidden = isMag;
  if (isMag) {
    $("#cc-external-multiple-due").checked = false;
    $("#cc-external-due-panel").hidden = true;
    state.externalDueRows = [];
  }
  renderExternalDueRows();
}

function ensureExternalConceptOption(concept) {
  const select = $("#cc-external-concept");
  const value = String(concept || "").trim();
  if (!select || !value) return;
  const exists = Array.from(select.options).some((option) => option.value === value || option.textContent === value);
  if (exists) return;
  const option = document.createElement("option");
  option.value = value;
  option.textContent = value;
  select.appendChild(option);
}

function externalDueTargetAmount() {
  if (isExternalMagSale()) {
    return Math.max(numberValue("#cc-external-mag-net") - numberValue("#cc-external-mag-iva"), 0);
  }
  return numberValue("#cc-external-amount");
}

function toggleExternalDuePanel() {
  const enabled = $("#cc-external-multiple-due").checked;
  $("#cc-external-due-panel").hidden = !enabled;
  renderExternalDueRows();
}

function renderExternalDueRows() {
  const body = $("#cc-external-due-body");
  if (!body) return;
  const total = state.externalDueRows.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const target = externalDueTargetAmount();
  $("#cc-external-due-summary").textContent = state.externalDueRows.length
    ? `${state.externalDueRows.length} vencimiento/s - total ${moneyValue(total)}${target ? ` / esperado ${moneyValue(target)}` : ""}`
    : `Sin vencimientos cargados${target ? ` - esperado ${moneyValue(target)}` : ""}`;
  body.innerHTML = state.externalDueRows.length
    ? state.externalDueRows.map((item) => `<tr><td>${escapeHtml(formatDisplayDate(parseAnyLocalDate(item.vencimiento)) || item.vencimiento || "-")}</td><td>${moneyValue(item.importe)}</td><td><button type="button" class="small-button" data-cc-edit-external-due="${escapeHtml(item.id)}">Editar</button> <button type="button" class="small-button danger-button" data-cc-remove-external-due="${escapeHtml(item.id)}">Quitar</button></td></tr>`).join("")
    : `<tr><td colspan="3">Sin vencimientos cargados.</td></tr>`;
}

function addExternalDueRow() {
  const vencimiento = $("#cc-external-due-date").value || $("#cc-external-due").value;
  const importe = numberValue("#cc-external-due-amount");
  if (!vencimiento || importe <= 0) {
    $("#cc-external-message").textContent = "Para agregar un vencimiento cargá fecha e importe mayor a cero.";
    $("#cc-external-message").className = "form-message error";
    return;
  }
  const editingId = state.editingExternalDueRowId;
  if (editingId) {
    state.externalDueRows = state.externalDueRows.map((item) => item.id === editingId
      ? { ...item, vencimiento, importe }
      : item);
  } else {
    state.externalDueRows.push({
      id: `VTO-${Date.now()}-${state.externalDueRows.length}`,
      vencimiento,
      importe
    });
  }
  state.editingExternalDueRowId = "";
  $("#cc-external-due-add").textContent = "Agregar vencimiento";
  $("#cc-external-message").textContent = "";
  $("#cc-external-message").className = "form-message";
  $("#cc-external-due-date").value = vencimiento;
  setMoneyInput("#cc-external-due-amount", 0);
  renderExternalDueRows();
}

function editExternalDueRow(id) {
  const row = state.externalDueRows.find((item) => item.id === id);
  if (!row) return;
  state.editingExternalDueRowId = row.id;
  $("#cc-external-due-date").value = dateToInput(row.vencimiento);
  setMoneyInput("#cc-external-due-amount", Number(row.importe || 0));
  $("#cc-external-due-add").textContent = "Guardar cambio";
}

function collectExternalDueRows() {
  if (!$("#cc-external-multiple-due").checked) return [];
  return state.externalDueRows.map((item) => ({
    vencimiento: item.vencimiento,
    importe: Number(item.importe || 0)
  }));
}

function validateExternalDueRows() {
  if (!$("#cc-external-multiple-due").checked) return true;
  const total = state.externalDueRows.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const target = externalDueTargetAmount();
  if (!state.externalDueRows.length) {
    $("#cc-external-message").textContent = "Marcaste varios vencimientos, pero todavia no agregaste ninguno.";
    $("#cc-external-message").className = "form-message error";
    return false;
  }
  if (Math.abs(total - target) > 0.02) {
    $("#cc-external-message").textContent = `La suma de vencimientos (${moneyValue(total)}) debe coincidir con el neto que impacta en cuenta corriente (${moneyValue(target)}).`;
    $("#cc-external-message").className = "form-message error";
    return false;
  }
  return true;
}

function syncExternalCommissionAmount() {
  const base = numberValue("#cc-external-commission-base");
  const percent = percentValue("#cc-external-commission-percent");
  const amountInput = $("#cc-external-commission-amount");
  if (document.activeElement === amountInput) return;
  if (base && percent) setMoneyInput("#cc-external-commission-amount", base * percent / 100);
}

function openExternalMovementEdit(movementId) {
  const movement = (state.cuenta?.movimientos || []).find((item) => String(item.id) === String(movementId));
  if (!movement || !canEditExternalMovement(movement)) return;
  const baseId = externalMovementBaseId(movement.id);
  const group = (state.cuenta?.movimientos || []).filter((item) => canEditExternalMovement(item) && externalMovementBaseId(item.id) === baseId);
  const netRow = group.find((item) => item.tipoDesglose === "NETO") || movement;
  const ivaRow = group.find((item) => item.tipoDesglose === "IVA_FISCAL");
  const accountRows = group.filter((item) => item.tipoDesglose !== "IVA_FISCAL");
  const isMag = group.some((item) => String(item.concepto || "").toUpperCase().includes("VENTA MAG"));
  const signSource = netRow || ivaRow || movement;
  state.editingExternalMovementId = movement.id;
  $("#cc-external-panel").hidden = false;
  $("#cc-payment-panel").hidden = true;
  $("#cc-external-title").textContent = `Editar movimiento externo ${baseId}`;
  $("#cc-save-external").textContent = "Guardar correccion";
  $("#cc-external-message").textContent = "";
  $("#cc-external-message").className = "form-message";
  $("#cc-external-client").value = signSource.cliente || "";
  $("#cc-external-direction").value = Number(signSource.importe || 0) >= 0 ? "COBRAR" : "PAGAR";
  const conceptValue = isMag ? "Venta MAG" : (movement.concepto || "Otros gastos");
  ensureExternalConceptOption(conceptValue);
  $("#cc-external-concept").value = conceptValue;
  $("#cc-external-receipt").value = signSource.comprobante || "";
  $("#cc-external-date").value = dateToInput(signSource.fecha || "");
  $("#cc-external-due").value = dateToInput(signSource.vencimiento || "");
  const accountTotal = accountRows.reduce((sum, item) => sum + Math.abs(Number(item.importe || 0)), 0);
  setMoneyInput("#cc-external-amount", accountTotal || Math.abs(Number(movement.importe || 0)));
  setMoneyInput("#cc-external-mag-net", accountTotal + Math.abs(Number(ivaRow?.importe || 0)));
  setMoneyInput("#cc-external-mag-iva", Math.abs(Number(ivaRow?.importe || 0)));
  $("#cc-external-notes").value = signSource.observacion || "";
  $("#cc-external-associated-account").value = signSource.cuentaAsociada || "";
  $("#cc-external-origin-type").value = signSource.tipoOrigen || "";
  const commissionRow = accountRows.find((item) => item.comisionista || Number(item.baseComision || 0) || Number(item.importeComision || 0)) || netRow;
  $("#cc-external-commissionist").value = commissionRow?.comisionista || "";
  setMoneyInput("#cc-external-commission-base", Number(commissionRow?.baseComision || 0));
  $("#cc-external-commission-percent").value = commissionRow?.porcComision || "";
  setMoneyInput("#cc-external-commission-amount", Number(commissionRow?.importeComision || 0));
  state.externalDueRows = accountRows.length > 1
    ? accountRows.map((item, index) => ({
        id: `EDIT-${index}`,
        vencimiento: dateToInput(item.vencimiento || signSource.vencimiento || ""),
        importe: Math.abs(Number(item.importe || 0))
      }))
    : [];
  state.editingExternalDueRowId = "";
  $("#cc-external-due-add").textContent = "Agregar vencimiento";
  $("#cc-external-multiple-due").checked = accountRows.length > 1;
  $("#cc-external-due-panel").hidden = accountRows.length <= 1;
  syncExternalConceptFields();
  renderExternalDueRows();
}

function getPaymentPendingMovements(clientSelector = "#cc-payment-client", typeSelector = "#cc-payment-type") {
  const client = normalizeAccountName($(clientSelector).value || $("#cc-client-search")?.value || "");
  const type = $(typeSelector).value;
  return (state.cuenta.movimientos || []).filter((movement) => {
    const status = String(movement.estado || "").toUpperCase();
    if (normalizeAccountName(movement.cliente) !== client || status === "IMPUTADO" || status === "ANULADO" || movement.paymentId) return false;
    const amount = Number(movement.importe || 0);
    const pending = Number(movement.importePendiente ?? Math.abs(amount));
    if (pending <= 0.01) return false;
    const signedPending = Math.sign(amount) * pending;
    const isCommission = String(movement.origen || "").toUpperCase() === "COMISION";
    const isExpenseDiscount = isExpenseOrDiscountMovement(movement);
    if (type === "COMPENSACION") return Math.abs(signedPending) > 0.01;
    if (type === "PAGO") return signedPending < -0.01 || ((isCommission || isExpenseDiscount) && signedPending > 0.01);
    return signedPending > 0.01;
  });
}

function commissionInvoicePaymentGroups(movements, type = $("#cc-payment-type")?.value || "") {
  if (type !== "COBRO") return [];
  const groups = new Map();
  (movements || []).forEach((movement) => {
    if (!movement.facturaComisionId && !movement.facturaComision) return;
    const pending = Number(movement.importePendiente ?? Math.abs(movement.importe || 0));
    const signedPending = Math.sign(Number(movement.importe || 0)) * pending;
    if (signedPending <= 0.01) return;
    const id = movement.facturaComisionId || movement.facturaComision;
    if (!groups.has(id)) {
      groups.set(id, {
        id,
        numero: movement.facturaComision || id,
        fecha: movement.fechaFacturaComision || movement.fecha || "",
        vencimiento: movement.vencimiento || "",
        cliente: movement.cliente || "",
        comprobantes: new Set(),
        operaciones: new Set(),
        items: [],
        total: 0
      });
    }
    const group = groups.get(id);
    if (movement.comprobante) group.comprobantes.add(movement.comprobante);
    if (movement.operacion) group.operaciones.add(movement.operacion);
    (movement.detalleFacturaComision?.items || []).forEach((item) => {
      if (item.comprobante) group.comprobantes.add(item.comprobante);
      if (item.id) group.operaciones.add(item.id);
    });
    group.items.push({
      movementId: movement.id,
      pending,
      signedPending,
      concepto: movement.concepto || "",
      comprobante: movement.comprobante || ""
    });
    group.total += pending;
    if (movement.vencimiento && (!group.vencimiento || (parseDisplayDate(movement.vencimiento)?.getTime() || 0) < (parseDisplayDate(group.vencimiento)?.getTime() || 0))) {
      group.vencimiento = movement.vencimiento;
    }
  });
  return Array.from(groups.values()).sort((a, b) => String(a.numero).localeCompare(String(b.numero), "es"));
}

function commissionInvoiceGroupedMovementIds(groups) {
  return new Set((groups || []).flatMap((group) => group.items.map((item) => String(item.movementId))));
}

function isExpenseOrDiscountMovement(movement) {
  const origin = String(movement?.origen || "").toUpperCase();
  const text = normalizeSearch(`${movement?.concepto || ""} ${movement?.comprobante || ""} ${movement?.observacion || ""}`);
  return origin === "EXTERNO" && (
    text.includes("gasto") ||
    text.includes("guia") ||
    text.includes("dte") ||
    text.includes("flete") ||
    text.includes("pesada") ||
    text.includes("vacunacion") ||
    text.includes("veterinario") ||
    text.includes("descuento") ||
    text.includes("retencion")
  );
}

function renderCurrentAccountCounterpartyImputations() {
  const movements = getPaymentPendingMovements("#cc-counterparty-client", "#cc-counterparty-type");
  $("#cc-counterparty-summary").textContent = movements.length ? `${movements.length} pendiente/s disponibles` : "Sin pendientes para imputar";
  $("#cc-counterparty-body").innerHTML = movements.length
    ? movements.map((movement) => {
        const pending = Number(movement.importePendiente ?? Math.abs(movement.importe));
        const signedPending = Math.sign(Number(movement.importe || 0)) * pending;
        return `<tr><td><input type="checkbox" data-cc-counterparty-impute="${escapeHtml(movement.id)}" data-cc-pending="${pending}" data-cc-signed-pending="${signedPending}"></td><td>${escapeHtml(movement.vencimiento || "-")}</td><td>${escapeHtml(movement.concepto || "-")}</td><td>${escapeHtml(movement.comprobante || "-")}</td><td>${moneyValue(pending)}</td></tr>`;
      }).join("")
    : `<tr><td colspan="5">Sin pendientes para imputar.</td></tr>`;
}

function selectedCurrentAccountAdvances() {
  if ($("#cc-apply-advance-panel").hidden) return [];
  return $all("[data-cc-apply-advance]:checked").map((box) => ({
    reciboOrigen: box.dataset.ccApplyAdvance,
    importe: parseMoneyInput(box.closest("tr").querySelector("[data-cc-advance-amount]").value)
  }));
}

let currentAccountCollectionAmountManual = false;

function refreshCurrentAccountAdvanceSummary({ updateSuggestedAmount = false } = {}) {
  const advanceCents = selectedCurrentAccountAdvances().reduce((sum, row) => sum + Math.round(row.importe * 100), 0);
  const isCollection = $("#cc-payment-type").value === "COBRO";
  const selected = isCollection ? selectedCurrentAccountImputationRows("[data-cc-impute]:checked, [data-cc-impute-group]:checked") : [];
  const selectedCents = selected.reduce((sum, row) => sum + Math.round(row.pending * 100), 0);
  const netCents = Math.max(0, selectedCents - advanceCents);
  if (updateSuggestedAmount && isCollection && selected.length && !currentAccountCollectionAmountManual && !currentPaymentInstruments.length) {
    setMoneyInput("#cc-payment-amount", netCents / 100);
  }
  const received = numberValue("#cc-payment-amount");
  $("#cc-apply-advance-summary").textContent = advanceCents > 0
    ? `Pendiente seleccionado: ${moneyValue(selectedCents / 100)} | Saldo a favor: ${moneyValue(advanceCents / 100)} | Neto a cobrar: ${moneyValue(netCents / 100)} | Cobro ingresado: ${moneyValue(received)}` : "";
}

function renderCurrentAccountAdvancesToApply() {
  const client = normalizeAccountName($("#cc-payment-client").value);
  const visible = $("#cc-payment-type").value === "COBRO" && Boolean(client);
  const rows = visible ? (state.cuenta?.pagos || []).filter((row) => row.tipo === "COBRO" && !row.anulado
    && normalizeAccountName(row.cliente) === client && currentAccountAdvanceAvailable(row) > 0) : [];
  $("#cc-apply-advance-panel").hidden = !rows.length;
  $("#cc-apply-advance-body").innerHTML = rows.map((row) => {
    const available = currentAccountAdvanceAvailable(row);
    return `<tr><td><input type="checkbox" data-cc-apply-advance="${escapeHtml(row.id)}" aria-label="Aplicar saldo de ${escapeHtml(row.id)}"></td>
      <td><strong>${escapeHtml(row.id)}</strong> <small>${escapeHtml(row.fecha || "")}</small></td>
      <td>${moneyValue(available)}</td><td><input data-cc-advance-amount inputmode="decimal" value="${escapeHtml(moneyValue(available))}"
      aria-label="Importe del saldo a usar" disabled></td></tr>`;
  }).join("");
  refreshCurrentAccountAdvanceSummary();
}

function renderCurrentAccountImputations() {
  renderCurrentAccountAdvancesToApply();
  const movements = getPaymentPendingMovements();
  const invoiceGroups = commissionInvoicePaymentGroups(movements);
  const groupedIds = commissionInvoiceGroupedMovementIds(invoiceGroups);
  const visibleMovements = movements.filter((movement) => !groupedIds.has(String(movement.id)));
  const availableCount = invoiceGroups.length + visibleMovements.length;
  $("#cc-imputation-summary").textContent = availableCount ? `${availableCount} pendiente/s disponibles` : "Sin pendientes para imputar";
  const invoiceRows = invoiceGroups.map((group) => {
    const items = encodeURIComponent(JSON.stringify(group.items));
    const detail = [
      Array.from(group.comprobantes).filter(Boolean).join(" / "),
      Array.from(group.operaciones).filter(Boolean).join(" / ")
    ].filter(Boolean).join(" - ");
    return `<tr class="cc-detail-row"><td><input type="checkbox" data-cc-impute-group="${escapeHtml(group.id)}" data-cc-group-items="${items}" data-cc-pending="${group.total}" data-cc-signed-pending="${group.total}" data-cc-concepto="${escapeHtml(`Factura comision ${group.numero}`)}" data-cc-comprobante="${escapeHtml(group.numero)}"></td><td>${escapeHtml(group.vencimiento || group.fecha || "-")}</td><td>Factura de comisiones ${escapeHtml(group.numero)}${detail ? `<br><small>${escapeHtml(detail)}</small>` : ""}</td><td>${escapeHtml(group.numero || "-")}</td><td>${moneyValue(group.total)}</td><td><input class="money-input cc-imputation-amount" data-cc-apply-amount value="${escapeHtml(moneyValue(group.total))}" inputmode="decimal" aria-label="Importe a aplicar" disabled></td></tr>`;
  }).join("");
  const movementRows = visibleMovements.map((movement) => {
        const pending = Number(movement.importePendiente ?? Math.abs(movement.importe));
        const signedPending = Math.sign(Number(movement.importe || 0)) * pending;
        return `<tr><td><input type="checkbox" data-cc-impute="${escapeHtml(movement.id)}" data-cc-pending="${pending}" data-cc-signed-pending="${signedPending}" data-cc-concepto="${escapeHtml(movement.concepto || "")}" data-cc-comprobante="${escapeHtml(movement.comprobante || "")}"></td><td>${escapeHtml(movement.vencimiento || "-")}</td><td>${escapeHtml(movement.concepto || "-")}</td><td>${escapeHtml(movement.comprobante || "-")}</td><td>${moneyValue(pending)}</td><td><input class="money-input cc-imputation-amount" data-cc-apply-amount value="${escapeHtml(moneyValue(pending))}" inputmode="decimal" aria-label="Importe a aplicar" disabled><small class="subtle" data-cc-fund-preview hidden></small></td></tr>`;
      }).join("");
  $("#cc-imputation-body").innerHTML = availableCount
    ? `${invoiceRows}${movementRows}`
    : `<tr><td colspan="6">Sin pendientes para imputar.</td></tr>`;
}

function updateCurrentAccountImputationSummary({ selector, summarySelector, availableText, updatePaymentAmount = false }) {
  const selected = $all(selector);
  const total = selector.includes("data-cc-impute")
    ? selectedCurrentAccountImputationRows(selector).reduce((sum, row) => sum + Number(row.pending || 0), 0)
    : selected.reduce((sum, checkbox) => sum + Number(checkbox.dataset.ccPending || 0), 0);
  $(summarySelector).textContent = selected.length
    ? `${selected.length} seleccionado/s - ${moneyValue(total)}`
    : availableText;
  if (updatePaymentAmount && selected.length && !currentPaymentInstruments.length) {
    setMoneyInput("#cc-payment-amount", total);
  }
}

function refreshPrimaryImputationSummary() {
  const available = getPaymentPendingMovements().length;
  const selected = $all("[data-cc-impute]:checked, [data-cc-impute-group]:checked");
  const selectedRows = selectedCurrentAccountImputationRows("[data-cc-impute]:checked, [data-cc-impute-group]:checked");
  const signedTotal = selectedRows.reduce((sum, row) => sum + Number(row.signedPending || 0), 0);
  $all("[data-cc-impute], [data-cc-impute-group]").forEach((checkbox) => {
    const input = checkbox.closest("tr")?.querySelector("[data-cc-apply-amount]");
    if (input) input.disabled = !checkbox.checked;
  });
  const positiveTotal = selectedRows
    .filter((item) => Number(item.signedPending || 0) > 0)
    .reduce((sum, row) => sum + Number(row.pending || 0), 0);
  const compensationOffset = compensationOffsetAmount(selectedRows);
  const compensationSigned = compensationAppliedSignedTotal(selectedRows);
  const discountOnly = $("#cc-discount-only")?.checked;
  updateCurrentAccountImputationSummary({
    selector: "[data-cc-impute]:checked, [data-cc-impute-group]:checked",
    summarySelector: "#cc-imputation-summary",
    availableText: available ? `${available} pendiente/s disponibles` : "Sin pendientes para imputar",
    updatePaymentAmount: $("#cc-payment-type").value !== "COBRO"
  });
    if ($("#cc-payment-type").value === "COMPENSACION" && selected.length) {
    const remainder = signedTotal - compensationSigned;
    $("#cc-imputation-summary").textContent = `${selected.length} seleccionado/s - compensado ${moneyValue(compensationOffset)}${Math.abs(remainder) > 0.01 ? ` - queda pendiente ${moneyValue(Math.abs(remainder))}` : ""}`;
    if (!currentPaymentInstruments.length) setMoneyInput("#cc-payment-amount", compensationOffset);
  } else if (selected.length && selected.some((item) => Number(item.dataset.ccSignedPending || 0) < 0) && selected.some((item) => Number(item.dataset.ccSignedPending || 0) > 0)) {
    if (discountOnly) {
      $("#cc-imputation-summary").textContent = `${selected.length} seleccionado/s - descuentos a aplicar ${moneyValue(positiveTotal)}`;
      if (!currentPaymentInstruments.length) setMoneyInput("#cc-payment-amount", positiveTotal);
    } else {
      $("#cc-imputation-summary").textContent = `${selected.length} seleccionado/s - neto a registrar ${moneyValue(Math.abs(signedTotal))}`;
      if (!currentPaymentInstruments.length) setMoneyInput("#cc-payment-amount", Math.abs(signedTotal));
    }
  }
  renderCompensationBalancePreview();
  refreshCurrentAccountAdvanceSummary({ updateSuggestedAmount: true });
}

function refreshCounterpartyImputationSummary() {
  const available = getPaymentPendingMovements("#cc-counterparty-client", "#cc-counterparty-type").length;
  updateCurrentAccountImputationSummary({
    selector: "[data-cc-counterparty-impute]:checked",
    summarySelector: "#cc-counterparty-summary",
    availableText: available ? `${available} pendiente/s disponibles` : "Sin pendientes para imputar"
  });
}

function isDollarInstrumentMethod(value) {
  return normalizeSearch(value || "").includes("dolares");
}

function toggleCurrentAccountDollarInstrumentFields() {
  const show = isDollarInstrumentMethod($("#cc-instrument-method")?.value);
  ["#cc-instrument-dollars-label", "#cc-instrument-dollar-rate-label"].forEach((selector) => {
    const node = $(selector);
    if (node) node.hidden = !show;
  });
}

function addCurrentAccountInstrument() {
  const medio = $("#cc-instrument-method").value;
  const aplicacion = $("#cc-instrument-application")?.value || "CLIENTE";
  const dolarCantidad = parseMoneyInput($("#cc-instrument-dollars")?.value || 0);
  const dolarCotizacion = parseMoneyInput($("#cc-instrument-dollar-rate")?.value || 0);
  let importe = numberValue("#cc-instrument-amount");
  if (!importe && isDollarInstrumentMethod(medio) && dolarCantidad && dolarCotizacion) {
    importe = dolarCantidad * dolarCotizacion;
    setMoneyInput("#cc-instrument-amount", importe);
  }
  if (!importe) return;
  currentPaymentInstruments.push({
    id: `INST-${Date.now()}`,
    medio,
    aplicacion,
    fecha: $("#cc-instrument-date").value,
    referencia: $("#cc-instrument-reference").value,
    importe,
    dolarCantidad: isDollarInstrumentMethod(medio) ? dolarCantidad : 0,
    dolarCotizacion: isDollarInstrumentMethod(medio) ? dolarCotizacion : 0
  });
  setMoneyInput("#cc-instrument-amount", 0);
  $("#cc-instrument-reference").value = "";
  if ($("#cc-instrument-dollars")) $("#cc-instrument-dollars").value = "";
  if ($("#cc-instrument-dollar-rate")) setMoneyInput("#cc-instrument-dollar-rate", 0);
  renderCurrentAccountInstruments();
}

function renderCurrentAccountInstruments() {
  const total = currentPaymentInstruments.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const expenseTotal = currentPaymentInstruments
    .filter((item) => item.aplicacion === "GASTO")
    .reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const clientTotal = total - expenseTotal;
  $("#cc-instrument-summary").textContent = currentPaymentInstruments.length
    ? `${currentPaymentInstruments.length} instrumento/s - total ${moneyValue(total)}${expenseTotal ? ` - entrega ${moneyValue(clientTotal)} - gastos ${moneyValue(expenseTotal)}` : ""}`
    : "Sin instrumentos cargados";
  if (total) setMoneyInput("#cc-payment-amount", total);
  $("#cc-instrument-body").innerHTML = currentPaymentInstruments.length
    ? currentPaymentInstruments.map((item) => `<tr><td>${escapeHtml(item.medio)}</td><td>${item.aplicacion === "GASTO" ? "Pago de gasto / tercero" : "Entrega al cliente"}</td><td>${escapeHtml(item.fecha)}</td><td>${escapeHtml(item.referencia || "-")}</td><td>${item.dolarCantidad ? `USD ${plainNumberValue(item.dolarCantidad)}` : "-"}</td><td>${item.dolarCotizacion ? moneyValue(item.dolarCotizacion) : "-"}</td><td>${moneyValue(item.importe)}</td><td><button type="button" class="small-button danger-button" data-cc-remove-instrument="${escapeHtml(item.id)}">Quitar</button></td></tr>`).join("")
    : `<tr><td colspan="8">Sin instrumentos cargados.</td></tr>`;
  refreshCurrentAccountAdvanceSummary({ updateSuggestedAmount: selectedCurrentAccountAdvances().length > 0 });
}

function compensationSummary(payment) {
  if (!payment || payment.tipo !== "COMPENSACION") return null;
  const rows = payment.imputaciones || [];
  const liquidacionAplicada = rows
    .filter((item) => Number(item.importeOriginalFirmado ?? 0) < 0)
    .reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const gastosAplicados = rows
    .filter((item) => Number(item.importeOriginalFirmado ?? 0) > 0)
    .reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const saldo = liquidacionAplicada - gastosAplicados;
  const runningBalance = compensationRunningBalance(payment);
  const onlyAppliesPreviousBalance = liquidacionAplicada <= 0.01 && gastosAplicados > 0.01;
  return {
    liquidacionAplicada,
    gastosAplicados,
    saldo,
    runningBalance,
    onlyAppliesPreviousBalance,
    label: onlyAppliesPreviousBalance
      ? "Saldo disponible restante"
      : saldo >= 0
        ? "Saldo disponible a favor del cliente"
        : "Saldo pendiente a recuperar / cobrar al cliente"
  };
}

function compensationSignedAmount(payment) {
  if (!isFundLedgerPayment(payment)) return 0;
  if (payment.tipo === "FONDO") return Math.abs(Number(payment.importe || 0));
  if (payment.importeFirmado !== undefined && payment.importeFirmado !== "") return Number(payment.importeFirmado || 0);
  return Number(payment.importe || 0);
}

function compensationRunningBalance(payment) {
  if (!isFundLedgerPayment(payment)) return 0;
  const origin = compensationOriginFromPayment(payment);
  const rows = (state.cuenta?.pagos || [])
    .filter((item) => isFundLedgerPayment(item) && !item.anulado && normalizeAccountName(item.cliente) === normalizeAccountName(payment.cliente))
    .filter((item) => {
      if (!origin) return true;
      const itemOrigin = compensationOriginFromPayment(item);
      return itemOrigin?.id === origin.id;
    })
    .sort((a, b) => {
      const dateA = parseDisplayDate(a.fecha)?.getTime() || 0;
      const dateB = parseDisplayDate(b.fecha)?.getTime() || 0;
      return dateA - dateB || String(a.id || "").localeCompare(String(b.id || ""), "es");
    });
  let balance = 0;
  for (const item of rows) {
    balance += compensationSignedAmount(item);
    if (String(item.id) === String(payment.id)) break;
  }
  return balance;
}

function compensationSummaryBox(payment) {
  const summary = compensationSummary(payment);
  if (!summary) return "";
  return `<div class="cc-compensation-box">
    <strong>Resumen de compensacion</strong>
    ${summary.onlyAppliesPreviousBalance ? `<span>Aplicado contra saldo disponible anterior: ${moneyValue(summary.gastosAplicados)}</span>` : `<span>Venta/liquidacion cobrada por fuera aplicada: ${moneyValue(summary.liquidacionAplicada)}</span><span>Gastos / saldos descontados: ${moneyValue(summary.gastosAplicados)}</span>`}
    <span class="${summary.runningBalance >= 0 ? "positive" : "negative"}">${escapeHtml(summary.label)}: ${moneyValue(Math.abs(summary.runningBalance))}</span>
  </div>`;
}

function compensationSummaryTableRow(payment, colspan) {
  const box = compensationSummaryBox(payment);
  return box ? `<tr class="cc-compensation-detail"><td colspan="${colspan}">${box}</td></tr>` : "";
}

function currentAccountMovementAmountForDisplay(movement, payment, viewMode = $("#cc-view-mode")?.value || "CLIENTE") {
  if (viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement)) {
    const commission = Math.abs(Number(movement.importeComision || 0));
    return {
      value: commission,
      text: commission ? `${moneyValue(commission)} comision` : "-",
      className: commission ? "amount-positive" : ""
    };
  }
  const raw = Math.sign(Number(movement.importe || 0)) * Number(movement.importePendiente ?? Math.abs(Number(movement.importe || 0)));
  if (payment?.tipo !== "COMPENSACION") {
    return {
      value: raw,
      text: moneyValue(raw),
      className: amountClass(raw)
    };
  }
  const summary = compensationSummary(payment);
  const signed = compensationSignedAmount(payment);
  if (summary?.onlyAppliesPreviousBalance) {
    const applied = Math.abs(signed);
    return { value: applied, text: `${moneyValue(applied)} aplicado`, className: "amount-positive" };
  }
  return { value: signed, text: moneyValue(signed), className: amountClass(signed) };
}

function currentAccountScreenAmountForDisplay(movement, payment, viewMode) {
  const display = currentAccountMovementAmountForDisplay(movement, payment);
  const original = Number(movement.importe || 0);
  const pending = Math.abs(display.value);
  if (viewMode !== "CLIENTE" || movement.paymentId || movement.estado === "ANULADO"
    || movement.importePendiente == null || Math.round(pending * 100) >= Math.round(Math.abs(original) * 100)) {
    return display;
  }
  return {
    className: amountClass(original),
    text: `${moneyValue(original)}<br><small class="subtle">Pendiente: ${moneyValue(pending)}</small>`
  };
}

function currentAccountMovementConceptForDisplay(movement, payment) {
  const viewMode = $("#cc-view-mode")?.value || "CLIENTE";
  if (viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement)) {
    return `Operacion origen de comision - ${commissionKindLabel(movement)} - ${movement.concepto || "-"}${movement.baseComision ? ` - Base ${moneyValue(movement.baseComision)}` : ""}${movement.porcComision ? ` - ${plainNumberValue(movement.porcComision)}%` : ""}`;
  }
  if (payment?.tipo !== "COMPENSACION") return currentAccountDueDetailText(movement);
  const summary = compensationSummary(payment);
  const method = payment.medio ? ` - ${payment.medio}` : "";
  if (summary?.onlyAppliesPreviousBalance) return `Aplicado contra saldo disponible cobrado por fuera${method}`;
  return `Compensacion de venta/liquidacion cobrada por fuera${method}`;
}

async function saveExternalCurrentAccountMovement() {
  try {
    const isMag = isExternalMagSale();
    if (!validateExternalDueRows()) return;
    const editingId = state.editingExternalMovementId;
    const path = editingId
      ? `/api/cuenta-corriente/movimientos-externos/${encodeURIComponent(editingId)}`
      : "/api/cuenta-corriente/movimientos-externos";
    await fetchJson(path, {
      method: editingId ? "PUT" : "POST",
      body: JSON.stringify({
        cliente: $("#cc-external-client").value,
        direccion: $("#cc-external-direction").value,
        concepto: $("#cc-external-concept").value,
        comprobante: $("#cc-external-receipt").value,
        fechaVenta: $("#cc-external-date").value,
        vencimiento: $("#cc-external-due").value,
        importe: isMag ? numberValue("#cc-external-mag-net") : numberValue("#cc-external-amount"),
        ivaFiscal: isMag ? numberValue("#cc-external-mag-iva") : 0,
        vencimientos: collectExternalDueRows(),
        comisionista: $("#cc-external-commissionist").value,
        baseComision: numberValue("#cc-external-commission-base"),
        porcComision: percentValue("#cc-external-commission-percent"),
        importeComision: numberValue("#cc-external-commission-amount"),
        cuentaAsociada: $("#cc-external-associated-account").value,
        tipoOrigen: $("#cc-external-origin-type").value,
        observacion: $("#cc-external-notes").value
      })
    });
    state.editingExternalMovementId = "";
    $("#cc-external-panel").hidden = true;
    await reloadCurrentAccount();
  } catch (error) {
    $("#cc-external-message").textContent = error.message;
    $("#cc-external-message").className = "form-message error";
  }
}

function canReplaceCurrentAccountCheque(item) {
  return normalizeSearch(item.medio) === "e-cheq" && item.aplicacion !== "GASTO" && /^E\d+/i.test(item.referencia || "");
}

function openCurrentAccountChequeReplacement(paymentId) {
  const payment = (state.cuenta?.pagos || []).find((row) => row.id === paymentId);
  if (!payment || payment.anulado || payment.rectificacion) return;
  const dialog = $("#cc-cheque-replacement");
  const form = $("#cc-cheque-replacement-form");
  form.reset();
  form.dataset.paymentId = paymentId;
  const counterpart = (state.cuenta?.pagos || []).find((row) => !row.anulado && row.id === `${paymentId}-CP`);
  const preserve = $("#cc-cheque-preserve-counterpart");
  preserve.hidden = !counterpart;
  form.elements.preservarContrapartida.disabled = !counterpart;
  form.elements.preservarContrapartida.required = Boolean(counterpart);
  form.elements.preservarContrapartida.value = counterpart?.id || "";
  if (counterpart) preserve.querySelector("span").textContent = `Conservar sin cambios el cobro ${counterpart.id} de ${counterpart.cliente}.`;
  $("#cc-cheque-replacement-title").textContent = `Rectificar e-cheqs | ${paymentId} | ${payment.cliente}`;
  $("#cc-cheque-replacement-message").textContent = "";
  $("#cc-cheque-replacement-instruments").innerHTML = (payment.instrumentos || []).map((item, index) => canReplaceCurrentAccountCheque(item)
    ? `<tr><td><input type="checkbox" data-cheque-index="${index}" data-importe="${Number(item.importe)}" aria-label="${escapeHtml(item.referencia)}"></td>
      <td>${escapeHtml(item.referencia)}</td><td>${escapeHtml(item.fecha || "-")}</td><td>${moneyValue(item.importe)}</td></tr>`
    : "").join("");
  const movements = new Map((state.cuenta.movimientos || []).map((row) => [row.id, row]));
  const candidates = state.cuenta.pagos.filter((row) => row.id !== paymentId && row.tipo === "PAGO" && !row.anulado
    && !row.rectificacion && normalizeAccountName(row.cliente) === normalizeAccountName(payment.cliente))
    .flatMap((row) => (row.imputaciones || []).filter((item) => {
      const movement = movements.get(item.movementId);
      return item.origen === "COMISION" && normalizeSearch(item.concepto).includes("comision sobre facturado")
        && !movement?.facturaComisionId && movement?.estado === "IMPUTADO"
        && Number(item.importe) === Number(item.importeOriginal);
    }).map((item) => `<tr><td><input type="checkbox" data-commission-receipt="${escapeHtml(row.id)}"
      data-movement-id="${escapeHtml(item.movementId)}" data-importe="${Number(item.importe)}" aria-label="${escapeHtml(item.concepto)}"></td>
      <td>${escapeHtml(row.id)}<br><small>${escapeHtml(row.fecha || "-")}</small></td><td>${escapeHtml(item.concepto)}</td><td>${moneyValue(item.importe)}</td></tr>`));
  $("#cc-cheque-replacement-commissions").innerHTML = candidates.join("") || '<tr><td colspan="4">Sin comisiones elegibles para rectificar.</td></tr>';
  renderCurrentAccountChequeReplacementTotal();
  dialog.showModal();
}

function renderCurrentAccountChequeReplacementTotal() {
  const sum = (selector) => $all(`#cc-cheque-replacement-form ${selector}:checked`).map((row) => ({ importe: Number(row.dataset.importe) }));
  const cheques = sum("[data-cheque-index]");
  const commissions = sum("[data-commission-receipt]");
  const input = $("#cc-cheque-replacement-form").elements.importe.value.trim();
  const amounts = currentAccountChequeReplacementAmounts(cheques, commissions, parseMoneyInput(input));
  const { chequeTotal, commissionTotal, net, refund, remaining } = amounts;
  const parts = [`E-cheqs: ${moneyValue(chequeTotal / 100)}`, `Factura: ${moneyValue(commissionTotal / 100)}`, `Neto del reemplazo: ${moneyValue(net / 100)}`];
  if (input && net > 0 && refund >= 0 && remaining >= 0) {
    parts.push(`Devolucion ya entregada: ${moneyValue(refund / 100)}`, `Saldo a favor: ${moneyValue(remaining / 100)}`);
  }
  $("#cc-cheque-replacement-summary").textContent = parts.join(" | ");
}

function currentAccountChequeReplacementAmounts(cheques, commissions, delivered) {
  const sumCents = (items) => items.reduce((total, row) => total + Math.round(row.importe * 100), 0);
  const chequeTotal = sumCents(cheques);
  const commissionTotal = sumCents(commissions);
  const net = chequeTotal - commissionTotal;
  const refund = Math.round(delivered * 100) - net;
  return { chequeTotal, commissionTotal, net, refund, remaining: commissionTotal - refund };
}

async function saveCurrentAccountChequeReplacement(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const payment = (state.cuenta?.pagos || []).find((row) => row.id === form.dataset.paymentId);
  const message = $("#cc-cheque-replacement-message");
  if (!payment || payment.anulado || payment.rectificacion) {
    message.textContent = "El recibo cambio. Cierre y actualice la cuenta.";
    return;
  }
  const payload = Object.fromEntries(new FormData(form));
  payload.importe = parseMoneyInput(payload.importe);
  payload.instrumentos = [...form.querySelectorAll("[data-cheque-index]:checked")].map((row) => {
    const index = Number(row.dataset.chequeIndex);
    return { index, referencia: payment.instrumentos[index].referencia, importe: Number(row.dataset.importe) };
  });
  payload.comisiones = [...form.querySelectorAll("[data-commission-receipt]:checked")].map((row) => ({
    pagoId: row.dataset.commissionReceipt, movementId: row.dataset.movementId, importe: Number(row.dataset.importe)
  }));
  if (!payload.instrumentos.length || !payload.comisiones.length) {
    message.textContent = "Seleccione los e-cheqs y las comisiones.";
    return;
  }
  const { net, refund, remaining } = currentAccountChequeReplacementAmounts(payload.instrumentos, payload.comisiones, payload.importe);
  if (net <= 0 || refund < 0 || remaining < 0) {
    message.textContent = "El importe entregado debe estar entre el neto del reemplazo y el total de e-cheqs devueltos.";
    return;
  }
  const confirmation = [
    "Se reemplazaran los e-cheqs elegidos y se aplicara la factura.",
    payload.preservarContrapartida ? `El cobro ${payload.preservarContrapartida} queda sin cambios.` : "",
    refund ? `Devolucion ya entregada: ${moneyValue(refund / 100)}.` : "",
    `Saldo a favor del cliente: ${moneyValue(remaining / 100)}. ¿Confirmar?`
  ].filter(Boolean).join("\n");
  if (!window.confirm(confirmation)) return;
  button.disabled = true;
  try {
    const { item } = await fetchJson(`/api/cuenta-corriente/pagos-cobros/${encodeURIComponent(payment.id)}/rectificar-echeqs`, {
      method: "POST", body: JSON.stringify(payload)
    });
    $("#cc-cheque-replacement").close();
    await reloadCurrentAccount();
    window.alert(`Rectificacion registrada: ${item.id}. Saldo a favor: ${moneyValue(item.saldoAFavor)}.`);
  } catch (error) {
    if ($("#cc-cheque-replacement").open) message.textContent = error.message;
    else window.alert(`La rectificacion se registro, pero no se pudo actualizar la vista: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function currentAccountReceiptViewButtons(payment) {
  const id = escapeHtml(payment.id);
  const corrected = Boolean(payment.rectificacion?.original);
  return `<button type="button" class="small-button" data-cc-payment-receipt="${id}">${corrected ? "Ver rectificado" : "Ver comprobante"}</button>`
    + (corrected ? ` <button type="button" class="small-button" data-cc-payment-receipt="${id}" data-cc-receipt-original>Ver original</button>` : "");
}

function originalCurrentAccountReceipt(payment, movements) {
  const original = payment.rectificacion?.original;
  if (!original) return null;
  const byId = new Map(movements.map((movement) => [String(movement.id), movement]));
  return {
    ...payment,
    ...original,
    imputaciones: (original.imputaciones || []).map((item) => {
      const movementId = item.movementId || item.rowId;
      const movement = byId.get(String(movementId));
      return {
        ...item, movementId,
        comprobante: item.comprobante ?? movement?.comprobante,
        concepto: item.concepto ?? movement?.concepto,
        vencimiento: item.vencimiento ?? movement?.vencimiento,
        importeOriginal: item.importeOriginal ?? (movement ? Math.abs(movement.importe) : undefined),
        importeOriginalFirmado: item.importeOriginalFirmado ?? movement?.importe
      };
    })
  };
}

function currentAccountPaymentCorrectionHtml(payment) {
  const correction = payment.rectificacion;
  if (!correction) return "";
  const links = correction.recibosOrigen?.join(", ") || correction.reciboReemplazo;
  const returned = (correction.instrumentosDevueltos || []).map((item) => `${escapeHtml(item.referencia)}: ${moneyValue(item.importe)}`).join(" / ");
  return `<p><strong>Rectificacion ${escapeHtml(correction.id)} | ${escapeHtml(correction.fecha)}</strong><br>
    Factura ${escapeHtml(correction.factura)} | Recibos vinculados: ${escapeHtml(links)}
    ${correction.contrapartidaConservada ? `<br>Cobro original del comprador sin cambios: ${escapeHtml(correction.contrapartidaConservada)}` : ""}
    ${returned ? `<br>E-cheqs devueltos: ${returned}` : ""}
    ${correction.importeLiberado ? `<br>Descuento devuelto al saldo del cliente: ${moneyValue(correction.importeLiberado)}` : ""}
    ${correction.importeDevuelto ? `<br>Devolucion ya entregada: ${moneyValue(correction.importeDevuelto)}` : ""}
    ${correction.importeDevuelto && correction.saldoDevolucion != null ? `<br>Saldo a favor al rectificar: ${moneyValue(correction.saldoDevolucion)}` : ""}
  </p>`;
}

function currentAccountReceiptDelivery(payment, imputation) {
  const correction = payment.rectificacion;
  const instruments = (payment.instrumentos || []).filter((item) => item.aplicacion !== "GASTO");
  const refundInstrument = correction?.importeDevuelto > 0
    && Number(imputation.importeOriginalFirmado) < 0
    && !(correction.original?.imputaciones || []).some((item) => String(item.movementId || item.rowId) === String(imputation.movementId))
    ? instruments.find((item) => item.id === `INST-${correction.id}`)
    : null;
  if (refundInstrument) {
    return { fecha: refundInstrument.fecha || correction.fecha || payment.fecha, medio: refundInstrument.medio,
      referencia: "Devolucion de comisiones" };
  }
  if (payment.tipo === "PAGO" && instruments.length === 1) {
    return { fecha: payment.fecha, medio: instruments[0].medio || payment.medio,
      referencia: instruments[0].referencia || payment.referencia };
  }
  if (payment.tipo === "PAGO" && instruments.length > 1) {
    return { fecha: payment.fecha, medio: "Varios instrumentos", referencia: payment.referencia };
  }
  return { fecha: payment.fecha, medio: payment.medio, referencia: payment.referencia };
}

function currentAccountReceiptInstrumentApplication(payment, item) {
  if (item.aplicacion === "GASTO") return "Pago de gasto / tercero";
  const reference = normalizeSearch(item.referencia || payment.referencia);
  return payment.tipo === "PAGO" && /^(pago|entrega) por (orden|cuenta) de\b/.test(reference)
    ? "Entrega por cuenta del cliente" : "Entrega al cliente";
}

function currentAccountRectifiedRelatedPayments(payment, imputations, payments) {
  const correction = payment.rectificacion;
  if (!correction || correction.reciboReemplazo !== payment.id) return "";
  const since = parseAnyLocalDate(correction.fecha)?.getTime();
  if (since == null) return "";
  const linked = new Set(imputations.map((item) => String(item.movementId || "")).filter(Boolean));
  const client = normalizeSearch(payment.cliente);
  const seen = new Set();
  const related = payments.filter((row) => {
    if (!row.id || row.id === payment.id || seen.has(row.id) || row.anulado || row.tipo !== "PAGO"
      || normalizeSearch(row.cliente) !== client || !(parseAnyLocalDate(row.fecha)?.getTime() >= since)
      || !(row.imputaciones || []).some((item) => Number(item.importe) > 0 && linked.has(String(item.movementId)))) return false;
    seen.add(row.id);
    return true;
  }).sort((a, b) => parseAnyLocalDate(a.fecha) - parseAnyLocalDate(b.fecha) || a.id.localeCompare(b.id));
  if (!related.length) return "";
  const rows = related.map((row) => {
    const { medio, referencia } = currentAccountReceiptDelivery(row, {});
    return `<tr><td>${escapeHtml(row.fecha || "-")}</td><td>${escapeHtml(row.id)}</td>
      <td>${escapeHtml([medio, referencia].filter(Boolean).join(" - ") || "-")}</td>
      <td class="amount">${moneyValue(row.importe)}</td></tr>`;
  }).join("");
  return `<h2>Pagos vinculados desde la rectificacion</h2><p>Son comprobantes separados y no forman parte del total de este recibo.</p>
    <table><thead><tr><th>Fecha</th><th>Recibo</th><th>Medio / referencia</th><th>Total del otro recibo</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function printCurrentAccountReceipt(payment, autoPrint = false, showOriginal = false) {
  if (showOriginal) {
    payment = originalCurrentAccountReceipt(payment, state.cuenta?.movimientos || []);
    if (!payment) return;
  }
  const popup = window.open("", "_blank", "width=900,height=800");
  if (!popup) return;
  const isCompensation = payment.tipo === "COMPENSACION";
  const isFund = payment.tipo === "FONDO";
  const instruments = payment.instrumentos?.length
    ? payment.instrumentos
    : isCompensation
      ? []
      : [{ medio: payment.medio, fecha: payment.fecha, referencia: payment.referencia, importe: payment.importe }];
  const imputations = payment.imputaciones || [];
  const paidImputations = imputations.filter((item) => !currentAccountIsDiscountImputation(payment, item));
  const discountImputations = imputations.filter((item) => currentAccountIsDiscountImputation(payment, item));
  const paidTotal = paidImputations.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const discountTotal = discountImputations.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const instrumentTotal = instruments.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const instrumentExpenseTotal = instruments
    .filter((item) => item.aplicacion === "GASTO")
    .reduce((sum, item) => sum + Number(item.importe || 0), 0);
  const instrumentClientTotal = instrumentTotal - instrumentExpenseTotal;
  const controlNet = paidTotal - discountTotal;
  const pendingByMovement = new Map(paidImputations.map((item, i) => [item.movementId || i, Number(item.saldoPendiente || 0)]));
  const pendingOnReceipt = [...pendingByMovement.values()].reduce((sum, amount) => sum + amount, 0);
  const receiptReference = payment.referencia || (instruments.length === 1 ? instruments[0].referencia : "") || "-";
  const balanceCredit = Math.abs(Number(payment.saldoFavor || 0));
  const advanceApplications = payment.aplicacionesSaldoFavor || [];
  const appliedAdvance = advanceApplications.reduce((sum, item) => sum + Math.round(Number(item.importe) * 100), 0) / 100;
  const advanceHistory = payment.usosSaldoFavor || [];
  const compensation = compensationSummary(payment);
  const receiptKind = isFund ? "Fondos disponibles" : payment.tipo === "COMPENSACION" ? "Compensacion" : payment.tipo === "PAGO" ? "Pago" : "Cobro";
  const receiptVersion = showOriginal ? "Original" : payment.rectificacion ? "Rectificado" : "";
  const rectified = receiptVersion === "Rectificado";
  const receiptTitle = safePdfTitle(payment.id, [receiptKind, receiptVersion].filter(Boolean).join(" "), payment.cliente, payment.fecha);
  const imputationOriginalAmount = (item) => {
    const original = Number(item.importeOriginal ?? 0);
    if (original) return Math.abs(original);
    const applied = Math.abs(Number(item.importe || 0));
    const pending = Math.abs(Number(item.saldoPendiente || 0));
    return applied + pending;
  };
  const paymentsForDeliveryHistory = [...(state.cuenta?.pagos || [])];
  if (payment.id && !paymentsForDeliveryHistory.some((row) => String(row.id || "") === String(payment.id || ""))) {
    paymentsForDeliveryHistory.push(payment);
  }
  const imputationDeliveries = (item) => {
    const movementId = String(item.movementId || "");
    if (!movementId) return [];
    return paymentsForDeliveryHistory
      .filter((row) => !row.anulado)
      .flatMap((row) => (row.imputaciones || [])
        .filter((imputation) => String(imputation.movementId || "") === movementId)
        .map((imputation) => ({
          ...currentAccountReceiptDelivery(row, imputation),
          recibo: row.id || "-",
          importe: Number(imputation.importe || 0),
          actual: String(row.id || "") === String(payment.id || "")
        })))
      .filter((row) => row.importe)
      .sort((a, b) => (parseAnyLocalDate(a.fecha)?.getTime() || 0) - (parseAnyLocalDate(b.fecha)?.getTime() || 0)
        || a.recibo.localeCompare(b.recibo));
  };
  const deliveryHistoryRows = (rows) => rows
    .map((item) => {
      const deliveries = imputationDeliveries(item);
      const shouldShow = deliveries.length > 1 || Number(item.saldoPendiente || 0) > 0;
      if (!shouldShow) return "";
      const totalDelivered = deliveries.reduce((sum, row) => sum + Number(row.importe || 0), 0);
      return `<tr class="history-title"><td colspan="5">${escapeHtml(item.comprobante || "-")} · ${escapeHtml(item.concepto || item.movementId || "-")}</td></tr>
        ${deliveries.map((row) => `<tr${row.actual ? ' class="current-delivery"' : ""}>
          <td>${escapeHtml(row.fecha || "-")}</td>
          <td>${escapeHtml(row.recibo || "-")}</td>
          <td>${escapeHtml([row.medio, row.referencia].filter(Boolean).join(" - ") || "-")}</td>
          <td class="amount">${moneyValue(row.importe)}</td>
          <td>${row.actual ? "Este recibo" : "Anterior"}</td>
        </tr>`).join("")}
        <tr class="history-total"><td colspan="3">Total aplicado a este vencimiento</td><td class="amount">${moneyValue(totalDelivered)}</td><td>Saldo: ${moneyValue(item.saldoPendiente || 0)}</td></tr>`;
    })
    .filter(Boolean)
    .join("");
  const imputationRows = (rows, emptyText) => rows.length
    ? rows.map((item) => `<tr><td>${escapeHtml(item.vencimiento || "-")}</td><td>${escapeHtml(item.comprobante || "-")}</td><td>${escapeHtml(item.concepto || item.movementId)}</td><td class="amount">${moneyValue(imputationOriginalAmount(item))}</td><td class="amount">${moneyValue(item.importe)}</td><td class="amount">${showOriginal && item.saldoPendiente == null ? "-" : moneyValue(item.saldoPendiente)}</td></tr>`).join("")
    : `<tr><td colspan="6">${emptyText}</td></tr>`;
  const paidDeliveryHistory = showOriginal || rectified ? "" : deliveryHistoryRows(paidImputations);
  const relatedPayments = rectified ? currentAccountRectifiedRelatedPayments(payment, paidImputations, paymentsForDeliveryHistory) : "";
  const hasDollarInstrument = instruments.some((item) => Number(item.dolarCantidad || 0) || Number(item.dolarCotizacion || 0) || isDollarInstrumentMethod(item.medio));
  const instrumentHeader = hasDollarInstrument
    ? `<tr><th>Medio</th><th>Aplicacion</th><th>Fecha</th><th>Referencia</th><th>Dolares</th><th>Cotizacion</th><th>Importe</th></tr>`
    : `<tr><th>Medio</th><th>Aplicacion</th><th>Fecha</th><th>Referencia</th><th>Importe</th></tr>`;
  const instrumentRows = instruments.map((item) => hasDollarInstrument
    ? `<tr><td>${escapeHtml(item.medio)}</td><td>${currentAccountReceiptInstrumentApplication(payment, item)}</td><td>${escapeHtml(item.fecha)}</td><td>${escapeHtml(item.referencia || "-")}</td><td>${item.dolarCantidad ? `USD ${plainNumberValue(item.dolarCantidad)}` : "-"}</td><td>${item.dolarCotizacion ? moneyValue(item.dolarCotizacion) : "-"}</td><td class="amount">${moneyValue(item.importe)}</td></tr>`
    : `<tr><td>${escapeHtml(item.medio)}</td><td>${currentAccountReceiptInstrumentApplication(payment, item)}</td><td>${escapeHtml(item.fecha)}</td><td>${escapeHtml(item.referencia || "-")}</td><td class="amount">${moneyValue(item.importe)}</td></tr>`).join("");
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(receiptTitle)}</title><style>
    body{font-family:Arial,sans-serif;margin:10mm;color:#173632} header{display:flex;align-items:center;gap:14px;border-bottom:2px solid #173632;padding-bottom:8px} img{width:76px;height:76px;object-fit:contain;background:#173632;padding:6px} h1{font-size:18px;margin:0} h2{font-size:13px;margin-top:14px} p{margin:3px 0;font-size:11px} table{width:100%;border-collapse:collapse;font-size:10px} th,td{border:1px solid #cbd7d4;padding:5px;text-align:left;vertical-align:top} th{background:#edf3f1} .amount{text-align:right;font-weight:700;white-space:nowrap}.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:10px 0}.summary div{border:1px solid #cbd7d4;background:#f8fbfa;padding:6px}.summary span{display:block;color:#52706b;font-size:9px}.summary strong{font-size:12px}.discount th{background:#f8ebe5}.discount-total{background:#fff3e8;font-weight:700}.net-total{background:#eaf2ff;font-weight:700}.history-title td{background:#edf3f1;font-weight:700}.history-total{background:#f8fbfa;font-weight:700}.current-delivery{background:#fff8ed} button{margin-top:14px;padding:8px 12px}@media print{@page{size:A4 portrait;margin:9mm}button{display:none}body{margin:0}}
  </style></head><body>
  <header><img src="${window.location.origin}/logo-espinosa-blanco.png"><div><h1>${isFund ? "Comprobante de fondos disponibles del cliente" : payment.tipo === "COMPENSACION" ? "Comprobante de aplicacion de saldo disponible" : payment.tipo === "PAGO" ? "Comprobante de pago" : "Comprobante de cobro"}</h1><p><strong>${escapeHtml(payment.id)}</strong></p><p>Gonzalo Espinosa - Hacienda y Liquidaciones</p></div></header>
  ${payment.anulado ? `<p><strong>COMPROBANTE ANULADO</strong></p>` : ""}
  ${showOriginal ? `<p><strong>VERSION ORIGINAL, ANTERIOR A LA RECTIFICACION</strong> | ${escapeHtml(payment.rectificacion.id)}</p>` : receiptVersion ? '<p><strong>VERSION RECTIFICADA</strong></p>' : ""}
  <p><strong>Cliente:</strong> ${escapeHtml(payment.cliente)}</p><p><strong>${rectified ? "Fecha del recibo original" : "Fecha"}:</strong> ${escapeHtml(payment.fecha)}</p>
  ${rectified ? "" : `<p><strong>Importe:</strong> ${moneyValue(payment.importe)}</p>`}
  ${rectified && receiptReference === "-" ? "" : `<p><strong>${payment.tipo === "COMPENSACION" ? "Medio utilizado" : isFund ? "Origen / referencia" : "Referencia"}:</strong> ${escapeHtml(payment.tipo === "COMPENSACION" ? `${payment.medio || "-"}${payment.referencia ? ` - ${payment.referencia}` : ""}` : receiptReference)}</p>`}
  ${showOriginal ? "" : currentAccountPaymentCorrectionHtml(payment)}
  ${payment.cuentaAsociada || payment.tipoOrigen ? `<p><strong>Cuenta asociada:</strong> ${escapeHtml(payment.cuentaAsociada || "-")} &nbsp; <strong>Tipo de origen:</strong> ${escapeHtml(payment.tipoOrigen || "-")}</p>` : ""}
  <div class="summary">
    <div><span>${rectified ? "Total de este recibo rectificado" : isFund ? "Fondos recibidos directamente" : payment.tipo === "COMPENSACION" ? "Saldo disponible aplicado" : payment.tipo === "PAGO" && instrumentExpenseTotal ? "Total instrumentos emitidos" : payment.tipo === "PAGO" ? "Importe pagado" : "Importe cobrado"}</span><strong>${moneyValue(instrumentTotal || payment.importe)}</strong></div>
    ${payment.tipo === "PAGO" && instrumentExpenseTotal ? `<div><span>Entrega al cliente</span><strong>${moneyValue(instrumentClientTotal)}</strong></div>` : ""}
    <div><span>${isFund ? "Aplicado en este comprobante" : payment.tipo === "COMPENSACION" ? "Liquidacion aplicada" : "Vencimientos aplicados"}</span><strong>${moneyValue(paidTotal)}</strong></div>
    ${appliedAdvance ? `<div><span>Saldo a favor aplicado (no es un cobro nuevo)</span><strong>${moneyValue(appliedAdvance)}</strong></div>` : ""}
    <div><span>Descuentos / gastos / comisiones</span><strong>${moneyValue(discountTotal)}</strong></div>
    ${balanceCredit ? `<div><span>${payment.tipo === "PAGO" ? "Adelanto a recuperar" : "Saldo a favor / anticipo"}</span><strong>${moneyValue(balanceCredit)}</strong></div>` : ""}
    ${rectified || appliedAdvance ? "" : `<div><span>${isFund ? "Saldo disponible de este origen" : payment.tipo === "COMPENSACION" ? compensation?.label || "Saldo resultante informado" : "Control neto"}</span><strong>${moneyValue(isFund ? compensationRunningBalance(payment) : payment.tipo === "COMPENSACION" ? Math.abs(compensation?.runningBalance ?? compensation?.saldo ?? controlNet) : controlNet)}</strong></div>`}
  </div>
  ${appliedAdvance ? `<p><strong>Recibo de origen del saldo:</strong> ${advanceApplications.map((item) => `${escapeHtml(item.reciboOrigen)} (${moneyValue(item.importe)})`).join(" / ")}</p>` : ""}
  ${advanceHistory.length ? `<p><strong>Aplicaciones de este saldo:</strong> ${advanceHistory.map((item) => `${escapeHtml(item.recibo)} (${moneyValue(item.importe)})`).join(" / ")}.
    <strong>Disponible: ${moneyValue(currentAccountAdvanceAvailable(payment))}</strong></p>` : ""}
  ${!showOriginal && payment.tipo === "PAGO" && pendingOnReceipt > 0.01 ? `<p><strong>Saldo pendiente de los vencimientos de este recibo: ${moneyValue(pendingOnReceipt)}</strong></p>` : ""}
  ${payment.tipo === "COMPENSACION" ? `<p><strong>Nota:</strong> Este comprobante deja constancia de que los gastos se pagan con fondos disponibles del cliente; no representa un pago realizado por Gonzalo Espinosa ni plata personal adicional del cliente.</p>` : isFund ? `<p><strong>Nota:</strong> Este importe ya formaba parte del pago ${escapeHtml(payment.sourcePaymentId || "registrado")}. Se controla como dinero depositado directamente al cliente y no duplica el cobro ni modifica nuevamente su cuenta corriente.</p><h2>Instrumento recibido por el cliente</h2><table><thead>${instrumentHeader}</thead><tbody>${instrumentRows}</tbody></table>` : `<h2>Detalle de instrumentos</h2><table><thead>${instrumentHeader}</thead><tbody>${instrumentRows}</tbody></table>`}
  <h2>${payment.tipo === "COMPENSACION" ? "Liquidaciones / saldos aplicados" : payment.tipo === "PAGO" ? "Importes aplicados a cada vencimiento" : "Importes cobrados / vencimientos cancelados"}</h2>
  <table><thead><tr><th>Vencimiento</th><th>Comprobante</th><th>Concepto</th><th>Importe original</th><th>Importe aplicado</th><th>Saldo pendiente</th></tr></thead><tbody>${imputationRows(paidImputations, "Sin vencimientos liquidados en este comprobante.")}</tbody></table>
  ${paidDeliveryHistory ? `<h2>Historial de imputaciones</h2><table><thead><tr><th>Fecha</th><th>Recibo</th><th>Medio / referencia</th><th>Aplicado al vencimiento</th><th>Estado</th></tr></thead><tbody>${paidDeliveryHistory}</tbody></table>` : ""}
  <h2>Descuentos aplicados</h2>
  <table class="discount"><thead><tr><th>Vencimiento</th><th>Comprobante</th><th>Concepto</th><th>Importe original</th><th>Importe descontado</th><th>Saldo pendiente</th></tr></thead><tbody>${imputationRows(discountImputations, "Sin descuentos aplicados.")}<tr class="discount-total"><td colspan="4">Total descuentos / comisiones</td><td class="amount">${moneyValue(discountTotal)}</td><td></td></tr><tr class="net-total"><td colspan="4">${instrumentExpenseTotal ? "Total instrumentos emitidos" : "Neto del comprobante"}</td><td class="amount">${moneyValue(instrumentTotal || payment.importe)}</td><td></td></tr></tbody></table>
  ${relatedPayments}
  <button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`);
  finishPrintPopup(popup, autoPrint);
}

function getCurrentAccountReportFilters() {
  const query = normalizeSearch($("#cc-client-search").value);
  const keyword = normalizeSearch($("#cc-keyword-filter")?.value || "");
  const associatedAccount = normalizeSearch($("#cc-associated-account-filter")?.value || "");
  const originType = normalizeSearch($("#cc-origin-type-filter")?.value || "");
  const viewMode = $("#cc-view-mode").value;
  return {
    viewMode,
    query,
    words: query.split(" ").filter(Boolean),
    keyword,
    keywordWords: keyword.split(" ").filter(Boolean),
    associatedAccount,
    originType,
    exactClient: viewMode === "CLIENTE" ? getExactCurrentAccountClient(query) : "",
    exactConsignee: viewMode === "CONSIGNATARIA" ? getExactCurrentAccountConsignee(query) : "",
    exactCommissionist: viewMode === "COMISIONISTA" ? getExactCurrentAccountCommissionist(query) : "",
    statusFilter: $("#cc-status-filter").value,
    dueFilter: $("#cc-due-filter").value,
    conceptFilter: $("#cc-concept-filter").value,
    operationTypeFilter: $("#cc-operation-type-filter")?.value || "TODOS",
    dateFrom: parseInputDate($("#cc-date-from").value),
    dateTo: parseInputDate($("#cc-date-to").value),
    dateFromText: $("#cc-date-from").value,
    dateToText: $("#cc-date-to").value
  };
}

function matchesCurrentAccountReportFilters(movement, filters, includeDueFilter = false, includeStatusFilter = false) {
  const matchesEntity = filters.viewMode === "CONSIGNATARIA"
    ? matchesCurrentAccountConsigneeSearch(movement, filters.words, filters.exactConsignee)
    : filters.viewMode === "COMISIONISTA"
      ? matchesCurrentAccountCommissionistSearch(movement, filters.words, filters.exactCommissionist)
      : matchesCurrentAccountClientSearch(movement, filters.words, filters.exactClient);
  return matchesEntity
    && (filters.conceptFilter !== "COMISION" || isCommissionPendingMovement(movement, filters.viewMode))
    && (filters.conceptFilter !== "COBRO_CONSIGNATARIA" || (filters.viewMode === "CONSIGNATARIA" && isConsigneeBuyerReceivable(movement)))
    && (filters.conceptFilter !== "EFECTIVO" || isCurrentAccountCashBalance(movement))
    && matchesCurrentAccountOperationType(movement, filters.operationTypeFilter)
    && matchesCurrentAccountKeyword(movement, filters.keywordWords || [])
    && (!filters.associatedAccount || normalizeSearch(movement.cuentaAsociada || "").includes(filters.associatedAccount))
    && (!filters.originType || normalizeSearch(movement.tipoOrigen || "").includes(filters.originType))
    && (!includeStatusFilter || matchesCurrentAccountMovementStatus(movement, filters.viewMode, filters.statusFilter))
    && matchesCurrentAccountDateRange(movement, filters.dateFrom, filters.dateTo)
    && (!includeDueFilter || matchesCurrentAccountDueFilter(movement, filters.dueFilter));
}

function currentAccountReportStyles() {
  return `body{font-family:Arial,sans-serif;margin:10mm;color:#173632} header{display:flex;align-items:center;gap:16px;border-bottom:2px solid #173632;padding-bottom:10px} img{width:84px;height:84px;object-fit:contain;background:#173632;padding:6px} h1{font-size:20px;margin:0} h2{font-size:14px;margin:18px 0 0} p{margin:4px 0}.summary{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.summary div{border:1px solid #cbd7d4;padding:7px 9px;min-width:150px}.summary .net-card{background:#edf7f1;border-color:#0f6b43}.summary span{display:block;color:#52706b;font-size:10px}.summary strong{font-size:14px}.summary .net-card strong{font-size:17px}table{width:100%;border-collapse:collapse;font-size:8.5px;margin-top:9px;table-layout:auto}th,td{border:1px solid #cbd7d4;padding:4px 5px;text-align:left;vertical-align:top}th{background:#edf3f1}.amount{text-align:right;font-weight:700;white-space:nowrap}.negative{color:#9b1c1c}.positive{color:#0f6b43}.movement-cash td{font-style:italic}.due-date-row td{background:#dfecea;font-weight:700}.due-compact td{font-size:8.2px}.subtle-line{display:block;color:#52706b;font-size:7.6px;margin-top:2px}.allocation-row td{background:#f8fbfa;color:#52706b;font-size:8px}.allocation-label{padding-left:16px!important}.commissionist-detail-cell{background:#f8fbfa}.commissionist-detail-box{padding:6px}.commissionist-detail-box strong{display:block;margin-bottom:3px}.commissionist-detail-box span{display:block;color:#52706b;margin-bottom:5px}.commissionist-subtotals{display:grid;grid-template-columns:repeat(2,minmax(170px,1fr));gap:6px;margin:6px 0}.commissionist-subtotals div{border:1px solid #cbd7d4;background:#fff;padding:6px}.commissionist-subtotals span{font-size:8px;text-transform:uppercase}.commissionist-subtotals strong{display:block;font-size:11px}.commissionist-subtotals small{display:block;color:#52706b}.commissionist-detail-box table{font-size:8px;margin-top:4px}.status{font-weight:700}.cc-compensation-detail td{background:#f7fbf9}.cc-compensation-box{padding:5px 7px;border-left:3px solid #173632}.cc-compensation-box strong{display:block;margin-bottom:3px}.cc-compensation-box span{display:inline-block;margin-right:12px;color:#52706b}.cc-compensation-box .positive{color:#0f6b43;font-weight:700}.cc-compensation-box .negative{color:#9b1c1c;font-weight:700}.compact{max-width:820px}button{margin-top:18px;padding:9px 14px}@media print{@page{size:A4 landscape;margin:7mm}body{margin:0}button{display:none}}`;
}

function currentAccountImputationsByMovement() {
  const result = new Map();
  const payments = (state.cuenta.pagos || []).filter((payment) => !payment.anulado);
  const byId = new Map(payments.map((payment) => [payment.id, payment]));
  payments.forEach((payment) => {
    const advances = [];
    if (payment.tipo === "COBRO" && Number(payment.saldoFavor) > 0) {
      advances.push({ id: payment.id, original: Number(payment.saldoFavor), available: currentAccountAdvanceAvailable(payment) });
    }
    for (const use of payment.aplicacionesSaldoFavor || []) {
      const source = byId.get(use.reciboOrigen);
      if (source) advances.push({ id: source.id, used: Number(use.importe), available: currentAccountAdvanceAvailable(source) });
    }
    (payment.imputaciones || []).forEach((imputation) => {
      const key = String(imputation.movementId || "");
      if (!key) return;
      if (!result.has(key)) result.set(key, []);
      result.get(key).push({
        ...imputation,
        paymentId: payment.id,
        fecha: payment.fecha,
        tipo: payment.tipo,
        medio: payment.medio,
        referencia: payment.referencia,
        advances
      });
    });
  });
  return result;
}

function currentAccountIsDiscountImputation(payment, item) {
  const text = normalizeSearch(`${item.concepto || ""} ${item.comprobante || ""} ${item.movementId || ""}`);
  const movementId = normalizeSearch(item.movementId || "");
  if (payment.tipo === "COMPENSACION") {
    const originalSigned = Number(item.importeOriginalFirmado ?? item.importeFirmadoOriginal ?? 0);
    return originalSigned > 0;
  }
  if (payment.tipo === "PAGO" && (movementId.includes("vendedor-fact") || movementId.includes("vendedor-efec") || movementId.includes("fp-vendedor"))) return false;
  if (payment.tipo === "COBRO" && (movementId.includes("comprador-fact") || movementId.includes("comprador-efec") || movementId.includes("fp-comprador"))) return false;
  const originalSigned = Number(item.importeOriginalFirmado ?? item.importeFirmadoOriginal ?? 0);
  if (originalSigned) return payment.tipo === "PAGO" ? originalSigned > 0 : originalSigned < 0;
  if (text.includes("comisionista")) return false;
  return text.includes("comision") ||
    text.includes("descuento") ||
    text.includes("retencion") ||
    text.includes("gasto") ||
    text.includes("guia") ||
    text.includes("dte") ||
    text.includes("flete") ||
    text.includes("pesada") ||
    text.includes("vacunacion") ||
    text.includes("veterinario");
}

function currentAccountBusinessKey(movement) {
  if (movement.paymentId || movement.estado === "ANULADO" || movement.tipoAjuste || !Number(movement.importe)) return "";
  const origin = movement.origen;
  const externalSale = origin === "EXTERNO" && /^venta\b/.test(normalizeSearch(movement.concepto));
  const id = (origin === "OPERACION" || origin === "FACTURACION_PARCIAL")
    ? movement.operacion
    : externalSale ? String(movement.id || "").replace(/-(NETO(?:-\d+)?|IVA|VTO-\d+)$/i, "") : "";
  return id ? JSON.stringify([normalizeAccountName(movement.cliente), id, Math.sign(Number(movement.importe))]) : "";
}

function currentAccountBusinessGroups(selected, all, payments, clientWords = []) {
  const selectedKeys = new Set(selected
    .filter((movement) => clientWords.every((word) => normalizeSearch(movement.cliente).includes(word)))
    .map(currentAccountBusinessKey).filter(Boolean));
  const groups = new Map();
  for (const movement of all) {
    const key = currentAccountBusinessKey(movement);
    if (!key || !selectedKeys.has(key)) continue;
    if (!groups.has(key)) {
      groups.set(key, {
        key, id: movement.operacion || movement.comprobante || JSON.parse(key)[1], cliente: movement.cliente,
        fecha: movement.fecha, heads: 0, original: 0, applied: 0, pending: 0,
        type: movement.origen === "EXTERNO" || Number(movement.importe) < 0 ? "Venta" : "Compra",
        counterpart: movement.contraparte || (Number(movement.importe) < 0 ? movement.comprador : movement.vendedor),
        installments: [], receipts: new Map()
      });
    }
    const group = groups.get(key);
    group.heads = Math.max(group.heads, Number(movement.cabezasOperacion || 0));
    group.original += Math.round(Math.abs(Number(movement.importe)) * 100);
    group.applied += Math.round(Math.abs(Number(movement.importeImputado || 0)) * 100);
    group.pending += Math.round(Math.abs(Number(movement.importePendiente ?? movement.importe)) * 100);
    group.installments.push(movement);
  }
  const byMovement = new Map();
  const accountMovements = new Map(all.map((movement) => [String(movement.id), movement]));
  for (const group of groups.values()) {
    for (const movement of group.installments) byMovement.set(String(movement.id), { group, movement });
  }
  for (const payment of payments) {
    if (payment.anulado || !payment.id) continue;
    const allApplications = payment.imputaciones || [];
    const discounts = ["PAGO", "COBRO"].includes(payment.tipo)
      ? allApplications.filter((item) => currentAccountIsDiscountImputation(payment, item)).map((item) => {
          const movement = accountMovements.get(String(item.movementId));
          return {
            description: item.concepto || movement?.concepto || item.comprobante || "Descuento",
            operation: movement?.operacion || "",
            amount: Math.abs(Number(item.importe || 0))
          };
        }).filter((item) => item.amount > 0)
      : [];
    for (const item of allApplications) {
      const match = byMovement.get(String(item.movementId));
      if (!match || !Number(item.importe)) continue;
      const { group, movement } = match;
      if (!group.receipts.has(payment.id)) group.receipts.set(payment.id, {
        payment, amount: 0, allocations: [], discounts,
        nonDiscountCount: allApplications.length - discounts.length, operation: movement.operacion || ""
      });
      const receipt = group.receipts.get(payment.id);
      receipt.amount += Math.round(Math.abs(Number(item.importe)) * 100);
      receipt.allocations.push({ date: movement.vencimiento || movement.fecha, amount: Math.abs(Number(item.importe)) });
    }
  }
  const dateValue = (value) => parseAnyLocalDate(value)?.getTime() || 0;
  return [...groups.values()].map((group) => ({
    ...group,
    installments: group.installments.sort((a, b) => dateValue(a.vencimiento) - dateValue(b.vencimiento)),
    receipts: [...group.receipts.values()].sort((a, b) => dateValue(a.payment.fecha) - dateValue(b.payment.fecha))
  })).sort((a, b) => dateValue(b.fecha) - dateValue(a.fecha) || a.id.localeCompare(b.id, "es"));
}

function currentAccountBusinessDiscountTotal(receipt) {
  return (receipt.discounts || []).reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
}

function currentAccountBusinessReceiptIsShared(receipt, instrumentTotal) {
  const { payment } = receipt;
  const net = Math.round(Math.abs(Number(payment.importe || 0)) * 100);
  const discounts = currentAccountBusinessDiscountTotal(receipt);
  const differentAmount = (amount) => amount && amount !== receipt.amount && amount + discounts !== receipt.amount;
  return (receipt.nonDiscountCount ?? (payment.imputaciones || []).length) > receipt.allocations.length
    || differentAmount(net) || differentAmount(instrumentTotal);
}

function currentAccountBusinessDiscountHtml(receipt) {
  if (!receipt.discounts?.length) return "";
  const discounts = receipt.discounts.map((item) => {
    const operation = item.operation && item.operation !== receipt.operation
      ? ` | Otra operacion: ${item.operation}` : "";
    return `<li>${escapeHtml(item.description + operation)}: <strong>${moneyValue(item.amount)}</strong></li>`;
  }).join("");
  return `<div><strong>Descuentos del recibo: ${moneyValue(currentAccountBusinessDiscountTotal(receipt) / 100)}</strong>
    <ul class="instrument-list">${discounts}</ul></div>`;
}

function currentAccountBusinessNetLabel(payment) {
  if (payment.tipo === "COMPENSACION") return "Aplicacion de saldo";
  const medium = payment.medio || "Sin medio informado";
  return normalizeSearch(medium) === "efectivo" && payment.tipo === "PAGO" ? "Efectivo entregado" : medium;
}

function currentAccountBusinessReceiptHtml(receipt, printable) {
  const { payment } = receipt;
  const instruments = payment.instrumentos || [];
  const title = payment.tipo === "COMPENSACION" ? "Aplicacion de saldo" : "Recibo";
  const reference = [payment.medio, payment.referencia || payment.compensationOriginLabel].filter(Boolean).join(" | ");
  const allocations = receipt.allocations.map((item) => `${escapeHtml(item.date || "-")} (${moneyValue(item.amount)})`).join(", ");
  const instrumentTotal = instruments.reduce((sum, item) => sum + Math.round(Math.abs(Number(item.importe || 0)) * 100), 0);
  const shared = currentAccountBusinessReceiptIsShared(receipt, instrumentTotal);
  return `<div class="cc-business-receipt">
    <div class="panel-head"><div><strong>${title} ${escapeHtml(payment.id)} | ${escapeHtml(payment.fecha || "-")}</strong>
      <div class="subtle">${escapeHtml(reference)}</div></div>
      <strong>Aplicado a esta operacion: ${moneyValue(receipt.amount / 100)}</strong>
      ${printable ? "" : `<div>${currentAccountReceiptViewButtons(payment)}</div>`}
    </div>
    <p class="subtle">Vencimientos: ${allocations}</p>
    ${instruments.length ? `<div class="table-wrap compact-table"><table>
      <thead><tr><th>Instrumento del recibo</th><th>Fecha / vto.</th><th>Referencia</th><th>Importe del instrumento</th></tr></thead>
      <tbody>${instruments.map((item) => `<tr><td>${escapeHtml(item.medio || "-")}</td><td>${escapeHtml(item.fecha || "-")}</td><td>${escapeHtml(item.referencia || "-")}</td><td class="amount">${moneyValue(item.importe)}</td></tr>`).join("")}</tbody>
    </table></div>${shared ? '<p class="subtle">El detalle de instrumentos corresponde al recibo completo; no esta discriminado por operacion.</p>' : ""}`
      : receipt.discounts?.length && payment.importe ? `<p>${escapeHtml(currentAccountBusinessNetLabel(payment))}: <strong>${moneyValue(payment.importe)}</strong></p>` : ""}
    ${currentAccountBusinessDiscountHtml(receipt)}
  </div>`;
}

function currentAccountBusinessGroupsHtml(groups, { printable = false, opened = new Set() } = {}) {
  if (!groups.length) return '<p class="subtle">Sin ventas o compras para los filtros aplicados.</p>';
  return groups.map((group) => {
    const key = encodeURIComponent(group.key);
    const heading = `${group.type} | ${group.id}`;
    const parts = [group.cliente, group.counterpart, group.fecha, group.heads ? `${plainNumberValue(group.heads)} cab.` : ""].filter(Boolean).join(" | ");
    const otherApplied = Math.max(0, group.applied - group.receipts.reduce((sum, receipt) => sum + receipt.amount, 0));
    return `<details class="cc-business-operation" data-cc-business-key="${key}"${printable || opened.has(key) ? " open" : ""}>
      <summary><span><strong>${escapeHtml(heading)}</strong><small>${escapeHtml(parts)}</small></span>
        <span class="cc-business-amounts"><span>Original <strong>${moneyValue(group.original / 100)}</strong></span>
          <span>Imputado <strong>${moneyValue(group.applied / 100)}</strong></span>
          <span>Pendiente <strong>${moneyValue(group.pending / 100)}</strong></span></span>
      </summary>
      <div class="cc-business-detail">
        <h4>Vencimientos</h4>
        <div class="table-wrap compact-table"><table>
          <thead><tr><th>Fecha</th><th>Detalle</th><th>Importe original</th><th>Imputado</th><th>Pendiente</th></tr></thead>
          <tbody>${group.installments.map((item) => `<tr><td>${escapeHtml(item.vencimiento || item.fecha || "-")}</td>
            <td>${escapeHtml(item.comprobante || "-")}<br><small>${escapeHtml(currentAccountConceptText(item, "CLIENTE"))}</small></td>
            <td class="amount">${moneyValue(Math.abs(item.importe))}</td><td class="amount">${moneyValue(Math.abs(item.importeImputado || 0))}</td>
            <td class="amount">${moneyValue(Math.abs(item.importePendiente ?? item.importe))}</td></tr>`).join("")}</tbody>
        </table></div>
        <h4>Recibos e imputaciones</h4>
        ${group.receipts.map((receipt) => currentAccountBusinessReceiptHtml(receipt, printable)).join("")
          || '<p class="subtle">Sin recibos imputados a esta operacion.</p>'}
        ${otherApplied ? `<p class="subtle">Otras imputaciones sin recibo en este detalle: ${moneyValue(otherApplied / 100)}</p>` : ""}
      </div>
    </details>`;
  }).join("");
}

function renderCurrentAccountOperationList(selected, all, clientWords) {
  const body = $("#cc-operation-list");
  if (!clientWords.length) {
    body.innerHTML = '<p class="subtle">Busque un cliente para ver sus operaciones.</p>';
    return;
  }
  const opened = new Set([...body.querySelectorAll("details[open]")].map((item) => item.dataset.ccBusinessKey));
  const groups = currentAccountBusinessGroups(selected, all, state.cuenta.pagos || [], clientWords);
  body.innerHTML = currentAccountBusinessGroupsHtml(groups, { opened });
}

function currentAccountBusinessPendingDetail(item) {
  if (item.origen === "FACTURACION_PARCIAL") return "Facturacion parcial";
  if (item.tipoDesglose === "IVA_FISCAL") return "IVA fiscal";
  return /\befectivo\b/.test(normalizeSearch(item.concepto)) ? "Efectivo" : "Facturado / liquidacion";
}

function currentAccountBusinessInstrumentLabel(item) {
  const reference = String(item.referencia || "").trim();
  if (/^retencion\b/.test(normalizeSearch(reference))) return reference;
  const medium = String(item.medio || "Instrumento").trim();
  return reference && normalizeSearch(reference) !== normalizeSearch(medium) ? `${medium} | ${reference}` : medium;
}

function currentAccountBusinessPrintHtml(groups) {
  if (!groups.length) return '<p>Sin ventas o compras para los filtros aplicados.</p>';
  const summaries = groups.map((group) => {
    const pending = new Map();
    for (const item of group.installments) {
      const amount = Math.round(Math.abs(Number(item.importePendiente ?? item.importe)) * 100);
      if (!amount) continue;
      const date = item.vencimiento || item.fecha || "-";
      const concept = currentAccountBusinessPendingDetail(item);
      const key = JSON.stringify([date, concept]);
      const entry = pending.get(key) || { date, concept, amount: 0 };
      entry.amount += amount;
      pending.set(key, entry);
    }
    const pendingItems = [...pending.values()];
    const pendingCash = pendingItems.reduce((sum, item) => sum + (item.concept === "Efectivo" ? item.amount : 0), 0);
    return { group, pendingItems, pendingCash };
  });
  const summaryRows = summaries.map(({ group, pendingCash }) => `<tr><td>${escapeHtml(group.fecha || "-")}</td>
    <td><strong>${escapeHtml(group.id)}</strong> <small>${escapeHtml(group.type)}</small></td>
    <td>${escapeHtml(group.counterpart || "-")}</td><td class="amount">${group.heads ? plainNumberValue(group.heads) : "-"}</td>
    <td class="amount">${moneyValue(group.original / 100)}</td><td class="amount">${moneyValue(group.applied / 100)}</td>
    <td class="amount">${moneyValue((group.pending - pendingCash) / 100)}</td>
    <td class="amount">${moneyValue(pendingCash / 100)}</td>
    <td class="amount balance">${moneyValue(group.pending / 100)}</td></tr>`).join("");
  const totals = summaries.reduce((sum, { group, pendingCash }) => ({
    pending: sum.pending + group.pending,
    cash: sum.cash + pendingCash
  }), { pending: 0, cash: 0 });
  const sections = summaries.map(({ group, pendingItems }) => {
    const pendingLines = pendingItems.map((item) =>
      `<li>${escapeHtml(item.date)} | ${item.concept}: <strong>${moneyValue(item.amount / 100)}</strong></li>`).join("");
    const receipts = group.receipts.map((receipt) => {
      const { payment, amount, allocations } = receipt;
      const instruments = payment.instrumentos || [];
      const totalInstruments = instruments.reduce((sum, item) => sum + Math.round(Math.abs(Number(item.importe || 0)) * 100), 0);
      const shared = currentAccountBusinessReceiptIsShared(receipt, totalInstruments);
      const label = currentAccountBusinessNetLabel(payment);
      const method = instruments.length
        ? `<ul class="instrument-list">${instruments.map((item) =>
          `<li>${escapeHtml(currentAccountBusinessInstrumentLabel(item))}${item.fecha ? ` | ${escapeHtml(item.fecha)}` : ""}: <strong>${moneyValue(item.importe)}</strong></li>`).join("")}</ul>`
        : payment.tipo !== "COMPENSACION" && payment.importe
          ? `${escapeHtml(label)}: <strong>${moneyValue(payment.importe)}</strong>${shared ? '<small>Importe neto del recibo completo.</small>' : ""}`
          : escapeHtml([label, payment.referencia || payment.compensationOriginLabel].filter(Boolean).join(" | "));
      const dueDates = [...new Set(allocations.map((item) => item.date).filter(Boolean))].join(", ");
      return `<tr><td>${escapeHtml(payment.fecha || "-")}</td>
        <td><strong>${escapeHtml(payment.id)}</strong>${dueDates ? `<small>Vto. ${escapeHtml(dueDates)}</small>` : ""}</td>
        <td>${method}${shared && instruments.length ? '<small>Instrumentos del recibo completo, no asignados por operacion.</small>' : ""}${currentAccountBusinessDiscountHtml(receipt)}</td>
        <td class="amount">${moneyValue(amount / 100)}</td></tr>`;
    }).join("");
    const otherApplied = Math.max(0, group.applied - group.receipts.reduce((sum, receipt) => sum + receipt.amount, 0));
    return `<section class="business-print-operation">
      <h2>${escapeHtml(group.type)} ${escapeHtml(group.id)}${group.counterpart ? ` | ${escapeHtml(group.counterpart)}` : ""}</h2>
      <p><strong>Que queda pendiente:</strong>${pendingLines ? "" : " Nada."}</p>${pendingLines ? `<ul class="due-list">${pendingLines}</ul>` : ""}
      ${receipts ? `<table><thead><tr><th>Fecha del recibo</th><th>Recibo / Vto. aplicado</th><th>Como se pago / Descuentos</th><th>Aplicado a la operacion</th></tr></thead><tbody>${receipts}</tbody></table>`
        : '<p>Sin recibos aplicados.</p>'}
      ${otherApplied ? `<p>Otras imputaciones sin recibo en este detalle: <strong>${moneyValue(otherApplied / 100)}</strong>.</p>` : ""}
    </section>`;
  }).join("");
  return `<section class="business-print-summary"><h2>Resumen por venta o compra</h2>
    <table><thead><tr><th>Fecha</th><th>Operacion</th><th>Contraparte</th><th>Animales</th><th>Importe original</th><th>Aplicado</th><th>Liquidaci&oacute;n<br>pendiente</th><th>Efectivo<br>pendiente</th><th class="balance">Total<br>pendiente</th></tr></thead>
      <tbody>${summaryRows}</tbody>
      <tfoot><tr class="balance"><th scope="row" colspan="6">Totales del PDF</th>
        <td class="amount"><strong>${moneyValue((totals.pending - totals.cash) / 100)}</strong></td>
        <td class="amount"><strong>${moneyValue(totals.cash / 100)}</strong></td>
        <td class="amount"><strong>${moneyValue(totals.pending / 100)}</strong></td></tr></tfoot>
    </table>
  </section>${sections}`;
}

function printCurrentAccountBusinessReport(rows, all, clientWords, filters) {
  const groups = currentAccountBusinessGroups(rows, all, state.cuenta.pagos || [], clientWords);
  if (new Set(groups.map((group) => normalizeAccountName(group.cliente))).size > 1) {
    window.alert("Ingrese el nombre completo del cliente para no mezclar cuentas en el PDF.");
    return;
  }
  const popup = window.open("", "_blank", "width=1100,height=850");
  if (!popup) return;
  const client = $("#cc-client-search").value.trim();
  const keyword = $("#cc-keyword-filter")?.value.trim();
  const title = safePdfTitle("Estado_por_operacion", client, keyword);
  const netToPay = currentAccountReportNetToPay(groups.flatMap((group) => group.installments), filters);
  popup.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
    <style>${currentAccountReportStyles()}
      body{font-size:11px}header img{width:52px;height:52px}header{padding-bottom:6px}h1{font-size:18px}h2{font-size:13px;margin-top:10px}
      table{font-size:10px;margin-top:5px}th,td{padding:4px 6px}.balance{background:#eef5f2}
      .business-print-operation{margin-top:12px;border-top:1px solid #cbd7d4;break-inside:avoid}.business-print-operation h2{break-after:avoid}
      .business-print-operation small{display:block;color:#52706b;margin-top:2px}.business-print-summary{break-inside:avoid}
      .instrument-list,.due-list{margin:0;padding-left:15px}.instrument-list li,.due-list li{margin:0 0 2px}tr{break-inside:avoid}
    </style></head><body><header><img src="${window.location.origin}/logo-espinosa-blanco.png"><div>
      <h1>Estado de cuenta por operacion</h1><p>${escapeHtml(client)}${keyword ? ` | Filtro: ${escapeHtml(keyword)}` : ""}</p></div></header>
    ${netToPay ? `<div class="summary">${currentAccountNetToPayHtml(netToPay)}</div>` : ""}${currentAccountBusinessPrintHtml(groups)}
    <button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`);
  finishPrintPopup(popup);
}

function currentAccountImputationRowsHtml(movement, imputations, colspan = 9) {
  if (!imputations?.length) return "";
  const original = Math.abs(Number(movement.importe || 0));
  const imputed = Math.abs(Number(movement.importeImputado || 0));
  const pending = Math.abs(Number(movement.importePendiente ?? original));
  const advances = new Map(imputations.flatMap((item) => (item.advances || []).map((advance) =>
    [JSON.stringify([advance.id, advance.used ? item.paymentId : "origen"]), { ...advance, paymentId: item.paymentId }])));
  const advanceHtml = [...advances.values()].map((advance) => `<p class="subtle">
    Saldo a favor del recibo <button type="button" class="small-button" data-cc-payment-receipt="${escapeHtml(advance.id)}">${escapeHtml(advance.id)}</button>
    ${advance.used ? ` | Usado en ${escapeHtml(advance.paymentId)}: ${moneyValue(advance.used)} (total del recibo)` : ` | Pagado de mas: ${moneyValue(advance.original)}`}
    | <strong>Disponible: ${moneyValue(advance.available)}</strong>
  </p>`).join("");
  const rows = imputations.map((item) => `
    <tr>
      <td>${escapeHtml(item.fecha || "-")}</td>
      <td>${escapeHtml(item.paymentId || "-")}</td>
      <td>${escapeHtml([item.tipo, item.medio].filter(Boolean).join(" ") || "-")}</td>
      <td>${escapeHtml(item.referencia || item.comprobante || "-")}</td>
      <td class="amount">${moneyValue(item.importe)}</td>
    </tr>
  `).join("");
  return `
    <tr class="cc-detail-row cc-internal-row">
      <td colspan="${colspan}">
        ${advanceHtml}
        <details>
          <summary>Control interno: ver imputaciones (${imputations.length}) <span>Original ${moneyValue(original)} | Imputado ${moneyValue(imputed)} | Saldo ${moneyValue(pending)}</span></summary>
          <table class="nested-table">
            <thead><tr><th>Fecha</th><th>Comprobante</th><th>Tipo / medio</th><th>Referencia</th><th>Importe imputado</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </details>
      </td>
    </tr>
  `;
}

function commissionistDetailReportRow(detail) {
  const rows = Array.isArray(detail?.items) ? detail.items : [];
  if (!rows.length) return "";
  const subtotals = commissionistDetailSubtotals(rows);
  return `<tr>
    <td colspan="10" class="commissionist-detail-cell">
      <div class="commissionist-detail-box">
        <strong>Detalle de ventas aplicadas - ${escapeHtml(detail.comisionista || "-")}</strong>
        <span>Importe bruto ${moneyValue(detail.base)} | Comision ${moneyValue(detail.comision)} | Periodo ${escapeHtml(detail.periodoDesde || "-")} a ${escapeHtml(detail.periodoHasta || "-")}</span>
        ${commissionistDetailSubtotalHtml(subtotals)}
        <table>
          <thead><tr><th>Origen</th><th>Fecha</th><th>Operacion / mov.</th><th>Vendedor / cliente</th><th>Comprador / concepto</th><th>Comprobante</th><th>Importe bruto</th><th>%</th><th>Comision</th></tr></thead>
          <tbody>${rows.map((row) => `<tr class="${isCashDetailRow(row) ? "movement-cash" : ""}"><td>${escapeHtml(row.origen || "-")}</td><td>${escapeHtml(row.fecha || "-")}</td><td>${escapeHtml(row.id || "-")}</td><td>${escapeHtml(row.vendedor || "-")}</td><td>${escapeHtml(row.comprador || "-")}</td><td>${escapeHtml(row.comprobante || "-")}</td><td class="amount">${moneyValue(row.base)}</td><td>${row.porcentaje ? escapeHtml(row.porcentaje) : "-"}</td><td class="amount">${moneyValue(row.comision)}</td></tr>`).join("")}</tbody>
        </table>
      </div>
    </td>
  </tr>`;
}

function currentAccountOperationHeads(movement) {
  const heads = Number(movement.cabezasOperacion || 0);
  return movement.operacion && !movement.paymentId && Number.isSafeInteger(heads) && heads > 0 ? heads : 0;
}

function currentAccountOperationCell(movement, known, viewMode) {
  const operation = escapeHtml(movement.operacion || "-");
  const heads = currentAccountOperationHeads(movement);
  if ((viewMode !== "CLIENTE" && viewMode !== "CONSIGNATARIA") || !heads) return operation;
  if (known) {
    const key = JSON.stringify([movement.operacion, normalizeAccountName(movement.cliente), Math.sign(movement.importe)]);
    if (known.has(key)) return operation;
    known.add(key);
  }
  return `${operation}<br><small>${plainNumberValue(heads)} ${heads === 1 ? "cabeza" : "cabezas"}</small>`;
}

function currentAccountVoucherCell(movement, payment) {
  const number = String(movement.paymentId || "").trim();
  const reference = String(movement.comprobante || "").trim();
  if (!number) return escapeHtml(reference || "-");
  const detail = reference && reference !== "-" && normalizeSearch(reference) !== normalizeSearch(number)
    ? `<br><small class="subtle">${escapeHtml(reference)}</small>` : "";
  const overpayment = payment?.tipo === "COBRO" && !payment.anulado && Number(payment.saldoFavor) > 0
    ? `<br><small class="subtle">Saldo a favor disponible: ${moneyValue(currentAccountAdvanceAvailable(payment))}</small>` : "";
  return `<strong style="white-space:nowrap">${escapeHtml(number)}</strong>${detail}${overpayment}`;
}

function currentAccountReportMovementRows(rows, imputationsByMovement, viewMode = "CLIENTE") {
  if (!rows.length) return `<tr><td colspan="10">Sin movimientos para los filtros aplicados.</td></tr>`;
  const renderedCommissionistGroups = new Set();
  const operationsWithHeads = new Set();
  return rows.map((movement) => {
    const detail = commissionistDetailFromObservation(movement.observacion);
    const groupId = detail?.liquidacionId || "";
    if (groupId) {
      if (renderedCommissionistGroups.has(groupId)) return "";
      const grouped = rows.filter((candidate) => commissionistDetailFromObservation(candidate.observacion)?.liquidacionId === groupId);
      if (grouped.length > 1) {
        renderedCommissionistGroups.add(groupId);
        const details = grouped.map((candidate) => commissionistDetailFromObservation(candidate.observacion)).filter(Boolean);
        const items = details.flatMap((item) => Array.isArray(item.items) ? item.items : [])
          .sort((a, b) => (parseDisplayDate(a.fecha)?.getTime() || 0) - (parseDisplayDate(b.fecha)?.getTime() || 0)
            || String(a.vendedor || "").localeCompare(String(b.vendedor || ""), "es")
            || Number(isCashDetailRow(a)) - Number(isCashDetailRow(b)));
        const mergedDetail = {
          ...details[0],
          tipoComision: "MIXTA",
          base: items.reduce((sum, item) => sum + Number(item.base || 0), 0),
          comision: items.reduce((sum, item) => sum + Number(item.comision || 0), 0),
          items
        };
        const original = grouped.reduce((sum, item) => sum + Number(item.importe || 0), 0);
        const imputed = grouped.reduce((sum, item) => sum + Math.sign(Number(item.importe || 0)) * Number(item.importeImputado || 0), 0);
        const pending = grouped.reduce((sum, item) => sum + Math.sign(Number(item.importe || 0)) * Number(item.importePendiente ?? Math.abs(Number(item.importe || 0))), 0);
        const statuses = grouped.map((item) => String(item.estado || "PENDIENTE").toUpperCase());
        const status = statuses.every((item) => item === "IMPUTADO") ? "IMPUTADO" : statuses.every((item) => item === "PENDIENTE") ? "PENDIENTE" : "PARCIAL";
        const period = `${mergedDetail.periodoDesde || "inicio"} a ${mergedDetail.periodoHasta || "fin"}`;
        return `<tr>
          <td>${escapeHtml(movement.fecha || "-")}</td>
          <td>${escapeHtml(movement.vencimiento || "-")}</td>
          <td>${escapeHtml(movement.cliente || "-")}</td>
          <td>${escapeHtml(`Comisionista ${mergedDetail.porcentaje || 0}% periodo ${period}`)}</td>
          <td>${escapeHtml(`COMISIONISTA ${mergedDetail.periodoDesde || ""}/${mergedDetail.periodoHasta || ""}`)}</td>
          <td>-</td>
          <td class="amount ${original < 0 ? "negative" : "positive"}">${moneyValue(original)}</td>
          <td class="amount">${moneyValue(imputed)}</td>
          <td class="amount ${pending < 0 ? "negative" : "positive"}">${moneyValue(pending)}</td>
          <td class="status">${escapeHtml(status)}</td>
        </tr>${commissionistDetailReportRow(mergedDetail)}`;
      }
    }
    const isPayment = Boolean(movement.paymentId);
    const payment = isPayment ? (state.cuenta.pagos || []).find((item) => item.id === movement.paymentId) : null;
    const commissionistReference = viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
    const original = Number(movement.importe || 0);
    const imputed = isPayment || commissionistReference ? null : Math.sign(original) * Number(movement.importeImputado || 0);
    const pending = isPayment || commissionistReference ? null : Math.sign(original) * Number(movement.importePendiente ?? Math.abs(original));
    const amountDisplay = currentAccountMovementAmountForDisplay(movement, payment);
    const conceptDisplay = payment?.tipo === "COMPENSACION"
      ? currentAccountMovementConceptForDisplay(movement, payment)
      : currentAccountConceptText(movement, viewMode);
    const rowClass = [
      isCashMovement(movement) ? "movement-cash" : "",
      isPriceDifferenceCommissionAdjustment(movement) ? "movement-adjustment" : ""
    ].filter(Boolean).join(" ");
    return `<tr class="${rowClass}">
      <td>${escapeHtml(movement.fecha || "-")}</td>
      <td>${escapeHtml(movement.vencimiento || "-")}</td>
      <td>${escapeHtml(movement.cliente || "-")}</td>
      <td>${escapeHtml(conceptDisplay)}</td>
      <td>${currentAccountVoucherCell(movement, payment)}</td>
      <td>${currentAccountOperationCell(movement, operationsWithHeads, viewMode)}</td>
      <td class="amount ${amountDisplay.value < 0 ? "negative" : "positive"}">${amountDisplay.text}</td>
      <td class="amount">${imputed === null ? "-" : moneyValue(imputed)}</td>
      <td class="amount ${pending !== null && pending < 0 ? "negative" : "positive"}">${pending === null ? "-" : moneyValue(pending)}</td>
      <td class="status">${escapeHtml(currentAccountMovementStatusForDisplay(movement, viewMode))}</td>
    </tr>${compensationSummaryTableRow(payment, 10)}${commissionPriceAdjustmentBreakdownRow(movement, 10)}${commissionistDetailReportRow(detail)}`;
  }).join("");
}

function pendingSignedAmount(movement) {
  return Math.sign(Number(movement.importe || 0)) * Number(movement.importePendiente ?? Math.abs(Number(movement.importe || 0)));
}

function currentAccountClientNetSummary(rows) {
  return (rows || []).filter((movement) => !movement.paymentId).reduce((summary, movement) => {
    const signed = pendingSignedAmount(movement);
    if (signed < -0.01) summary.toCollect += Math.abs(signed);
    if (signed > 0.01) summary.discounts += signed;
    summary.net = summary.toCollect - summary.discounts;
    return summary;
  }, { toCollect: 0, discounts: 0, net: 0 });
}

function currentAccountExpenseSummaryRows(rows) {
  const byConcept = new Map();
  (rows || []).forEach((movement) => {
    if (movement.paymentId) return;
    const signed = pendingSignedAmount(movement);
    if (signed <= 0.01) return;
    const concept = currentAccountConceptText(movement, "CLIENTE") || "Gastos / descuentos";
    const row = byConcept.get(concept) || { concept, count: 0, total: 0 };
    row.count += 1;
    row.total += signed;
    byConcept.set(concept, row);
  });
  return [...byConcept.values()]
    .filter((row) => Math.abs(row.total) > 0.01)
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.concept.localeCompare(b.concept, "es"));
}

function currentAccountReportNetToPay(rows, filters) {
  if (!filters) return null;
  return currentAccountNetToPay(rows, state.cuenta.pagos || [], {
    ...filters, associatedAccountFilter: filters.associatedAccount, originTypeFilter: filters.originType
  });
}

function printCurrentAccountReport(forcedType = "") {
  const type = forcedType || $("#cc-report-type").value;
  const filters = getCurrentAccountReportFilters();
  if (type === "VENCIMIENTOS") {
    printCurrentAccountDueReport({ fromDuePanel: true });
    return;
  }
  if (type === "OPERACIONES") {
    if (filters.viewMode !== "CLIENTE" || !filters.words.length) {
      window.alert("Seleccione un cliente para generar el estado por operacion.");
      return;
    }
    const all = state.cuenta.movimientos || [];
    printCurrentAccountBusinessReport(all.filter((movement) => matchesCurrentAccountReportFilters(movement, filters, true, true)), all, filters.words, filters);
    return;
  }
  const popup = window.open("", "_blank", "width=1100,height=850");
  if (!popup) return;
  const buyerReceivablesOnly = filters.viewMode === "CONSIGNATARIA" && filters.conceptFilter === "COBRO_CONSIGNATARIA";
  const title = buyerReceivablesOnly ? "Pendientes a recibir de la consignataria"
    : type === "SALDOS" ? "Estado de cuenta completo" : "Estado de cuenta - movimientos pendientes";
  const allMovements = state.cuenta.movimientos || [];
  const rows = allMovements
    .filter((movement) => filters.statusFilter === "ANULADO" ? movement.estado === "ANULADO" : movement.estado !== "ANULADO")
    .filter((movement) => {
      if (type === "SALDOS") return true;
      const commissionistSource = filters.viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
      if (commissionistSource) return !isCommissionistSourceLiquidated(movement);
      return !movement.paymentId && movement.estado !== "IMPUTADO";
    })
    .filter((movement) => matchesCurrentAccountReportFilters(movement, filters, filters.dueFilter !== "TODOS", filters.statusFilter !== "TODOS"))
    .sort((a, b) => {
      const dateA = parseDisplayDate(type === "SALDOS" ? a.fecha : a.vencimiento)?.getTime() || 0;
      const dateB = parseDisplayDate(type === "SALDOS" ? b.fecha : b.vencimiento)?.getTime() || 0;
      return dateA - dateB;
    });
  const reportBalanceRows = currentAccountBalanceMovements(rows, filters.viewMode);
  const pendingBalance = reportBalanceRows.filter((movement) => !movement.paymentId)
    .reduce((sum, movement) => sum + Math.sign(movement.importe) * Number(movement.importePendiente ?? Math.abs(movement.importe)), 0);
  const accountBalance = filters.viewMode === "CONSIGNATARIA"
    ? reportBalanceRows.reduce((sum, movement) => sum + pendingSignedAmount(movement), 0)
    : filters.viewMode === "COMISIONISTA"
      ? reportBalanceRows.reduce((sum, movement) => sum + pendingSignedAmount(movement), 0)
    : pendingBalance;
  const applied = reportBalanceRows.filter((movement) => !movement.paymentId)
    .reduce((sum, movement) => sum + Number(movement.importeImputado || 0), 0);
  const imputationsByMovement = currentAccountImputationsByMovement();
  const balances = new Map();
  rows.forEach((movement) => {
    if (!movement.paymentId && !(filters.viewMode === "CONSIGNATARIA" && isConsigneeBuyerReceivable(movement))) {
      balances.set(movement.cliente, (balances.get(movement.cliente) || 0) + pendingSignedAmount(movement));
    }
  });
  const commissionRows = commissionSplitSummary(rows, filters.viewMode);
  const commissionTotals = commissionSplitTotals(commissionRows);
  const commissionByClient = new Map(commissionRows.map((row) => [row.cliente, row]));
  const commissionTotal = commissionTotals.total;
  const clientNetSummary = currentAccountClientNetSummary(rows);
  const netToPay = currentAccountReportNetToPay(rows, filters);
  const expenseRows = filters.viewMode === "CLIENTE" ? currentAccountExpenseSummaryRows(rows) : [];
  const balanceRows = [...balances.entries()]
    .map(([cliente, saldo]) => {
      const commission = commissionByClient.get(cliente) || { facturado: 0, efectivo: 0, total: 0 };
      return { cliente, saldo, ...commission };
    })
    .filter((item) => Math.abs(item.saldo) > 0.01 || Math.abs(item.total) > 0.01)
    .sort((a, b) => Math.abs(b.total || 0) - Math.abs(a.total || 0) || Math.abs(b.saldo) - Math.abs(a.saldo));
  const balancesTable = type === "SALDOS" && !buyerReceivablesOnly ? `<h2>Saldo por cliente</h2><table class="compact"><thead><tr><th>Cliente</th><th>Saldo interno</th><th>Disponible a cobrar</th><th>Comision s/facturado</th><th>Comision s/efectivo</th><th>Total comision</th></tr></thead><tbody>${balanceRows.length ? balanceRows.map((item) => `<tr><td>${escapeHtml(item.cliente)}</td><td class="amount ${item.saldo < 0 ? "negative" : "positive"}">${moneyValue(item.saldo)}</td><td class="amount positive">${item.saldo < -0.01 ? moneyValue(Math.abs(item.saldo)) : "-"}</td><td class="amount ${item.facturado < 0 ? "negative" : "positive"}">${Math.abs(item.facturado) > 0.01 ? moneyValue(item.facturado) : "-"}</td><td class="amount ${item.efectivo < 0 ? "negative" : "positive"}">${Math.abs(item.efectivo) > 0.01 ? moneyValue(item.efectivo) : "-"}</td><td class="amount ${item.total < 0 ? "negative" : "positive"}">${Math.abs(item.total) > 0.01 ? moneyValue(item.total) : "-"}</td></tr>`).join("") : `<tr><td colspan="6">Sin saldos para los filtros aplicados.</td></tr>`}</tbody></table>` : "";
  const commissionsTable = commissionRows.length ? `<h2>Comisiones pendientes</h2><table class="compact"><thead><tr><th>Cliente / productor</th><th>Sobre facturado</th><th>Sobre efectivo</th><th>Total pendiente</th></tr></thead><tbody>${commissionRows.map((item) => `<tr><td>${escapeHtml(item.cliente)}</td><td class="amount ${item.facturado < 0 ? "negative" : "positive"}">${Math.abs(item.facturado) > 0.01 ? moneyValue(item.facturado) : "-"}</td><td class="amount ${item.efectivo < 0 ? "negative" : "positive"}">${Math.abs(item.efectivo) > 0.01 ? moneyValue(item.efectivo) : "-"}</td><td class="amount ${item.total < 0 ? "negative" : "positive"}">${moneyValue(item.total)}</td></tr>`).join("")}<tr><th>Total comisiones</th><th class="amount ${commissionTotals.facturado < 0 ? "negative" : "positive"}">${moneyValue(commissionTotals.facturado)}</th><th class="amount ${commissionTotals.efectivo < 0 ? "negative" : "positive"}">${moneyValue(commissionTotals.efectivo)}</th><th class="amount ${commissionTotal < 0 ? "negative" : "positive"}">${moneyValue(commissionTotal)}</th></tr></tbody></table>` : "";
  const expensesTable = type === "SALDOS" && filters.viewMode === "CLIENTE" && expenseRows.length ? `<h2>Gastos / descuentos incluidos</h2><table class="compact"><thead><tr><th>Concepto</th><th>Cantidad</th><th>Total descontado</th></tr></thead><tbody>${expenseRows.map((item) => `<tr><td>${escapeHtml(item.concept)}</td><td>${item.count}</td><td class="amount negative">-${moneyValue(item.total)}</td></tr>`).join("")}<tr><th colspan="2">Total gastos / descuentos</th><th class="amount negative">-${moneyValue(clientNetSummary.discounts)}</th></tr></tbody></table>` : "";

  const baseFilterLabel = $("#cc-client-search").value.trim() || (filters.viewMode === "COMISIONISTA" ? "Todos los comisionistas" : filters.viewMode === "CONSIGNATARIA" ? "Todas las consignatarias" : "Todos los clientes");
  const filterDetails = [
    $("#cc-keyword-filter")?.value.trim(),
    $("#cc-associated-account-filter")?.value.trim() ? `Cuenta: ${$("#cc-associated-account-filter").value.trim()}` : "",
    $("#cc-origin-type-filter")?.value.trim() ? `Origen: ${$("#cc-origin-type-filter").value.trim()}` : ""
  ].filter(Boolean);
  const filterLabel = filterDetails.length ? `${baseFilterLabel} / ${filterDetails.join(" / ")}` : baseFilterLabel;
  const periodLabel = `${filters.dateFrom ? formatDisplayDate(filters.dateFrom) : "inicio"} a ${filters.dateTo ? formatDisplayDate(filters.dateTo) : "fin"}`;
  const issuedAt = new Date();
  const issuedFileDate = `${issuedAt.getFullYear()}-${String(issuedAt.getMonth() + 1).padStart(2, "0")}-${String(issuedAt.getDate()).padStart(2, "0")}`;
  const pdfTitle = safePdfTitle(title, filterLabel, issuedFileDate);
  const informationalBalance = filters.viewMode === "CONSIGNATARIA"
    ? rows.filter((movement) => isConsigneeInformationalDue(movement) && !isConsigneeBuyerReceivable(movement))
      .reduce((sum, movement) => sum + Math.abs(pendingSignedAmount(movement)), 0)
    : pendingBalance;
  const consigneeReceivablesCard = filters.viewMode === "CONSIGNATARIA" && filters.conceptFilter !== "COMISION"
    ? `<div class="net-card"><span>A recibir de la consignataria</span><strong>${moneyValue(consigneeBuyerReceivableTotal(rows))}</strong></div>` : "";
  const clientSummaryCards = buyerReceivablesOnly ? "" : netToPay ? currentAccountNetToPayHtml(netToPay) : type === "SALDOS" && filters.viewMode === "CLIENTE"
    ? `<div><span>A cobrar por ventas</span><strong class="positive">${moneyValue(clientNetSummary.toCollect)}</strong></div><div><span>Gastos / descuentos</span><strong class="negative">-${moneyValue(clientNetSummary.discounts)}</strong></div><div class="net-card"><span>Disponible neto</span><strong class="${clientNetSummary.net >= 0 ? "positive" : "negative"}">${moneyValue(clientNetSummary.net)}</strong></div>`
    : `<div><span>${filters.viewMode === "CONSIGNATARIA" ? "Comisiones pendientes" : "Saldo pendiente real"}</span><strong>${moneyValue(accountBalance)}</strong></div><div><span>${filters.viewMode === "CONSIGNATARIA" ? "Vencimientos informativos (sin netear)" : "Saldo pendiente"}</span><strong>${moneyValue(informationalBalance)}</strong></div>`;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(pdfTitle)}</title><style>${currentAccountReportStyles()}</style></head><body>
  <header><img src="${window.location.origin}/logo-espinosa-blanco.png"><div><h1>${escapeHtml(title)}</h1><p>Gonzalo Espinosa - Hacienda y Liquidaciones</p><p>Emitido: ${escapeHtml(issuedAt.toLocaleDateString("es-AR"))}</p></div></header>
  <div class="summary"><div><span>Filtro</span><strong>${escapeHtml(filterLabel)}</strong></div><div><span>Periodo</span><strong>${escapeHtml(periodLabel)}</strong></div>${consigneeReceivablesCard}${clientSummaryCards}${buyerReceivablesOnly ? "" : `<div><span>Total imputado</span><strong>${moneyValue(applied)}</strong></div><div><span>Comisiones pendientes</span><strong>${moneyValue(commissionTotal)}</strong></div>`}</div>
  ${balancesTable}
  ${expensesTable}
  ${commissionsTable}
  <h2>Detalle de movimientos</h2>
  <table><thead><tr><th>Fecha</th><th>Vencimiento</th><th>Cliente</th><th>Concepto</th><th>Comprobante</th><th>Operacion</th><th>Importe original</th><th>Imputado</th><th>Saldo pendiente</th><th>Estado</th></tr></thead><tbody>${currentAccountReportMovementRows(rows, imputationsByMovement, filters.viewMode)}</tbody></table><button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`);
  finishPrintPopup(popup);
}

function dueDateInRange(movement, from, to) {
  if (!from && !to) return true;
  const date = parseDisplayDate(movement.vencimiento);
  if (!date) return false;
  const due = dateOnly(date);
  if (from && due < dateOnly(from)) return false;
  if (to && due > dateOnly(to)) return false;
  return true;
}

function currentAccountDueIsOverdue(value, today = dateOnly(new Date())) {
  const date = parseDisplayDate(value);
  return Boolean(date && dateOnly(date) < today);
}

function matchesCurrentAccountDuePeriod(movement, range, status, today) {
  if (!dueDateInRange(movement, range.from, range.to)) return false;
  const overdue = currentAccountDueIsOverdue(movement.vencimiento, today);
  return status === "VENCIDOS" ? overdue : status === "A_VENCER" ? !overdue : true;
}

function currentAccountDueTotals(rows, today = dateOnly(new Date()), amountForRow = signedPendingAmount) {
  const totals = { overdue: { collect: 0, pay: 0 }, upcoming: { collect: 0, pay: 0 } };
  for (const row of rows) {
    const amount = Math.round(amountForRow(row) * 100);
    const bucket = currentAccountDueIsOverdue(row.vencimiento, today) ? totals.overdue : totals.upcoming;
    if (amount > 0) bucket.collect += amount;
    else bucket.pay -= amount;
  }
  return totals;
}

function renderCurrentAccountDueSummary(rows, shownCount, client, range) {
  const { overdue, upcoming } = currentAccountDueTotals(rows, undefined, (row) => currentAccountMovementAmountForDisplay(row, null).value);
  const format = (cents) => moneyValue(cents / 100);
  $("#cc-due-summary-client").textContent = client;
  $("#cc-due-summary-period").textContent = currentAccountDuePanelRangeLabel(range) || "Todos los vencimientos";
  $("#cc-due-summary-count").textContent = shownCount < rows.length
    ? `${shownCount} de ${rows.length} vencimientos en pantalla. Totales de todo el filtro.`
    : `${rows.length} vencimiento${rows.length === 1 ? "" : "s"}`;
  $("#cc-due-summary-total").textContent = `A cobrar ${format(overdue.collect + upcoming.collect)} | A pagar ${format(overdue.pay + upcoming.pay)}`;
  $("#cc-due-summary-overdue-collect").textContent = `A cobrar ${format(overdue.collect)}`;
  $("#cc-due-summary-overdue-pay").textContent = `A pagar ${format(overdue.pay)}`;
  $("#cc-due-summary-upcoming-collect").textContent = `A cobrar ${format(upcoming.collect)}`;
  $("#cc-due-summary-upcoming-pay").textContent = `A pagar ${format(upcoming.pay)}`;
}

function getCurrentAccountDuePanelRange() {
  return {
    from: parseInputDate($("#cc-due-date-from")?.value || ""),
    to: parseInputDate($("#cc-due-date-to")?.value || "")
  };
}

function getDashboardDueReportRange() {
  return {
    from: parseInputDate($("#dashboard-due-from")?.value || ""),
    to: parseInputDate($("#dashboard-due-to")?.value || "")
  };
}

function currentAccountDuePanelRangeLabel(range) {
  if (!range.from && !range.to) return "";
  return `${range.from ? formatDisplayDate(range.from) : "inicio"} a ${range.to ? formatDisplayDate(range.to) : "fin"}`;
}

let currentAccountExcelLibrary;
function loadCurrentAccountExcel() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  if (!currentAccountExcelLibrary) {
    currentAccountExcelLibrary = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/vendor/exceljs-4.4.0.min.js";
      script.onload = () => window.ExcelJS ? resolve(window.ExcelJS) : reject(new Error("No se pudo iniciar Excel."));
      script.onerror = () => {
        script.remove();
        reject(new Error("No se pudo cargar el exportador de Excel."));
      };
      document.head.append(script);
    }).catch((error) => {
      currentAccountExcelLibrary = undefined;
      throw error;
    });
  }
  return currentAccountExcelLibrary;
}

function currentAccountExcelDate(value) {
  const date = parseDisplayDate(value);
  return date ? new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) : null;
}

function buildCurrentAccountExcel(ExcelJS, selection, type) {
  const workbook = new ExcelJS.Workbook();
  const moneyFormat = '#,##0.00;[Red]-#,##0.00';
  const due = type === "VENCIMIENTOS";
  const payments = selection.payments || [];
  const paymentReference = (payment) => payment?.referencia || (payment?.instrumentos?.length === 1 ? payment.instrumentos[0].referencia : "") || "";
  const groups = !due && selection.operationsLayout
    ? currentAccountBusinessGroups(selection.movements, selection.allMovements, payments, selection.words)
    : null;
  const summary = workbook.addWorksheet("Resumen");
  const detail = workbook.addWorksheet(due ? "Vencimientos" : groups ? "Operaciones" : "Estado por cliente", {
    views: [{ state: "frozen", ySplit: 1 }]
  });
  const styleHeader = (row) => {
    row.font = { bold: true, color: { argb: "FFFFFFFF" } };
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF173632" } };
  };
  const writeDetail = (columns, rows, sheet = detail) => {
    sheet.columns = columns.map(([header, width, format]) => ({ header, width, ...(format ? { style: { numFmt: format } } : {}) }));
    for (const row of rows) sheet.addRow(row);
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    styleHeader(sheet.getRow(1));
  };
  const dateFormat = "dd/mm/yyyy";
  const rows = due ? selection.due : selection.movements;
  const amount = (row) => currentAccountMovementAmountForDisplay(row, null, selection.viewMode).value;
  summary.columns = [{ width: 35 }, { width: 44 }, { width: 22 }];
  summary.addRow([due ? "Vencimientos pendientes" : groups ? "Estado por operacion" : "Estado por cliente"]);
  styleHeader(summary.getRow(1));
  summary.addRow(["Cliente / filtro", selection.selectedClient]);
  summary.addRow([due ? "Rango de vencimiento" : "Rango de operacion",
    currentAccountDuePanelRangeLabel(due ? selection.dueRange : selection.operationRange) || "Sin limite de fechas"]);
  if (selection.conceptFilter === "EFECTIVO") summary.addRow(["Concepto", "Solo efectivo"]);
  if (selection.conceptFilter === "COBRO_CONSIGNATARIA") summary.addRow(["Concepto", "A recibir de la consignataria"]);
  summary.addRow([groups ? "Operaciones" : "Movimientos", groups ? groups.length : rows.length]);
  summary.addRow([]);
  const netToPay = !due && (groups
    ? (selection.accountScope ? currentAccountNetToPay(groups.flatMap((group) => group.installments), payments, selection.accountScope) : null)
    : selection.netToPay);
  if (netToPay) {
    for (const [label, value] of [["Pendiente bruto a pagar ($)", netToPay.gross],
      ["Saldo a favor aplicable ($)", netToPay.credit], ["Neto a pagar ($)", netToPay.net]]) {
      summary.addRow([label, value]).getCell(2).numFmt = moneyFormat;
    }
  }
  if (due) {
    const { overdue, upcoming } = currentAccountDueTotals(rows, undefined, amount);
    styleHeader(summary.addRow(["Vencimiento", "A cobrar ($)", "A pagar ($)"]));
    for (const [label, collect, pay] of [
      ["Vencidos", overdue.collect, overdue.pay], ["Hoy y por vencer", upcoming.collect, upcoming.pay],
      ["Total", overdue.collect + upcoming.collect, overdue.pay + upcoming.pay]
    ]) {
      const row = summary.addRow([label, collect / 100, pay / 100]);
      row.getCell(2).numFmt = row.getCell(3).numFmt = moneyFormat;
      if (label === "Total") row.font = { bold: true };
    }
    const sorted = [...rows].sort((a, b) => (currentAccountExcelDate(a.vencimiento)?.getTime() || 0) - (currentAccountExcelDate(b.vencimiento)?.getTime() || 0));
    writeDetail([["Vencimiento", 15, dateFormat], ["Estado", 19], ["Cliente", 32], ["Concepto", 72], ["Comprobante", 36],
      ["Operacion", 15], ["Animales", 11], ["A cobrar ($)", 20, moneyFormat], ["A pagar ($)", 20, moneyFormat]], sorted.map((row) => {
      const value = amount(row);
      return [currentAccountExcelDate(row.vencimiento), currentAccountDueIsOverdue(row.vencimiento) ? "Vencido" : "Hoy o por vencer",
        row.cliente || "", currentAccountConceptText(row, selection.viewMode), row.comprobante || "", row.operacion || "",
        currentAccountOperationHeads(row) || null, value > 0 ? value : null, value < 0 ? -value : null];
    }));
  } else if (groups) {
    const pending = groups.reduce((sum, group) => sum + group.pending, 0) / 100;
    summary.addRow(["Total pendiente ($)", pending]).getCell(2).numFmt = moneyFormat;
    writeDetail([["Fecha", 15, dateFormat], ["Operacion", 15], ["Tipo", 12], ["Cliente", 30], ["Contraparte", 30], ["Animales", 11],
      ["Importe original ($)", 21, moneyFormat], ["Aplicado ($)", 20, moneyFormat], ["Pendiente ($)", 20, moneyFormat]],
    groups.map((group) => [currentAccountExcelDate(group.fecha), group.id, group.type, group.cliente, group.counterpart || "",
      group.heads || null, group.original / 100, group.applied / 100, group.pending / 100]));
    const receipts = workbook.addWorksheet("Recibos", { views: [{ state: "frozen", ySplit: 1 }] });
    writeDetail([["Operacion", 15], ["Fecha del recibo", 18, dateFormat], ["N.\u00ba de recibo", 24], ["Referencia", 52],
      ["Aplicado a la operacion ($)", 28, moneyFormat]],
    groups.flatMap((group) => group.receipts.map(({ payment, amount }) => [
      group.id, currentAccountExcelDate(payment.fecha), payment.id, paymentReference(payment), amount / 100
    ])), receipts);
  } else {
    if (selection.conceptFilter !== "COBRO_CONSIGNATARIA" && !netToPay) {
      const label = selection.viewMode === "CONSIGNATARIA" ? "Comisiones pendientes ($)" : "Saldo del filtro ($)";
      summary.addRow([label, selection.balance]).getCell(2).numFmt = moneyFormat;
    }
    if (selection.viewMode === "CONSIGNATARIA" && selection.conceptFilter !== "COMISION") {
      summary.addRow(["A recibir de la consignataria ($)", consigneeBuyerReceivableTotal(rows)]).getCell(2).numFmt = moneyFormat;
    }
    const paymentsById = new Map(payments.map((payment) => [payment.id, payment]));
    writeDetail([["Fecha", 15, dateFormat], ["Vencimiento", 15, dateFormat], ["Cliente", 32], ["Concepto", 72],
      ["N.\u00ba de recibo", 24], ["Referencia / comprobante", 42],
      ["Operacion", 15], ["Animales", 11], ["Importe original ($)", 21, moneyFormat], ["Imputado ($)", 20, moneyFormat],
      ["Pendiente ($)", 20, moneyFormat], ["Estado", 22]], rows.map((row) => [
      currentAccountExcelDate(row.fecha), currentAccountExcelDate(row.vencimiento), row.cliente || "",
      currentAccountConceptText(row, selection.viewMode), row.paymentId || null,
      row.comprobante && row.comprobante !== "-" ? row.comprobante : paymentReference(paymentsById.get(row.paymentId)),
      row.operacion || "", currentAccountOperationHeads(row) || null,
      Number(row.importe || 0), row.paymentId ? null : Math.sign(row.importe) * Number(row.importeImputado || 0),
      row.paymentId ? null : amount(row), currentAccountMovementStatusForDisplay(row, selection.viewMode)
    ]));
  }
  return workbook;
}

async function downloadCurrentAccountExcel(event, type) {
  const button = event.currentTarget;
  const selection = state.currentAccountExport;
  if (!selection || button.disabled) return;
  if (type !== "VENCIMIENTOS" && selection.operationsLayout && !selection.words.length) {
    window.alert("Seleccione un cliente para descargar el estado por operacion.");
    return;
  }
  button.disabled = true;
  try {
    const ExcelJS = await loadCurrentAccountExcel();
    const buffer = await buildCurrentAccountExcel(ExcelJS, selection, type).xlsx.writeBuffer();
    const title = type === "VENCIMIENTOS" ? "Vencimientos" : "Cuenta_corriente";
    downloadTextFile(`${safePdfTitle(title, selection.selectedClient, dateToInputValue(new Date()))}.xlsx`, buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  } catch (error) {
    window.alert(`No se pudo descargar el Excel: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function dueReportRangeLabel(range) {
  if (!range?.from && !range?.to) return "";
  return `${range.from ? formatDisplayDate(range.from) : "inicio"} a ${range.to ? formatDisplayDate(range.to) : "fin"}`;
}

function dueReportQuickRange(mode) {
  const today = dateOnly(new Date());
  if (mode === "NEXT_7") {
    const to = addDateDays(today, 7);
    return {
      dateFrom: today,
      dateTo: to,
      label: `Proximos 7 dias (${formatDisplayDate(today)} a ${formatDisplayDate(to)})`
    };
  }
  if (mode === "NEXT_WEEK") {
    const day = today.getDay();
    const daysToNextMonday = day === 0 ? 1 : 8 - day;
    const from = addDateDays(today, daysToNextMonday);
    const to = addDateDays(from, 6);
    return {
      dateFrom: from,
      dateTo: to,
      label: `Semana proxima (${formatDisplayDate(from)} a ${formatDisplayDate(to)})`
    };
  }
  return {};
}

function dueReportAbsMoney(value) {
  return moneyValue(Math.abs(Number(value || 0)));
}

function dueReportDirection(value) {
  const amount = Number(value || 0);
  if (amount < -0.01) return { label: "A pagar", className: "payable" };
  if (amount > 0.01) return { label: "A cobrar", className: "receivable" };
  return { label: "Sin saldo", className: "" };
}

function dueReportClientRole(row) {
  const pieces = [];
  if (row.vendedor && normalizeSearch(row.vendedor) === normalizeSearch(row.cliente)) pieces.push("Vendedor");
  if (row.comprador && normalizeSearch(row.comprador) === normalizeSearch(row.cliente)) pieces.push("Comprador");
  if (row.consignataria && normalizeSearch(row.consignataria) === normalizeSearch(row.cliente)) pieces.push("Consignataria");
  return pieces.length ? pieces.join(" / ") : "";
}

function dueReportExecutiveStyles() {
  return `body{font-family:Arial,sans-serif;margin:9mm;color:#173632}header{display:flex;align-items:center;gap:14px;border-bottom:2px solid #173632;padding-bottom:8px;margin-bottom:8px}img{width:72px;height:72px;object-fit:contain;background:#173632;padding:6px}h1{font-size:18px;margin:0}h2{font-size:13px;margin:10px 0 5px}p{margin:2px 0;font-size:10.5px}.summary{display:grid;grid-template-columns:repeat(5,1fr);gap:5px;margin:7px 0 9px}.summary div{border:1px solid #cbd7d4;background:#f8fbfa;padding:6px}.summary span{display:block;color:#52706b;font-size:9px}.summary strong{font-size:12px}table{width:100%;border-collapse:collapse;font-size:9.4px;table-layout:fixed}th,td{border:1px solid #cbd7d4;padding:4px 5px;text-align:left;vertical-align:top}th{background:#edf3f1}.date-row td{background:#173632;color:#fff;font-weight:700;font-size:10.5px}.client strong{display:block;font-size:10px}.muted{color:#52706b;font-size:8.5px}.business{font-size:9px}.amount{text-align:right;font-weight:700;white-space:nowrap}.receivable{color:#0f6b43}.payable{color:#9b1c1c}.cash-row td{font-style:italic}.direction{font-weight:700}.small{font-size:8.5px;color:#52706b}button{margin-top:12px;padding:8px 12px}@media print{@page{size:A4 landscape;margin:7mm}body{margin:0}button{display:none}tr{break-inside:avoid}h2{break-after:avoid}}`;
}

function printCurrentAccountDueReport(options = {}) {
  const currentFilters = getCurrentAccountReportFilters();
  const filters = options.all
    ? {
        ...currentFilters,
        viewMode: "CLIENTE",
        query: "",
        words: [],
        keyword: "",
        keywordWords: [],
        associatedAccount: "",
        originType: "",
        exactClient: "",
        exactConsignee: "",
        exactCommissionist: "",
        statusFilter: "TODOS",
        conceptFilter: "TODOS"
      }
    : currentFilters;
  const buyerReceivablesOnly = filters.viewMode === "CONSIGNATARIA" && filters.conceptFilter === "COBRO_CONSIGNATARIA";
  const cashOnly = filters.conceptFilter === "EFECTIVO";
  const quickRange = dueReportQuickRange(options.range);
  const hasForcedRange = Boolean(quickRange.dateFrom || quickRange.dateTo);
  const customRange = options.customRange || {};
  const hasCustomRange = Boolean(customRange.from || customRange.to);
  const panelRange = getCurrentAccountDuePanelRange();
  const panelStatus = options.fromDuePanel ? $("#cc-due-period-status").value : "TODOS";
  const hasPanelRange = Boolean(panelRange.from || panelRange.to);
  const effectiveFilters = {
    ...filters,
    dateFrom: options.fromDuePanel ? panelRange.from : quickRange.dateFrom || customRange.from || panelRange.from || filters.dateFrom,
    dateTo: options.fromDuePanel ? panelRange.to : quickRange.dateTo || customRange.to || panelRange.to || filters.dateTo,
    dueFilter: (options.fromDuePanel || hasForcedRange || hasCustomRange || hasPanelRange) ? "TODOS"
      : !buyerReceivablesOnly && filters.dueFilter === "TODOS" && !filters.dateFrom && !filters.dateTo ? "7" : filters.dueFilter
  };
  const baseFilters = { ...effectiveFilters, dateFrom: null, dateTo: null };
  const rows = (state.cuenta.movimientos || [])
    .filter((movement) => movement.estado !== "ANULADO")
    .filter((movement) => {
      const commissionistSource = filters.viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
      if (commissionistSource) return !isCommissionistSourceLiquidated(movement) && Math.abs(Number(movement.importeComision || 0)) > 0.01;
      return !movement.paymentId && movement.estado !== "IMPUTADO" && Math.abs(signedPendingAmount(movement)) > 0.01;
    })
    .filter((movement) => String(movement.origen || "").toUpperCase() !== "COMISION")
    .filter((movement) => filters.viewMode !== "COMISIONISTA" || !isCommissionistSourceOperation(movement) || !isCommissionistSourceLiquidated(movement))
    .filter((movement) => matchesCurrentAccountReportFilters(movement, baseFilters, true,
      options.fromDuePanel ? buyerReceivablesOnly && filters.statusFilter !== "TODOS" : filters.statusFilter !== "TODOS"))
    .filter((movement) => matchesCurrentAccountDuePeriod(movement, { from: effectiveFilters.dateFrom, to: effectiveFilters.dateTo }, panelStatus))
    .sort((a, b) => {
      const dateA = parseDisplayDate(a.vencimiento)?.getTime() || 0;
      const dateB = parseDisplayDate(b.vencimiento)?.getTime() || 0;
      return dateA - dateB || String(a.cliente || "").localeCompare(String(b.cliente || ""), "es");
    });
  const groups = new Map();
  rows.forEach((movement) => {
    const buyerReceivable = filters.viewMode === "CONSIGNATARIA" && isConsigneeBuyerReceivable(movement);
    const key = [
      movement.vencimiento || "",
      movement.operacion || movement.id || "",
      movement.cliente || "",
      movement.comprobante || "",
      buyerReceivable
    ].join("|");
    if (!groups.has(key)) {
      groups.set(key, {
        vencimiento: movement.vencimiento || "",
        cliente: movement.cliente || "",
        vendedor: movement.vendedor || "",
        comprador: movement.comprador || "",
        consignataria: movement.consignataria || "",
        conceptos: new Set(),
        contrapartes: new Set(),
        comprobantes: new Set(),
        comprobante: movement.comprobante || "",
        operacion: movement.operacion || "",
        cabezasOperacion: 0,
        buyerReceivable,
        factura: 0,
        efectivo: 0
      });
    }
    const item = groups.get(key);
    item.cabezasOperacion = Math.max(item.cabezasOperacion, currentAccountOperationHeads(movement));
    const commissionistSource = filters.viewMode === "COMISIONISTA" && isCommissionistSourceOperation(movement);
    const amount = commissionistSource ? Number(movement.importeComision || 0) : signedPendingAmount(movement);
    item.conceptos.add(commissionistSource || buyerReceivable ? currentAccountConceptText(movement, filters.viewMode) : dueReportBusinessLabel(movement));
    if (movement.vendedor) item.contrapartes.add(`V: ${movement.vendedor}`);
    if (movement.comprador) item.contrapartes.add(`C: ${movement.comprador}`);
    if (movement.consignataria) item.contrapartes.add(`Consig.: ${movement.consignataria}`);
    if (movement.comprobante) item.comprobantes.add(movement.comprobante);
    if (commissionistSource ? commissionKind(movement) === "efectivo" : isCashMovement(movement)) item.efectivo += amount;
    else item.factura += amount;
  });
  const dueRows = Array.from(groups.values()).map((row) => ({
    ...row,
    concepto: Array.from(row.conceptos).filter(Boolean).join(" / ") || "-",
    contraparte: Array.from(row.contrapartes).filter(Boolean).join(" | ") || "-",
    comprobante: Array.from(row.comprobantes).filter(Boolean).join(" / ") || row.comprobante || "-"
  }));
  const totals = dueRows.reduce((acc, row) => {
    if (row.buyerReceivable) return acc;
    acc.factura += Number(row.factura || 0);
    acc.efectivo += Number(row.efectivo || 0);
    const total = Number(row.factura || 0) + Number(row.efectivo || 0);
    acc.total += total;
    if (total > 0) acc.cobrar += total;
    if (total < 0) acc.pagar += Math.abs(total);
    return acc;
  }, { factura: 0, efectivo: 0, total: 0, cobrar: 0, pagar: 0 });
  const baseFilterLabel = options.all ? "Todos" : $("#cc-client-search").value.trim() || "Todos";
  const keywordLabel = options.all ? "" : $("#cc-keyword-filter")?.value.trim();
  const filterLabel = keywordLabel ? `${baseFilterLabel} / ${keywordLabel}` : baseFilterLabel;
  const panelPeriodLabel = currentAccountDuePanelRangeLabel(panelRange);
  const customPeriodLabel = dueReportRangeLabel(customRange);
  const periodLabel = effectiveFilters.dateFrom || effectiveFilters.dateTo
    ? `${effectiveFilters.dateFrom ? formatDisplayDate(effectiveFilters.dateFrom) : "inicio"} a ${effectiveFilters.dateTo ? formatDisplayDate(effectiveFilters.dateTo) : "fin"}`
    : options.fromDuePanel ? "Todos los vencimientos" : effectiveFilters.dueFilter === "7" ? "Proximos 7 dias" : $("#cc-due-filter option:checked").textContent;
  const finalPeriodLabel = quickRange.label || customPeriodLabel || panelPeriodLabel || periodLabel;
  const dueStatusLabel = panelStatus === "VENCIDOS" ? "Vencidos" : panelStatus === "A_VENCER" ? "Hoy y por vencer" : "Vencidos y por vencer";
  const cashCards = cashOnly ? Object.entries(currentAccountDueTotals(rows)).map(([status, bucket]) => {
    const label = status === "overdue" ? "Vencido" : "Hoy y por vencer";
    return `<div><span>${label} a cobrar</span><strong class="receivable">${moneyValue(bucket.collect / 100)}</strong></div>
      <div><span>${label} a pagar</span><strong class="payable">${moneyValue(bucket.pay / 100)}</strong></div>`;
  }).join("") : "";
  const rowsByDate = new Map();
  dueRows.forEach((row) => {
    const key = row.vencimiento || "Sin fecha";
    if (!rowsByDate.has(key)) rowsByDate.set(key, []);
    rowsByDate.get(key).push(row);
  });
  const dueRowsHtml = rowsByDate.size
    ? Array.from(rowsByDate.entries()).map(([date, dateRows]) => {
        const dateTotals = dateRows.reduce((acc, row) => {
          if (row.buyerReceivable) return acc;
          const total = Number(row.factura || 0) + Number(row.efectivo || 0);
          if (total > 0) acc.cobrar += total;
          if (total < 0) acc.pagar += Math.abs(total);
          return acc;
        }, { cobrar: 0, pagar: 0 });
        const dateSummary = [
          dateRows.some((row) => row.buyerReceivable)
            ? `A recibir via consignataria ${moneyValue(dateRows.filter((row) => row.buyerReceivable).reduce((sum, row) => sum + row.factura + row.efectivo, 0))}` : "",
          dateTotals.cobrar ? `A cobrar ${moneyValue(dateTotals.cobrar)}` : "",
          dateTotals.pagar ? `A pagar ${moneyValue(dateTotals.pagar)}` : ""
        ].filter(Boolean).join(" | ") || "Sin saldo";
        const statusLabel = cashOnly ? (currentAccountDueIsOverdue(date) ? " | Vencido" : " | Hoy o por vencer") : "";
        return `<tr class="date-row"><td colspan="${cashOnly ? 4 : 6}">${escapeHtml(date)}${statusLabel} - ${escapeHtml(dateSummary)}</td></tr>${dateRows.map((row) => {
          const rowClass = row.efectivo ? "cash-row" : "";
          const total = Number(row.factura || 0) + Number(row.efectivo || 0);
          const direction = row.buyerReceivable ? { label: "A recibir", className: "receivable" } : dueReportDirection(total);
          const role = dueReportClientRole(row);
          const business = [
            row.concepto || "-",
            row.vendedor ? `V: ${row.vendedor}` : "",
            row.comprador ? `C: ${row.comprador}` : "",
            row.consignataria ? `Consig.: ${row.consignataria}` : ""
          ].filter(Boolean).join(" | ");
          return `<tr class="${rowClass}">
            <td class="client"><strong>${escapeHtml(row.cliente || "-")}</strong>${role ? `<span class="muted">${escapeHtml(role)}</span>` : ""}</td>
            <td class="business">${escapeHtml(business)}${row.operacion ? `<br><span class="small">Operacion ${currentAccountOperationCell(row, null, filters.viewMode)}</span>` : ""}</td>
            ${cashOnly ? "" : `<td class="amount">${row.factura ? dueReportAbsMoney(row.factura) : "-"}</td>
            <td class="amount">${row.efectivo ? dueReportAbsMoney(row.efectivo) : "-"}</td>`}
            <td class="amount ${direction.className}"><span class="direction">${escapeHtml(direction.label)}</span><br>${dueReportAbsMoney(total)}</td>
            <td>${escapeHtml(row.comprobante || "-")}</td>
          </tr>`;
        }).join("")}`;
      }).join("")
    : `<tr><td colspan="${cashOnly ? 4 : 6}">Sin vencimientos para el periodo.</td></tr>`;
  const popup = window.open("", "_blank", "width=1100,height=850");
  if (!popup) return;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(safePdfTitle("Vencimientos", finalPeriodLabel))}</title><style>${dueReportExecutiveStyles()}</style></head><body>
  <header><img src="${window.location.origin}/logo-espinosa-blanco.png"><div><h1>${cashOnly ? "Vencimientos de efectivo" : "Reporte de vencimientos"}</h1><p>Gonzalo Espinosa - Hacienda y Liquidaciones</p><p>Emitido: ${escapeHtml(new Date().toLocaleDateString("es-AR"))}</p></div></header>
  <div class="summary"><div><span>Periodo</span><strong>${escapeHtml(finalPeriodLabel)}</strong></div><div><span>Filtro</span><strong>${escapeHtml(filterLabel)}</strong></div>
    ${filters.viewMode === "CONSIGNATARIA" && filters.conceptFilter !== "COMISION" ? `<div><span>A recibir de la consignataria</span><strong class="receivable">${moneyValue(consigneeBuyerReceivableTotal(rows))}</strong></div>` : ""}
    ${cashOnly ? cashCards : buyerReceivablesOnly ? "" : `<div><span>A cobrar</span><strong class="receivable">${moneyValue(totals.cobrar)}</strong></div><div><span>A pagar</span><strong class="payable">${moneyValue(totals.pagar)}</strong></div>`}<div><span>Movimientos</span><strong>${dueRows.length}</strong></div></div>
  ${options.fromDuePanel ? `<p>${escapeHtml(dueStatusLabel)}</p>` : ""}
  <h2>Agenda resumida</h2>
  <table><thead><tr><th style="width:18%">Cliente</th><th style="width:${cashOnly ? 57 : 35}%">Negocio</th>${cashOnly ? "" : '<th style="width:11%">Facturado</th><th style="width:11%">Efectivo</th>'}<th style="width:12%">${cashOnly ? "Efectivo pendiente" : "Total"}</th><th style="width:13%">Comprobante</th></tr></thead><tbody>${dueRowsHtml}</tbody></table>
  <button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`);
  finishPrintPopup(popup);
}

function dueReportBusinessLabel(movement) {
  const kind = movementDueKind(movement);
  const operationType = [movement?.tipoOperacion, movement?.destinoOperacion].filter(Boolean).join(" ");
  if (operationType) return `${kind} - ${operationType}`;
  return movement?.concepto || kind;
}

function calendarRangeDates() {
  const mode = $("#cc-calendar-range").value;
  const today = dateOnly(new Date());
  if (mode === "TODAY") return { from: today, to: today, label: "hoy" };
  if (mode === "NEXT_WEEK") {
    const range = dueReportQuickRange("NEXT_WEEK");
    return { from: range.dateFrom, to: range.dateTo, label: "semana_proxima" };
  }
  if (mode === "CUSTOM") {
    const from = parseInputDate($("#cc-calendar-from").value);
    const to = parseInputDate($("#cc-calendar-to").value);
    return { from, to, label: `${$("#cc-calendar-from").value || "inicio"}_${$("#cc-calendar-to").value || "fin"}` };
  }
  return { from: today, to: addDateDays(today, 7), label: "proximos_7_dias" };
}

function currentAccountDueKind(movement) {
  if (String(movement?.origen || "").toUpperCase() === "COMISION") return "COMISION";
  if (isCashMovement(movement)) return "EFECTIVO";
  return "FACTURA";
}

function calendarKindAllowed(kind) {
  if (kind === "COMISION") return false;
  if (kind === "EFECTIVO") return $("#cc-calendar-efectivo").checked;
  return $("#cc-calendar-factura").checked;
}

function calendarStatusAllowed(movement) {
  const selected = $("#cc-calendar-status").value;
  const status = String(movement?.estado || "").toUpperCase();
  if (selected === "PENDIENTE") return status === "PENDIENTE";
  if (selected === "PARCIAL") return status === "PARCIAL";
  return !["IMPUTADO", "ANULADO"].includes(status);
}

function calendarFilteredDueMovements() {
  const range = calendarRangeDates();
  const query = normalizeSearch($("#cc-calendar-client").value);
  const filters = {
    viewMode: "CLIENTE",
    query,
    words: query.split(" ").filter(Boolean),
    exactClient: getExactCurrentAccountClient(query),
    exactConsignee: "",
    exactCommissionist: "",
    statusFilter: "TODOS",
    conceptFilter: "TODOS",
    dateFrom: null,
    dateTo: null,
    dueFilter: "TODOS"
  };
  const movements = (state.cuenta.movimientos || [])
    .filter((movement) => !movement.paymentId)
    .filter(calendarStatusAllowed)
    .filter((movement) => {
      const kind = currentAccountDueKind(movement);
      if (!calendarKindAllowed(kind)) return false;
      if (!matchesCurrentAccountReportFilters(movement, filters, false, false)) return false;
      return dueDateInRange(movement, range.from, range.to);
    })
    .sort((a, b) => {
      const dateA = parseDisplayDate(a.vencimiento)?.getTime() || 0;
      const dateB = parseDisplayDate(b.vencimiento)?.getTime() || 0;
      return dateA - dateB || String(a.cliente || "").localeCompare(String(b.cliente || ""), "es");
    });
  return { movements, range };
}

function dateToIcsDate(date) {
  const value = dateOnly(date);
  return `${value.getFullYear()}${String(value.getMonth() + 1).padStart(2, "0")}${String(value.getDate()).padStart(2, "0")}`;
}

function dateToInputValue(date) {
  const value = dateOnly(date);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function escapeIcsText(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function foldIcsLine(line) {
  const text = String(line || "");
  if (text.length <= 70) return text;
  const chunks = [];
  chunks.push(text.slice(0, 70));
  for (let index = 70; index < text.length; index += 69) {
    chunks.push(` ${text.slice(index, index + 69)}`);
  }
  return chunks.join("\r\n");
}

function calendarPlainMoney(value) {
  const amount = Number(value || 0);
  const sign = amount < 0 ? "-" : "";
  return `${sign}$ ${Math.abs(amount).toLocaleString("es-AR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function safeCalendarUid(value, fallback) {
  const text = String(value || fallback || Date.now())
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
  return text || `vencimiento-${Date.now()}`;
}

function calendarEventSummary(movement) {
  const kind = currentAccountDueKind(movement);
  const label = kind === "COMISION" ? "COMISION" : kind === "EFECTIVO" ? "EFECTIVO" : "VTO";
  return `${label} - ${movement.cliente || "Sin cliente"} - ${calendarPlainMoney(signedPendingAmount(movement))}`;
}

function calendarEventDescription(movement) {
  return [
    `Cliente: ${movement.cliente || "-"}`,
    `Concepto: ${currentAccountDueDetailText(movement)}`,
    `Importe pendiente: ${calendarPlainMoney(signedPendingAmount(movement))}`,
    `Comprobante: ${movement.comprobante || "-"}`,
    `Operacion: ${movement.operacion || "-"}`,
    `Vendedor: ${movement.vendedor || "-"}`,
    `Comprador: ${movement.comprador || "-"}`,
    `Consignataria: ${movement.consignataria || "-"}`,
    `Estado: ${movement.estado || "-"}`
  ].join("\n");
}

function downloadTextFile(filename, content, type = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function safePdfTitle(...parts) {
  const title = parts
    .filter(Boolean)
    .join("_")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
  return title || "comprobante";
}

function exportCurrentAccountCalendar() {
  if (!state.cuenta) return;
  const { movements, range } = calendarFilteredDueMovements();
  const message = $("#cc-calendar-message");
  if (!movements.length) {
    message.textContent = "No hay vencimientos para exportar con esas opciones.";
    message.className = "form-message error";
    return;
  }
  const now = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Gonzalo Espinosa Hacienda//Vencimientos//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH"
  ];
  movements.forEach((movement, index) => {
    const date = parseDisplayDate(movement.vencimiento);
    if (!date) return;
    const endDate = addDateDays(date, 1);
    const uid = `${safeCalendarUid(movement.id, index)}-${dateToIcsDate(date)}@gonzalo-espinosa-hacienda`;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}`,
      `DTSTAMP:${now}`,
      `CREATED:${now}`,
      `LAST-MODIFIED:${now}`,
      `DTSTART;VALUE=DATE:${dateToIcsDate(date)}`,
      `DTEND;VALUE=DATE:${dateToIcsDate(endDate)}`,
      foldIcsLine(`SUMMARY:${escapeIcsText(calendarEventSummary(movement))}`),
      foldIcsLine(`DESCRIPTION:${escapeIcsText(calendarEventDescription(movement))}`),
      foldIcsLine(`CATEGORIES:${escapeIcsText(currentAccountDueKind(movement))}`),
      "TRANSP:TRANSPARENT",
      "STATUS:CONFIRMED",
      "END:VEVENT"
    );
  });
  lines.push("END:VCALENDAR");
  const filename = `vencimientos_${String(range.label || "calendario").replace(/[^a-zA-Z0-9_-]/g, "_")}.ics`;
  downloadTextFile(filename, `${lines.join("\r\n")}\r\n`, "text/calendar;charset=utf-8");
  message.textContent = `Archivo generado con ${movements.length} vencimiento/s. Importalo en Google Calendar.`;
  message.className = "form-message ok";
}

function escapeCsvValue(value) {
  const text = String(value ?? "").replace(/\u00a0/g, " ");
  return `"${text.replace(/"/g, '""')}"`;
}

function dateToGoogleCsvDate(date) {
  const value = dateOnly(date);
  return `${String(value.getMonth() + 1).padStart(2, "0")}/${String(value.getDate()).padStart(2, "0")}/${value.getFullYear()}`;
}

function exportCurrentAccountCalendarCsv() {
  if (!state.cuenta) return;
  const { movements, range } = calendarFilteredDueMovements();
  const message = $("#cc-calendar-message");
  if (!movements.length) {
    message.textContent = "No hay vencimientos para exportar con esas opciones.";
    message.className = "form-message error";
    return;
  }
  const rows = [
    ["Subject", "Start Date", "Start Time", "End Date", "End Time", "All Day Event", "Description", "Location", "Private"]
  ];
  movements.forEach((movement) => {
    const date = parseDisplayDate(movement.vencimiento);
    if (!date) return;
    rows.push([
      calendarEventSummary(movement),
      dateToGoogleCsvDate(date),
      "",
      dateToGoogleCsvDate(date),
      "",
      "True",
      calendarEventDescription(movement).replace(/\n/g, " | "),
      "",
      "False"
    ]);
  });
  const content = rows.map((row) => row.map(escapeCsvValue).join(",")).join("\r\n");
  const filename = `vencimientos_google_${String(range.label || "calendario").replace(/[^a-zA-Z0-9_-]/g, "_")}.csv`;
  downloadTextFile(filename, `${content}\r\n`, "text/csv;charset=utf-8");
  message.textContent = `CSV generado con ${movements.length} vencimiento/s. Usalo en Google Calendar si el .ics no importa.`;
  message.className = "form-message ok";
}

let currentAccountPaymentSaving = false;
async function saveCurrentAccountPayment(printReceipt = false) {
  if (currentAccountPaymentSaving) return;
  currentAccountPaymentSaving = true;
  try {
    const paymentType = $("#cc-payment-type").value;
    const selectedRows = selectedCurrentAccountImputationRows("[data-cc-impute]:checked, [data-cc-impute-group]:checked");
    const selectedOrigin = paymentType === "COMPENSACION" ? selectedCompensationOrigin() : null;
    const plan = paymentType === "COMPENSACION" ? planSelectedCompensation(selectedRows, selectedOrigin) : null;
    if (plan?.fromFund && !plan.applications.length) throw new Error("Seleccione al menos un vencimiento y un fondo con saldo.");
    const amount = plan?.fromFund ? plan.signed : numberValue("#cc-payment-amount");
    const expenseInstrumentTotal = paymentType === "PAGO"
      ? currentPaymentInstruments.filter((item) => item.aplicacion === "GASTO").reduce((sum, item) => sum + Number(item.importe || 0), 0)
      : 0;
    const selectedExpenseTotal = selectedRows
      .filter((item) => Number(item.signedPending || 0) > 0)
      .reduce((sum, item) => sum + Number(item.pending || 0), 0);
    if (expenseInstrumentTotal && Math.abs(expenseInstrumentTotal - selectedExpenseTotal) > 0.01) {
      throw new Error(`Los instrumentos aplicados a gastos suman ${moneyValue(expenseInstrumentTotal)}, pero los gastos seleccionados suman ${moneyValue(selectedExpenseTotal)}.`);
    }
    const accountImpactAmount = paymentType === "PAGO" ? amount - expenseInstrumentTotal : amount;
    if (accountImpactAmount < -0.01) throw new Error("Los instrumentos aplicados a gastos no pueden superar el total del pago.");
    const selectedSignedTotal = paymentType === "COMPENSACION"
      ? plan.signed
      : selectedRows.reduce((sum, row) => sum + Number(row.signedPending || 0), 0);
    const fundSource = paymentType === "FONDO" ? selectedFundSource() : null;
    if (paymentType === "FONDO" && !fundSource) {
      throw new Error("Seleccione la transferencia o instrumento que recibio directamente el cliente.");
    }
    const compensationOrigin = paymentType === "COMPENSACION"
      ? selectedOrigin
      : paymentType === "FONDO"
        ? {
            id: `FONDO:${fundSource.paymentId}:${fundSource.instrumentId}`,
            label: $("#cc-fund-origin-label").value.trim() || `${fundSource.label} - ${fundSource.method}`
          }
        : null;
    const advances = selectedCurrentAccountAdvances();
    const credit = advances.reduce((sum, row) => sum + Math.round(row.importe * 100), 0) / 100;
    const amountToImpute = Math.round((amount + credit) * 100) / 100;
    if (advances.length) {
      if (paymentType !== "COBRO" || $("#cc-counterparty-enabled").checked || advances.some((row) => row.importe <= 0) || amount <= 0) {
        throw new Error("Para aplicar el saldo, ingrese el dinero nuevo recibido y no marque imputacion doble.");
      }
      const selectedCents = selectedRows.reduce((sum, row) => sum + Math.round(row.pending * 100), 0);
      if (!selectedRows.length || selectedRows.some((row) => row.signedPending <= 0) || Math.round(amountToImpute * 100) > selectedCents) {
        throw new Error("Seleccione vencimientos a cobrar por al menos el dinero nuevo mas el saldo a favor aplicado.");
      }
    }
    const balanceCredit = advances.length ? 0 : confirmCurrentAccountPaymentDifference(accountImpactAmount, selectedRows, paymentType);
    if (balanceCredit === null) return;
    let counterpartyBalanceCredit = 0;
    if ($("#cc-counterparty-enabled").checked) {
      const counterpartyRows = selectedCurrentAccountImputationRows("[data-cc-counterparty-impute]:checked");
      counterpartyBalanceCredit = confirmCurrentAccountPaymentDifference(amount, counterpartyRows, $("#cc-counterparty-type").value);
      if (counterpartyBalanceCredit === null) return;
    }
    const response = await fetchJson("/api/cuenta-corriente/pagos-cobros", {
      method: "POST",
      body: JSON.stringify({
        tipo: paymentType,
        cliente: $("#cc-payment-client").value,
        fecha: $("#cc-payment-date").value,
        importe: amount,
        importeFirmado: paymentType === "COMPENSACION" ? -selectedSignedTotal : paymentType === "PAGO" && expenseInstrumentTotal ? accountImpactAmount : undefined,
        medio: $("#cc-payment-method").value,
        referencia: $("#cc-payment-reference").value,
        observacion: $("#cc-payment-notes").value,
        saldoFavor: balanceCredit,
        aplicacionesSaldoFavor: advances,
        cuentaAsociada: $("#cc-payment-associated-account").value,
        tipoOrigen: $("#cc-payment-origin-type").value,
        compensationOriginId: compensationOrigin?.id,
        compensationOriginLabel: compensationOrigin?.label,
        sourcePaymentId: fundSource?.paymentId,
        sourceInstrumentId: fundSource?.instrumentId,
        instrumentos: currentPaymentInstruments,
        imputaciones: paymentType === "FONDO" ? [] : plan
          ? plan.applications
          : collectSelectedCurrentAccountImputations("[data-cc-impute]:checked, [data-cc-impute-group]:checked", amountToImpute, paymentType, advances.length > 0),
        contrapartida: $("#cc-counterparty-enabled").checked ? {
          tipo: $("#cc-counterparty-type").value,
          cliente: $("#cc-counterparty-client").value,
          saldoFavor: counterpartyBalanceCredit,
          imputaciones: collectSelectedCurrentAccountImputations("[data-cc-counterparty-impute]:checked", amount, $("#cc-counterparty-type").value)
        } : null
      })
    });
    $("#cc-payment-panel").hidden = true;
    await reloadCurrentAccount();
    if (printReceipt) {
      const saved = response.item || {};
      const receipt = (state.cuenta.pagos || []).find((payment) => payment.id === saved.id) || saved;
      printCurrentAccountReceipt(receipt);
    }
  } catch (error) {
    $("#cc-payment-message").textContent = error.message;
    $("#cc-payment-message").className = "form-message error";
  } finally {
    currentAccountPaymentSaving = false;
  }
}

function commissionistDateInRange(operation, from, to) {
  const date = parseFlexibleDate(operation.fecha || operation.vencimiento);
  if (!date) return false;
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

function parseFlexibleDate(value) {
  return parseInputDate(value) || parseDisplayDate(value);
}

function commissionistOperationBase(detail) {
  const liq = detail.liquidacion || {};
  const netProd = Number(liq.netoTotalProd || liq.netoLiquidacionProd || 0);
  const netComp = Number(liq.netoTotalComp || liq.netoLiquidacionComp || 0);
  if (netProd && netComp) return Math.max(Math.abs(netProd), Math.abs(netComp));
  return Math.abs(netProd || netComp || parseMoneyInput(detail.total));
}

function operationCommissionistKey(detail) {
  const draft = detail.draftData || {};
  const liq = detail.liquidacion || {};
  return normalizeSearch(
    draft.comisionista
    || draft.comisionistaAsociado
    || draft.comisionistaNombre
    || liq.comisionista
    || liq.comisionistaAsociado
    || ""
  );
}

function operationHasConsigneeCommission(detail = {}) {
  const draft = detail.draftData || {};
  const liq = detail.liquidacion || draft.liquidacion || {};
  return [
    draft.porcComisionConsignataria,
    draft.comisionConsignataria,
    draft.ajusteConsignataria,
    draft.totalCobrarConsignataria,
    liq.porcComisionConsignataria,
    liq.comisionConsignataria,
    liq.ajusteConsignataria,
    liq.totalCobrarConsignataria
  ].some((value) => Math.abs(parseMoneyInput(value)) > 0.01);
}

function operationCommissionistKeys(detail) {
  const keys = [operationCommissionistKey(detail)];
  if (operationHasConsigneeCommission(detail)) {
    keys.push(normalizeSearch(detail.consignataria || detail.draftData?.consignataria || ""));
  }
  return Array.from(new Set(keys.filter(Boolean)));
}

function liquidatedCommissionistItemIds(commissionist) {
  const key = normalizeSearch(commissionist);
  const ids = new Set();
  (state.cuenta?.movimientos || []).forEach((movement) => {
    const detail = commissionistDetailFromObservation(movement.observacion);
    if (!detail || normalizeSearch(detail.comisionista) !== key) return;
    (Array.isArray(detail.items) ? detail.items : []).forEach((item) => {
      if (item.id) ids.add(String(item.id));
    });
  });
  return ids;
}

function liquidatedCommissionistExternalReceipts(commissionist) {
  const key = normalizeSearch(commissionist);
  const receipts = new Set();
  (state.cuenta?.movimientos || []).forEach((movement) => {
    const detail = commissionistDetailFromObservation(movement.observacion);
    if (!detail || normalizeSearch(detail.comisionista) !== key) return;
    (Array.isArray(detail.items) ? detail.items : []).forEach((item) => {
      if (normalizeSearch(item.origen || "") === "movimiento externo" && item.comprobante) {
        receipts.add([
          normalizeSearch(item.comprobante),
          normalizeSearch(item.vendedor || ""),
          normalizeSearch(item.fecha || "")
        ].join("|"));
      }
    });
  });
  return receipts;
}

function commissionistAccountMovementApplies(movement, commissionist) {
  const key = normalizeSearch(commissionist);
  if (!key || movement.paymentId) return false;
  const status = String(movement.estado || "").toUpperCase();
  if (status === "ANULADO") return false;
  const origin = String(movement.origen || "").toUpperCase();
  const concept = normalizeSearch(movement.concepto || "");
  const isCommissionLike = origin === "CONSIGNATARIA"
    || origin === "COMISION"
    || concept.includes("comision");
  if (!isCommissionLike) return false;
  const detailCommissionist = normalizeSearch(commissionistDetailFromObservation(movement.observacion)?.comisionista || "");
  if (detailCommissionist) return detailCommissionist === key;
  if (origin === "CONSIGNATARIA") {
    return normalizeSearch(movement.cliente) === key
      || normalizeSearch(movement.consignataria) === key;
  }
  return normalizeSearch(movement.comisionista) === key;
}

function commissionistAccountOperationIds(commissionist) {
  return new Set((state.cuenta?.movimientos || [])
    .filter((movement) => commissionistAccountMovementApplies(movement, commissionist))
    .map((movement) => String(movement.operacion || ""))
    .filter(Boolean));
}

function commissionistLiquidatedPartyLabel(movement) {
  const raw = normalizeSearch(movement.liquidacionConsignatariaA || "");
  if (raw === "VENDEDOR") return "Vendedor / productor";
  if (raw === "COMPRADOR") return "Comprador";
  if (raw === "AMBAS") return "Ambas partes";
  const counterpart = normalizeSearch(movement.contraparte || "");
  if (counterpart && counterpart === normalizeSearch(movement.vendedor || "")) return "Vendedor / productor";
  if (counterpart && counterpart === normalizeSearch(movement.comprador || "")) return "Comprador";
  return movement.consignatariaCuenta || String(movement.origen || "").toUpperCase() === "CONSIGNATARIA" ? "Parte liquidada" : "-";
}

function commissionistLiquidatedClient(movement) {
  if (movement.contraparte) return movement.contraparte;
  const raw = normalizeSearch(movement.liquidacionConsignatariaA || "");
  if (raw === "VENDEDOR") return movement.vendedor || "";
  if (raw === "COMPRADOR") return movement.comprador || "";
  if (raw === "AMBAS") return [movement.vendedor, movement.comprador].filter(Boolean).join(" / ");
  return movement.cliente || "";
}

function commissionistOperationCounterpart(movement) {
  const liquidated = normalizeSearch(commissionistLiquidatedClient(movement));
  const seller = normalizeSearch(movement.vendedor || "");
  const buyer = normalizeSearch(movement.comprador || "");
  if (liquidated && seller && liquidated === seller) return movement.comprador || "";
  if (liquidated && buyer && liquidated === buyer) return movement.vendedor || "";
  if (movement.vendedor || movement.comprador) return [movement.vendedor, movement.comprador].filter(Boolean).join(" / ");
  return movement.contraparte || "";
}

function pendingCommissionistAccountRows(commissionist, from, to, alreadyLiquidatedIds) {
  return (state.cuenta?.movimientos || [])
    .filter((movement) => commissionistAccountMovementApplies(movement, commissionist))
    .filter((movement) => !movement.facturaComisionId && !movement.facturaComision)
    .filter((movement) => !alreadyLiquidatedIds.has(String(movement.id)))
    .filter((movement) => !["IMPUTADO", "ANULADO"].includes(String(movement.estado || "").toUpperCase()))
    .filter((movement) => Math.abs(signedPendingAmount(movement)) > 0.01)
    .filter((movement) => commissionistDateInRange({ fecha: movement.fecha || movement.vencimiento }, from, to))
    .map((movement) => {
      const amount = Math.abs(signedPendingAmount(movement));
      const kind = commissionKind(movement);
      const detail = commissionistDetailFromObservation(movement.observacion);
      const sourceReceipts = Array.from(new Set((detail?.items || []).map((item) => item.comprobante).filter(Boolean)));
      return {
        id: movement.id,
        operacion: movement.operacion || movement.id,
        operationNumbers: commissionistOperationNumbers(movement, detail),
        fecha: movement.fecha || movement.vencimiento,
        origen: "Comision pendiente CC",
        cuenta: movement.consignataria || movement.cliente || commissionist,
        liquidoA: commissionistLiquidatedPartyLabel(movement),
        clienteLiquidado: commissionistLiquidatedClient(movement),
        contraparteOperacion: commissionistOperationCounterpart(movement),
        negocio: operationBusinessText(movement) || movement.contraparte || "-",
        detalle: movement.concepto || "-",
        vendedor: movement.cliente || commissionist,
        comprador: operationBusinessText(movement) || movement.concepto || "-",
        comprobante: sourceReceipts.join(" / ") || movement.comprobante || "",
        base: amount,
        porcentaje: 0,
        comisionManual: amount,
        selected: false,
        commissionKind: kind,
        invoiceSelected: kind === "facturado",
        invoiceCandidate: kind === "facturado",
        noGenerate: true,
        note: kind === "facturado" ? "Lista para facturar" : "Pendiente sobre efectivo"
      };
    });
}

function renderCommissionistRows() {
  const percent = percentValue("#commissionist-percent");
  const selectedRows = state.commissionistRows.filter((row) => row.selected && !row.noGenerate);
  const invoiceRows = state.commissionistRows.filter((row) => row.invoiceSelected && row.invoiceCandidate);
  const invoiceCandidateRows = state.commissionistRows.filter((row) => row.invoiceCandidate);
  const operationListRows = state.commissionistRows.filter((row) => !row.noGenerate);
  const selectedBase = selectedRows.reduce((sum, row) => sum + Number(row.base || 0), 0);
  const selectedCommission = selectedRows.reduce((sum, row) => sum + commissionistRowCommission(row, percent), 0);
  const invoiceTotal = invoiceRows.reduce((sum, row) => sum + commissionistRowCommission(row, percent), 0);
  const operationTotals = commissionistRowsSplitTotals(operationListRows, percent);
  const selectedTotals = commissionistRowsSplitTotals(selectedRows, percent);
  const page = pageItems(operationListRows || [], state.commissionistPage);
  state.commissionistPage = page.current;
  if ($("#commissionist-invoice-summary")) {
    $("#commissionist-invoice-summary").textContent = invoiceCandidateRows.length
      ? `${invoiceRows.length}/${invoiceCandidateRows.length} seleccionada/s - ${moneyValue(invoiceTotal)}`
      : "Sin comisiones listas para facturar";
  }
  if ($("#commissionist-invoice-body")) {
    $("#commissionist-invoice-body").innerHTML = invoiceCandidateRows.length
      ? invoiceCandidateRows.map((row) => {
          const commission = commissionistRowCommission(row, percent);
          return `<tr>
            <td><input type="checkbox" data-commissionist-invoice-row="${escapeHtml(row.id)}" ${row.invoiceSelected ? "checked" : ""}></td>
            <td>${escapeHtml(row.fecha || "-")}</td>
            <td>${escapeHtml(row.comprobante || "-")}</td>
            <td>${commissionistOperationNumbersHtml(row.operationNumbers)}</td>
            <td>${escapeHtml([row.clienteLiquidado || row.vendedor, commissionistRowKindLabel(row), row.contraparteOperacion || row.comprador].filter(Boolean).join(" / ") || "-")}</td>
            <td>${moneyValue(commission)}</td>
          </tr>`;
        }).join("")
      : `<tr><td colspan="6">Sin comisiones de cuenta corriente listas para facturar.</td></tr>`;
  }
  $("#commissionist-summary").textContent = selectedRows.length
    ? `${selectedRows.length} item/s - base ${moneyValue(selectedBase)} - facturado ${moneyValue(selectedTotals.facturado)} - efectivo ${moneyValue(selectedTotals.efectivo)} - total ${moneyValue(selectedCommission)}`
    : operationListRows.length ? `Pendiente: facturado ${moneyValue(operationTotals.facturado)} - efectivo ${moneyValue(operationTotals.efectivo)} - total ${moneyValue(operationTotals.total)}` : "Sin operaciones pendientes para generar.";
  $("#commissionist-body").innerHTML = page.total
    ? page.items.map((row) => {
        const commission = commissionistRowCommission(row, percent);
        return `<tr>
          <td><input type="checkbox" data-commissionist-row="${escapeHtml(row.id)}" ${row.selected ? "checked" : ""} ${row.noGenerate ? "disabled" : ""}></td>
          <td>-</td>
          <td>${escapeHtml(row.fecha || "-")}</td>
          <td>${commissionistOperationNumbers(row).length ? commissionistOperationButtonHtml(row.operacion) : escapeHtml(row.operacion || row.id)}</td>
          <td>${escapeHtml(row.cuenta || row.vendedor || "-")}</td>
          <td>${escapeHtml(row.liquidoA || "-")}</td>
          <td>${escapeHtml(row.clienteLiquidado || row.vendedor || "-")}</td>
          <td>${escapeHtml(row.contraparteOperacion || row.comprador || "-")}</td>
          <td>${escapeHtml(commissionistRowKindLabel(row))}</td>
          <td>${escapeHtml(row.comprobante || "-")}</td>
          <td>${moneyValue(commission)}${row.note ? `<small>${escapeHtml(row.note)}</small>` : ""}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="11">Sin operaciones o movimientos externos pendientes para generar en este periodo.</td></tr>`;
  renderPagination("#commissionist-pagination", page, "commissionist");
}

function commissionistRowKind(row) {
  if (row?.commissionKind) return row.commissionKind;
  const text = normalizeSearch(`${row?.contraparteOperacion || ""} ${row?.comprador || ""} ${row?.comprobante || ""} ${row?.detalle || ""}`);
  return text.includes("efectivo") ? "efectivo" : "facturado";
}

function commissionistRowKindLabel(row) {
  return commissionistRowKind(row) === "efectivo" ? "Sobre efectivo" : "Sobre facturado";
}

function commissionistRowsSplitTotals(rows, fallbackPercent) {
  return (rows || []).reduce((totals, row) => {
    const amount = commissionistRowCommission(row, fallbackPercent);
    if (commissionistRowKind(row) === "efectivo") totals.efectivo += amount;
    else totals.facturado += amount;
    totals.total += amount;
    return totals;
  }, { facturado: 0, efectivo: 0, total: 0 });
}

function commissionistRowCommission(row, fallbackPercent) {
  if (Number(row.comisionManual || 0)) return Number(row.comisionManual || 0);
  const percent = Number(row.porcentaje || fallbackPercent || 0);
  return Number(row.base || 0) * percent / 100;
}

function handleCommissionistSelectionChange(event) {
  const checkbox = event.target.closest("[data-commissionist-row]");
  const invoiceCheckbox = event.target.closest("[data-commissionist-invoice-row]");
  if (!checkbox && !invoiceCheckbox) return;
  if (checkbox) {
    const row = state.commissionistRows.find((item) => String(item.id) === String(checkbox.dataset.commissionistRow));
    if (row && !row.noGenerate) row.selected = checkbox.checked;
  }
  if (invoiceCheckbox) {
    const row = state.commissionistRows.find((item) => String(item.id) === String(invoiceCheckbox.dataset.commissionistInvoiceRow));
    if (row && row.invoiceCandidate) row.invoiceSelected = invoiceCheckbox.checked;
  }
  renderCommissionistRows();
}

function preserveCommissionistSelection(rows, previousRows) {
  const previousById = new Map(previousRows.map((row) => [String(row.id), row]));
  return rows.map((row) => {
    const previous = previousById.get(String(row.id));
    if (!previous) return row;
    return {
      ...row,
      selected: !row.noGenerate && !previous.noGenerate ? previous.selected : row.selected,
      invoiceSelected: row.invoiceCandidate && previous.invoiceCandidate ? previous.invoiceSelected : row.invoiceSelected
    };
  });
}

async function refreshCommissionistOperations(preserveSelection = false, { forceAccount = true } = {}) {
  if (state.commissionistRefreshing) return;
  const message = $("#commissionist-message");
  state.commissionistRefreshing = true;
  message.textContent = "Actualizando comisiones...";
  message.className = "form-message";
  try {
    if (forceAccount || loadedAccountVersion < accountDataVersion) await reloadCurrentAccount();
    renderCommissionistStatus();
    await loadCommissionistOperations({ preserveSelection });
    state.commissionistRefreshFailed = false;
    return true;
  } catch (error) {
    state.commissionistRefreshFailed = true;
    message.textContent = `No se pudieron actualizar las comisiones: ${error.message}. Volve a usar Buscar operaciones.`;
    message.className = "form-message error";
    return false;
  } finally {
    state.commissionistRefreshing = false;
  }
}

async function loadCommissionistOperations({ preserveSelection = false } = {}) {
  const from = $("#commissionist-from").value ? parseInputDate($("#commissionist-from").value) : null;
  const to = $("#commissionist-to").value ? parseInputDate($("#commissionist-to").value) : null;
  const fromText = $("#commissionist-from").value || "";
  const toText = $("#commissionist-to").value || "";
  const selectedCommissionist = $("#commissionist-client").value.trim();
  if (!selectedCommissionist) {
    $("#commissionist-message").textContent = "Seleccione un comisionista.";
    $("#commissionist-message").className = "form-message error";
    return;
  }
  $("#commissionist-message").textContent = "Buscando operaciones...";
  $("#commissionist-message").className = "form-message";
  const alreadyLiquidatedIds = liquidatedCommissionistItemIds(selectedCommissionist);
  const alreadyLiquidatedExternalReceipts = liquidatedCommissionistExternalReceipts(selectedCommissionist);
  const accountCommissionOperationIds = commissionistAccountOperationIds(selectedCommissionist);
  let operationRows = [];
  try {
    const query = new URLSearchParams({
      cliente: selectedCommissionist,
      desde: fromText,
      hasta: toText
    });
    const response = await fetchJson(`/api/comisionistas/operaciones?${query.toString()}`, { cache: "no-store" });
    operationRows = Array.isArray(response.items) ? response.items : [];
  } catch (error) {
    const selectedKey = normalizeSearch(selectedCommissionist);
    const candidates = state.operaciones
      .filter((operation) => operation.estado !== "ANULADA")
      .filter((operation) => commissionistDateInRange(operation, from, to))
      .filter((operation) => operationCommissionistKeys(operation).includes(selectedKey));
    const details = await Promise.all(candidates.map((operation) => fetchJson(`/api/operaciones/${encodeURIComponent(operation.id)}`).then((response) => response.item).catch(() => null)));
    operationRows = details
      .filter(Boolean)
      .filter((detail) => detail.liquidacion)
      .filter((detail) => operationCommissionistKeys(detail).includes(selectedKey))
      .map((detail) => {
        const liq = detail.liquidacion || {};
        return {
          id: detail.id,
          operacion: detail.id,
          fecha: detail.fecha,
          origen: "Operacion",
          cuenta: selectedCommissionist,
          liquidoA: "Operacion a liquidar",
          clienteLiquidado: detail.vendedor,
          contraparteOperacion: detail.comprador,
          vendedor: detail.vendedor,
          comprador: detail.comprador,
          comprobante: liq.comprobanteProd || liq.comprobanteComp || "",
          base: commissionistOperationBase(detail),
          selected: true
        };
      });
  }
  const eligibleOperationRows = operationRows
    .filter((detail) => !alreadyLiquidatedIds.has(String(detail.id)))
    .filter((detail) => !accountCommissionOperationIds.has(String(detail.id)))
    .filter((row) => Number(row.base || 0) > 0);
  const externalRows = (state.cuenta?.movimientos || [])
    .filter((movement) => String(movement.origen || "").toUpperCase() === "EXTERNO")
    .filter((movement) => !normalizeSearch(movement.concepto).includes("comisionista"))
    .filter((movement) => String(movement.tipoDesglose || "").toUpperCase() !== "IVA_FISCAL")
    .filter((movement) => normalizeSearch(movement.comisionista) === normalizeSearch(selectedCommissionist))
    .filter((movement) => !alreadyLiquidatedIds.has(String(movement.id)))
    .filter((movement) => !alreadyLiquidatedExternalReceipts.has([
      normalizeSearch(movement.comprobante || ""),
      normalizeSearch(movement.cliente || ""),
      normalizeSearch(movement.fecha || movement.vencimiento || "")
    ].join("|")))
    .filter((movement) => commissionistDateInRange({ fecha: movement.fecha || movement.vencimiento }, from, to))
    .map((movement) => ({
      id: movement.id,
      operacion: movement.operacion || movement.id,
      fecha: movement.fecha || movement.vencimiento,
      origen: "Movimiento externo",
      cuenta: movement.comisionista || selectedCommissionist,
      liquidoA: "Movimiento externo",
      clienteLiquidado: movement.cliente,
      contraparteOperacion: movement.concepto || "-",
      vendedor: movement.cliente,
      comprador: movement.concepto || "-",
      comprobante: movement.comprobante || "",
      base: Number(movement.baseComision || 0) || Math.abs(Number(movement.importe || 0)),
      porcentaje: Number(movement.porcComision || 0),
      comisionManual: Number(movement.importeComision || 0),
      commissionKind: commissionKind(movement),
      selected: true
    }))
    .filter((row) => Number(row.base || 0) > 0);
  // La facturacion toma todas las comisiones ya generadas y pendientes en cuenta
  // corriente. El rango se usa solo para buscar operaciones nuevas del periodo.
  const accountRows = pendingCommissionistAccountRows(selectedCommissionist, null, null, alreadyLiquidatedIds);
  const rows = [...eligibleOperationRows, ...accountRows, ...externalRows]
    .sort((a, b) => (parseDisplayDate(a.fecha)?.getTime() || 0) - (parseDisplayDate(b.fecha)?.getTime() || 0));
  state.commissionistRows = preserveSelection ? preserveCommissionistSelection(rows, state.commissionistRows) : rows;
  if (!preserveSelection) state.commissionistPage = 1;
  renderCommissionistRows();
  $("#commissionist-message").textContent = state.commissionistRows.length
    ? "Operaciones listas para revisar. Se excluyen las ya liquidadas al comisionista."
    : "No se encontraron operaciones pendientes de liquidar en el periodo.";
  $("#commissionist-message").className = `form-message ${state.commissionistRows.length ? "ok" : ""}`.trim();
}

async function generateCommissionistMovement() {
  if (state.commissionistRefreshing || state.commissionistRefreshFailed) return;
  const client = $("#commissionist-client").value.trim();
  const percent = percentValue("#commissionist-percent");
  const selected = state.commissionistRows.filter((row) => row.selected && !row.noGenerate);
  const totals = commissionistRowsSplitTotals(selected, percent);
  const amount = totals.total;
  if (!client || !selected.length || !amount) {
    $("#commissionist-message").textContent = "Falta comisionista, operaciones seleccionadas o porcentaje.";
    $("#commissionist-message").className = "form-message error";
    return;
  }
  const fromText = $("#commissionist-from").value || "inicio";
  const toText = $("#commissionist-to").value || "fin";
  const settlementId = `COMISIONISTA-${Date.now()}`;
  const groups = ["facturado", "efectivo"]
    .map((kind) => {
      const rows = selected.filter((row) => commissionistRowKind(row) === kind);
      const groupAmount = rows.reduce((sum, row) => sum + commissionistRowCommission(row, percent), 0);
      const base = rows.reduce((sum, row) => sum + Number(row.base || 0), 0);
      return { kind, rows, amount: groupAmount, base };
    })
    .filter((group) => group.rows.length && group.amount > 0.01);
  try {
    for (const group of groups) {
      const kindLabel = group.kind === "efectivo" ? "sobre efectivo" : "sobre facturado";
      const detail = {
        tipo: "COMISIONISTA",
        tipoComision: group.kind.toUpperCase(),
        liquidacionId: settlementId,
        comisionista: client,
        periodoDesde: fromText,
        periodoHasta: toText,
        porcentaje: percent,
        base: group.base,
        comision: group.amount,
        items: group.rows.map((row) => ({
          id: row.id,
          fecha: row.fecha,
          origen: row.origen,
          vendedor: row.vendedor,
          comprador: row.comprador,
          comprobante: row.comprobante,
          tipoComision: group.kind.toUpperCase(),
          base: Number(row.base || 0),
          porcentaje: Number(row.porcentaje || percent || 0),
          comision: commissionistRowCommission(row, percent)
        }))
      };
      await fetchJson("/api/cuenta-corriente/movimientos-externos", {
        method: "POST",
        body: JSON.stringify({
          cliente: client,
          direccion: "PAGAR",
          concepto: `Comisionista ${kindLabel} ${percent}% periodo ${fromText} a ${toText}`,
          comprobante: `COMISIONISTA ${group.kind.toUpperCase()} ${fromText}/${toText}`,
          fechaVenta: new Date().toISOString().slice(0, 10),
          vencimiento: $("#commissionist-due").value || new Date().toISOString().slice(0, 10),
          importe: group.amount,
          observacion: `COMISIONISTA_DETALLE:${JSON.stringify(detail)}`
        })
      });
    }
    await reloadCurrentAccount();
    renderCommissionistStatus();
    $("#commissionist-message").textContent = `Cuenta corriente generada: sobre facturado ${moneyValue(totals.facturado)} - sobre efectivo ${moneyValue(totals.efectivo)} - total ${moneyValue(amount)}.`;
    $("#commissionist-message").className = "form-message ok";
  } catch (error) {
    $("#commissionist-message").textContent = error.message;
    $("#commissionist-message").className = "form-message error";
  }
}

async function generateCommissionistInvoice() {
  if (state.commissionistRefreshing || state.commissionistRefreshFailed) return;
  const client = $("#commissionist-client").value.trim();
  const number = $("#commissionist-invoice-number").value.trim();
  const selected = state.commissionistRows.filter((row) => row.invoiceSelected && row.invoiceCandidate);
  if (!client || !number || !selected.length) {
    $("#commissionist-invoice-message").textContent = "Falta comisionista, numero de factura o comisiones seleccionadas.";
    $("#commissionist-invoice-message").className = "form-message error";
    return;
  }
  try {
    const response = await fetchJson("/api/comisionistas/facturas", {
      method: "POST",
      body: JSON.stringify({
        cliente: client,
        numero: number,
        fecha: $("#commissionist-invoice-date").value || new Date().toISOString().slice(0, 10),
        periodoDesde: $("#commissionist-from").value,
        periodoHasta: $("#commissionist-to").value,
        observacion: $("#commissionist-invoice-note").value,
        movimientos: selected.map((row) => ({ movementId: row.id }))
      })
    });
    await reloadCurrentAccount();
    renderCommissionistStatus();
    await loadCommissionistOperations();
    const saved = response.item || {};
    $("#commissionist-invoice-message").textContent = `Factura registrada: ${saved.numero || number} por ${moneyValue(saved.total || 0)}. No se duplico cuenta corriente.`;
    $("#commissionist-invoice-message").className = "form-message ok";
    $("#commissionist-invoice-number").value = "";
    $("#commissionist-invoice-note").value = "";
  } catch (error) {
    $("#commissionist-invoice-message").textContent = error.message;
    $("#commissionist-invoice-message").className = "form-message error";
  }
}

async function generateClientCommissionInvoice() {
  const client = $("#cc-client-search").value.trim();
  const number = $("#cc-commission-invoice-number").value.trim();
  const selected = $all("[data-cc-commission-invoice-row]:checked");
  const message = $("#cc-commission-invoice-message");
  if (!client || !number || !selected.length) {
    message.textContent = "Falta cliente, numero de factura o comisiones seleccionadas.";
    message.className = "form-message error";
    return;
  }
  try {
    const response = await fetchJson("/api/comisiones/facturas", {
      method: "POST",
      body: JSON.stringify({
        cliente: client,
        numero: number,
        fecha: $("#cc-commission-invoice-date").value || new Date().toISOString().slice(0, 10),
        observacion: $("#cc-commission-invoice-note").value,
        movimientos: selected.map((checkbox) => ({ movementId: checkbox.dataset.ccCommissionInvoiceRow }))
      })
    });
    await reloadCurrentAccount();
    renderCuentaCorriente();
    const saved = response.item || {};
    message.textContent = `Factura registrada: ${saved.numero || number} por ${moneyValue(saved.total || 0)}. No se duplico cuenta corriente.`;
    message.className = "form-message ok";
    $("#cc-commission-invoice-number").value = "";
    $("#cc-commission-invoice-note").value = "";
  } catch (error) {
    message.textContent = error.message;
    message.className = "form-message error";
  }
}

function currentAccountOldestDueFirst(rows, dates) {
  const date = (item) => dates.get(String(item.movementId)) ?? Infinity;
  return [...rows].sort((a, b) => date(a) - date(b));
}

function selectedCurrentAccountImputationRows(selector, oldestFirst = false) {
  const dates = oldestFirst ? new Map((state.cuenta?.movimientos || []).map((row) =>
    [String(row.id), parseAnyLocalDate(row.vencimiento)?.getTime()])) : null;
  const order = (rows) => dates ? currentAccountOldestDueFirst(rows, dates) : rows;
  const rows = $all(selector).flatMap((checkbox) => {
    const available = Number(checkbox.dataset.ccPending || 0);
    const amountInput = checkbox.closest("tr")?.querySelector("[data-cc-apply-amount]");
    const requested = amountInput ? Math.min(Math.max(parseMoneyInput(amountInput.value), 0), available) : available;
    if (checkbox.dataset.ccGroupItems) {
      try {
        const items = JSON.parse(decodeURIComponent(checkbox.dataset.ccGroupItems)).map((item) => ({
          movementId: item.movementId,
          pending: Number(item.pending || 0),
          signedPending: Number(item.signedPending || item.pending || 0)
        }));
        const allocated = allocateCurrentAccountRows(order(items), requested);
        const source = new Map(items.map((item) => [String(item.movementId), item]));
        return allocated.map((item) => ({
          movementId: item.movementId,
          pending: item.importe,
          signedPending: Math.sign(Number(source.get(String(item.movementId))?.signedPending || 0)) * item.importe
        }));
      } catch (error) {
        return [];
      }
    }
    return [{
      movementId: checkbox.dataset.ccImpute || checkbox.dataset.ccCounterpartyImpute,
      pending: requested,
      signedPending: Math.sign(Number(checkbox.dataset.ccSignedPending || 0)) * requested
    }];
  }).filter((item) => item.movementId && item.pending > 0);
  return order(rows);
}

function allocateCurrentAccountRows(rows, budget) {
  let remaining = Math.abs(Number(budget || 0));
  return rows.map((item) => {
    const importe = Math.min(item.pending, remaining);
    remaining -= importe;
    return { movementId: item.movementId, importe };
  }).filter((item) => item.importe > 0);
}

function compensationOffsetAmount(rows = []) {
  const positiveTotal = rows
    .filter((item) => item.signedPending > 0)
    .reduce((sum, item) => sum + item.pending, 0);
  const negativeTotal = rows
    .filter((item) => item.signedPending < 0)
    .reduce((sum, item) => sum + item.pending, 0);
  if (positiveTotal && negativeTotal) return Math.min(positiveTotal, negativeTotal);
  return Math.abs(rows.reduce((sum, item) => sum + Number(item.signedPending || 0), 0));
}

function compensationImputationRows(rows = []) {
  const hasPositive = rows.some((item) => item.signedPending > 0);
  const hasNegative = rows.some((item) => item.signedPending < 0);
  if (!hasPositive || !hasNegative) return rows.map((item) => ({ movementId: item.movementId, importe: item.pending }));
  const offset = compensationOffsetAmount(rows);
  return [
    ...allocateCurrentAccountRows(rows.filter((item) => item.signedPending > 0), offset),
    ...allocateCurrentAccountRows(rows.filter((item) => item.signedPending < 0), offset)
  ];
}

function compensationAppliedSignedTotal(rows = []) {
  const source = new Map(rows.map((item) => [String(item.movementId), item]));
  return compensationImputationRows(rows).reduce((sum, item) => {
    const row = source.get(String(item.movementId));
    return sum + Math.sign(Number(row?.signedPending || 0)) * Number(item.importe || 0);
  }, 0);
}

function collectSelectedCurrentAccountImputations(selector, availableAmount, paymentType = "", oldestFirst = false) {
  const rows = selectedCurrentAccountImputationRows(selector, oldestFirst);
  const hasPositive = rows.some((item) => item.signedPending > 0);
  const hasNegative = rows.some((item) => item.signedPending < 0);
  if (paymentType === "COMPENSACION") return compensationImputationRows(rows);
  const discountOnly = selector.includes("data-cc-impute") && paymentType === "PAGO" && $("#cc-discount-only")?.checked;
  if (hasPositive && hasNegative) {
    if (discountOnly) {
      let discountBudget = rows
        .filter((item) => item.signedPending > 0)
        .reduce((sum, item) => sum + item.pending, 0);
      const positiveRows = rows
        .filter((item) => item.signedPending > 0)
        .map((item) => ({ movementId: item.movementId, importe: item.pending }));
      const negativeRows = rows
        .filter((item) => item.signedPending < 0)
        .map((item) => {
          const importe = Math.min(item.pending, discountBudget);
          discountBudget -= importe;
          return { movementId: item.movementId, importe };
        })
        .filter((item) => item.importe > 0);
      return [...positiveRows, ...negativeRows];
    }
    return rows.map((item) => ({ movementId: item.movementId, importe: item.pending }));
  }
  let remaining = Math.abs(Number(availableAmount || 0));
  return allocateCurrentAccountRows(rows, remaining);
}

function currentAccountSelectedImputationLimit(rows, paymentType = "") {
  if (paymentType === "COMPENSACION") return Math.abs(compensationAppliedSignedTotal(rows));
  const hasPositive = rows.some((item) => item.signedPending > 0);
  const hasNegative = rows.some((item) => item.signedPending < 0);
  const discountOnly = paymentType === "PAGO" && $("#cc-discount-only")?.checked;
  if (hasPositive && hasNegative) {
    if (discountOnly) {
      return rows
        .filter((item) => item.signedPending > 0)
        .reduce((sum, item) => sum + Number(item.pending || 0), 0);
    }
    return Math.abs(rows.reduce((sum, item) => sum + Number(item.signedPending || 0), 0));
  }
  return rows.reduce((sum, item) => sum + Number(item.pending || 0), 0);
}

function currentAccountPaymentDifference(amount, rows, paymentType = "") {
  if (!rows.length || paymentType === "COMPENSACION") return 0;
  const limit = currentAccountSelectedImputationLimit(rows, paymentType);
  if (Number(amount || 0) > limit + 0.01) {
    return Math.round((Number(amount || 0) - limit) * 100) / 100;
  }
  return 0;
}

function confirmCurrentAccountPaymentDifference(amount, rows, paymentType = "") {
  const difference = currentAccountPaymentDifference(amount, rows, paymentType);
  if (difference <= 0.01) return 0;
  const label = String(paymentType || "").toUpperCase() === "PAGO" ? "adelanto a recuperar" : "saldo a favor / anticipo";
  const confirmed = window.confirm(`El importe cargado (${moneyValue(amount)}) supera lo seleccionado para imputar por ${moneyValue(difference)}.\n\nSi continua, esa diferencia quedara marcada como ${label}. Para identificarla por negocio, complete Cuenta asociada y Tipo de origen. ¿Guardar de todos modos?`);
  if (!confirmed) return null;
  return difference;
}

function renderClientes() {
  const query = $("#client-search").value.trim();
  const hasFilter = Boolean(query);
  $("#client-list-hint").textContent = hasFilter
    ? "Resultados de la busqueda."
    : state.showAllClients ? "Listado completo visible." : "Escriba para buscar un cliente o use Ver todos.";
  $("#client-show-all").textContent = state.showAllClients ? "Ocultar listado" : "Ver todos";
  if (!hasFilter && !state.showAllClients) {
    $("#clientes-body").innerHTML = `<tr><td colspan="4">La lista se mostrara cuando busque un cliente.</td></tr>`;
    return;
  }
  const rows = state.clientes.filter((client) => matchesClientLookup(client, query));

  $("#clientes-body").innerHTML = rows
    .map((client) => `
      <tr data-client-id="${escapeHtml(client.id)}">
        <td>${escapeHtml(client.nombre)}</td>
        <td>${escapeHtml(client.cuit || "-")}</td>
        <td>${escapeHtml(client.tipo || "-")}</td>
        <td><button type="button" class="small-button" data-edit-client="${escapeHtml(client.id)}">Editar</button></td>
      </tr>
    `)
    .join("");
}

function populateClientMergeTargets() {
  if (!$("#client-merge-list")) return;
  $("#client-merge-list").innerHTML = state.clientes
    .filter((client) => String(client.id) !== String(state.selectedClientId))
    .map((client) => `<option value="${escapeHtml(client.nombre)}" data-client-id="${escapeHtml(client.id)}">${escapeHtml(client.cuit || client.tipo || "")}</option>`)
    .join("");
}

function closeSuggestions(except = null) {
  $all(".suggestions").forEach((node) => {
    if (node === except) return;
    node.hidden = true;
    node.innerHTML = "";
  });
}

function renderClientNameSuggestions() {
  const node = $("#client-name-suggestions");
  const query = normalizeSearch($("#client-name").value);
  const currentId = $("#client-id").value;

  if (query.length < 3) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }

  const words = query.split(" ").filter(Boolean);
  const matches = state.clientes
    .filter((client) => String(client.id) !== String(currentId))
    .filter((client) => {
      const haystack = normalizeSearch(`${client.nombre} ${client.cuit}`);
      return words.every((word) => haystack.includes(word));
    })
    .slice(0, 6);

  node.hidden = false;
  node.innerHTML = matches.length
    ? matches.map((client) => `
        <div class="suggestion-row">
          <div>
            <strong>${escapeHtml(client.nombre)}</strong>
            <span>${escapeHtml(client.cuit || "Sin CUIT")} - ${escapeHtml(client.tipo || "Cliente")}</span>
          </div>
          <button type="button" class="small-button" data-suggest-client="${escapeHtml(client.id)}">Abrir</button>
        </div>
      `).join("")
    : `<div class="suggestion-empty">No aparece un cliente existente con ese nombre.</div>`;
}

function filterOperationHistory(operations, query) {
  const normalize = (value) => normalizeSearch(String(value || "").replace(/[-_]/g, " "));
  const terms = normalize(query).split(" ").filter(Boolean);
  if (!terms.length) return operations;
  return operations.filter((operation) => {
    const fields = [operation.id, operation.vendedor, operation.comprador, operation.consignataria].map(normalize);
    return terms.every((term) => fields.some((field) => field.includes(term)));
  });
}

function renderOperaciones() {
  const operations = filterOperationHistory(state.operaciones, $("#operation-history-search").value);
  $("#operation-history-count").textContent = `${operations.length} de ${state.operaciones.length} operaciones`;
  $("#operaciones-body").innerHTML = operations.length ? operations
    .map((operation) => {
      const statusInfo = operationSearchStatusInfo(operation);
      return `
      <tr class="${statusInfo.annulled ? "movement-cancelled" : ""}">
        <td>${escapeHtml(operation.id)}</td>
        <td>${escapeHtml(operation.fecha || "-")}</td>
        <td>${escapeHtml(operationTypeLabel(operation))}</td>
        <td>${escapeHtml(operation.vendedor || "-")}</td>
        <td>${escapeHtml(operation.comprador || operation.consignataria || "-")}</td>
        <td>${escapeHtml(operation.total || "-")}</td>
        <td>${escapeHtml(statusInfo.label.toUpperCase())}</td>
        <td>${statusInfo.annulled ? '<span class="subtle">Sin acciones</span>' : statusInfo.derived ? `<div class="operation-row-actions"><span class="subtle">Registro comercial</span><button type="button" class="operation-action-button operation-action-view" data-view-derived-operation="${escapeHtml(operation.id)}" title="Ver carga original" aria-label="Ver carga original de la operacion ${escapeHtml(operation.id)}"><span aria-hidden="true">&#128065;</span></button><button type="button" class="operation-action-button operation-action-reactivate" data-reactivate-operation="${escapeHtml(operation.id)}" title="Reactivar operacion" aria-label="Reactivar operacion ${escapeHtml(operation.id)}"><span aria-hidden="true">&#8634;</span></button></div>` : `<div class="operation-row-actions"><button type="button" class="operation-action-button operation-action-open" data-open-sale="${escapeHtml(operation.id)}" title="Continuar operacion" aria-label="Continuar operacion ${escapeHtml(operation.id)}"><span aria-hidden="true">&#8594;</span></button>${statusInfo.pending ? `<button type="button" class="operation-action-button operation-action-derive" data-derive-operation="${escapeHtml(operation.id)}" title="Derivar a movimiento externo" aria-label="Derivar operacion ${escapeHtml(operation.id)} a movimiento externo"><span aria-hidden="true">&#8599;</span></button>` : ""}</div>`}</td>
      </tr>
    `;})
    .join("") : `<tr><td colspan="8">${state.operaciones.length ? "No se encontraron operaciones para esta busqueda." : "No hay operaciones cargadas."}</td></tr>`;
}

function handleClientSearchInput() {
  const query = $("#client-search").value.trim();
  const selected = state.clientes.find((client) => String(client.id) === String(state.selectedClientId));
  if (selected && normalizeSearch(query) !== normalizeSearch(selected.nombre)) {
    resetClientForm();
  }
  renderClientes();
}

async function deriveOperationToExternal(operationId) {
  const operation = state.operaciones.find((item) => String(item.id) === String(operationId));
  if (!operation) return;
  const confirmed = window.confirm(`La operacion ${operation.id} quedara registrada como venta derivada a movimiento externo. No generara cuenta corriente desde Operaciones. Solo se permite si no tiene liquidacion ni imputaciones. ¿Continuar?`);
  if (!confirmed) return;
  try {
    await fetchJson(`/api/operaciones/${encodeURIComponent(operation.id)}/derivar-externo`, {
      method: "POST",
      body: JSON.stringify({ motivo: "Operacion comercial registrada; liquidacion cargada como movimiento externo" })
    });
    const response = await fetchJson("/api/operaciones");
    state.operaciones = response.items || [];
    renderOperaciones();
    renderMetrics();
    setOperationMessage(`Operacion ${operation.id} conservada como registro comercial y derivada a movimiento externo.`, "ok");
  } catch (error) {
    setOperationMessage(error.message, "error");
  }
}

async function reactivateDerivedOperation(operationId) {
  const operation = state.operaciones.find((item) => String(item.id) === String(operationId));
  if (!operation) return;
  const confirmed = window.confirm(`La operacion ${operation.id} volvera a Pendiente y se podra completar normalmente. ¿Continuar?`);
  if (!confirmed) return;
  try {
    await fetchJson(`/api/operaciones/${encodeURIComponent(operation.id)}/reactivar`, { method: "POST" });
    const response = await fetchJson("/api/operaciones");
    state.operaciones = response.items || [];
    renderOperaciones();
    renderOperationSearch();
    renderMetrics();
    setOperationMessage(`Operacion ${operation.id} reactivada. Ya se puede abrir y completar.`, "ok");
  } catch (error) {
    setOperationMessage(error.message, "error");
  }
}

function renderCategories() {
  renderCategorySuggestions();
  renderCategoryAdmin();
}

function renderWeightCalculator() {
  const gross = state.weightTickets.reduce((sum, ticket) => sum + Number(ticket.kg || 0), 0);
  const ticketHeads = state.weightTickets.reduce((sum, ticket) => sum + Number(ticket.heads || 0), 0);
  const ticketsWithHeads = state.weightTickets.filter((ticket) => Number(ticket.heads || 0) > 0).length;
  const allTicketsHaveHeads = state.weightTickets.length > 0 && ticketsWithHeads === state.weightTickets.length;
  const shrink = parseMoneyInput($("#calc-weight-shrink").value);
  const headsInput = $("#calc-weight-heads");
  if (allTicketsHaveHeads) {
    headsInput.value = plainNumberValue(ticketHeads);
    headsInput.dataset.automatic = "true";
  } else if (headsInput.dataset.automatic === "true") {
    headsInput.value = "";
    delete headsInput.dataset.automatic;
  }
  headsInput.readOnly = allTicketsHaveHeads;
  const heads = allTicketsHaveHeads ? ticketHeads : parseMoneyInput(headsInput.value);
  const adjust = parseMoneyInput($("#calc-weight-adjust").value);
  const net = Math.max(gross * (1 - shrink / 100) + adjust, 0);
  const average = heads ? net / heads : 0;
  $("#calc-weight-heads-hint").textContent = allTicketsHaveHeads
    ? `Total automático: ${ticketsWithHeads} ticket/s con animales informados.`
    : ticketsWithHeads
      ? `Falta informar animales en ${state.weightTickets.length - ticketsWithHeads} ticket/s. Complete todos o ingrese el total manual.`
      : "Puede cargar un total manual o informar los animales en cada ticket.";
  $("#calc-ticket-body").innerHTML = state.weightTickets.length
    ? state.weightTickets.map((ticket, index) => `
      <tr>
        <td>${index + 1}</td>
        <td>${plainNumberValue(ticket.kg)} kgs</td>
        <td>${ticket.heads ? plainNumberValue(ticket.heads) : "-"}</td>
        <td>${escapeHtml(ticket.note || "-")}</td>
        <td><button type="button" class="small-button danger-button" data-calc-ticket-remove="${ticket.id}">Quitar</button></td>
      </tr>
    `).join("")
    : `<tr><td colspan="5">Sin tickets cargados.</td></tr>`;
  $("#calc-weight-gross-total").textContent = `${plainNumberValue(gross)} kgs`;
  $("#calc-weight-heads-total").textContent = heads ? plainNumberValue(heads) : "0";
  $("#calc-weight-net").textContent = `${plainNumberValue(net)} kgs`;
  $("#calc-weight-average").textContent = `${plainNumberValue(average)} kgs/cab`;
}

function addWeightTicket() {
  const kg = parseMoneyInput($("#calc-ticket-kg").value);
  const heads = Math.max(Math.trunc(parseMoneyInput($("#calc-ticket-heads").value)), 0);
  if (!kg) return;
  state.weightTickets.push({
    id: `T-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    kg,
    heads,
    note: $("#calc-ticket-note").value
  });
  $("#calc-ticket-kg").value = "";
  $("#calc-ticket-heads").value = "";
  $("#calc-ticket-note").value = "";
  renderWeightCalculator();
}

function renderCategoryAdmin() {
  const node = $("#category-admin-body");
  if (!node) return;
  const query = normalizeSearch($("#category-admin-search").value);
  const matches = state.categorias
    .filter((category) => !query || normalizeSearch(category).includes(query))
    .slice(0, 100);
  node.innerHTML = matches.length
    ? matches.map((category) => `
        <tr>
          <td><input value="${escapeHtml(category)}" data-category-original="${escapeHtml(category)}"></td>
          <td>
            <button type="button" class="small-button" data-save-category="${escapeHtml(category)}">Guardar</button>
            <button type="button" class="small-button danger-button" data-delete-category="${escapeHtml(category)}">Quitar</button>
          </td>
        </tr>
      `).join("")
    : `<tr><td colspan="2">No hay categorias que coincidan con la busqueda.</td></tr>`;
}

async function reloadCategories() {
  const categorias = await fetchJson("/api/categorias");
  state.categorias = categorias.items || [];
  renderCategories();
}

async function saveCategory(original, value) {
  try {
    await fetchJson(`/api/categorias/${encodeURIComponent(original)}`, {
      method: "PUT",
      body: JSON.stringify({ nombre: value })
    });
    await reloadCategories();
    renderCategorySuggestions();
    setCategoryAdminMessage("Categoria actualizada correctamente.", "ok");
  } catch (error) {
    setCategoryAdminMessage(error.message, "error");
  }
}

async function deleteCategory(category) {
  try {
    const confirmed = window.confirm(`Se quitará "${category}" del listado de categorías. Las ventas ya cargadas no se modifican. ¿Continuar?`);
    if (!confirmed) return;
    await fetchJson(`/api/categorias/${encodeURIComponent(category)}`, { method: "DELETE" });
    await reloadCategories();
    renderCategorySuggestions();
    setCategoryAdminMessage("Categoria retirada de la lista.", "ok");
  } catch (error) {
    setCategoryAdminMessage(error.message, "error");
  }
}

function setCategoryAdminMessage(message, type = "") {
  $("#category-admin-message").textContent = message;
  $("#category-admin-message").className = `form-message ${type}`.trim();
}

function renderTabRules() {
  $("#sale-tab-rules-list").innerHTML = state.tabRules
    .map((rule) => `<option value="${escapeHtml(rule.codigo || "")}"></option>`)
    .join("");
}

async function saveTabRule() {
  const payload = {
    codigo: $("#tab-code").value,
    promMin: parseMoneyInput($("#tab-min").value),
    promMax: $("#tab-max").value ? parseMoneyInput($("#tab-max").value) : "",
    ajustePorPaso: parseMoneyInput($("#tab-adjustment").value),
    pasoKg: parseMoneyInput($("#tab-step").value) || 1,
    modoCalculo: $("#tab-mode").value
  };
  try {
    const saved = await fetchJson("/api/tabs", { method: "POST", body: JSON.stringify(payload) });
    const tabs = await fetchJson("/api/tabs");
    state.tabRules = tabs.items || [];
    renderTabRules();
    if (!$("#sale-tab-vend").value) $("#sale-tab-vend").value = saved.item.codigo;
    if (!$("#sale-tab-comp").value) $("#sale-tab-comp").value = saved.item.codigo;
    $("#tab-message").textContent = `TAB ${saved.item.codigo} guardada.`;
    $("#tab-message").className = "form-message ok";
    renderSalePreview();
  } catch (error) {
    $("#tab-message").textContent = error.message;
    $("#tab-message").className = "form-message error";
  }
}

function renderCategorySuggestions() {
  const node = $("#sale-category-suggestions");
  const query = normalizeSearch($("#sale-category").value);
  if (!query) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }

  const words = query.split(" ").filter(Boolean);
  const matches = state.categorias
    .filter((category) => words.every((word) => normalizeSearch(category).includes(word)))
    .slice(0, 8);
  const exact = matches.some((category) => normalizeSearch(category) === query);

  node.hidden = false;
  node.innerHTML = [
    ...matches.map((category) => `
      <div class="suggestion-row">
        <div>
          <strong>${escapeHtml(category)}</strong>
          <span>Categoria existente</span>
        </div>
        <button type="button" class="small-button" data-pick-category="${escapeHtml(category)}">Elegir</button>
      </div>
    `),
    !exact ? `<div class="suggestion-empty">No existe exactamente. Se agregara al guardar la linea.</div>` : ""
  ].join("");
}

function renderSaleLines(lines) {
  const totalCabezas = lines.reduce((sum, line) => sum + Number(line.cabezas || 0), 0);
  const totalKgBruto = lines.reduce((sum, line) => sum + Number(line.kgBruto || 0), 0);
  const totalImporte = lines.reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
  const showKgTotal = isFaenaSaleOperation() || lines.length > 1;
  $("#sale-lines-summary").textContent = lines.length
    ? `${lines.length} linea${lines.length === 1 ? "" : "s"} - ${totalCabezas} cab.${showKgTotal ? ` - ${kgValue(totalKgBruto)}` : ""} - ${currency.format(totalImporte)}`
    : "Sin lineas";
  $("#sale-lines-body").innerHTML = lines.length
    ? lines.map((line) => `
        <tr>
          <td>${escapeHtml(line.categoria)}</td>
          <td>${escapeHtml(line.cabezas || 0)}</td>
          <td>${escapeHtml(line.kgNetoVend || 0)}</td>
          <td>${currency.format(Number(line.precioVend || 0))}</td>
          <td>${currency.format(Number(line.importeVend || 0))}</td>
          <td class="row-actions">${state.operationReadOnly ? '<span class="subtle">Solo lectura</span>' : `
            <button type="button" class="small-button" data-edit-sale-line="${escapeHtml(line.id)}">Editar</button>
            <button type="button" class="small-button danger-button" data-delete-sale-line="${escapeHtml(line.id)}">Quitar</button>`}
          </td>
        </tr>
      `).join("") + (showKgTotal ? `<tr class="report-total"><td colspan="2">Total kilos</td><td>${kgValue(totalKgBruto)}</td><td colspan="3"></td></tr>` : "")
    : `<tr><td colspan="6">Sin lineas cargadas todavia.</td></tr>`;
  renderPartialBilling();
}

function operationPartialBillingLines(operation = state.currentOperation) {
  const direct = Array.isArray(operation?.facturacionParcial) ? operation.facturacionParcial : [];
  const draft = Array.isArray(operation?.draftData?.facturacionParcial) ? operation.draftData.facturacionParcial : [];
  return dedupePartialBillingLines([...direct, ...draft]);
}

function partialBillingKey(line) {
  const clean = (value) => {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text === "-" ? "" : text.toUpperCase();
  };
  return [
    clean(line.fecha),
    clean(line.planVencimientos || line.vencimiento),
    clean(line.comprobante),
    Number(line.cantidad || 0).toFixed(2),
    Number(line.importeBruto || 0).toFixed(2),
    Number(line.importeNeto || 0).toFixed(2),
    Number(line.iva || 0).toFixed(2)
  ].join("|");
}

function mergePartialParty(current, incoming) {
  const a = normalizeSearch(current || "");
  const b = normalizeSearch(incoming || "");
  if (!a) return incoming || "";
  if (!b || a === b) return current || incoming || "";
  if (a === "ambas" || b === "ambas") return "AMBAS";
  if ((a === "vendedor" && b === "comprador") || (a === "comprador" && b === "vendedor")) return "AMBAS";
  return current || incoming || "";
}

function dedupePartialBillingLines(lines = []) {
  const seen = new Set();
  const result = [];
  lines.forEach((line) => {
    const key = partialBillingKey(line);
    const existing = result.find((item) => partialBillingKey(item) === key);
    if (existing) {
      existing.parteCuenta = mergePartialParty(existing.parteCuenta, line.parteCuenta);
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    result.push(line);
  });
  return result;
}

function visiblePartialBillingLines() {
  const rows = $all("#partial-body tr");
  return rows.map((row) => {
    const cells = Array.from(row.children || []);
    if (cells.length < 8 || normalizeSearch(row.textContent).includes("sin lineas")) return null;
    const line = {
      id: `visible-${cells.map((cell) => cell.textContent.trim()).join("|")}`,
      fecha: cells[0]?.textContent.trim() || "",
      planVencimientos: cells[1]?.textContent.trim() || "",
      comprobante: cells[2]?.textContent.trim() || "",
      cantidad: parseMoneyInput(cells[4]?.textContent || 0),
      importeBruto: parseMoneyInput(cells[5]?.textContent || 0),
      importeNeto: parseMoneyInput(cells[6]?.textContent || 0),
      iva: parseMoneyInput(cells[7]?.textContent || 0),
      observaciones: cells[8]?.textContent.trim() || ""
    };
    return line.fecha || line.comprobante || line.importeNeto ? line : null;
  }).filter(Boolean);
}

function reportPartialBillingLines(operation = state.currentOperation) {
  const fromOperation = operationPartialBillingLines(operation);
  if (fromOperation.length) return fromOperation;
  return dedupePartialBillingLines(visiblePartialBillingLines());
}

function partialBillingTotals(operation = state.currentOperation, partialLines = null) {
  const lines = operation?.saleLines || [];
  const partials = Array.isArray(partialLines) ? partialLines : operationPartialBillingLines(operation);
  const totalHeads = lines.reduce((sum, line) => sum + Number(line.cabezas || 0), 0);
  const totalGross = lines.reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
  const billedHeads = partials.reduce((sum, line) => sum + Number(line.cantidad || 0), 0);
  const billedGross = partials.reduce((sum, line) => sum + Number(line.importeBruto || line.importeNeto || 0), 0);
  const billedNet = partials.reduce((sum, line) => sum + Number(line.importeNeto || 0), 0);
  const billedIva = partials.reduce((sum, line) => sum + Number(line.iva || 0), 0);
  return {
    totalHeads,
    totalNet: totalGross,
    totalGross,
    billedHeads,
    billedGross,
    billedNet,
    billedIva,
    pendingHeads: Math.max(totalHeads - billedHeads, 0),
    pendingNet: Math.max(totalGross - billedGross, 0),
    pendingGross: Math.max(totalGross - billedGross, 0)
  };
}

function renderPartialBilling() {
  if (!$("#partial-total-heads")) return;
  const operation = state.currentOperation || {};
  const partials = operationPartialBillingLines(operation);
  const totals = partialBillingTotals(operation);
  $("#partial-total-heads").textContent = `${plainNumberValue(totals.totalHeads)} cab.`;
  $("#partial-total-net").textContent = moneyValue(totals.totalGross);
  $("#partial-billed-net").textContent = `${moneyValue(totals.billedGross)} / neto ${moneyValue(totals.billedNet)}`;
  $("#partial-pending-net").textContent = `${moneyValue(totals.pendingNet)} / ${plainNumberValue(totals.pendingHeads)} cab.`;
  $("#partial-body").innerHTML = partials.length
    ? partials.map((line) => `
      <tr>
        <td>${escapeHtml(line.fecha || "-")}</td>
        <td>${escapeHtml(line.planVencimientos || line.vencimiento || "-")}</td>
        <td>${escapeHtml(line.comprobante || "-")}</td>
        <td>${escapeHtml(partialPartyLabel(line.parteCuenta))}</td>
        <td>${plainNumberValue(line.cantidad)}</td>
        <td>${moneyValue(line.importeBruto || line.importeNeto)}</td>
        <td>${moneyValue(line.importeNeto)}</td>
        <td>${moneyValue(line.iva)}</td>
        <td>${escapeHtml(line.observaciones || "-")}</td>
        <td>${state.operationReadOnly ? '<span class="subtle">Solo lectura</span>' : `<div class="row-actions"><button type="button" class="small-button" data-partial-edit="${escapeHtml(line.id)}">Modificar</button><button type="button" class="small-button danger-button" data-partial-delete="${escapeHtml(line.id)}">Eliminar</button></div>`}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="10">Sin facturacion parcial cargada.</td></tr>`;
}

function partialPartyLabel(value) {
  const key = normalizeSearch(value || "NINGUNA");
  if (key === "ambas") return "Vendedor y comprador";
  if (key === "vendedor") return "Solo vendedor";
  if (key === "comprador") return "Solo comprador";
  return "No impacta";
}

function moneyValue(value) {
  return currency.format(Number(value || 0));
}

function pageItems(items, page, pageSize = TABLE_PAGE_SIZE) {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, Number(page || 1)), pages);
  const start = (current - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    current,
    pages,
    start,
    total
  };
}

function renderPagination(containerSelector, info, actionName) {
  const node = $(containerSelector);
  if (!node) return;
  if (!info.total) {
    node.innerHTML = "";
    return;
  }
  const from = info.start + 1;
  const to = Math.min(info.start + TABLE_PAGE_SIZE, info.total);
  node.innerHTML = `
    <button type="button" class="small-button" data-page-action="${actionName}" data-page-direction="prev" ${info.current <= 1 ? "disabled" : ""}>Anterior</button>
    <span>Mostrando ${from}-${to} de ${info.total} | Pagina ${info.current} de ${info.pages}</span>
    <button type="button" class="small-button" data-page-action="${actionName}" data-page-direction="next" ${info.current >= info.pages ? "disabled" : ""}>Siguiente</button>
  `;
}

function parseMoneyInput(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const raw = String(value || "");
  let text = raw
    .replace(/\$/g, "")
    .replace(/\u00a0/g, "")
    .replace(/\s/g, "")
    .trim();
  const hasComma = text.includes(",");
  const hasDot = text.includes(".");
  if (hasComma && hasDot) {
    const decimalSeparator = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const thousandsSeparator = decimalSeparator === "," ? "." : ",";
    text = text.replace(new RegExp(`\\${thousandsSeparator}`, "g"), "").replace(decimalSeparator, ".");
  } else if (hasComma || hasDot) {
    const separator = hasComma ? "," : ".";
    const parts = text.split(separator);
    const formattedThousands = raw.includes("$") && separator === "." && parts.length > 1 && parts.slice(1).every((part) => part.length === 3);
    const repeatedThousands = parts.length > 2 && parts.slice(1).every((part) => part.length === 3);
    text = formattedThousands || repeatedThousands ? parts.join("") : `${parts.slice(0, -1).join("")}.${parts.at(-1)}`;
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : 0;
}

function numberValue(selector) {
  return parseMoneyInput($(selector).value);
}

function setMoneyInput(selector, value) {
  $(selector).value = moneyValue(parseMoneyInput(value));
}

function sumSaleLines(lines, field) {
  return (lines || []).reduce((sum, line) => sum + Number(line[field] || 0), 0);
}

function commercialRound(value) {
  const number = Number(value || 0);
  return number >= 0 ? Math.floor(number + 0.5) : -Math.floor(Math.abs(number) + 0.5);
}

function tabDelta(code, average) {
  const key = normalizeSearch(code).toUpperCase();
  const rule = state.tabRules.find((item) => normalizeSearch(item.codigo).toUpperCase() === key);
  const prom = commercialRound(average);
  if (!rule || prom <= 0 || prom < Number(rule.promMin || 0)) return 0;
  const applicable = Number(rule.promMax || 0) > 0 ? Math.min(prom, Number(rule.promMax)) : prom;
  const baseUnits = (applicable - Number(rule.promMin || 0)) / Number(rule.pasoKg || 1);
  if (baseUnits <= 0) return 0;
  const mode = String(rule.modoCalculo || "").toUpperCase();
  const units = mode === "DECIMAL" ? baseUnits : mode === "ENTERO_ARRIBA" ? Math.ceil(baseUnits) : Math.floor(baseUnits);
  return Math.round(Number(rule.ajustePorPaso || 0) * units);
}

function optionalInputNumber(selector, fallback) {
  const value = optionalElementValue(selector);
  return String(value || "").trim() ? parseMoneyInput(value) : fallback;
}

function automaticSaleNetKilos(gross, waste) {
  return commercialRound(Number(gross || 0) * (1 - Number(waste || 0) / 100));
}

function savedSaleNetKilosInput(net, manual, gross, waste) {
  if (net == null || net === "") return "";
  // Older lines only store the result. Preserve values that differ from the automatic calculation.
  const isManual = manual ?? (Number(net) !== automaticSaleNetKilos(gross, waste));
  return isManual ? net : "";
}

function calculateSalePreview() {
  syncFaenaSaleInputs();
  const heads = Number($("#sale-heads").value || 0);
  const grossKg = Number($("#sale-kg-bruto").value || 0);
  const vendWaste = Number($("#sale-desbaste-vend").value || 0);
  const automaticNetVend = automaticSaleNetKilos(grossKg, vendWaste);
  const netVend = optionalInputNumber("#sale-kg-neto-vend", automaticNetVend);
  const usedKgVend = optionalInputNumber("#sale-kg-calc-vend", $("#sale-use-real-kg-vend").checked ? grossKg * (1 - vendWaste / 100) : netVend);
  const averageVend = optionalInputNumber("#sale-prom-used-vend", heads ? usedKgVend / heads : 0);
  const vendBasePrice = parseMoneyInput($("#sale-precio-vend").value);
  const vendFinalPrice = optionalInputNumber("#sale-final-price-manual-vend", Math.max(vendBasePrice + ($("#sale-tipo-precio-vend").value === "CAB" ? 0 : tabDelta($("#sale-tab-vend").value, averageVend)), 0));
  const vendAmount = optionalInputNumber("#sale-amount-manual-vend", $("#sale-tipo-precio-vend").value === "CAB" ? heads * vendFinalPrice : usedKgVend * vendFinalPrice);
  const buyerDifferent = $("#sale-buyer-different").checked;
  const compWaste = buyerDifferent ? Number($("#sale-desbaste-comp").value || 0) : vendWaste;
  const automaticNetComp = automaticSaleNetKilos(grossKg, compWaste);
  const compKg = buyerDifferent ? optionalInputNumber("#sale-kg-comp", automaticNetComp) : netVend;
  const usedKgComp = buyerDifferent ? optionalInputNumber("#sale-kg-calc-comp", $("#sale-use-real-kg-comp").checked ? grossKg * (1 - compWaste / 100) : compKg) : usedKgVend;
  const averageComp = buyerDifferent ? optionalInputNumber("#sale-prom-used-comp", heads ? usedKgComp / heads : 0) : averageVend;
  const compType = buyerDifferent ? $("#sale-tipo-precio-comp").value : $("#sale-tipo-precio-vend").value;
  const compBasePrice = buyerDifferent ? parseMoneyInput($("#sale-precio-comp").value) : vendBasePrice;
  const compFinalPrice = buyerDifferent ? optionalInputNumber("#sale-final-price-manual-comp", Math.max(compBasePrice + (compType === "CAB" ? 0 : tabDelta($("#sale-tab-comp").value, averageComp)), 0)) : vendFinalPrice;
  const compAmount = buyerDifferent ? optionalInputNumber("#sale-amount-manual-comp", compType === "CAB" ? heads * compFinalPrice : usedKgComp * compFinalPrice) : vendAmount;
  return { automaticNetVend, automaticNetComp, averageVend, averageComp, vendFinalPrice, compFinalPrice, vendAmount, compAmount };
}

function renderSalePreview() {
  syncSaleMode();
  const calc = calculateSalePreview();
  $("#sale-kg-neto-vend").placeholder = calc.automaticNetVend ? `${plainNumberValue(calc.automaticNetVend)} kg (auto.)` : "Automatico";
  $("#sale-kg-comp").placeholder = calc.automaticNetComp ? `${plainNumberValue(calc.automaticNetComp)} kg (auto.)` : "Automatico";
  $("#sale-prom-vend").value = `${calc.averageVend.toFixed(2).replace(".", ",")} kgs/cab`;
  $("#sale-prom-comp").value = `${calc.averageComp.toFixed(2).replace(".", ",")} kgs/cab`;
  $("#sale-precio-final-vend").value = moneyValue(calc.vendFinalPrice);
  $("#sale-precio-final-comp").value = moneyValue(calc.compFinalPrice);
  $("#sale-importe-vend").value = moneyValue(calc.vendAmount);
  $("#sale-importe-comp").value = moneyValue(calc.compAmount);
}

function isFaenaSaleOperation() {
  const operation = state.currentOperation || {};
  const draft = operation.draftData || {};
  const formDestination = $("#operation-destination") ? $("#operation-destination").value : "";
  return normalizeSearch(formDestination || operation.destino || draft.destino).includes("faena");
}

function isFaenaReportOperation(operation = state.currentOperation) {
  const draft = operation && operation.draftData ? operation.draftData : {};
  return normalizeSearch(operation?.destino || draft.destino || "").includes("faena") || isFrigorificoIvaOperation(operation);
}

function syncFaenaSaleInputs() {
  if (!isFaenaSaleOperation()) return;
  $("#sale-desbaste-vend").value = "0";
  $("#sale-desbaste-comp").value = "0";
  $("#sale-kg-neto-vend").value = "";
  $("#sale-kg-comp").value = "";
  $("#sale-tipo-precio-vend").value = "KG";
  $("#sale-tipo-precio-comp").value = "KG";
  $("#sale-tab-vend").value = "";
  $("#sale-tab-comp").value = "";
  $("#sale-use-real-kg-vend").checked = false;
  $("#sale-use-real-kg-comp").checked = false;
  $("#sale-kg-calc-vend").value = "";
  $("#sale-kg-calc-comp").value = "";
  $("#sale-prom-used-vend").value = "";
  $("#sale-prom-used-comp").value = "";
}

function syncSaleMode() {
  const faena = isFaenaSaleOperation();
  const faenaBuyerDifferent = faena && $("#sale-buyer-different-faena").checked;
  $all(".sale-not-faena").forEach((element) => { element.hidden = faena; });
  $all(".sale-faena-buyer-toggle").forEach((element) => { element.hidden = !faena; });
  $all(".sale-buyer-kg-grid").forEach((element) => { element.hidden = faena; });
  $("#sale-tipo-precio-vend").disabled = faena;
  $("#sale-tipo-precio-comp").disabled = faena;
  $("#sale-buyer-different").disabled = faena;
  if (faena) {
    syncFaenaSaleInputs();
    $("#sale-buyer-diff").hidden = !faenaBuyerDifferent;
    $("#sale-buyer-correction").hidden = true;
  }
}

function formatMoneyInput(input) {
  input.value = moneyValue(parseMoneyInput(input.value));
}

function unformatMoneyInput(input) {
  const value = parseMoneyInput(input.value);
  input.value = value ? String(value).replace(".", ",") : "";
}

function dateToInput(value) {
  const text = String(value || "");
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return text;
  return `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
}

function findClientByName(name) {
  const key = normalizeSearch(name);
  return state.clientes.find((client) => normalizeSearch(client.nombre) === key);
}

function optionalElementValue(selector, fallback = "") {
  const element = $(selector);
  return element ? element.value : fallback;
}

function percentValue(selector) {
  return parseMoneyInput(optionalElementValue(selector).replace("%", ""));
}

function draftValue(key, fallback = "") {
  const draft = state.currentOperation && state.currentOperation.draftData ? state.currentOperation.draftData : {};
  return draft[key] !== undefined && draft[key] !== null ? draft[key] : fallback;
}

function parseDisplayDate(value) {
  const match = String(value || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
}

function parseAnyLocalDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const text = String(value || "").trim();
  const inputMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (inputMatch) return new Date(Number(inputMatch[1]), Number(inputMatch[2]) - 1, Number(inputMatch[3]));
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (isoMatch) return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  return parseDisplayDate(text);
}

function formatDateForInput(value) {
  const date = parseAnyLocalDate(value);
  if (!date || Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dateOnly(date = new Date()) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

function addDateDays(date, days) {
  const result = dateOnly(date);
  result.setDate(result.getDate() + Number(days || 0));
  return result;
}

function formatDisplayDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}/${date.getFullYear()}`;
}

function addDisplayDays(value, days) {
  const date = parseAnyLocalDate(value);
  if (!date) return value || "-";
  date.setDate(date.getDate() + Number(days || 0));
  return formatDisplayDate(date);
}

function parseDuePlan(plan, base) {
  const amount = Math.abs(Number(base || 0));
  if (!amount) return [];
  const parts = String(plan || "0").split("-").map((item) => item.trim()).filter(Boolean);
  if (!parts.length) return [{ days: 0, pct: 100, amount }];
  if (!parts.some((part) => part.includes("@"))) {
    return parts.map((days) => ({ days: parseMoneyInput(days), pct: 100 / parts.length, amount: amount / parts.length }));
  }
  const parsed = parts.map((part) => {
    const [rawValue, rawDays] = part.split("@");
    return { rawValue, days: parseMoneyInput(rawDays), value: parseMoneyInput(rawValue) };
  });
  const manual = parsed.some((item) => String(item.rawValue).includes("$")) || parsed.reduce((sum, item) => sum + item.value, 0) > 100.001;
  return parsed.map((item) => ({
    days: item.days,
    pct: manual ? item.value / amount * 100 : item.value,
    amount: manual ? item.value : amount * item.value / 100,
    manual
  }));
}

function renderDueGrid(calc) {
  const draft = state.currentOperation && state.currentOperation.draftData ? state.currentOperation.draftData : {};
  const date = draft.fechaCarga || (state.currentOperation ? state.currentOperation.fecha : "");
  const groups = [
    { title: "Facturado vendedor", plan: $("#liq-plan-fact-prod").value, base: calc.netoLiquidacionProd },
    { title: "Facturado comprador", plan: $("#liq-plan-fact-comp").value, base: calc.netoLiquidacionComp },
    { title: sellerComplementaryAmountLabel(), plan: $("#liq-plan-cash-prod").value, base: calc.cashWithIvaProd - calc.cashExpenseProd },
    { title: "Efectivo comprador", plan: $("#liq-plan-cash-comp").value, base: calc.efectivoComp }
  ];
  $("#liq-operation-date").value = date || "";
  $("#liq-due-grid").innerHTML = groups.map((group) => {
    const items = parseDuePlan(group.plan, group.base);
    return `
      <div>
        <span>${escapeHtml(group.title)}</span>
        ${items.length ? items.map((item) => `<strong>${escapeHtml(addDisplayDays(date, item.days))} - ${item.manual ? "manual" : `${String(Number(item.pct.toFixed(2))).replace(".", ",")}%`} - ${moneyValue(item.amount)}</strong>`).join("") : "<strong>Sin importe</strong>"}
      </div>
    `;
  }).join("");
}

function isDirectOperation(operation = state.currentOperation) {
  return !isConsignedOperation(operation);
}

function isConsignedOperation(operation = state.currentOperation) {
  const type = String((operation && operation.tipo) || "").toUpperCase();
  const draft = operation && operation.draftData ? operation.draftData : {};
  return type === "CONSIGNADA" || (type.includes("ANTICIPADA") && Boolean((operation && operation.consignataria) || draft.consignataria));
}

function syncLiquidationPanels() {
  const direct = isDirectOperation();
  const consigned = isConsignedOperation();
  const frigo = isFrigorificoIvaOperation();
  const anticipated = isAnticipatedOperation();
  $all(".direct-only").forEach((element) => { element.hidden = !direct; });
  $all(".consigned-only").forEach((element) => { element.hidden = !consigned; });
  $all(".frigo-only").forEach((element) => { element.hidden = !frigo; });
  [
    "#liq-cash-mode",
    "#liq-cash-percent",
    "#liq-cash-prod-treatment",
    "#liq-plan-cash-prod",
    "#liq-plan-cash-comp",
    "#liq-efectivo-prod",
    "#liq-efectivo-comp"
  ].forEach((selector) => {
    const element = $(selector);
    if (element) element.disabled = anticipated;
  });
  $("#liq-buyer-expenses").hidden = !buyerExpensesApply();
  syncLiquidationReceipts();
}

function syncLiquidationReceipts(changedParty = "") {
  const direct = isDirectOperation();
  const settledParty = $("#liq-consignee-settled-party").value;
  const differentDirectReceipt = $("#liq-different-buyer-receipt").checked;
  const syncFromSeller = (direct && !differentDirectReceipt) || (isConsignedOperation() && settledParty === "VENDEDOR");
  const syncFromBuyer = isConsignedOperation() && settledParty === "COMPRADOR";
  const syncIvaFromSeller = () => {
    setMoneyInput("#liq-iva-comp", numberValue("#liq-iva-prod"));
    state.liquidationIvaCompTouched = state.liquidationIvaProdTouched;
  };
  const syncIvaFromBuyer = () => {
    setMoneyInput("#liq-iva-prod", numberValue("#liq-iva-comp"));
    state.liquidationIvaProdTouched = state.liquidationIvaCompTouched;
  };
  $("#liq-comprobante-prod").disabled = syncFromBuyer;
  $("#liq-comprobante-comp").disabled = syncFromSeller;
  if (syncFromBuyer && (!changedParty || changedParty === "comp")) {
    $("#liq-comprobante-prod").value = $("#liq-comprobante-comp").value;
    syncIvaFromBuyer();
  }
  if (syncFromSeller && (!changedParty || changedParty === "prod")) {
    $("#liq-comprobante-comp").value = $("#liq-comprobante-prod").value;
    syncIvaFromSeller();
  }
}

function getSellerExpenses() {
  return {
    comision: numberValue("#liq-exp-comision-prod"),
    fondoGarantia: numberValue("#liq-exp-fondo-gtia-prod"),
    controlEntrega: numberValue("#liq-exp-control-prod"),
    fondoCompGastos: numberValue("#liq-exp-fondo-comp-prod"),
    retIibb: numberValue("#liq-exp-iibb-prod"),
    retGanancias: numberValue("#liq-exp-ganancias-prod"),
    otrosGastos: numberValue("#liq-exp-otros-prod"),
    ivaGastos: numberValue("#liq-exp-iva-gastos-prod")
  };
}

function buyerExpensesApply() {
  const consigned = isConsignedOperation();
  const settledParty = $("#liq-consignee-settled-party").value;
  return consigned && (settledParty === "COMPRADOR" || settledParty === "AMBAS");
}

function getBuyerExpenses() {
  if (!buyerExpensesApply()) {
    return { procesamiento: 0, otros1: 0, otros2: 0, total: 0 };
  }
  const expenses = {
    procesamiento: numberValue("#liq-exp-procesamiento-comp"),
    otros1: numberValue("#liq-exp-otros-1-comp"),
    otros2: numberValue("#liq-exp-otros-2-comp")
  };
  expenses.total = expenses.procesamiento + expenses.otros1 + expenses.otros2;
  return expenses;
}

function isCommissionEnabled(selector) {
  const input = $(selector);
  return Boolean(input && input.checked);
}

function sellerCashIsCommissionAdjustment() {
  return String($("#liq-cash-prod-treatment")?.value || "EFECTIVO").toUpperCase() === "AJUSTE_COMISION";
}

function sellerComplementaryAmountLabel() {
  return sellerCashIsCommissionAdjustment()
    ? "Ajuste de precio a cargo de la consignataria"
    : "Efectivo vendedor";
}

function sellerCommissionBaseMode() {
  return String($("#liq-comision-fact-prod-base-mode")?.value || "FACTURADO").toUpperCase();
}

function sellerCommissionBaseAmount(facturado = numberValue("#liq-facturado")) {
  const mode = sellerCommissionBaseMode();
  if (mode === "BRUTO_VENDEDOR") return numberValue("#liq-bruto-vend");
  if (mode === "MANUAL") return numberValue("#liq-comision-fact-prod-base");
  return Number(facturado || 0);
}

function syncSellerCashTreatment() {
  const adjustment = sellerCashIsCommissionAdjustment();
  const checkbox = $("#liq-comision-efect-prod-enabled");
  if (checkbox) {
    if (adjustment) checkbox.checked = false;
    checkbox.disabled = adjustment;
  }
  if ($("#liq-cash-prod-title")) {
    $("#liq-cash-prod-title").textContent = adjustment
      ? "Diferencia de precio asumida por la consignataria"
      : "Importe complementario vendedor";
  }
  if ($("#liq-cash-prod-amount-label")) {
    $("#liq-cash-prod-amount-label").textContent = adjustment
      ? "Importe del ajuste reconocido al vendedor"
      : "Importe efectivo sin IVA si aplica";
  }
  const summary = $("#liq-commission-adjustment-summary");
  if (summary) summary.hidden = !adjustment;
  const baseInput = $("#liq-comision-fact-prod-base");
  if (baseInput) baseInput.disabled = sellerCommissionBaseMode() !== "MANUAL";
}

function commissionPercent(enabledSelector, percentSelector) {
  return isCommissionEnabled(enabledSelector) ? percentValue(percentSelector) : 0;
}

function syncCommissionToggles() {
  [
    ["#liq-comision-fact-prod-enabled", "#liq-comision-fact-prod-pct"],
    ["#liq-comision-fact-comp-enabled", "#liq-comision-fact-comp-pct"],
    ["#liq-comision-efect-prod-enabled", "#liq-comision-efect-prod-pct"],
    ["#liq-comision-efect-comp-enabled", "#liq-comision-efect-comp-pct"]
  ].forEach(([enabledSelector, percentSelector]) => {
    const percentInput = $(percentSelector);
    if (percentInput) percentInput.disabled = !isCommissionEnabled(enabledSelector);
  });
}

function calculateLiquidationPreview() {
  const facturado = numberValue("#liq-facturado");
  const ivaProd = numberValue("#liq-iva-prod");
  const ivaComp = numberValue("#liq-iva-comp");
  const frigo = isFrigorificoIvaOperation();
  const frigoCalc = frigo ? getFrigorificoCalc() : null;
  const anticipated = isAnticipatedOperation();
  const cashValues = liquidationCashValues(frigoCalc);
  const efectivoProd = anticipated ? 0 : cashValues.prod;
  const efectivoComp = anticipated ? 0 : cashValues.comp;
  const cashExpenseProd = numberValue("#liq-cash-exp-prod");
  const expenses = getSellerExpenses();
  const buyerExpenses = getBuyerExpenses();
  const consigned = isConsignedOperation();
  const sellerCommissionBase = sellerCommissionBaseAmount(facturado);
  const comFactProd = sellerCommissionBase * commissionPercent("#liq-comision-fact-prod-enabled", "#liq-comision-fact-prod-pct") / 100;
  const comFactComp = facturado * commissionPercent("#liq-comision-fact-comp-enabled", "#liq-comision-fact-comp-pct") / 100;
  const consigneeCommission = facturado * percentValue("#liq-consignee-commission-pct") / 100;
  const consigneeAdjustment = numberValue("#liq-consignee-adjustment");
  const cashWithIvaProd = efectivoProd + (frigo ? efectivoProd * 0.105 : 0);
  const sellerAdjustmentApplied = sellerCashIsCommissionAdjustment() ? Math.min(cashWithIvaProd, comFactProd) : 0;
  const sellerCommissionToInvoice = Math.max(comFactProd - sellerAdjustmentApplied, 0);
  const comEfProd = sellerCashIsCommissionAdjustment()
    ? 0
    : cashWithIvaProd * commissionPercent("#liq-comision-efect-prod-enabled", "#liq-comision-efect-prod-pct") / 100;
  const comEfComp = efectivoComp * commissionPercent("#liq-comision-efect-comp-enabled", "#liq-comision-efect-comp-pct") / 100;
  const expenseBase = expenses.comision + expenses.fondoGarantia + expenses.controlEntrega + expenses.fondoCompGastos + expenses.otrosGastos;
  const netoGravadoProd = consigned ? Math.max(facturado - expenseBase, 0) : facturado;
  let netoLiquidacionProd = consigned
    ? netoGravadoProd + ivaProd - expenses.retIibb - expenses.retGanancias - expenses.ivaGastos
    : facturado + ivaProd;
  let netoLiquidacionComp = facturado + ivaComp + buyerExpenses.total;
  let netoTotalProd = netoLiquidacionProd + cashWithIvaProd - cashExpenseProd - comEfProd;
  let netoTotalComp = netoLiquidacionComp + efectivoComp;
  const settledByConsignee = $("#liq-consignee-settled-party") ? $("#liq-consignee-settled-party").value : "";
  if (consigned && settledByConsignee === "VENDEDOR") {
    netoLiquidacionComp = netoLiquidacionProd;
    netoTotalComp = netoTotalProd;
  }
  if (consigned && settledByConsignee === "COMPRADOR") {
    netoLiquidacionProd = netoLiquidacionComp;
    netoTotalProd = netoTotalComp;
  }
  return {
    facturado,
    ivaProd,
    ivaComp,
    efectivoProd,
    efectivoComp,
    cashWithIvaProd,
    cashExpenseProd,
    sellerCommissionBase,
    sellerAdjustmentApplied,
    sellerCommissionToInvoice,
    comFactProd,
    comFactComp,
    consigneeCommission,
    consigneeAdjustment,
    consigneeTotal: consigneeCommission + consigneeAdjustment,
    comEfProd,
    comEfComp,
    netoGravadoProd,
    buyerExpenses,
    netoLiquidacionProd,
    netoLiquidacionComp,
    netoTotalProd,
    netoTotalComp
  };
}

function automaticLiquidationFacturadoFromCashPercent() {
  const percent = Math.min(Math.max(percentValue("#liq-cash-percent"), 0), 100);
  const brutoVend = numberValue("#liq-bruto-vend");
  const frigo = isFrigorificoIvaOperation() ? getFrigorificoCalc() : null;
  const baseProd = frigo ? Number(frigo.brutoSinIva || 0) : brutoVend;
  return Math.max(baseProd * (100 - percent) / 100, 0);
}

function syncLiquidationFacturadoFromCashPercent() {
  if (String($("#liq-cash-mode")?.value || "").toUpperCase() !== "PORCENTAJE") return false;
  if (isAnticipatedOperation()) return false;
  if (document.activeElement === $("#liq-facturado")) return false;
  setMoneyInput("#liq-facturado", automaticLiquidationFacturadoFromCashPercent());
  state.liquidationFacturadoTouched = false;
  return true;
}

function liquidationCashValues(frigoCalc = null) {
  const mode = String($("#liq-cash-mode")?.value || "MONTO").toUpperCase();
  const percent = percentValue("#liq-cash-percent");
  const brutoVend = numberValue("#liq-bruto-vend");
  const brutoComp = numberValue("#liq-bruto-comp");
  const frigo = frigoCalc || (isFrigorificoIvaOperation() ? getFrigorificoCalc() : null);
  if (mode === "PORCENTAJE") {
    const baseProd = frigo ? Number(frigo.brutoSinIva || 0) : brutoVend;
    const baseComp = frigo ? Number(frigo.brutoComp || 0) : brutoComp;
    return {
      prod: Math.max(baseProd * percent / 100, 0),
      comp: Math.max(baseComp * percent / 100, 0)
    };
  }
  return {
    prod: normalizeFrigorificoCashInput(numberValue("#liq-efectivo-prod")),
    comp: frigo ? Number(frigo.efectivoComp || 0) : numberValue("#liq-efectivo-comp")
  };
}

function automaticFixedLiquidationCashValues() {
  const facturado = numberValue("#liq-facturado");
  const brutoVend = numberValue("#liq-bruto-vend");
  const brutoComp = numberValue("#liq-bruto-comp");
  const frigo = isFrigorificoIvaOperation() ? getFrigorificoCalc() : null;
  const brutoBaseProd = frigo ? Number(frigo.brutoSinIva || 0) : brutoVend;
  return {
    prod: Math.max(brutoBaseProd - facturado, 0),
    comp: frigo ? Number(frigo.efectivoComp || 0) : Math.max(brutoComp - facturado, 0)
  };
}

function syncLiquidationCashFromFacturado() {
  if (isAnticipatedOperation()) {
    setMoneyInput("#liq-efectivo-prod", 0);
    setMoneyInput("#liq-efectivo-comp", 0);
    state.liquidationCashProdTouched = false;
    state.liquidationCashCompTouched = false;
    return;
  }
  if (String($("#liq-cash-mode")?.value || "").toUpperCase() === "PORCENTAJE") {
    const values = liquidationCashValues();
    setMoneyInput("#liq-efectivo-prod", values.prod);
    setMoneyInput("#liq-efectivo-comp", values.comp);
    state.liquidationCashProdTouched = false;
    state.liquidationCashCompTouched = false;
    return;
  }
  const values = automaticFixedLiquidationCashValues();
  setMoneyInput("#liq-efectivo-prod", values.prod);
  setMoneyInput("#liq-efectivo-comp", values.comp);
  state.liquidationCashProdTouched = false;
  state.liquidationCashCompTouched = false;
}

function currentAutomaticFacturado(operation = state.currentOperation) {
  const brutoVend = sumSaleLines(operation?.saleLines || [], "importeVend");
  if (!isFrigorificoIvaOperation(operation)) return brutoVend;
  const draft = operation?.draftData || {};
  const liquidation = operation?.liquidacion || {};
  const netoFinal = Number(liquidation.netoFinalFrigorificoComp || draft.netoFinalFrigorificoComp || brutoVend || 0);
  const brutoSinIvaManual = Boolean(liquidation.brutoSinIvaFrigorificoManual || draft.brutoSinIvaFrigorificoManual);
  const brutoSinIva = brutoSinIvaManual ? Number(liquidation.brutoSinIvaFrigorificoComp || draft.brutoSinIvaFrigorificoComp || 0) : 0;
  return netoFinal ? (brutoSinIva || netoFinal / 1.105) : brutoVend;
}

function automaticLiquidationIvaValues() {
  const facturado = numberValue("#liq-facturado");
  if ($("#liq-direct-no-iva").checked) return { prod: 0, comp: 0 };
  const consigned = isConsignedOperation();
  const expenses = getSellerExpenses();
  const expenseBase = expenses.comision + expenses.fondoGarantia + expenses.controlEntrega + expenses.fondoCompGastos + expenses.otrosGastos;
  const netoGravadoProd = consigned ? Math.max(facturado - expenseBase, 0) : facturado;
  return {
    prod: netoGravadoProd * 0.105,
    comp: facturado * 0.105
  };
}

function syncAutomaticLiquidationIva(force = false) {
  const iva = automaticLiquidationIvaValues();
  if ((force || !state.liquidationIvaProdTouched) && document.activeElement !== $("#liq-iva-prod")) setMoneyInput("#liq-iva-prod", iva.prod);
  if ((force || !state.liquidationIvaCompTouched) && document.activeElement !== $("#liq-iva-comp")) setMoneyInput("#liq-iva-comp", iva.comp);
}

function normalizeFrigorificoCashInput(value, operation = state.currentOperation) {
  const parsed = Number(value || 0);
  if (!isFrigorificoIvaOperation(operation) || !parsed) return parsed;
  const calc = getFrigorificoCalc(operation);
  const expectedWithoutIva = Math.max(Number(calc.brutoSinIva || 0) - Number(calc.facturado || 0), 0);
  const expectedWithIva = expectedWithoutIva * 1.105;
  const tolerance = Math.max(2, expectedWithIva * 0.002);
  return Math.abs(parsed - expectedWithIva) <= tolerance ? expectedWithoutIva : parsed;
}

function renderLiquidationTotals() {
  syncSellerCashTreatment();
  syncCommissionToggles();
  const percentageCashMode = String($("#liq-cash-mode")?.value || "").toUpperCase() === "PORCENTAJE";
  if (percentageCashMode) syncLiquidationFacturadoFromCashPercent();
  if (percentageCashMode) syncAutomaticLiquidationIva(true);
  const calc = calculateLiquidationPreview();
  if (sellerCommissionBaseMode() !== "MANUAL" && document.activeElement !== $("#liq-comision-fact-prod-base")) {
    setMoneyInput("#liq-comision-fact-prod-base", calc.sellerCommissionBase);
  }
  if ((percentageCashMode || isFrigorificoIvaOperation()) && document.activeElement !== $("#liq-efectivo-prod")) {
    setMoneyInput("#liq-efectivo-prod", calc.efectivoProd);
  }
  if (percentageCashMode || isFrigorificoIvaOperation()) {
    setMoneyInput("#liq-efectivo-comp", calc.efectivoComp);
  }
  setMoneyInput("#liq-comision-fact-prod", calc.comFactProd);
  setMoneyInput("#liq-comision-fact-comp", calc.comFactComp);
  setMoneyInput("#liq-comision-efect-prod", calc.comEfProd);
  setMoneyInput("#liq-comision-efect-comp", calc.comEfComp);
  if ($("#liq-adjustment-commission-total")) $("#liq-adjustment-commission-total").textContent = moneyValue(calc.comFactProd);
  if ($("#liq-adjustment-price-total")) $("#liq-adjustment-price-total").textContent = moneyValue(calc.cashWithIvaProd);
  if ($("#liq-adjustment-invoice-difference")) $("#liq-adjustment-invoice-difference").textContent = moneyValue(calc.sellerCommissionToInvoice);
  if ($("#liq-cash-iva-prod")) $("#liq-cash-iva-prod").value = moneyValue(calc.cashWithIvaProd - calc.efectivoProd);
  if ($("#liq-cash-with-iva-prod")) $("#liq-cash-with-iva-prod").value = moneyValue(calc.cashWithIvaProd);
  $("#liq-consignee-commission").value = moneyValue(calc.consigneeCommission);
  $("#liq-consignee-total").value = moneyValue(calc.consigneeTotal);
  $("#liq-neto-liq-prod").textContent = moneyValue(calc.netoLiquidacionProd);
  $("#liq-neto-total-prod").textContent = moneyValue(calc.netoTotalProd);
  $("#liq-neto-liq-comp").textContent = moneyValue(calc.netoLiquidacionComp);
  $("#liq-neto-total-comp").textContent = moneyValue(calc.netoTotalComp);
  renderDueGrid(calc);
  syncLiquidationPanels();
  renderSpecialOperationPanels();
  renderReport();
}

function fillLiquidationForm(liquidacion) {
  const draft = state.currentOperation && state.currentOperation.draftData ? state.currentOperation.draftData : {};
  $("#liq-bruto-vend").value = moneyValue(liquidacion.brutoVend);
  $("#liq-bruto-comp").value = moneyValue(liquidacion.brutoComp);
  state.liquidationFacturadoTouched = Boolean(liquidacion.importeFacturadoManual);
  const facturadoValue = liquidacion.importeFacturadoManual
    ? liquidacion.importeFacturado
    : currentAutomaticFacturado();
  setMoneyInput("#liq-facturado", facturadoValue);
  $("#liq-comprobante-prod").value = liquidacion.comprobanteProd || "";
  $("#liq-comprobante-comp").value = liquidacion.comprobanteComp || "";
  state.liquidationIvaProdTouched = Boolean(liquidacion.ivaProdManual);
  state.liquidationIvaCompTouched = Boolean(liquidacion.ivaCompManual);
  const autoIva = automaticLiquidationIvaValues();
  setMoneyInput("#liq-iva-prod", liquidacion.ivaProdManual ? liquidacion.ivaProd : autoIva.prod);
  setMoneyInput("#liq-iva-comp", liquidacion.ivaCompManual ? liquidacion.ivaComp : autoIva.comp);
  setMoneyInput("#frigo-neto-final", liquidacion.netoFinalFrigorificoComp || draft.netoFinalFrigorificoComp || liquidacion.brutoVend);
  const storedBrutoSinIvaFrigo = Number(liquidacion.brutoSinIvaFrigorificoComp || draft.brutoSinIvaFrigorificoComp || 0);
  const netoFinalFrigo = Number(liquidacion.netoFinalFrigorificoComp || draft.netoFinalFrigorificoComp || liquidacion.brutoVend || 0);
  state.frigoBrutoSinIvaTouched = Boolean(liquidacion.brutoSinIvaFrigorificoManual || draft.brutoSinIvaFrigorificoManual);
  setMoneyInput("#frigo-bruto-sin-iva", storedBrutoSinIvaFrigo || (netoFinalFrigo ? netoFinalFrigo / 1.105 : 0));
  $("#liq-cash-mode").value = liquidacion.efectivoModo || draft.efectivoModo || "MONTO";
  $("#liq-cash-percent").value = liquidacion.efectivoPorc || draft.efectivoPorc || "";
  $("#liq-cash-prod-treatment").value = liquidacion.efectivoProdTratamiento || draft.efectivoProdTratamiento || "EFECTIVO";
  const storedSellerCommissionBaseMode = liquidacion.comisionFacturadoProdBaseModo || draft.comisionFacturadoProdBaseModo;
  $("#liq-comision-fact-prod-base-mode").value = storedSellerCommissionBaseMode
    || (sellerCashIsCommissionAdjustment() ? "BRUTO_VENDEDOR" : "FACTURADO");
  setMoneyInput("#liq-comision-fact-prod-base", liquidacion.comisionFacturadoProdBase || draft.comisionFacturadoProdBase || 0);
  const automaticCash = automaticFixedLiquidationCashValues();
  const storedCashProd = normalizeFrigorificoCashInput(liquidacion.efectivoProd);
  const storedCashComp = isFrigorificoIvaOperation() ? getFrigorificoCalc().efectivoComp : Number(liquidacion.efectivoComp || 0);
  const hasCashProdManualFlag = Object.prototype.hasOwnProperty.call(liquidacion, "efectivoProdManual");
  const hasCashCompManualFlag = Object.prototype.hasOwnProperty.call(liquidacion, "efectivoCompManual");
  const cashManualVersion = Number(liquidacion.efectivoManualVersion || 0);
  const legacyZeroCashProd = cashManualVersion < 1 && Math.abs(storedCashProd) <= 0.01 && automaticCash.prod > 0.01;
  const legacyZeroCashComp = cashManualVersion < 1 && Math.abs(storedCashComp) <= 0.01 && automaticCash.comp > 0.01;
  state.liquidationCashProdTouched = legacyZeroCashProd ? false : hasCashProdManualFlag
    ? Boolean(liquidacion.efectivoProdManual)
    : Math.abs(storedCashProd) > 0.01 && Math.abs(storedCashProd - automaticCash.prod) > 0.01;
  state.liquidationCashCompTouched = legacyZeroCashComp ? false : hasCashCompManualFlag
    ? Boolean(liquidacion.efectivoCompManual)
    : Math.abs(storedCashComp) > 0.01 && Math.abs(storedCashComp - automaticCash.comp) > 0.01;
  const percentageCashMode = String($("#liq-cash-mode").value || "").toUpperCase() === "PORCENTAJE";
  setMoneyInput("#liq-efectivo-prod", !percentageCashMode && !state.liquidationCashProdTouched ? automaticCash.prod : storedCashProd);
  setMoneyInput("#liq-efectivo-comp", !percentageCashMode && !state.liquidationCashCompTouched ? automaticCash.comp : storedCashComp);
  setMoneyInput("#liq-comision-fact-prod", liquidacion.comisionFacturadoProd);
  setMoneyInput("#liq-comision-fact-comp", liquidacion.comisionFacturadoComp);
  setMoneyInput("#liq-comision-efect-prod", liquidacion.comisionEfectivoProd);
  setMoneyInput("#liq-comision-efect-comp", liquidacion.comisionEfectivoComp);
  $("#liq-consignee-settled-party").value = liquidacion.liquidacionConsignatariaA || draft.liquidacionConsignatariaA || "VENDEDOR";
  $("#liq-plan-fact-prod").value = liquidacion.planFacturadoProd || draft.planFacturadoProd || "30";
  $("#liq-plan-fact-comp").value = liquidacion.planFacturadoComp || draft.planFacturadoComp || "30";
  $("#liq-plan-cash-prod").value = liquidacion.planEfectivoProd || draft.planEfectivoProd || "0";
  $("#liq-plan-cash-comp").value = liquidacion.planEfectivoComp || draft.planEfectivoComp || "0";
  $("#liq-direct-no-iva").checked = Boolean(liquidacion.ivaDirectaSinIva || draft.ivaDirectaSinIva);
  $("#liq-comision-fact-prod-pct").value = liquidacion.comisionFacturadoProdPct ?? draft.comisionProd ?? 0;
  $("#liq-comision-fact-comp-pct").value = liquidacion.comisionFacturadoCompPct ?? draft.comisionComp ?? 0;
  $("#liq-comision-efect-prod-pct").value = liquidacion.comisionEfectivoProdPct ?? draft.comisionEfectivoProd ?? 0;
  $("#liq-comision-efect-comp-pct").value = liquidacion.comisionEfectivoCompPct ?? draft.comisionEfectivoComp ?? 0;
  const resolveCommissionFlag = (flag, fallback) => flag !== undefined && flag !== null ? Boolean(flag) : Boolean(fallback);
  $("#liq-comision-fact-prod-enabled").checked = Boolean(
    resolveCommissionFlag(
      liquidacion.aplicaComisionFacturadoProd ?? draft.aplicaComisionFacturadoProd,
      Number(liquidacion.comisionFacturadoProd || 0) || Number(liquidacion.comisionFacturadoProdPct || draft.comisionProd || 0)
    )
  );
  $("#liq-comision-fact-comp-enabled").checked = Boolean(
    resolveCommissionFlag(
      liquidacion.aplicaComisionFacturadoComp ?? draft.aplicaComisionFacturadoComp,
      Number(liquidacion.comisionFacturadoComp || 0) || Number(liquidacion.comisionFacturadoCompPct || draft.comisionComp || 0)
    )
  );
  $("#liq-comision-efect-prod-enabled").checked = Boolean(
    resolveCommissionFlag(
      liquidacion.aplicaComisionEfectivoProd ?? draft.aplicaComisionEfectivoProd,
      Number(liquidacion.comisionEfectivoProd || 0) || Number(liquidacion.comisionEfectivoProdPct || draft.comisionEfectivoProd || 0)
    )
  );
  $("#liq-comision-efect-comp-enabled").checked = Boolean(
    resolveCommissionFlag(
      liquidacion.aplicaComisionEfectivoComp ?? draft.aplicaComisionEfectivoComp,
      Number(liquidacion.comisionEfectivoComp || 0) || Number(liquidacion.comisionEfectivoCompPct || draft.comisionEfectivoComp || 0)
    )
  );
  setMoneyInput("#liq-exp-comision-prod", liquidacion.comisionDetalleProd ?? draft.comisionDetalleProd);
  setMoneyInput("#liq-exp-fondo-gtia-prod", liquidacion.fondoGarantiaProd ?? draft.fondoGarantiaProd);
  setMoneyInput("#liq-exp-control-prod", liquidacion.controlEntregaProd ?? draft.controlEntregaProd);
  setMoneyInput("#liq-exp-fondo-comp-prod", liquidacion.fondoCompGastosProd ?? draft.fondoCompGastosProd);
  setMoneyInput("#liq-exp-iibb-prod", liquidacion.retIibbProd ?? draft.retIibbProd);
  setMoneyInput("#liq-exp-ganancias-prod", liquidacion.retGananciasProd ?? draft.retGananciasProd);
  setMoneyInput("#liq-exp-otros-prod", liquidacion.otrosGastosProd ?? draft.otrosGastosProd);
  setMoneyInput("#liq-exp-iva-gastos-prod", liquidacion.ivaGastosProd ?? draft.ivaGastosProd);
  $("#liq-exp-observ-prod").value = liquidacion.observGastosProd || draft.observGastosProd || "";
  setMoneyInput("#liq-exp-procesamiento-comp", liquidacion.gastoProcesamientoComp ?? draft.gastoProcesamientoComp ?? liquidacion.gastoGuiasDteComp ?? draft.gastoGuiasDteComp);
  setMoneyInput("#liq-exp-otros-1-comp", liquidacion.otrosGastosComp1 ?? draft.otrosGastosComp1 ?? liquidacion.gastoFleteComp ?? draft.gastoFleteComp);
  setMoneyInput("#liq-exp-otros-2-comp", liquidacion.otrosGastosComp2 ?? draft.otrosGastosComp2 ?? liquidacion.gastoPesadaComp ?? draft.gastoPesadaComp);
  $("#liq-exp-observ-comp").value = liquidacion.observGastosComp || draft.observGastosComp || "";
  $("#liq-cash-exp-concept-prod").value = liquidacion.conceptoGastoEfectivoProd || draft.conceptoGastoEfectivoProd || "";
  setMoneyInput("#liq-cash-exp-prod", liquidacion.gastoEfectivoProd ?? draft.gastoEfectivoProd);
  $("#liq-consignee-commission-pct").value = liquidacion.porcComisionConsignataria ?? draft.porcComisionConsignataria ?? 0;
  $("#liq-consignee-adjustment-concept").value = liquidacion.conceptoAjusteConsignataria || draft.conceptoAjusteConsignataria || "";
  setMoneyInput("#liq-consignee-adjustment", liquidacion.ajusteConsignataria ?? draft.ajusteConsignataria);
  $("#liq-direct-notes").value = liquidacion.detalleLiquidacionDirectaProd || draft.detalleLiquidacionDirectaProd || "";
  $("#liq-different-buyer-receipt").checked = Boolean(liquidacion.comprobanteCompDiferente || draft.comprobanteCompDiferente);
  $("#liq-observaciones").value = liquidacion.observaciones || "";
  $("#liq-observaciones-prod").value = liquidacion.observacionesProd || draft.observacionesProd || "";
  $("#liq-observaciones-comp").value = liquidacion.observacionesComp || draft.observacionesComp || "";
  renderLiquidationDetail(liquidacion.detalleLiquidar || []);
  renderLiquidationTotals();
  renderReport();
}

function isFrigorificoIvaOperation(operation = state.currentOperation) {
  const draft = operation && operation.draftData ? operation.draftData : {};
  const liquidation = operation && operation.liquidacion ? operation.liquidacion : {};
  return String(draft.calculoFrigorificoComp || liquidation.calculoFrigorificoComp || "").toUpperCase() === "SI";
}

function sellerIvaIncludedTitle(operation, otherTitle) {
  const destination = normalizeSearch(operation?.destino || operation?.draftData?.destino || "");
  return destination.includes("invernada") ? "Calculo vendedor con IVA incluido" : otherTitle;
}

function isAnticipatedOperation(operation = state.currentOperation) {
  const type = String((operation && operation.tipo) || "").toUpperCase();
  const draft = operation && operation.draftData ? operation.draftData : {};
  const liquidation = operation && operation.liquidacion ? operation.liquidacion : {};
  return Boolean((operation && operation.ventaAnticipada) || draft.ventaAnticipada)
    || type.includes("ANTICIPADA")
    || String(liquidation.tipoLiquidacion || "").toUpperCase().includes("ANTICIPADA");
}

function operationTypeLabel(operation) {
  const type = String((operation && operation.tipo) || "DIRECTA").toUpperCase();
  const intervention = type.includes("ANTICIPADA")
    ? ((operation && operation.consignataria) || (operation && operation.draftData && operation.draftData.consignataria) ? "CONSIGNADA" : "DIRECTA")
    : type;
  return `${intervention}${isAnticipatedOperation(operation) ? " - ANTICIPADA" : ""}`;
}

function getFrigorificoCalc(operation = state.currentOperation) {
  const draft = operation && operation.draftData ? operation.draftData : {};
  const liquidation = operation && operation.liquidacion ? operation.liquidacion : {};
  const brutoVend = Number(liquidation.brutoVend || sumSaleLines(operation && operation.saleLines, "importeVend"));
  const brutoComp = numberValue("#liq-bruto-comp") || Number(liquidation.brutoComp || sumSaleLines(operation && operation.saleLines, "importeComp") || brutoVend);
  const facturado = numberValue("#liq-facturado") || Number(liquidation.importeFacturado || 0);
  const netoFinal = optionalInputNumber("#frigo-neto-final", parseMoneyInput(draft.netoFinalFrigorificoComp || liquidation.netoFinalFrigorifico || brutoVend));
  const brutoSinIvaAuto = netoFinal > 0 ? netoFinal / 1.105 : 0;
  const brutoSinIvaManual = Boolean(liquidation.brutoSinIvaFrigorificoManual || draft.brutoSinIvaFrigorificoManual || state.frigoBrutoSinIvaTouched);
  const storedBrutoSinIva = brutoSinIvaManual
    ? parseMoneyInput(liquidation.brutoSinIvaFrigorificoComp || draft.brutoSinIvaFrigorificoComp || 0)
    : 0;
  const brutoSinIva = state.frigoBrutoSinIvaTouched
    ? optionalInputNumber("#frigo-bruto-sin-iva", storedBrutoSinIva || brutoSinIvaAuto)
    : (storedBrutoSinIva || brutoSinIvaAuto);
  const efectivoSinIva = Math.max(brutoSinIva - facturado, 0);
  const ivaLiquidacion = facturado * 0.105;
  const ivaComprador = ivaLiquidacion;
  const ivaEfectivo = efectivoSinIva * 0.105;
  const efectivoConIva = efectivoSinIva + ivaEfectivo;
  const facturadoConIvaComp = facturado + ivaComprador;
  const efectivoComp = Math.max(brutoComp - facturadoConIvaComp, 0);

  return {
    netoFinal,
    brutoSinIva,
    brutoSinIvaAuto,
    brutoComp,
    facturado,
    ivaLiquidacion,
    ivaComprador,
    efectivoSinIva,
    ivaEfectivo,
    efectivoConIva,
    facturadoConIvaComp,
    efectivoComp,
    totalControlComp: facturadoConIvaComp + efectivoComp,
    totalControl: netoFinal
  };
}

function renderSpecialOperationPanels() {
  const operation = state.currentOperation;
  const frigoBox = $("#frigo-special-box");
  const anticipatedBox = $("#anticipada-special-box");
  if (!operation) {
    frigoBox.hidden = true;
    anticipatedBox.hidden = true;
    return;
  }

  const isFrigo = isFrigorificoIvaOperation(operation);
  frigoBox.hidden = !isFrigo;
  if (isFrigo) {
    $("#seller-iva-included-title").textContent = sellerIvaIncludedTitle(operation, "Calculo vendedor por venta a frigorifico con IVA incluido");
    const calc = getFrigorificoCalc(operation);
    if (document.activeElement !== $("#frigo-neto-final")) setMoneyInput("#frigo-neto-final", calc.netoFinal);
    if (document.activeElement !== $("#frigo-bruto-sin-iva")) setMoneyInput("#frigo-bruto-sin-iva", calc.brutoSinIva);
    $("#frigo-bruto-liquidado").textContent = moneyValue(calc.facturado);
    $("#frigo-iva-liquidacion").textContent = moneyValue(calc.ivaLiquidacion);
    $("#frigo-efectivo-sin-iva").textContent = moneyValue(calc.efectivoSinIva);
    $("#frigo-iva-efectivo").textContent = moneyValue(calc.ivaEfectivo);
    $("#frigo-efectivo-con-iva").textContent = moneyValue(calc.efectivoConIva);
    $("#frigo-total-control").textContent = moneyValue(calc.totalControl);
    if ($("#frigo-buyer-calc-box")) {
      $("#frigo-buyer-calc-box").hidden = false;
      $("#frigo-comp-total").textContent = moneyValue(calc.brutoComp);
      $("#frigo-comp-facturado-iva").textContent = moneyValue(calc.facturadoConIvaComp);
      $("#frigo-comp-efectivo").textContent = moneyValue(calc.efectivoComp);
      $("#frigo-comp-control").textContent = moneyValue(calc.totalControlComp);
    }
  }
  if (!isFrigo && $("#frigo-buyer-calc-box")) $("#frigo-buyer-calc-box").hidden = true;

  const anticipated = isAnticipatedOperation(operation);
  anticipatedBox.hidden = !anticipated;
  if (anticipated) {
    const facturado = numberValue("#liq-facturado");
    const brutoVend = numberValue("#liq-bruto-vend");
    const brutoComp = numberValue("#liq-bruto-comp");
    const pendingVend = Math.max(brutoVend - facturado, 0);
    const pendingComp = Math.max(brutoComp - facturado, 0);
    if ($("#anticipada-liquidado")) $("#anticipada-liquidado").textContent = moneyValue(facturado);
    if ($("#anticipada-pendiente-vend")) $("#anticipada-pendiente-vend").textContent = moneyValue(pendingVend);
    if ($("#anticipada-pendiente-comp")) $("#anticipada-pendiente-comp").textContent = moneyValue(pendingComp);
  }
}

function buildDetailFromSaleLines() {
  const operation = state.currentOperation || {};
  const lines = operation.saleLines || [];
  const facturado = numberValue("#liq-facturado");
  const total = lines.reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
  return lines.map((line) => {
    const cantidad = Number(line.cabezas || 0);
    const factor = total > 0 ? Number(line.importeVend || 0) / total : 0;
    const importeNeto = facturado > 0 ? facturado * factor : Number(line.importeVend || 0);
    const precioCabeza = cantidad > 0 ? importeNeto / cantidad : 0;
    return {
      cantidad,
      categoria: line.categoria,
      precioCabeza,
      importeNeto,
      iva: $("#liq-direct-no-iva").checked ? 0 : importeNeto * 0.105,
      importeBruto: $("#liq-direct-no-iva").checked ? importeNeto : importeNeto * 1.105
    };
  });
}

function renderLiquidationDetail(detail) {
  const rows = detail.length ? detail : buildDetailFromSaleLines();
  $("#liq-detail-body").innerHTML = rows.length
    ? rows.map((item) => `
        <tr>
          <td><input class="liq-detail-input" data-detail-field="cantidad" type="number" step="1" value="${Number(item.cantidad || 0)}"></td>
          <td><input class="liq-detail-input" data-detail-field="categoria" value="${escapeHtml(item.categoria || "")}"></td>
          <td><input class="liq-detail-input money-input" data-detail-field="precioCabeza" inputmode="decimal" value="${escapeHtml(moneyValue(item.precioCabeza || 0))}"></td>
          <td><input class="liq-detail-input money-input" data-detail-field="importeNeto" inputmode="decimal" value="${escapeHtml(moneyValue(item.importeNeto || 0))}"></td>
          <td><input class="liq-detail-input money-input" data-detail-field="iva" inputmode="decimal" value="${escapeHtml(moneyValue(item.iva || 0))}"></td>
          <td data-detail-total>${moneyValue(item.importeBruto || Number(item.importeNeto || 0) + Number(item.iva || 0))}</td>
          <td class="actions-cell"><button type="button" class="small-button" data-liq-detail-copy>Duplicar</button> <button type="button" class="small-button danger-button" data-liq-detail-remove>Eliminar</button></td>
        </tr>
      `).join("")
    : `<tr><td colspan="7">Sin detalle para liquidar.</td></tr>`;
}

function liquidationDetailRowValues(row) {
  const get = (field) => {
    const input = row?.querySelector(`[data-detail-field="${field}"]`);
    return input ? input.value : "";
  };
  const importeNeto = parseMoneyInput(get("importeNeto"));
  const iva = parseMoneyInput(get("iva"));
  return {
    cantidad: Number(get("cantidad") || 0),
    categoria: get("categoria"),
    precioCabeza: parseMoneyInput(get("precioCabeza")),
    importeNeto,
    iva,
    importeBruto: importeNeto + iva
  };
}

function appendLiquidationDetailLine(source = {}) {
  const rows = collectLiquidationDetail();
  rows.push({
    cantidad: Number(source.cantidad || 0),
    categoria: source.categoria || "",
    precioCabeza: Number(source.precioCabeza || 0),
    importeNeto: Number(source.importeNeto || 0),
    iva: Number(source.iva || 0),
    importeBruto: Number(source.importeBruto || Number(source.importeNeto || 0) + Number(source.iva || 0))
  });
  renderLiquidationDetail(rows);
  const lastRow = $("#liq-detail-body tr:last-child");
  lastRow?.querySelector('[data-detail-field="categoria"]')?.focus();
  renderReport();
}

function recalculateLiquidationDetailRow(input) {
  const row = input.closest("tr");
  if (!row) return;
  const getInput = (field) => row.querySelector(`[data-detail-field="${field}"]`);
  const cantidadInput = getInput("cantidad");
  const precioInput = getInput("precioCabeza");
  const netoInput = getInput("importeNeto");
  const ivaInput = getInput("iva");
  const cantidad = Number(cantidadInput.value || 0);
  let precioCabeza = parseMoneyInput(precioInput.value);
  let importeNeto = parseMoneyInput(netoInput.value);
  let iva = parseMoneyInput(ivaInput.value);
  const field = input.dataset.detailField;

  if (field === "cantidad" || field === "precioCabeza") {
    importeNeto = cantidad * precioCabeza;
    iva = $("#liq-direct-no-iva").checked ? 0 : importeNeto * 0.105;
  } else if (field === "importeNeto") {
    precioCabeza = cantidad ? importeNeto / cantidad : 0;
    iva = $("#liq-direct-no-iva").checked ? 0 : importeNeto * 0.105;
  }

  setMoneyInputValue(precioInput, precioCabeza);
  setMoneyInputValue(netoInput, importeNeto);
  setMoneyInputValue(ivaInput, iva);
  row.querySelector("[data-detail-total]").textContent = moneyValue(importeNeto + iva);
  renderReport();
}

function setMoneyInputValue(input, value) {
  input.value = moneyValue(parseMoneyInput(value));
}

function collectLiquidationDetail() {
  return Array.from($("#liq-detail-body").querySelectorAll("tr"))
    .map((row) => liquidationDetailRowValues(row))
    .filter((item) => item.categoria || item.cantidad || item.importeNeto);
}

function setOperationModeNew() {
  $("#operation-form-title").textContent = "Cargar nueva operacion";
  $("#operation-form-subtitle").textContent = "Use este formulario para iniciar una operacion nueva.";
  $("#operation-new").hidden = true;
}

function showOperationWorkspace() {
  $("#operation-layout").classList.remove("history-mode");
  $("#operation-layout").classList.add("workspace-mode");
  $("#operation-history-wrap").hidden = true;
}

function showOperationHistory() {
  closeSuggestions();
  $("#operation-layout").classList.remove("workspace-mode");
  $("#operation-layout").classList.add("history-mode");
  $("#operation-history-wrap").hidden = false;
}

function setOperationModeExisting(operation) {
  $("#operation-form-title").textContent = `Operacion ${operation.id}`;
  $("#operation-form-subtitle").textContent = state.operationReadOnly
    ? "Carga original conservada como registro comercial. Consulta habilitada sin posibilidad de modificar."
    : "Operacion cargada o pendiente. Puede revisar datos y continuar venta, liquidacion o reporte.";
  $("#operation-new").hidden = false;
}

function isDerivedOperation(operation) {
  return String(operation?.estado || "").trim().toUpperCase() === "DERIVADA_EXTERNO";
}

function applyOperationReadOnlyMode(readOnly) {
  state.operationReadOnly = Boolean(readOnly);
  $("#operation-layout").classList.toggle("operation-readonly", state.operationReadOnly);
  $("#operation-readonly-banner").hidden = !state.operationReadOnly;
  const controls = $all("#operation-form input, #operation-form select, #operation-form textarea, #operation-form button, #sale-panel input, #sale-panel select, #sale-panel textarea, #sale-panel button, #liquidation-form input, #liquidation-form select, #liquidation-form textarea, #liquidation-form button");
  controls.forEach((control) => {
    if (control.id === "operation-new" || control.matches("[data-operation-step]")) return;
    control.disabled = state.operationReadOnly;
  });
}

function setOperationStep(step) {
  const selected = Boolean(state.selectedOperationId);
  const nextStep = selected ? step : "operation";
  state.operationStep = nextStep;
  $("#operation-workflow-empty").hidden = selected;
  $("#operation-workflow-steps").hidden = !selected;
  $("#sale-panel").hidden = !selected || nextStep !== "sale";
  $("#liquidation-panel").hidden = !selected || nextStep !== "liquidation";
  $("#report-panel").hidden = !selected || nextStep !== "report";
  if (nextStep !== "report") state.reportMode = "auto";
  $all("[data-operation-step]").forEach((button) => {
    button.classList.toggle("active", button.dataset.operationStep === nextStep);
  });
  if (selected && nextStep === "report") {
    renderReport();
    refreshOperationForReport();
  }
}

async function refreshOperationForReport() {
  if (!state.selectedOperationId || state.reportRefreshInFlight) return;
  const operationId = state.selectedOperationId;
  state.reportRefreshInFlight = true;
  try {
    const response = await fetchJson(`/api/operaciones/${encodeURIComponent(operationId)}`);
    if (state.selectedOperationId !== operationId || state.operationStep !== "report") return;
    state.currentOperation = {
      ...(state.currentOperation || {}),
      ...(response.item || {})
    };
    renderSaleLines(state.currentOperation.saleLines || []);
    renderReport();
  } catch (error) {
    console.warn("No se pudo refrescar la operacion para el reporte", error);
  } finally {
    state.reportRefreshInFlight = false;
  }
}

async function openSale(operationId, step = "sale") {
  showOperationWorkspace();
  resetPartialBillingEditor();
  const response = await fetchJson(`/api/operaciones/${encodeURIComponent(operationId)}`);
  const operation = response.item;
  state.currentOperation = operation;
  state.selectedOperationId = operationId;
  applyOperationReadOnlyMode(isDerivedOperation(operation));
  await fillOperationForm(operation);
  setOperationModeExisting(operation);
  $("#sale-operation-label").textContent = `${operation.id} - ${operation.vendedor || ""} / ${operation.comprador || operation.consignataria || ""}`;
  renderSaleLines(operation.saleLines || []);
  if ($("#partial-date") && !$("#partial-date").value) $("#partial-date").value = new Date().toISOString().slice(0, 10);
  if ($("#partial-due") && !$("#partial-due").value) $("#partial-due").value = $("#partial-date")?.value || new Date().toISOString().slice(0, 10);
  $("#category-admin-panel").hidden = false;
  $("#category-admin-toggle").textContent = "Cerrar listado";
  renderCategoryAdmin();
  fillLiquidationForm(operation.liquidacion || {});
  renderReport();
  setOperationStep(state.operationReadOnly ? "sale" : step);
  syncSaleMode();
  renderSalePreview();
  applyOperationReadOnlyMode(state.operationReadOnly);
  setSaleMessage("");
  setLiquidationMessage("");
}

async function fillOperationForm(operation) {
  $("#operation-id").value = operation.id || "";
  $("#operation-date").value = dateToInput(operation.fecha);
  $("#operation-load-date").value = dateToInput((operation.draftData && operation.draftData.fechaCarga) || operation.fecha);
  const storedType = String(operation.tipo || "DIRECTA").toUpperCase();
  $("#operation-type").value = storedType.includes("ANTICIPADA")
    ? (operation.consignataria ? "CONSIGNADA" : "DIRECTA")
    : storedType;
  $("#operation-anticipated").checked = isAnticipatedOperation(operation);
  $("#operation-destination").value = operation.destino || "INVERNADA";
  $("#operation-frigo-mode").value = operation.draftData && operation.draftData.calculoFrigorificoComp === "SI" ? "SI" : "NO";
  $("#operation-dte").value = operation.dte || "";
  $("#operation-conditions").value = operation.condiciones || (operation.draftData && operation.draftData.condicionesOperacion) || "";

  const vendedor = findClientByName(operation.vendedor);
  const comprador = findClientByName(operation.comprador);
  const consignataria = findClientByName(operation.consignataria);

  $("#operation-seller-name").value = operation.vendedor || "";
  $("#operation-seller-id").value = vendedor ? vendedor.id : "";
  $("#operation-seller-name").dataset.clientId = vendedor ? vendedor.id : "";
  $("#operation-buyer-name").value = operation.comprador || "";
  $("#operation-buyer-id").value = comprador ? comprador.id : "";
  $("#operation-buyer-name").dataset.clientId = comprador ? comprador.id : "";
  $("#operation-consignee-name").value = operation.consignataria || "";
  $("#operation-consignee-id").value = consignataria ? consignataria.id : "";
  $("#operation-consignee-name").dataset.clientId = consignataria ? consignataria.id : "";

  if (vendedor) {
    const est = await fetchJson(`/api/clientes/${encodeURIComponent(vendedor.id)}/establecimientos`);
    setSelectOptions("#operation-renspa-origin-select", est.items || [], "Elegir RENSPA origen");
  }
  if (comprador) {
    const est = await fetchJson(`/api/clientes/${encodeURIComponent(comprador.id)}/establecimientos`);
    setSelectOptions("#operation-renspa-destination-select", est.items || [], "Elegir RENSPA destino");
  }
  $("#operation-renspa-origin-select").value = operation.renspaOrigen || "";
  $("#operation-renspa-destination-select").value = operation.renspaDestino || "";
  $("#operation-renspa-origin-manual").value = operation.renspaOrigen && $("#operation-renspa-origin-select").value !== operation.renspaOrigen ? operation.renspaOrigen : "";
  $("#operation-renspa-destination-manual").value = operation.renspaDestino && $("#operation-renspa-destination-select").value !== operation.renspaDestino ? operation.renspaDestino : "";
  $("#operation-save-renspa-origin").checked = false;
  $("#operation-save-renspa-destination").checked = false;
  syncOperationType();
  setOperationMessage(`Operacion ${operation.id} abierta.`);
}

function resetOperationForm() {
  showOperationWorkspace();
  closeSuggestions();
  $("#operation-form").reset();
  ["#operation-seller-name", "#operation-buyer-name", "#operation-consignee-name"].forEach((selector) => {
    $(selector).dataset.clientId = "";
  });
  $("#sale-form").reset();
  $("#liquidation-form").reset();
  $("#operation-id").value = "";
  state.selectedOperationId = "";
  state.currentOperation = null;
  applyOperationReadOnlyMode(false);
  state.editingSaleLineId = "";
  resetPartialBillingEditor();
  $("#sale-panel").hidden = true;
  $("#liquidation-panel").hidden = true;
  $("#report-panel").hidden = true;
  $("#sale-operation-label").textContent = "";
  $("#sale-category-suggestions").hidden = true;
  $("#sale-category-suggestions").innerHTML = "";
  $("#report-sheet").innerHTML = "";
  $("#sale-desbaste-vend").value = "0";
  $("#sale-desbaste-comp").value = "0";
  setSaleLineSaveText("Agregar linea");
  $("#sale-line-cancel-edit").hidden = true;
  syncSaleMode();
  setSelectOptions("#operation-renspa-origin-select", [], "Elegir RENSPA origen");
  setSelectOptions("#operation-renspa-destination-select", [], "Elegir RENSPA destino");
  renderSaleLines([]);
  renderLiquidationDetail([]);
  renderLiquidationTotals();
  $("#operation-date").value = new Date().toISOString().slice(0, 10);
  $("#operation-load-date").value = $("#operation-date").value;
  syncOperationType();
  syncBuyerDiff();
  setOperationModeNew();
  setOperationStep("operation");
  setOperationMessage("");
  setSaleMessage("");
  setLiquidationMessage("");
}

function renderPartySuggestions(inputId, suggestionsId, hiddenId) {
  const node = $(suggestionsId);
  $(hiddenId).value = "";
  $(inputId).dataset.clientId = "";
  const query = $(inputId).value;
  if (query.length < 3) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }
  const matches = state.clientes
    .filter((client) => matchesClientLookup(client, query))
    .slice(0, 6);

  node.hidden = false;
  node.innerHTML = matches.length
    ? matches.map((client) => `
        <div class="suggestion-row">
          <div>
            <strong>${escapeHtml(client.nombre)}</strong>
            <span>${escapeHtml(client.cuit || "Sin CUIT")} - ${escapeHtml(client.tipo || "Cliente")}</span>
          </div>
          <button type="button" class="small-button" data-pick-client="${escapeHtml(client.id)}" data-input="${escapeHtml(inputId)}" data-hidden="${escapeHtml(hiddenId)}">Elegir</button>
        </div>
      `).join("")
    : `<div class="suggestion-empty">No aparece un cliente existente con ese nombre.</div>`;
}

function setSelectOptions(selectId, items, placeholder) {
  const select = $(selectId);
  select.innerHTML = `<option value="">${escapeHtml(placeholder)}</option>` + items
    .map((item) => `<option value="${escapeHtml(item.renspa)}">${escapeHtml(item.renspa)} - ${escapeHtml(item.nombre || "Establecimiento")}</option>`)
    .join("");
}

async function pickOperationClient(clientId, inputSelector, hiddenSelector) {
  const client = state.clientes.find((item) => String(item.id) === String(clientId));
  if (!client) return;
  $(inputSelector).value = client.nombre;
  $(hiddenSelector).value = client.id;
  $(inputSelector).dataset.clientId = client.id;
  closeSuggestions();

  const establishments = await fetchJson(`/api/clientes/${encodeURIComponent(client.id)}/establecimientos`);
  if (hiddenSelector === "#operation-seller-id") {
    setSelectOptions("#operation-renspa-origin-select", establishments.items || [], "Elegir RENSPA origen");
  }
  if (hiddenSelector === "#operation-buyer-id") {
    setSelectOptions("#operation-renspa-destination-select", establishments.items || [], "Elegir RENSPA destino");
  }
  $(hiddenSelector).value = client.id;
}

function syncOperationType() {
  const type = $("#operation-type").value;
  const isDirect = type === "DIRECTA";
  $("#operation-consignee-block").hidden = isDirect;
  $("#operation-consignee-name").disabled = isDirect;
  if (isDirect) {
    $("#operation-consignee-id").value = "";
    $("#operation-consignee-name").value = "";
    $("#operation-consignee-suggestions").hidden = true;
  }
}

async function saveOperation(event) {
  event.preventDefault();
  if (state.operationReadOnly) {
    setOperationMessage("Esta operacion derivada se conserva como registro comercial y no se puede modificar.", "error");
    return;
  }
  setOperationMessage("Guardando borrador...");
  const originManual = $("#operation-renspa-origin-manual").value.trim();
  const destinationManual = $("#operation-renspa-destination-manual").value.trim();
  const payload = {
    id: $("#operation-id").value,
    fecha: $("#operation-date").value,
    fechaCarga: $("#operation-load-date").value,
    tipo: $("#operation-type").value,
    ventaAnticipada: $("#operation-anticipated").checked,
    destino: $("#operation-destination").value,
    vendedorId: $("#operation-seller-id").value || $("#operation-seller-name").dataset.clientId || "",
    compradorId: $("#operation-buyer-id").value || $("#operation-buyer-name").dataset.clientId || "",
    consignatariaId: $("#operation-consignee-id").value || $("#operation-consignee-name").dataset.clientId || "",
    calculoFrigorificoComp: $("#operation-frigo-mode").value,
    renspaOrigen: originManual || $("#operation-renspa-origin-select").value,
    renspaDestino: destinationManual || $("#operation-renspa-destination-select").value,
    establecimientoOrigen: "Carga manual",
    establecimientoDestino: "Carga manual",
    guardarRenspaOrigen: $("#operation-save-renspa-origin").checked && Boolean(originManual),
    guardarRenspaDestino: $("#operation-save-renspa-destination").checked && Boolean(destinationManual),
    dte: $("#operation-dte").value,
    condiciones: $("#operation-conditions").value
  };

  try {
    const saved = await fetchJson("/api/operaciones", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    const operaciones = await fetchJson("/api/operaciones");
    state.operaciones = operaciones.items || [];
    renderOperaciones();
    renderMetrics();
    await openSale(saved.item.id, "sale");
    setOperationMessage(`Borrador ${saved.item.id} guardado correctamente.`, "ok");
  } catch (error) {
    setOperationMessage(error.message, "error");
  }
}

function syncBuyerDiff() {
  if (isFaenaSaleOperation()) {
    syncSaleMode();
    renderSalePreview();
    return;
  }
  const enabled = $("#sale-buyer-different").checked;
  $("#sale-buyer-diff").hidden = !enabled;
  $("#sale-buyer-correction").hidden = !enabled;
  renderSalePreview();
}

function resetSaleLineForm() {
  state.editingSaleLineId = "";
  $("#sale-form").reset();
  setSaleLineSaveText("Agregar linea");
  $("#sale-line-cancel-edit").hidden = true;
  $("#sale-category-suggestions").hidden = true;
  $("#sale-category-suggestions").innerHTML = "";
  $("#sale-desbaste-vend").value = "0";
  $("#sale-desbaste-comp").value = "0";
  syncSaleMode();
  syncBuyerDiff();
  renderSalePreview();
}

function fillSaleLineForm(line) {
  state.editingSaleLineId = line.id;
  $("#sale-category").value = line.categoria || "";
  $("#sale-heads").value = line.cabezas || "";
  $("#sale-kg-bruto").value = line.kgBruto || "";
  $("#sale-desbaste-vend").value = line.desbasteVend || "0";
  $("#sale-kg-neto-vend").value = savedSaleNetKilosInput(line.kgNetoVend, line.kgNetoVendManual, line.kgBruto, line.desbasteVend);
  $("#sale-tipo-precio-vend").value = line.tipoPrecioVend || "KG";
  $("#sale-precio-vend").value = line.precioVend || "";
  $("#sale-tab-vend").value = line.tabVend || "";
  $("#sale-use-real-kg-vend").checked = Boolean(line.usarKgRealVend);
  $("#sale-kg-calc-vend").value = line.kgCalculoVend || "";
  $("#sale-prom-used-vend").value = line.promUsadoVend || "";
  $("#sale-final-price-manual-vend").value = line.precioFinalManualVend || "";
  $("#sale-amount-manual-vend").value = line.importeManualVend || "";

  $("#sale-buyer-different").checked = Boolean(line.compradorDiferente);
  $("#sale-buyer-different-faena").checked = Boolean(line.compradorDiferente);
  $("#sale-desbaste-comp").value = line.desbasteComp || "0";
  $("#sale-kg-comp").value = line.compradorDiferente
    ? savedSaleNetKilosInput(line.kgComp, line.kgCompManual, line.kgBruto, line.desbasteComp)
    : "";
  $("#sale-tipo-precio-comp").value = line.tipoPrecioComp || "KG";
  $("#sale-precio-comp").value = line.precioComp || "";
  $("#sale-tab-comp").value = line.tabComp || "";
  $("#sale-use-real-kg-comp").checked = Boolean(line.usarKgRealComp);
  $("#sale-kg-calc-comp").value = line.kgCalculoComp || "";
  $("#sale-prom-used-comp").value = line.promUsadoComp || "";
  $("#sale-final-price-manual-comp").value = line.precioFinalManualComp || "";
  $("#sale-amount-manual-comp").value = line.importeManualComp || "";

  setSaleLineSaveText("Guardar cambios");
  $("#sale-line-cancel-edit").hidden = false;
  syncSaleMode();
  syncBuyerDiff();
  renderSalePreview();
  $("#sale-form").scrollIntoView({ behavior: "smooth", block: "start" });
  setSaleMessage("Editando linea cargada. Guarde cambios o cancele.", "ok");
}

async function deleteSaleLine(lineId) {
  if (!state.selectedOperationId || !lineId) return;
  if (state.operationReadOnly) return;
  const confirmed = window.confirm("Se quitará sólo esta línea de venta. La operación queda cargada. ¿Continuar?");
  if (!confirmed) return;
  setSaleMessage("Quitando linea...");
  try {
    await fetchJson(`/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/venta-lineas/${encodeURIComponent(lineId)}`, {
      method: "DELETE"
    });
    const operaciones = await fetchJson("/api/operaciones");
    state.operaciones = operaciones.items || [];
    renderOperaciones();
    renderMetrics();
    await openSale(state.selectedOperationId, "sale");
    resetSaleLineForm();
    setSaleMessage("Linea quitada correctamente.", "ok");
  } catch (error) {
    setSaleMessage(error.message, "error");
  }
}

async function savePartialBilling() {
  if (!state.selectedOperationId) return;
  if (state.operationReadOnly) return;
  $("#partial-message").textContent = "Guardando parcial...";
  $("#partial-message").className = "form-message";
  try {
    const editingId = state.editingPartialBillingId;
    const path = editingId
      ? `/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/facturacion-parcial/${encodeURIComponent(editingId)}`
      : `/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/facturacion-parcial`;
    await fetchJson(path, {
      method: editingId ? "PUT" : "POST",
      body: JSON.stringify({
        fecha: $("#partial-date").value,
        vencimiento: $("#partial-due").value,
        planVencimientos: $("#partial-due-plan").value,
        comprobante: $("#partial-receipt").value,
        parteCuenta: $("#partial-party").value,
        cantidad: parseMoneyInput($("#partial-heads").value),
        importeBruto: parseMoneyInput($("#partial-gross").value),
        importeNeto: parseMoneyInput($("#partial-net").value),
        iva: parseMoneyInput($("#partial-iva").value),
        observaciones: $("#partial-notes").value
      })
    });
    resetPartialBillingEditor();
    await openSale(state.selectedOperationId, "sale");
    $("#partial-message").textContent = editingId
      ? "Liquidacion parcial actualizada. La cuenta corriente conserva la misma linea con los nuevos datos."
      : "Parcial agregado. Si tiene impacto seleccionado, ya queda disponible en cuenta corriente.";
    $("#partial-message").className = "form-message ok";
  } catch (error) {
    $("#partial-message").textContent = error.message;
    $("#partial-message").className = "form-message error";
  }
}

function editPartialBilling(lineId) {
  if (!lineId || state.operationReadOnly) return;
  const line = operationPartialBillingLines().find((item) => String(item.id) === String(lineId));
  if (!line) {
    $("#partial-message").textContent = "No se encontro la liquidacion parcial para modificar.";
    $("#partial-message").className = "form-message error";
    return;
  }
  state.editingPartialBillingId = String(line.id);
  $("#partial-date").value = formatDateForInput(line.fecha);
  $("#partial-due").value = formatDateForInput(line.vencimiento || line.fecha);
  $("#partial-due-plan").value = line.planVencimientos || "";
  $("#partial-receipt").value = line.comprobante || "";
  $("#partial-party").value = line.parteCuenta || "AMBAS";
  $("#partial-heads").value = line.cantidad || "";
  setMoneyInput("#partial-gross", line.importeBruto || 0);
  setMoneyInput("#partial-net", line.importeNeto || 0);
  setMoneyInput("#partial-iva", line.iva || 0);
  $("#partial-notes").value = line.observaciones || "";
  $("#partial-save").textContent = "Guardar cambios";
  $("#partial-cancel-edit").hidden = false;
  $("#partial-message").textContent = "Modificando liquidacion parcial. Corrija solamente los datos necesarios y guarde los cambios.";
  $("#partial-message").className = "form-message";
  $("#partial-date").scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetPartialBillingEditor() {
  state.editingPartialBillingId = "";
  $("#partial-receipt").value = "";
  $("#partial-due-plan").value = "";
  $("#partial-heads").value = "";
  $("#partial-gross").value = "";
  $("#partial-net").value = "";
  $("#partial-iva").value = "";
  $("#partial-notes").value = "";
  $("#partial-save").textContent = "Agregar parcial";
  $("#partial-cancel-edit").hidden = true;
}

async function deletePartialBilling(lineId) {
  if (!state.selectedOperationId || !lineId) return;
  if (state.operationReadOnly) return;
  const confirmed = window.confirm("Se quitará este parcial y su movimiento de cuenta corriente si tenía impacto. ¿Continuar?");
  if (!confirmed) return;
  try {
    await fetchJson(`/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/facturacion-parcial/${encodeURIComponent(lineId)}`, {
      method: "DELETE"
    });
    await openSale(state.selectedOperationId, "sale");
    $("#partial-message").textContent = "Parcial eliminado.";
    $("#partial-message").className = "form-message ok";
  } catch (error) {
    $("#partial-message").textContent = error.message;
    $("#partial-message").className = "form-message error";
  }
}

async function saveSaleLine(event) {
  event.preventDefault();
  if (state.operationReadOnly) {
    setSaleMessage("La carga original es de solo lectura.", "error");
    return;
  }
  if (!state.selectedOperationId) {
    setSaleMessage("Primero hay que abrir una operacion.", "error");
    return;
  }
  setSaleMessage("Guardando linea...");
  syncSaleMode();
  const faena = isFaenaSaleOperation();
  const buyerDifferent = faena ? $("#sale-buyer-different-faena").checked : $("#sale-buyer-different").checked;
  const payload = {
    categoria: $("#sale-category").value,
    cabezas: $("#sale-heads").value,
    kgBruto: $("#sale-kg-bruto").value,
    desbasteVend: faena ? "0" : $("#sale-desbaste-vend").value,
    kgNetoVend: $("#sale-kg-neto-vend").value,
    tipoPrecioVend: faena ? "KG" : $("#sale-tipo-precio-vend").value,
    precioVend: parseMoneyInput($("#sale-precio-vend").value),
    compradorDiferente: buyerDifferent,
    tabVend: faena ? "" : $("#sale-tab-vend").value,
    usarKgRealVend: faena ? false : $("#sale-use-real-kg-vend").checked,
    kgCalculoVend: faena ? "" : $("#sale-kg-calc-vend").value,
    promUsadoVend: faena ? "" : $("#sale-prom-used-vend").value,
    precioFinalManualVend: parseMoneyInput($("#sale-final-price-manual-vend").value) || "",
    importeManualVend: parseMoneyInput($("#sale-amount-manual-vend").value) || "",
    desbasteComp: faena ? "0" : $("#sale-desbaste-comp").value,
    kgComp: faena ? "" : $("#sale-kg-comp").value,
    tipoPrecioComp: faena ? "KG" : $("#sale-tipo-precio-comp").value,
    precioComp: buyerDifferent ? parseMoneyInput($("#sale-precio-comp").value) : parseMoneyInput($("#sale-precio-vend").value),
    tabComp: faena ? "" : $("#sale-tab-comp").value,
    usarKgRealComp: faena ? false : $("#sale-use-real-kg-comp").checked,
    kgCalculoComp: faena ? "" : $("#sale-kg-calc-comp").value,
    promUsadoComp: faena ? "" : $("#sale-prom-used-comp").value,
    precioFinalManualComp: parseMoneyInput($("#sale-final-price-manual-comp").value) || "",
    importeManualComp: parseMoneyInput($("#sale-amount-manual-comp").value) || ""
  };

  try {
    const editingLineId = state.editingSaleLineId;
    const url = editingLineId
      ? `/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/venta-lineas/${encodeURIComponent(editingLineId)}`
      : `/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/venta-lineas`;
    await fetchJson(url, {
      method: editingLineId ? "PUT" : "POST",
      body: JSON.stringify(payload)
    });
    const [operaciones, categorias] = await Promise.all([
      fetchJson("/api/operaciones"),
      fetchJson("/api/categorias")
    ]);
    state.operaciones = operaciones.items || [];
    state.categorias = categorias.items || [];
    renderOperaciones();
    renderMetrics();
    renderCategories();
    await openSale(state.selectedOperationId);
    resetSaleLineForm();
    setSaleMessage(editingLineId ? "Linea actualizada correctamente." : "Linea agregada correctamente.", "ok");
  } catch (error) {
    setSaleMessage(error.message, "error");
  }
}

async function saveLiquidation(event) {
  event.preventDefault();
  if (state.operationReadOnly) {
    setLiquidationMessage("La liquidacion de esta operacion se gestiona como movimiento externo.", "error");
    return;
  }
  if (!state.selectedOperationId) {
    setLiquidationMessage("Primero hay que abrir una operacion.", "error");
    return;
  }
  setLiquidationMessage("Guardando liquidacion...");
  syncLiquidationFacturadoFromCashPercent();
  const calc = calculateLiquidationPreview();
  const percentageCashMode = String($("#liq-cash-mode")?.value || "").toUpperCase() === "PORCENTAJE";
  const payload = {
    importeFacturado: percentageCashMode ? calc.facturado : parseMoneyInput($("#liq-facturado").value),
    importeFacturadoManual: percentageCashMode ? false : Boolean(state.liquidationFacturadoTouched),
    comprobanteProd: $("#liq-comprobante-prod").value,
    comprobanteComp: $("#liq-comprobante-comp").value,
    ivaProd: parseMoneyInput($("#liq-iva-prod").value),
    ivaProdManual: Boolean(state.liquidationIvaProdTouched),
    ivaComp: parseMoneyInput($("#liq-iva-comp").value),
    ivaCompManual: Boolean(state.liquidationIvaCompTouched),
    efectivoProd: isAnticipatedOperation() ? 0 : calc.efectivoProd,
    efectivoComp: isAnticipatedOperation() ? 0 : calc.efectivoComp,
    efectivoProdManual: Boolean(state.liquidationCashProdTouched),
    efectivoProdTratamiento: $("#liq-cash-prod-treatment").value,
    efectivoCompManual: Boolean(state.liquidationCashCompTouched),
    efectivoManualVersion: 1,
    comisionFacturadoProd: parseMoneyInput($("#liq-comision-fact-prod").value),
    comisionFacturadoProdBaseModo: sellerCommissionBaseMode(),
    comisionFacturadoProdBase: sellerCommissionBaseAmount(calc.facturado),
    comisionFacturadoComp: parseMoneyInput($("#liq-comision-fact-comp").value),
    comisionEfectivoProd: parseMoneyInput($("#liq-comision-efect-prod").value),
    comisionEfectivoComp: parseMoneyInput($("#liq-comision-efect-comp").value),
    aplicaComisionFacturadoProd: isCommissionEnabled("#liq-comision-fact-prod-enabled"),
    aplicaComisionFacturadoComp: isCommissionEnabled("#liq-comision-fact-comp-enabled"),
    aplicaComisionEfectivoProd: !sellerCashIsCommissionAdjustment() && isCommissionEnabled("#liq-comision-efect-prod-enabled"),
    aplicaComisionEfectivoComp: isCommissionEnabled("#liq-comision-efect-comp-enabled"),
    comisionFacturadoProdPct: commissionPercent("#liq-comision-fact-prod-enabled", "#liq-comision-fact-prod-pct"),
    comisionFacturadoCompPct: commissionPercent("#liq-comision-fact-comp-enabled", "#liq-comision-fact-comp-pct"),
    comisionEfectivoProdPct: sellerCashIsCommissionAdjustment() ? 0 : commissionPercent("#liq-comision-efect-prod-enabled", "#liq-comision-efect-prod-pct"),
    comisionEfectivoCompPct: commissionPercent("#liq-comision-efect-comp-enabled", "#liq-comision-efect-comp-pct"),
    liquidacionConsignatariaA: $("#liq-consignee-settled-party").value,
    efectivoModo: $("#liq-cash-mode").value,
    efectivoPorc: $("#liq-cash-percent").value,
    planFacturadoProd: $("#liq-plan-fact-prod").value,
    planFacturadoComp: $("#liq-plan-fact-comp").value,
    planEfectivoProd: $("#liq-plan-cash-prod").value,
    planEfectivoComp: $("#liq-plan-cash-comp").value,
    ivaDirectaSinIva: $("#liq-direct-no-iva").checked,
    comisionDetalleProd: numberValue("#liq-exp-comision-prod"),
    fondoGarantiaProd: numberValue("#liq-exp-fondo-gtia-prod"),
    controlEntregaProd: numberValue("#liq-exp-control-prod"),
    fondoCompGastosProd: numberValue("#liq-exp-fondo-comp-prod"),
    retIibbProd: numberValue("#liq-exp-iibb-prod"),
    retGananciasProd: numberValue("#liq-exp-ganancias-prod"),
    otrosGastosProd: numberValue("#liq-exp-otros-prod"),
    ivaGastosProd: numberValue("#liq-exp-iva-gastos-prod"),
    observGastosProd: $("#liq-exp-observ-prod").value,
    gastoProcesamientoComp: numberValue("#liq-exp-procesamiento-comp"),
    otrosGastosComp1: numberValue("#liq-exp-otros-1-comp"),
    otrosGastosComp2: numberValue("#liq-exp-otros-2-comp"),
    observGastosComp: $("#liq-exp-observ-comp").value,
    conceptoGastoEfectivoProd: $("#liq-cash-exp-concept-prod").value,
    gastoEfectivoProd: numberValue("#liq-cash-exp-prod"),
    porcComisionConsignataria: percentValue("#liq-consignee-commission-pct"),
    conceptoAjusteConsignataria: $("#liq-consignee-adjustment-concept").value,
    ajusteConsignataria: numberValue("#liq-consignee-adjustment"),
    detalleLiquidacionDirectaProd: $("#liq-direct-notes").value,
    comprobanteCompDiferente: $("#liq-different-buyer-receipt").checked,
    netoFinalFrigorificoComp: parseMoneyInput($("#frigo-neto-final").value),
    brutoSinIvaFrigorificoComp: parseMoneyInput($("#frigo-bruto-sin-iva").value),
    brutoSinIvaFrigorificoManual: Boolean(state.frigoBrutoSinIvaTouched),
    observaciones: $("#liq-observaciones").value,
    observacionesProd: $("#liq-observaciones-prod").value,
    observacionesComp: $("#liq-observaciones-comp").value,
    detalleLiquidar: collectLiquidationDetail()
  };
  try {
  const saved = await fetchJson(`/api/operaciones/${encodeURIComponent(state.selectedOperationId)}/liquidacion`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    fillLiquidationForm(saved.item);
    if (state.currentOperation) {
      state.currentOperation.liquidacion = saved.item;
      state.currentOperation.liquidacionConfirmada = true;
    }
    setLiquidationMessage("Liquidacion guardada correctamente.", "ok");
  } catch (error) {
    setLiquidationMessage(error.message, "error");
  }
}

function kgValue(value) {
  const number = Number(value || 0);
  return number ? `${number.toLocaleString("es-AR", { maximumFractionDigits: 2 })} kgs` : "-";
}

function plainNumberValue(value) {
  const number = Number(value || 0);
  return number ? number.toLocaleString("es-AR", { maximumFractionDigits: 2 }) : "-";
}

function saleLineCalcValue(line, side) {
  const seller = side === "vend";
  const heads = Number(line.cabezas || 0);
  const kgBruto = Number(line.kgBruto || 0);
  const desbaste = Number(seller ? line.desbasteVend : line.desbasteComp || line.desbasteVend || 0);
  const kgNeto = Number(seller ? line.kgNetoVend : line.kgComp || line.kgNetoVend || 0);
  const kgCalculoManual = seller ? line.kgCalculoVend : line.kgCalculoComp;
  const useReal = seller ? line.usarKgRealVend : line.usarKgRealComp;
  const kgCalculo = String(kgCalculoManual || "").trim()
    ? parseMoneyInput(kgCalculoManual)
    : useReal ? kgBruto * (1 - desbaste / 100) : kgNeto;
  const promManual = seller ? line.promUsadoVend : line.promUsadoComp;
  const promedio = String(promManual || "").trim() ? parseMoneyInput(promManual) : heads ? kgCalculo / heads : 0;
  const tab = seller ? line.tabVend : line.tabComp || line.tabVend;
  const tipoPrecio = seller ? line.tipoPrecioVend : line.tipoPrecioComp || line.tipoPrecioVend;
  const precioBase = Number(seller ? line.precioVend : line.precioComp || line.precioVend || 0);
  const precioFinal = Number(seller ? line.precioFinalVend : line.precioFinalComp || line.precioFinalVend || 0);
  const ajusteTab = tipoPrecio === "CAB" ? 0 : tabDelta(tab, promedio);
  return { kgCalculo, promedio, tab, tipoPrecio, precioBase, precioFinal, ajusteTab };
}

function tabText(calc) {
  if (!calc.tab) return "-";
  const adjustment = Number(calc.ajusteTab || 0);
  return `${calc.tab}${adjustment ? ` (${adjustment > 0 ? "+" : ""}${adjustment})` : ""}`;
}

function saleControlRows(lines, side) {
  return (lines || []).map((line) => {
    const calc = saleLineCalcValue(line, side);
    const seller = side === "vend";
    return `
      <tr>
        <td>${escapeHtml(line.categoria || "-")}</td>
        <td>${escapeHtml(line.cabezas || "-")}</td>
        <td>${kgValue(line.kgBruto)}</td>
        <td>${plainNumberValue(seller ? line.desbasteVend : line.desbasteComp || line.desbasteVend)}%</td>
        <td>${kgValue(seller ? line.kgNetoVend : line.kgComp || line.kgNetoVend)}</td>
        <td>${kgValue(calc.kgCalculo)}</td>
        <td>${plainNumberValue(calc.promedio)}</td>
        <td>${escapeHtml(tabText(calc))}</td>
        <td>${moneyValue(calc.precioFinal || calc.precioBase)}</td>
        <td>${moneyValue(seller ? line.importeVend : line.importeComp || line.importeVend)}</td>
      </tr>
    `;
  }).join("");
}

function fileSafeName(value) {
  return normalizeSearch(value)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

function reportPdfName(party) {
  const operation = state.currentOperation || {};
  const isSeller = party === "seller";
  const kind = isSeller ? "Venta" : "Compra";
  const name = isSeller ? operation.vendedor : operation.comprador;
  return `${fileSafeName(operation.id || "Operacion")}_${kind}_${fileSafeName(name || "Cliente")}`;
}

function reportExportButton(party) {
  return `
    <div class="report-export-actions">
      <button type="button" class="ghost-button" data-report-party-pdf="${party}">Exportar PDF ${party === "seller" ? "vendedor" : "comprador"}</button>
    </div>
  `;
}

function printReportParty(party) {
  const selector = party === "seller" ? ".seller-report" : ".buyer-report";
  const block = document.querySelector(`#report-sheet ${selector}`);
  if (!block) return;
  const filename = reportPdfName(party);
  const clone = block.cloneNode(true);
  clone.querySelectorAll(".report-export-actions").forEach((node) => node.remove());
  const popup = window.open("", "_blank");
  if (!popup) return;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(filename)}</title><style>
    body{font-family:Arial,sans-serif;margin:8mm;color:#173632;background:white}
    .report-page-block{border:0;padding:0;font-size:8.5pt;line-height:1.12}
    .report-header{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #173632;padding-bottom:5px;margin-bottom:5px}
    .report-header h2{font-size:14px;margin:0}.subtle{color:#52706b;margin:2px 0}
    .report-logo{width:72px;height:72px;object-fit:contain;background:#173632;border-radius:6px;padding:4px}
    .report-title,.report-kv,.report-note,.report-line,.report-net,.report-section{margin-top:5px}
    .report-title,.report-line,.report-net{border:1px solid #cbd7d4;padding:5px 6px}
    .report-title strong,.report-title span,.report-note span,.report-note strong{display:block}
    .report-kv{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid #cbd7d4}
    .report-kv span,.report-kv strong{padding:3px 4px;border-bottom:1px solid #cbd7d4}.report-kv span{color:#52706b}
    .report-section h3{margin:0 0 3px;font-size:8pt;text-transform:uppercase}
    .report-table{width:100%;border-collapse:collapse;font-size:7.5pt}.control-table{font-size:6.6pt}
    .partial-report-table,.partial-due-table{table-layout:fixed;font-size:6.5pt}
    .partial-report-table th,.partial-report-table td,.partial-due-table th,.partial-due-table td{overflow-wrap:anywhere;padding:2.5px 3px}
    .report-table th,.report-table td{border:1px solid #cbd7d4;padding:3px 4px;text-align:left;vertical-align:top}
    .report-total{background:#edf3f1;font-weight:bold}.seller-net{background:#eaf2ff}.buyer-net{background:#fff0e6}
    button{margin-top:14px;padding:8px 12px}@media print{@page{size:A4 portrait;margin:6mm}body{margin:0}button{display:none}}
  </style></head><body>${clone.outerHTML}<button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`);
  finishPrintPopup(popup);
  popup.focus();
}

function printReportSheet() {
  const sheet = $("#report-sheet");
  if (!sheet || !sheet.innerHTML.trim()) return;
  const clone = sheet.cloneNode(true);
  clone.querySelectorAll(".report-export-actions").forEach((node) => node.remove());
  const popup = window.open("", "_blank");
  if (!popup) return;
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Reporte_${escapeHtml(state.currentOperation?.id || "")}</title><style>
    body{font-family:Arial,sans-serif;margin:8mm;color:#173632;background:white}
    .report-pages{display:block}.report-page-block{break-after:page;border:0;padding:0;font-size:8.5pt;line-height:1.12;margin-bottom:8mm}
    .report-header{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #173632;padding-bottom:5px;margin-bottom:5px}
    .report-header h2{font-size:14px;margin:0}.subtle,.report-build{color:#52706b;margin:2px 0}.report-build{font-size:7pt}
    .report-logo{width:72px;height:72px;object-fit:contain;background:#173632;border-radius:6px;padding:4px}
    .report-title,.report-kv,.report-note,.report-line,.report-net,.report-section{margin-top:5px}
    .report-title,.report-line,.report-net{border:1px solid #cbd7d4;padding:5px 6px}
    .report-title strong,.report-title span,.report-note span,.report-note strong{display:block}
    .report-kv{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid #cbd7d4}
    .report-kv span,.report-kv strong{padding:3px 4px;border-bottom:1px solid #cbd7d4}.report-kv span{color:#52706b}
    .report-section h3{margin:0 0 3px;font-size:8pt;text-transform:uppercase}
    .report-table{width:100%;border-collapse:collapse;font-size:7.5pt}.control-table{font-size:6.6pt}
    .partial-report-table,.partial-due-table{table-layout:fixed;font-size:6.5pt}
    .partial-report-table th,.partial-report-table td,.partial-due-table th,.partial-due-table td{overflow-wrap:anywhere;padding:2.5px 3px}
    .report-table th,.report-table td{border:1px solid #cbd7d4;padding:3px 4px;text-align:left;vertical-align:top}
    .report-total{background:#edf3f1;font-weight:bold}.seller-net{background:#eaf2ff}.buyer-net{background:#fff0e6}
    button{margin-top:14px;padding:8px 12px}@media print{@page{size:A4 portrait;margin:6mm}body{margin:0}button{display:none}}
  </style></head><body>${clone.innerHTML}<button type="button" data-print-popup>Imprimir / guardar PDF</button></body></html>`);
  finishPrintPopup(popup);
  popup.focus();
}

function renderReport() {
  const operation = state.currentOperation;
  if (!operation) return;
  $("#report-panel").hidden = state.operationStep !== "report";
  const draft = operation.draftData || {};
  const detail = collectLiquidationDetail();
  const calc = calculateLiquidationPreview();
  const expenses = getSellerExpenses();
  const buyerExpenses = getBuyerExpenses();
  const frigoCalc = isFrigorificoIvaOperation(operation) ? getFrigorificoCalc(operation) : null;
  const dueBaseDate = draft.fechaCarga || operation.fecha || "";
  const conditions = operation.condiciones || draft.condicionesOperacion || "";
  const sellerCuit = operation.vendedorCuit || draft.vendedorCuit || "";
  const buyerCuit = operation.compradorCuit || draft.compradorCuit || "";
  const consignee = operation.consignataria || draft.consignataria || "";
  const sellerExpensesTotal = Object.values(expenses).reduce((sum, value) => sum + Number(value || 0), 0);
  const controlOnly = state.reportMode === "control" || !operation.liquidacionConfirmada;
  const sellerObservation = $("#liq-observaciones-prod").value || (operation.liquidacion && operation.liquidacion.observacionesProd) || draft.observacionesProd || "";
  const buyerObservation = $("#liq-observaciones-comp").value || (operation.liquidacion && operation.liquidacion.observacionesComp) || draft.observacionesComp || "";
  const partialLines = reportPartialBillingLines(operation);
  const partialTotals = partialBillingTotals(operation, partialLines);
  const hasPartialBilling = partialLines.length > 0;
  const partialFinalRows = partialLines.map((line) => `
    <tr>
      <td>${escapeHtml(line.fecha || "-")}</td>
      <td>${escapeHtml(line.comprobante || "-")}</td>
      <td>${plainNumberValue(line.cantidad)}</td>
      <td>${moneyValue(line.importeBruto || line.importeNeto)}</td>
      <td>${moneyValue(line.importeNeto)}</td>
      <td>${moneyValue(line.iva)}</td>
    </tr>
  `).join("");
  const partialDueItems = partialLines.flatMap((line) => {
    const amount = Number(line.importeNeto || 0);
    if (!amount) return [];
    if (String(line.planVencimientos || "").trim()) {
      return parseDuePlan(line.planVencimientos, amount).map((item) => ({
        fecha: addDisplayDays(line.fecha, item.days),
        comprobante: line.comprobante || "-",
        cantidad: Number(line.cantidad || 0),
        detalle: item.manual ? "Importe manual" : `${String(Number(item.pct.toFixed(2))).replace(".", ",")}%`,
        importe: Number(item.amount || 0)
      }));
    }
    return [{
      fecha: line.vencimiento || line.fecha || "-",
      comprobante: line.comprobante || "-",
      cantidad: Number(line.cantidad || 0),
      detalle: "100%",
      importe: amount
    }];
  });
  const partialDueTotals = Array.from(partialDueItems.reduce((map, item) => {
    const key = item.fecha || "-";
    map.set(key, (map.get(key) || 0) + Number(item.importe || 0));
    return map;
  }, new Map()).entries())
    .sort((a, b) => (parseDisplayDate(a[0])?.getTime() || 0) - (parseDisplayDate(b[0])?.getTime() || 0));
  const partialDueTotalRows = partialDueTotals.map(([fecha, importe]) => `
    <tr class="report-total"><td>${escapeHtml(fecha)}</td><td>Total a cobrar por liquidaciones parciales</td><td>${moneyValue(importe)}</td></tr>
  `).join("");
  const partialDueReport = hasPartialBilling ? `
    <div class="report-section partial-due-section">
      <h3>Cobros por fecha</h3>
      <table class="report-table partial-due-table">
        <thead><tr><th>Fecha de cobro</th><th>Detalle</th><th>Neto a cobrar</th></tr></thead>
        <tbody>${partialDueTotalRows || `<tr><td colspan="3">Sin vencimientos parciales informados.</td></tr>`}</tbody>
      </table>
    </div>
  ` : "";

  const detailRows = detail.map((item) => `
    <tr>
      <td>${escapeHtml(item.cantidad)}</td>
      <td>${escapeHtml(item.categoria)}</td>
      <td>${moneyValue(item.precioCabeza)}</td>
      <td>${moneyValue(item.importeNeto)}</td>
      <td>${moneyValue(item.iva)}</td>
      <td>${moneyValue(item.importeBruto)}</td>
    </tr>
  `).join("");
  const totalDetail = detail.reduce((sum, item) => sum + Number(item.importeBruto || 0), 0);

  const dueRows = (groups) => groups
    .filter((group) => Number(group.base || 0) !== 0)
    .flatMap((group) => parseDuePlan(group.plan, group.base).map((item) => `
    <tr><td>${escapeHtml(group.title)}</td><td>${escapeHtml(addDisplayDays(dueBaseDate, item.days))}</td><td>${item.manual ? "-" : `${String(Number(item.pct.toFixed(2))).replace(".", ",")}%`}</td><td>${moneyValue(item.amount)}</td></tr>
  `)).join("");

  const sellerDueRows = dueRows([
    { title: "Liquidacion / facturado", plan: $("#liq-plan-fact-prod").value, base: calc.netoLiquidacionProd },
    { title: sellerComplementaryAmountLabel(), plan: $("#liq-plan-cash-prod").value, base: calc.cashWithIvaProd - calc.cashExpenseProd }
  ]);
  const buyerDueRows = dueRows([
    { title: "Liquidacion / facturado", plan: $("#liq-plan-fact-comp").value, base: calc.netoLiquidacionComp },
    { title: "Efectivo", plan: $("#liq-plan-cash-comp").value, base: calc.efectivoComp }
  ]);
  const sellerLines = saleControlRows(operation.saleLines || [], "vend");
  const sellerLinesTotal = (operation.saleLines || []).reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
  const buyerLines = saleControlRows(operation.saleLines || [], "comp");
  const buyerLinesTotal = (operation.saleLines || []).reduce((sum, line) => sum + Number(line.importeComp || line.importeVend || 0), 0);
  const showKgTotal = isFaenaReportOperation(operation) || (operation.saleLines || []).length > 1;
  const totalKgBruto = (operation.saleLines || []).reduce((sum, line) => sum + Number(line.kgBruto || 0), 0);
  const kgTotalReportRow = showKgTotal ? `<tr class="report-total"><td colspan="2">Total kilos</td><td>${kgValue(totalKgBruto)}</td><td colspan="7"></td></tr>` : "";
  const loadTableHead = `<thead><tr><th>Categoria</th><th>Cant.</th><th>Kg bruto</th><th>Desb.</th><th>Kg neto</th><th>Kg calculo</th><th>Prom.</th><th>TAB</th><th>Precio final</th><th>Importe</th></tr></thead>`;
  const operationData = (party, name, cuit, counterpartName, counterpartCuit) => `
    <div class="report-kv">
      <span>${party}</span><strong>${escapeHtml(name || "-")}</strong>
      <span>CUIT</span><strong>${escapeHtml(cuit || "-")}</strong>
      <span>DTE</span><strong>${escapeHtml(operation.dte || "-")}</strong>
      <span>RENSPA origen</span><strong>${escapeHtml(operation.renspaOrigen || "-")}</strong>
      <span>RENSPA destino</span><strong>${escapeHtml(operation.renspaDestino || "-")}</strong>
      <span>Fecha carga</span><strong>${escapeHtml(dueBaseDate || "-")}</strong>
    </div>
    <div class="report-kv">
      <span>${isConsignedOperation(operation) ? "Consignataria" : "Contraparte"}</span><strong>${escapeHtml(isConsignedOperation(operation) ? consignee : counterpartName || "-")}</strong>
      ${isConsignedOperation(operation) ? "" : `<span>CUIT contraparte</span><strong>${escapeHtml(counterpartCuit || "-")}</strong>`}
    </div>
  `;
  const reportHeader = (title) => `
    <div class="report-header">
      <div>
        <h2>Gonzalo Espinosa Hacienda y Liquidaciones</h2>
        <p class="subtle">${escapeHtml(title)} - Operacion ${escapeHtml(operation.id)}</p>
        <p class="report-build">Actualizacion ${escapeHtml(APP_BUILD)}</p>
      </div>
      <img class="report-logo" src="/logo-espinosa-blanco.png" alt="">
    </div>
    <div class="report-title"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(operationTypeLabel(operation))} - ${escapeHtml(operation.destino || "")}</span></div>
  `;
  const operationNote = conditions ? `<div class="report-note"><span>Minuta / condiciones de la operacion</span><strong>${escapeHtml(conditions)}</strong></div>` : "";
  const partyNote = (title, text) => text ? `<div class="report-note"><span>${escapeHtml(title)}</span><strong>${escapeHtml(text)}</strong></div>` : "";
  const detailReport = `
    <div class="report-section">
      <h3>Detalle para liquidar</h3>
      <table class="report-table">
        <thead><tr><th>Cant.</th><th>Categoria</th><th>Precio/cab.</th><th>Neto</th><th>IVA</th><th>Bruto</th></tr></thead>
        <tbody>${detailRows}<tr class="report-total"><td colspan="5">Total detalle</td><td>${moneyValue(totalDetail)}</td></tr></tbody>
      </table>
    </div>
  `;
  const sellerExpensesReport = sellerExpensesTotal ? `
    <div class="report-section">
      <h3>Gastos y descuentos liquidacion vendedor</h3>
      <table class="report-table">
        <tbody>
          <tr><th>Comision</th><td>${moneyValue(expenses.comision)}</td><th>Fondo de garantia</th><td>${moneyValue(expenses.fondoGarantia)}</td></tr>
          <tr><th>Control y entrega</th><td>${moneyValue(expenses.controlEntrega)}</td><th>Fondo comp. gastos</th><td>${moneyValue(expenses.fondoCompGastos)}</td></tr>
          <tr><th>Neto gravado</th><td>${moneyValue(calc.netoGravadoProd)}</td><th>Ingresos Brutos</th><td>${moneyValue(expenses.retIibb)}</td></tr>
          <tr><th>Retencion Ganancias</th><td>${moneyValue(expenses.retGanancias)}</td><th>Otros gastos</th><td>${moneyValue(expenses.otrosGastos)}</td></tr>
          <tr><th>IVA s/gastos</th><td>${moneyValue(expenses.ivaGastos)}</td><th>Detalle</th><td>${escapeHtml($("#liq-exp-observ-prod").value || "-")}</td></tr>
        </tbody>
      </table>
    </div>
  ` : "";
  const buyerExpensesReport = buyerExpenses.total ? `
    <div class="report-section">
      <h3>Gastos liquidacion comprador</h3>
      <table class="report-table">
        <tbody>
          <tr><th>Comision</th><td>${moneyValue(buyerExpenses.procesamiento)}</td><th>Gastos de procesamiento</th><td>${moneyValue(buyerExpenses.otros1)}</td></tr>
          <tr><th>Otros gastos</th><td>${moneyValue(buyerExpenses.otros2)}</td><th>Detalle</th><td>${escapeHtml($("#liq-exp-observ-comp").value || "-")}</td></tr>
        </tbody>
      </table>
    </div>
  ` : "";
  const frigoReport = frigoCalc ? `
    <div class="report-section">
      <h3>${sellerIvaIncludedTitle(operation, "Calculo vendedor por frigorifico con IVA incluido")}</h3>
      <table class="report-table">
        <tbody>
          <tr><th>Imp. neto final con IVA</th><td>${moneyValue(frigoCalc.netoFinal)}</td><th>Imp. bruto OP sin IVA</th><td>${moneyValue(frigoCalc.brutoSinIva)}</td></tr>
          <tr><th>Imp. bruto liquidado</th><td>${moneyValue(frigoCalc.facturado)}</td><th>IVA s/bruto 10,5%</th><td>${moneyValue(frigoCalc.ivaLiquidacion)}</td></tr>
          <tr><th>Efectivo sin IVA</th><td>${moneyValue(frigoCalc.efectivoSinIva)}</td><th>IVA sobre efectivo</th><td>${moneyValue(frigoCalc.ivaEfectivo)}</td></tr>
          <tr><th>Efectivo + IVA</th><td>${moneyValue(frigoCalc.efectivoConIva)}</td><th>Total control</th><td>${moneyValue(frigoCalc.totalControl)}</td></tr>
        </tbody>
      </table>
    </div>
  ` : "";
  const dueReport = (rows) => `
    <div class="report-section">
      <h3>Vencimientos</h3>
      <table class="report-table">
        <thead><tr><th>Concepto</th><th>Fecha</th><th>%</th><th>Importe</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="4">Sin vencimientos informados.</td></tr>`}</tbody>
      </table>
    </div>
  `;
  const partialReport = partialLines.length ? `
    <div class="report-section partial-report-section">
      <h3>Control de facturacion parcial</h3>
      <table class="report-table partial-report-table">
        <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cant.</th><th>Bruto</th><th>Neto a cobrar</th><th>IVA dato</th></tr></thead>
        <tbody>${partialFinalRows}
          <tr class="report-total"><td colspan="2">Liquidado parcial</td><td>${plainNumberValue(partialTotals.billedHeads)}</td><td>${moneyValue(partialTotals.billedGross)}</td><td>${moneyValue(partialTotals.billedNet)}</td><td>${moneyValue(partialTotals.billedIva)}</td></tr>
          <tr class="report-total"><td colspan="2">Pendiente operativo bruto</td><td>${plainNumberValue(partialTotals.pendingHeads)}</td><td>${moneyValue(partialTotals.pendingGross)}</td><td>-</td><td>-</td></tr>
        </tbody>
      </table>
    </div>
    ${partialDueReport}
  ` : "";
  const partialFinalReport = hasPartialBilling ? `
    <div class="report-section partial-report-section">
      <h3>Liquidaciones parciales consolidadas</h3>
      <table class="report-table partial-report-table">
        <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cant.</th><th>Bruto liquidado</th><th>Neto a cobrar</th><th>IVA dato</th></tr></thead>
        <tbody>${partialFinalRows}
          <tr class="report-total"><td colspan="2">Total liquidado real</td><td>${plainNumberValue(partialTotals.billedHeads)}</td><td>${moneyValue(partialTotals.billedGross)}</td><td>${moneyValue(partialTotals.billedNet)}</td><td>${moneyValue(partialTotals.billedIva)}</td></tr>
          <tr class="report-total"><td colspan="2">Pendiente contra operacion total</td><td>${plainNumberValue(partialTotals.pendingHeads)}</td><td>${moneyValue(partialTotals.pendingGross)}</td><td>-</td><td>-</td></tr>
        </tbody>
      </table>
    </div>
    ${partialDueReport}
  ` : "";
  const sellerFinalNet = hasPartialBilling ? partialTotals.billedNet : calc.netoTotalProd;
  const buyerFinalNet = hasPartialBilling ? partialTotals.billedNet : calc.netoTotalComp;
  const finalNetLabel = hasPartialBilling ? "TOTAL PARCIAL A COBRAR" : "NETO TOTAL OPERACION";
  const sellerLiquidationSummary = hasPartialBilling ? `
    ${partialFinalReport}
    <div class="report-net seller-net"><span>NETO LIQUIDACIONES PARCIALES</span><strong>${moneyValue(partialTotals.billedNet)}</strong></div>
  ` : `
    <div class="report-section"><h3>Liquidacion / facturado</h3><table class="report-table"><tbody>
      <tr><th>Comprobante</th><td>${escapeHtml($("#liq-comprobante-prod").value || "-")}</td><th>Importe bruto operacion</th><td>${moneyValue(calc.brutoVend || numberValue("#liq-bruto-vend"))}</td></tr>
      <tr><th>Importe facturado</th><td>${moneyValue(calc.facturado)}</td><th>IVA liquidacion</th><td>${moneyValue(calc.ivaProd)}</td></tr>
    </tbody></table></div>
    ${sellerExpensesReport}
    ${calc.comFactProd ? `<div class="report-line"><span>${sellerCashIsCommissionAdjustment() ? "Comision total sobre base seleccionada" : "Comision sobre facturado"}</span><strong>${moneyValue(calc.comFactProd)}</strong></div>` : ""}
    <div class="report-net seller-net"><span>NETO LIQUIDACION</span><strong>${moneyValue(calc.netoLiquidacionProd)}</strong></div>
  `;
  const buyerLiquidationSummary = hasPartialBilling ? `
    ${partialFinalReport}
    <div class="report-net buyer-net"><span>NETO LIQUIDACIONES PARCIALES</span><strong>${moneyValue(partialTotals.billedNet)}</strong></div>
  ` : `
    <div class="report-section"><h3>Liquidacion / facturado</h3><table class="report-table"><tbody>
      <tr><th>Comprobante</th><td>${escapeHtml($("#liq-comprobante-comp").value || "-")}</td><th>Importe bruto operacion</th><td>${moneyValue(calc.brutoComp || numberValue("#liq-bruto-comp"))}</td></tr>
      <tr><th>Importe facturado</th><td>${moneyValue(calc.facturado)}</td><th>IVA liquidacion</th><td>${moneyValue(calc.ivaComp)}</td></tr>
    </tbody></table></div>
    ${buyerExpensesReport}
    ${calc.comFactComp ? `<div class="report-line"><span>Comision sobre facturado</span><strong>${moneyValue(calc.comFactComp)}</strong></div>` : ""}
    <div class="report-net buyer-net"><span>NETO LIQUIDACION</span><strong>${moneyValue(calc.netoLiquidacionComp)}</strong></div>
  `;
  const controlReport = `
    <div class="report-pages">
      <section class="report-page-block seller-report">
        ${reportHeader("REPORTE DE CARGA Y CONTROL - PRODUCTOR")}
        ${operationData("Productor", operation.vendedor, sellerCuit, operation.comprador, buyerCuit)}
        ${operationNote}
        ${partyNote("Observaciones productor", sellerObservation)}
        <div class="report-section"><h3>Detalle de carga vendedor</h3><table class="report-table control-table">${loadTableHead}<tbody>${sellerLines}${kgTotalReportRow}<tr class="report-total"><td colspan="9">Importe bruto venta</td><td>${moneyValue(sellerLinesTotal)}</td></tr></tbody></table></div>
        ${partialReport}
        ${reportExportButton("seller")}
      </section>
      <section class="report-page-block buyer-report">
        ${reportHeader("REPORTE DE CARGA Y CONTROL - COMPRADOR")}
        ${operationData("Comprador", operation.comprador, buyerCuit, operation.vendedor, sellerCuit)}
        ${operationNote}
        ${partyNote("Observaciones comprador", buyerObservation)}
        <div class="report-section"><h3>Detalle de carga comprador</h3><table class="report-table control-table">${loadTableHead}<tbody>${buyerLines}${kgTotalReportRow}<tr class="report-total"><td colspan="9">Importe bruto venta</td><td>${moneyValue(buyerLinesTotal)}</td></tr></tbody></table></div>
        ${partialReport}
        ${reportExportButton("buyer")}
      </section>
    </div>
  `;
  $("#report-control-mode").classList.toggle("active", controlOnly);
  $("#report-final-mode").classList.toggle("active", !controlOnly);

  if (controlOnly) {
    $("#report-sheet").innerHTML = controlReport;
    return;
  }
  $("#report-sheet").innerHTML = `
    <div class="report-pages">
      <section class="report-page-block seller-report">
        ${reportHeader("REPORTE FINAL PARA PRODUCTOR")}
        ${operationData("Productor", operation.vendedor, sellerCuit, operation.comprador, buyerCuit)}
        ${operationNote}
        ${partyNote("Observaciones productor", sellerObservation)}
        <div class="report-section"><h3>Carga real vendedor</h3><table class="report-table control-table">${loadTableHead}<tbody>${sellerLines}${kgTotalReportRow}<tr class="report-total"><td colspan="9">Importe bruto venta</td><td>${moneyValue(sellerLinesTotal)}</td></tr></tbody></table></div>
        ${isDirectOperation(operation) ? detailReport : ""}
        ${frigoReport}
        ${hasPartialBilling ? "" : dueReport(sellerDueRows)}
        ${sellerLiquidationSummary}
        ${calc.efectivoProd || calc.cashExpenseProd || calc.comEfProd ? `<div class="report-section"><h3>${escapeHtml(sellerComplementaryAmountLabel())}</h3><table class="report-table"><tbody>
          <tr><th>${sellerCashIsCommissionAdjustment() ? "Diferencia reconocida al vendedor" : frigoCalc ? "Efectivo + IVA" : "Efectivo"}</th><td>${moneyValue(frigoCalc ? calc.cashWithIvaProd : calc.efectivoProd)}</td><th>${sellerCashIsCommissionAdjustment() ? "Tratamiento" : ""}</th><td>${sellerCashIsCommissionAdjustment() ? "A compensar con la comision de la consignataria" : ""}</td></tr>
          ${sellerCashIsCommissionAdjustment() ? `<tr><th>Base de comision</th><td>${moneyValue(calc.sellerCommissionBase)}</td><th>Comision total</th><td>${moneyValue(calc.comFactProd)}</td></tr>
          <tr><th>Ajuste aplicado</th><td>${moneyValue(calc.sellerAdjustmentApplied)}</td><th>Diferencia a facturar</th><td>${moneyValue(calc.sellerCommissionToInvoice)}</td></tr>` : ""}
          ${calc.cashExpenseProd ? `<tr><th>Gasto descontado efectivo</th><td>${moneyValue(calc.cashExpenseProd)}</td><th>Concepto</th><td>${escapeHtml($("#liq-cash-exp-concept-prod").value || "-")}</td></tr>` : ""}
        ${calc.comEfProd ? `<tr><th>Comision sobre efectivo</th><td>${moneyValue(calc.comEfProd)}</td><th></th><td></td></tr>` : ""}
        </tbody></table></div>` : ""}
        <div class="report-net seller-net total"><span>${finalNetLabel}</span><strong>${moneyValue(sellerFinalNet)}</strong></div>
        ${reportExportButton("seller")}
      </section>
      <section class="report-page-block buyer-report">
        ${reportHeader("REPORTE FINAL PARA COMPRADOR")}
        ${operationData("Comprador", operation.comprador, buyerCuit, operation.vendedor, sellerCuit)}
        ${operationNote}
        ${partyNote("Observaciones comprador", buyerObservation)}
        <div class="report-section"><h3>Carga real comprador</h3><table class="report-table control-table">${loadTableHead}<tbody>${buyerLines}${kgTotalReportRow}<tr class="report-total"><td colspan="9">Importe bruto venta</td><td>${moneyValue(buyerLinesTotal)}</td></tr></tbody></table></div>
        ${detailReport}
        ${hasPartialBilling ? "" : dueReport(buyerDueRows)}
        ${buyerLiquidationSummary}
        ${calc.efectivoComp || calc.comEfComp ? `<div class="report-section"><h3>Efectivo</h3><table class="report-table"><tbody>
          <tr><th>Efectivo</th><td>${moneyValue(calc.efectivoComp)}</td><th>Comision sobre efectivo</th><td>${moneyValue(calc.comEfComp)}</td></tr>
        </tbody></table></div>` : ""}
        <div class="report-net buyer-net total"><span>${finalNetLabel}</span><strong>${moneyValue(buyerFinalNet)}</strong></div>
        ${reportExportButton("buyer")}
      </section>
    </div>
  `;
}

function resetClientForm() {
  $("#client-form").reset();
  $all("#client-type option[data-existing-client-type]").forEach((option) => option.remove());
  $("#client-type").value = "Cliente";
  $("#client-id").value = "";
  state.selectedClientId = "";
  resetRenspaForm();
  $("#client-form-title").textContent = "Nuevo cliente";
  $("#client-cancel").hidden = true;
  $("#renspa-panel").hidden = true;
  $("#client-maintenance-panel").hidden = true;
  $("#client-maintenance-message").textContent = "";
  $("#client-merge-target").value = "";
  $("#renspa-list").innerHTML = "";
  $("#client-name-suggestions").hidden = true;
  $("#client-name-suggestions").innerHTML = "";
  setClientMessage("");
  setRenspaMessage("");
}

function setExistingClientType(value) {
  const select = $("#client-type");
  const type = String(value || "Cliente").trim() || "Cliente";
  $all("#client-type option[data-existing-client-type]").forEach((option) => option.remove());
  const existing = Array.from(select.options).some((option) => option.value === type);
  if (!existing) {
    const option = document.createElement("option");
    option.value = type;
    option.textContent = type;
    option.dataset.existingClientType = "1";
    select.appendChild(option);
  }
  select.value = type;
}

function resetRenspaForm() {
  state.editingRenspa = "";
  $("#renspa-name").value = "";
  $("#renspa-value").value = "";
  $("#renspa-value").disabled = false;
  $("#renspa-notes").value = "";
  $("#renspa-add").textContent = "Agregar RENSPA";
  $("#renspa-cancel").hidden = true;
}

async function loadRenspas(clientId) {
  if (!clientId) return;
  const response = await fetchJson(`/api/clientes/${encodeURIComponent(clientId)}/establecimientos`);
  const items = response.items || [];
  $("#renspa-list").innerHTML = items.length
    ? items.map((item) => `
        <div class="renspa-item">
          <strong>${escapeHtml(item.renspa)}</strong>
          <span>${escapeHtml(item.nombre || "Establecimiento")}</span>
          ${item.observaciones ? `<span>${escapeHtml(item.observaciones)}</span>` : ""}
          ${state.usuario?.rol === "CONSULTA" ? "" : `<div class="renspa-actions"><button type="button" class="small-button" data-renspa-edit="${escapeHtml(item.renspa)}" data-renspa-name="${escapeHtml(item.nombre || "")}" data-renspa-notes="${escapeHtml(item.observaciones || "")}">Modificar</button><button type="button" class="small-button danger-button" data-renspa-delete="${escapeHtml(item.renspa)}">Dar de baja</button></div>`}
        </div>
      `).join("")
    : `<div class="renspa-item"><span>Sin RENSPA asociados todavia.</span></div>`;
}

function editRenspaFromButton(button) {
  state.editingRenspa = button.dataset.renspaEdit || "";
  $("#renspa-name").value = button.dataset.renspaName || "";
  $("#renspa-value").value = state.editingRenspa;
  $("#renspa-value").disabled = false;
  $("#renspa-notes").value = button.dataset.renspaNotes || "";
  $("#renspa-add").textContent = "Guardar cambios";
  $("#renspa-cancel").hidden = false;
  setRenspaMessage("Editando RENSPA existente.");
}

async function deleteRenspa(renspa) {
  if (!state.selectedClientId || !renspa) return;
  const confirmed = window.confirm(`¿Dar de baja el RENSPA ${renspa}? No se elimina de operaciones ya cargadas, sólo deja de figurar como vigente en la ficha del cliente.`);
  if (!confirmed) return;
  setRenspaMessage("Dando de baja...");
  try {
    await fetchJson(`/api/clientes/${encodeURIComponent(state.selectedClientId)}/establecimientos/${encodeURIComponent(renspa)}`, { method: "DELETE" });
    if (state.editingRenspa === renspa) resetRenspaForm();
    await loadRenspas(state.selectedClientId);
    setRenspaMessage("RENSPA dado de baja correctamente.", "ok");
  } catch (error) {
    setRenspaMessage(error.message, "error");
  }
}

async function editClient(clientId) {
  const client = state.clientes.find((item) => String(item.id) === String(clientId));
  if (!client) return;
  state.selectedClientId = client.id;
  $("#client-search").value = client.nombre || "";
  $("#client-id").value = client.id;
  $("#client-name").value = client.nombre || "";
  $("#client-cuit").value = client.cuit || "";
  setExistingClientType(client.tipo);
  $("#client-notes").value = client.observaciones || "";
  $("#client-name-suggestions").hidden = true;
  $("#client-name-suggestions").innerHTML = "";
  $("#client-form-title").textContent = "Editar cliente";
  $("#client-cancel").hidden = false;
  $("#renspa-panel").hidden = false;
  $("#client-maintenance-panel").hidden = false;
  $("#client-maintenance-message").textContent = "";
  $("#client-merge-target").value = "";
  populateClientMergeTargets();
  renderClientes();
  setClientMessage("Editando cliente existente.");
  setRenspaMessage("");
  await loadRenspas(client.id);
}

async function applyClientMaintenance() {
  if (!state.selectedClientId) {
    $("#client-maintenance-message").textContent = "Primero seleccione un cliente.";
    $("#client-maintenance-message").className = "form-message error";
    return;
  }
  const action = $("#client-maintenance-action").value;
  const currentName = $("#client-name").value;
  try {
    if (action === "MERGE") {
      const targetName = $("#client-merge-target").value;
      const matches = state.clientes.filter((client) => normalizeSearch(client.nombre) === normalizeSearch(targetName) && String(client.id) !== String(state.selectedClientId));
      const target = matches[0] || state.clientes.find((client) => normalizeSearch(client.nombre).includes(normalizeSearch(targetName)) && String(client.id) !== String(state.selectedClientId));
      if (!targetName || !target) {
        throw new Error("Indique el cliente correcto de destino.");
      }
      const confirmed = window.confirm(`Se fusionará "${currentName}" dentro de "${target.nombre}". Las operaciones y cuenta corriente pasarán al cliente correcto. ¿Continuar?`);
      if (!confirmed) return;
      await fetchJson(`/api/clientes/${encodeURIComponent(state.selectedClientId)}/fusionar`, {
        method: "POST",
        body: JSON.stringify({ targetName: target.nombre, targetId: target.id })
      });
      $("#client-search").value = target.nombre;
    } else {
      const confirmed = window.confirm(`Se intentará eliminar "${currentName}". Sólo se permite si no tiene operaciones ni movimientos. ¿Continuar?`);
      if (!confirmed) return;
      await fetchJson(`/api/clientes/${encodeURIComponent(state.selectedClientId)}`, { method: "DELETE" });
      $("#client-search").value = "";
    }
    const [clientes, operaciones, cuenta] = await Promise.all([
      fetchJson("/api/clientes"),
      fetchJson("/api/operaciones"),
      fetchJson("/api/cuenta-corriente/resumen")
    ]);
    state.clientes = clientes.items || [];
    state.operaciones = operaciones.items || [];
    state.cuenta = applyCommissionInvoiceMarks(cuenta);
    resetClientForm();
    renderClientes();
    renderOperaciones();
    renderMetrics();
    populateCurrentAccountClients();
    $("#client-maintenance-message").textContent = "";
    setClientMessage("Depuracion aplicada correctamente.", "ok");
  } catch (error) {
    $("#client-maintenance-message").textContent = error.message;
    $("#client-maintenance-message").className = "form-message error";
  }
}

async function saveClient(event) {
  event.preventDefault();
  const id = $("#client-id").value;
  const editingClient = id
    ? state.clientes.find((client) => String(client.id) === String(id))
    : null;
  const payload = {
    nombre: $("#client-name").value,
    cuit: $("#client-cuit").value,
    tipo: $("#client-type").value,
    observaciones: $("#client-notes").value
  };

  if (editingClient && normalizeSearch(editingClient.nombre) !== normalizeSearch(payload.nombre)) {
    const confirmed = window.confirm(`Está por cambiar la razón social de "${editingClient.nombre}" a "${payload.nombre}". Las operaciones y la cuenta corriente asociadas a este cliente conservarán el vínculo con el nuevo nombre.\n\n¿Confirma este cambio?`);
    if (!confirmed) {
      setClientMessage("Cambio de razón social cancelado. El cliente no fue modificado.", "error");
      return;
    }
  }

  setClientMessage("Guardando...");

  try {
    const saved = await fetchJson(id ? `/api/clientes/${encodeURIComponent(id)}` : "/api/clientes", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(payload)
    });
    const clientes = await fetchJson("/api/clientes");
    state.clientes = clientes.items || [];
    const savedName = saved.item.nombre || payload.nombre;
    $("#client-search").value = savedName;
    resetClientForm();
    renderMetrics();
    renderClientes();
    setClientMessage("Cliente guardado correctamente. El formulario quedó listo para una nueva carga.", "ok");
  } catch (error) {
    setClientMessage(error.message, "error");
  }
}

async function addRenspa() {
  if (!state.selectedClientId) {
    setRenspaMessage("Primero hay que guardar o seleccionar el cliente.", "error");
    return;
  }
  setRenspaMessage("Guardando...");
  try {
    const editing = state.editingRenspa;
    await fetchJson(editing
      ? `/api/clientes/${encodeURIComponent(state.selectedClientId)}/establecimientos/${encodeURIComponent(editing)}`
      : `/api/clientes/${encodeURIComponent(state.selectedClientId)}/establecimientos`, {
      method: editing ? "PUT" : "POST",
      body: JSON.stringify({
        nombre: $("#renspa-name").value,
        renspa: $("#renspa-value").value,
        observaciones: $("#renspa-notes").value
      })
    });
    resetRenspaForm();
    await loadRenspas(state.selectedClientId);
    setRenspaMessage(editing ? "RENSPA actualizado correctamente." : "RENSPA agregado correctamente.", "ok");
  } catch (error) {
    setRenspaMessage(error.message, "error");
  }
}

async function init() {
  window.history.replaceState({ view: state.vista }, "", `#${state.vista}`);
  window.addEventListener("popstate", (event) => {
    const view = event.state?.view || preferredInitialView();
    state.restoringHistory = true;
    setView(view);
    state.restoringHistory = false;
  });
  $all("nav button").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.view));
  });
  $all("[data-go-view]").forEach((card) => {
    card.addEventListener("click", () => setView(card.dataset.goView));
  });
  $("#mobile-refresh").addEventListener("click", reloadAppData);
  $("#download-backup").addEventListener("click", downloadBackup);
  $("#dashboard-period-run").addEventListener("click", renderPeriodStats);
  $("#operation-search-run").addEventListener("click", renderOperationSearch);
  $("#buyer-summary-load").addEventListener("click", loadBuyerSummaryOperations);
  $("#buyer-summary-print").addEventListener("click", printBuyerSummary);
  $("#buyer-summary-mode").addEventListener("change", renderBuyerSummary);
  buyerSummaryFilterIds.forEach((id) => {
    $(`#buyer-summary-${id}`).addEventListener(id === "side" ? "change" : "input", () => {
      state.buyerSummaryRows = [];
      $("#buyer-summary-message").textContent = "";
      renderBuyerSummary();
    });
  });
  $("#buyer-summary-body").addEventListener("change", (event) => {
    const select = event.target.closest("[data-buyer-summary-select]");
    if (select) {
      const row = state.buyerSummaryRows.find((item) => String(item.operation.id) === String(select.dataset.buyerSummarySelect));
      if (row) row.selected = select.checked;
      renderBuyerSummary();
      return;
    }
    const troop = event.target.closest("[data-buyer-summary-troop]");
    if (troop) {
      const row = state.buyerSummaryRows.find((item) => String(item.operation.id) === String(troop.dataset.buyerSummaryTroop));
      if (row) row.troop = troop.value.trim() || "Sin identificar";
      renderBuyerSummary();
    }
  });
  $("#buyer-summary-body").addEventListener("input", (event) => {
    const troop = event.target.closest("[data-buyer-summary-troop]");
    if (!troop) return;
    const row = state.buyerSummaryRows.find((item) => String(item.operation.id) === String(troop.dataset.buyerSummaryTroop));
    if (row) row.troop = troop.value.trim() || "Sin identificar";
    renderBuyerSummaryGroups();
  });
  $("#real-commission-run").addEventListener("click", renderRealCommissionSummary);
  ["#real-commission-from", "#real-commission-to", "#real-commission-client", "#real-commission-status", "#real-commission-kind"].forEach((selector) => {
    $(selector).addEventListener("input", renderRealCommissionSummary);
    $(selector).addEventListener("change", renderRealCommissionSummary);
  });
  ["#calc-weight-shrink", "#calc-weight-heads", "#calc-weight-adjust"].forEach((selector) => {
    $(selector).addEventListener("input", renderWeightCalculator);
  });
  $("#calc-ticket-add").addEventListener("click", addWeightTicket);
  ["#calc-ticket-kg", "#calc-ticket-heads", "#calc-ticket-note"].forEach((selector) => {
    $(selector).addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        addWeightTicket();
      }
    });
  });
  $("#calc-ticket-clear").addEventListener("click", () => {
    state.weightTickets = [];
    renderWeightCalculator();
  });
  $("#calc-ticket-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-calc-ticket-remove]");
    if (!button) return;
    state.weightTickets = state.weightTickets.filter((ticket) => String(ticket.id) !== String(button.dataset.calcTicketRemove));
    renderWeightCalculator();
  });
  ["#period-type-filter", "#period-destination-filter", "#period-category-filter", "#period-client-filter"].forEach((selector) => {
    $(selector).addEventListener("input", schedulePeriodStats);
    $(selector).addEventListener("change", renderPeriodStats);
  });
  ["#operation-search-from", "#operation-search-to", "#operation-search-client", "#operation-search-type", "#operation-search-category", "#operation-search-status", "#operation-search-text"].forEach((selector) => {
    $(selector).addEventListener("input", scheduleOperationSearch);
    $(selector).addEventListener("change", renderOperationSearch);
  });
  $("#commissionist-load").addEventListener("click", () => refreshCommissionistOperations());
  $("#commissionist-generate").addEventListener("click", generateCommissionistMovement);
  $("#commissionist-invoice-generate").addEventListener("click", generateCommissionistInvoice);
  $("#commissionist-percent").addEventListener("input", renderCommissionistRows);
  $("#commissionist-client").addEventListener("input", renderCommissionistStatus);
  $("#commissionist-client").addEventListener("change", renderCommissionistStatus);
  $("#commissionist-body").addEventListener("change", handleCommissionistSelectionChange);
  $("#commissionist-invoice-body").addEventListener("change", handleCommissionistSelectionChange);
  $("#comisionistas").addEventListener("click", (event) => {
    const button = event.target.closest("[data-commissionist-open-operation]");
    if (button) openCommissionistOperation(button);
  });
  $("#operation-return-commissionist").addEventListener("click", () => window.history.back());
  $("#commissionist-status-body").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-commissionist-status-delete]");
    if (!button) return;
    const confirmed = window.confirm("Se anulara/eliminara este movimiento de cuenta corriente del comisionista. Si tiene pagos imputados, el sistema no lo va a permitir. ¿Continuar?");
    if (!confirmed) return;
    try {
      await fetchJson(`/api/cuenta-corriente/movimientos-externos/${encodeURIComponent(button.dataset.commissionistStatusDelete)}`, { method: "DELETE" });
      await reloadCurrentAccount();
      renderCommissionistStatus();
      await loadCommissionistOperations();
      $("#commissionist-message").textContent = "Movimiento de comision anulado correctamente.";
      $("#commissionist-message").className = "form-message ok";
    } catch (error) {
      $("#commissionist-message").textContent = error.message;
      $("#commissionist-message").className = "form-message error";
    }
  });

  $("#client-search").addEventListener("input", handleClientSearchInput);
  $("#client-show-all").addEventListener("click", () => {
    state.showAllClients = !state.showAllClients;
    renderClientes();
  });
  $("#client-name").addEventListener("input", renderClientNameSuggestions);
  $("#operation-seller-name").addEventListener("input", () => renderPartySuggestions("#operation-seller-name", "#operation-seller-suggestions", "#operation-seller-id"));
  $("#operation-buyer-name").addEventListener("input", () => renderPartySuggestions("#operation-buyer-name", "#operation-buyer-suggestions", "#operation-buyer-id"));
  $("#operation-consignee-name").addEventListener("input", () => renderPartySuggestions("#operation-consignee-name", "#operation-consignee-suggestions", "#operation-consignee-id"));
  $("#cc-client-search").addEventListener("input", renderCuentaCorriente);
  $("#cc-keyword-filter")?.addEventListener("input", renderCuentaCorriente);
  $("#cc-view-mode").addEventListener("change", () => {
    const label = document.querySelector("label:has(#cc-client-search)");
    if (label) {
      const mode = $("#cc-view-mode").value;
      label.childNodes[0].nodeValue = mode === "CONSIGNATARIA" ? "Buscar consignataria" : mode === "COMISIONISTA" ? "Buscar comisionista" : "Buscar cliente";
    }
    renderCuentaCorriente();
  });
  $("#cc-status-filter").addEventListener("change", renderCuentaCorriente);
  $("#cc-concept-filter").addEventListener("change", renderCuentaCorriente);
  $("#cc-operation-type-filter").addEventListener("change", renderCuentaCorriente);
  $("#cc-due-filter").addEventListener("change", renderCuentaCorriente);
  $("#cc-date-from").addEventListener("change", renderCuentaCorriente);
  $("#cc-date-to").addEventListener("change", renderCuentaCorriente);
  $("#cc-associated-account-filter")?.addEventListener("input", renderCuentaCorriente);
  $("#cc-origin-type-filter")?.addEventListener("input", renderCuentaCorriente);
  $("#cc-due-date-from").addEventListener("change", renderCuentaCorriente);
  $("#cc-due-date-to").addEventListener("change", renderCuentaCorriente);
  $("#cc-due-period-status").addEventListener("change", renderCuentaCorriente);
  $("#cc-due-cash-only").addEventListener("change", (event) => {
    $("#cc-concept-filter").value = event.currentTarget.checked ? "EFECTIVO" : "TODOS";
    renderCuentaCorriente();
  });
  $("#cc-commission-invoice-save")?.addEventListener("click", generateClientCommissionInvoice);
  $("#cc-cheque-replacement-form").addEventListener("submit", saveCurrentAccountChequeReplacement);
  $("#cc-cheque-replacement-form").addEventListener("change", renderCurrentAccountChequeReplacementTotal);
  $("#cc-cheque-replacement-form").elements.importe.addEventListener("input", renderCurrentAccountChequeReplacementTotal);
  $("#cc-cheque-replacement-close").addEventListener("click", () => $("#cc-cheque-replacement").close());
  $("#cc-commission-credit-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-commission-credit-invoice]");
    if (button) openCommissionCreditNote(button.dataset.commissionCreditInvoice);
  });
  $("#cc-commission-credit-form").addEventListener("submit", saveCommissionCreditNote);
  $("#cc-commission-credit-cancel").addEventListener("click", () => {
    $("#cc-commission-credit-form").hidden = true;
    $("#cc-commission-credit-message").textContent = "";
  });
  $("#cc-commission-invoice-body")?.addEventListener("change", (event) => {
    if (event.target.closest("[data-cc-commission-invoice-row]")) refreshClientCommissionInvoiceSummary();
  });
  $all("[data-cc-tab]").forEach((button) => {
    button.addEventListener("click", () => setCurrentAccountTab(button.dataset.ccTab));
  });
  $("#cc-refresh-account").addEventListener("click", refreshCurrentAccountView);
  $("#cc-print-report").addEventListener("click", () => printCurrentAccountReport());
  $("#cc-download-excel").addEventListener("click", (event) => downloadCurrentAccountExcel(event, "ESTADO"));
  $("#cc-download-due-excel").addEventListener("click", (event) => downloadCurrentAccountExcel(event, "VENCIMIENTOS"));
  $("#cc-overpayment-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-cc-overpayment-receipt]");
    if (!button) return;
    const receipt = (state.cuenta?.pagos || []).find((row) => row.id === button.dataset.ccOverpaymentReceipt);
    if (receipt) printCurrentAccountReceipt(receipt);
  });
  $("#cc-account-layout").addEventListener("change", renderCuentaCorriente);
  $("#cc-operation-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-cc-payment-receipt]");
    if (!button) return;
    const payment = (state.cuenta?.pagos || []).find((item) => String(item.id) === button.dataset.ccPaymentReceipt);
    if (payment) printCurrentAccountReceipt(payment, false, button.hasAttribute("data-cc-receipt-original"));
  });
  $("#cc-print-due-report").addEventListener("click", () => printCurrentAccountDueReport({ fromDuePanel: true }));
  $("#cc-export-calendar").addEventListener("click", exportCurrentAccountCalendar);
  $("#cc-export-calendar-csv").addEventListener("click", exportCurrentAccountCalendarCsv);
  $("#cc-calendar-range").addEventListener("change", () => {
    const mode = $("#cc-calendar-range").value;
    const range = calendarRangeDates();
    if (mode !== "CUSTOM") {
      $("#cc-calendar-from").value = range.from ? dateToInputValue(range.from) : "";
      $("#cc-calendar-to").value = range.to ? dateToInputValue(range.to) : "";
    }
  });
  $("#dashboard-print-due-range")?.addEventListener("click", () => {
    const range = getDashboardDueReportRange();
    printCurrentAccountDueReport({ customRange: range, all: true });
  });
  $("#cash-form").addEventListener("submit", saveCashMovement);
  $("#cash-clear").addEventListener("click", resetCashForm);
  $("#cash-print").addEventListener("click", printCashReport);
  $("#cash-amount").addEventListener("focus", (event) => unformatMoneyInput(event.target));
  $("#cash-amount").addEventListener("blur", (event) => formatMoneyInput(event.target));
  ["#cash-filter-status", "#cash-filter-source", "#cash-filter-paid-by", "#cash-filter-category"].forEach((selector) => {
    $(selector)?.addEventListener("input", renderCajaDiaria);
    $(selector)?.addEventListener("change", renderCajaDiaria);
  });
  $("#cash-clear-filters")?.addEventListener("click", clearCashFilters);
  $all("[data-cash-tab]").forEach((button) => {
    button.addEventListener("click", () => setCashTab(button.dataset.cashTab));
  });
  const internalReceiptForm = $("#cash-internal-receipt-form");
  internalReceiptForm.addEventListener("submit", saveInternalReceipt);
  internalReceiptForm.elements.importe.addEventListener("input", formatInternalReceiptAmount);
  internalReceiptForm.elements.importe.addEventListener("blur", ({ target }) => {
    if (target.value && /^\$ [\d.]+(?:,\d*)?$/.test(target.value)) formatMoneyInput(target);
  });
  $("#cash-internal-receipt-search").addEventListener("input", renderInternalReceipts);
  $("#cash-internal-receipt-body").addEventListener("click", handleInternalReceiptsClick);
  $("#gahan-opening-form").addEventListener("submit", saveGahanOpening);
  $("#gahan-movement-form").addEventListener("submit", saveGahanMovement);
  $("#gahan-movement-form").elements.tipo.addEventListener("change", syncGahanMovementForm);
  $("#gahan-account-filter").addEventListener("change", renderGahanAccount);
  $("#gahan-movements-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-gahan-void]");
    if (button && window.confirm("Se anulara este movimiento y su IVA asociado, si corresponde. Continuar?")) {
      runGahanRequest(`/api/gahan/movimientos/${encodeURIComponent(button.dataset.gahanVoid)}/anular`, { method: "POST" }, "Movimiento anulado.");
    }
  });
  $("#cash-rec-form").addEventListener("submit", saveCashReconciliation);
  $("#cash-rec-clear").addEventListener("click", resetCashReconciliationForm);
  $("#cash-rec-amount").addEventListener("focus", (event) => unformatMoneyInput(event.target));
  $("#cash-rec-amount").addEventListener("blur", (event) => {
    formatMoneyInput(event.target);
    renderCashReconciliationBreakdown();
    renderCashReconciliationApplications();
  });
  $("#cash-rec-break-amount").addEventListener("focus", (event) => unformatMoneyInput(event.target));
  $("#cash-rec-break-amount").addEventListener("blur", (event) => formatMoneyInput(event.target));
  $("#cash-rec-break-add").addEventListener("click", addCashReconciliationBreakdown);
  $("#cash-rec-app-amount").addEventListener("focus", (event) => unformatMoneyInput(event.target));
  $("#cash-rec-app-amount").addEventListener("blur", (event) => formatMoneyInput(event.target));
  $("#cash-rec-app-add").addEventListener("click", addCashReconciliationApplication);
  $("#cash-rec-pay-amount").addEventListener("focus", (event) => unformatMoneyInput(event.target));
  $("#cash-rec-pay-amount").addEventListener("blur", (event) => formatMoneyInput(event.target));
  $("#cash-rec-pay-save").addEventListener("click", applyCashReconciliationPayment);
  $("#cash-rec-print").addEventListener("click", () => printCashReconciliationReport());
  $("#cash-rec-summary-print").addEventListener("click", printCashReconciliationSummaryReport);
  $("#cash-rec-app-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-cash-rec-app-edit]");
    const removeButton = event.target.closest("[data-cash-rec-app-remove]");
    if (editButton) {
      editCashReconciliationApplication(editButton.dataset.cashRecAppEdit);
      return;
    }
    if (!removeButton) return;
    if (String(editingCashReconciliationApplicationId) === String(removeButton.dataset.cashRecAppRemove)) {
      editingCashReconciliationApplicationId = "";
      $("#cash-rec-app-add").textContent = "Agregar aplicacion";
      $("#cash-rec-app-concept").value = "";
      $("#cash-rec-app-to").value = "";
      $("#cash-rec-app-amount").value = "";
    }
    cashReconciliationApplications = cashReconciliationApplications.filter((item) => item.id !== removeButton.dataset.cashRecAppRemove);
    renderCashReconciliationApplications();
  });
  $("#cash-rec-break-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-cash-rec-break-edit]");
    const removeButton = event.target.closest("[data-cash-rec-break-remove]");
    if (editButton) {
      editCashReconciliationBreakdown(editButton.dataset.cashRecBreakEdit);
      return;
    }
    if (!removeButton) return;
    if (String(editingCashReconciliationBreakdownId) === String(removeButton.dataset.cashRecBreakRemove)) {
      editingCashReconciliationBreakdownId = "";
      $("#cash-rec-break-add").textContent = "Agregar detalle";
      $("#cash-rec-break-concept").value = "";
      $("#cash-rec-break-detail").value = "";
      $("#cash-rec-break-amount").value = "";
    }
    cashReconciliationBreakdown = cashReconciliationBreakdown.filter((item) => item.id !== removeButton.dataset.cashRecBreakRemove);
    renderCashReconciliationBreakdown();
  });
  $("#cash-rec-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-cash-rec-edit]");
    const deleteButton = event.target.closest("[data-cash-rec-delete]");
    const printButton = event.target.closest("[data-cash-rec-print]");
    if (printButton) printCashReconciliationReport(printButton.dataset.cashRecPrint);
    if (editButton) {
      const item = (state.cajaConciliaciones.items || []).find((row) => row.id === editButton.dataset.cashRecEdit);
      if (item) fillCashReconciliationForm(item);
    }
    if (deleteButton) deleteCashReconciliation(deleteButton.dataset.cashRecDelete);
  });
  $("#cash-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-cash-edit]");
    const deleteButton = event.target.closest("[data-cash-delete]");
    if (editButton) {
      const item = (state.caja.items || []).find((row) => row.id === editButton.dataset.cashEdit);
      if (item) fillCashForm(item);
    }
    if (deleteButton) deleteCashMovement(deleteButton.dataset.cashDelete);
  });
  $("#document-form").addEventListener("submit", saveDocument);
  $("#document-clear").addEventListener("click", resetDocumentForm);
  $("#document-show-all").addEventListener("click", () => {
    documentFilterIds = [];
    clearDocumentPreview();
    renderDocumentos();
    setDocumentMessage("");
  });
  $("#document-body").addEventListener("click", (event) => {
    const viewButton = event.target.closest("[data-document-view]");
    if (viewButton) {
      showDocumentPreview(viewButton.dataset.documentView);
      return;
    }
    const deleteButton = event.target.closest("[data-document-delete]");
    if (deleteButton) deleteDocument(deleteButton.dataset.documentDelete);
  });
  $all("[data-fields-tab]").forEach((button) => {
    button.addEventListener("click", () => showFieldsTab(button.dataset.fieldsTab || "contratos"));
  });
  ["#field-summary-role", "#field-summary-party", "#field-summary-farm", "#field-summary-month"].forEach((selector) =>
    $(selector).addEventListener("change", renderFieldSummary));
  $("#field-summary-print").addEventListener("click", printFieldSummary);
  $("#field-cretal-farm").addEventListener("change", fieldCretalParties);
  $("#field-cretal-owner").addEventListener("change", fieldCretalParties);
  $("#field-cretal-form").addEventListener("submit", (event) => saveFieldCretalForm(event));
  $("#field-cretal-payment-form").addEventListener("submit", (event) => saveFieldCretalForm(event, true));
  $("#field-cretal-payment-cancel").addEventListener("click", closeFieldCretalPayment);
  $("#field-cretal-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-cretal-bill]");
    if (button) openFieldCretalPayment(button);
  });
  $("#field-lease-cretal-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-cretal-bill]");
    if (button) openFieldCretalPayment(button);
  });
  $all("[data-fields-tab-go]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.fieldsTabGo === "nuevo") resetFieldContractForm();
      showFieldsTab(button.dataset.fieldsTabGo || "contratos");
    });
  });
  $("#field-contract-form").addEventListener("submit", saveFieldContract);
  $("#field-contract-clear").addEventListener("click", () => {
    resetFieldContractForm();
    showFieldsTab("nuevo");
  });
  $("#field-contract-use").addEventListener("click", () => useFieldContractInCalculation());
  $("#field-contract-pdf-upload").addEventListener("click", uploadFieldContractPdf);
  $("#field-contract-pdf-open").addEventListener("click", () => openFieldContractPdf());
  $("#field-contract-party-add").addEventListener("click", addFieldContractPartyRow);
  $("#field-contract-line-add").addEventListener("click", addFieldContractLineRow);
  $("#field-contract-installment-add").addEventListener("click", addFieldContractInstallmentRow);
  $("#field-contract-installment-cancel").addEventListener("click", () => {
    clearFieldContractInstallmentInputs();
    renderFieldContractInstallmentRows();
    setFieldContractMessage("Edicion de cuota cancelada.");
  });
  $all("#field-contract-form input, #field-contract-form select, #field-contract-form textarea").forEach((node) => {
    node.addEventListener("input", () => {
      syncFieldContractFormToActive();
      syncFieldContractRuleMode();
    });
    node.addEventListener("change", () => {
      syncFieldContractFormToActive();
      syncFieldContractRuleMode();
    });
  });
  syncFieldContractRuleMode();
  $("#field-contract-search").addEventListener("input", renderFieldContractSuggestions);
  $("#field-contract-search").addEventListener("change", () => {
    const item = findFieldContractBySearch();
    if (item) {
      fillFieldContractForm(item);
      showFieldsTab("nuevo");
      useFieldContractInCalculation(item);
    }
  });
  $("#field-contract-suggestions").addEventListener("click", (event) => {
    const button = event.target.closest("[data-field-contract-pick]");
    if (!button) return;
    const item = (state.fieldContracts || []).find((row) => String(row.id) === String(button.dataset.fieldContractPick));
    if (!item) return;
    fillFieldContractForm(item);
    $("#field-contract-suggestions").hidden = true;
    $("#field-contract-suggestions").innerHTML = "";
    showFieldsTab("nuevo");
    useFieldContractInCalculation(item);
  });
  $("#field-contract-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-field-contract-edit]");
    const useButton = event.target.closest("[data-field-contract-use-row]");
    const docButton = event.target.closest("[data-field-contract-doc]");
    const deleteButton = event.target.closest("[data-field-contract-delete]");
    const id = editButton?.dataset.fieldContractEdit
      || useButton?.dataset.fieldContractUseRow
      || docButton?.dataset.fieldContractDoc
      || deleteButton?.dataset.fieldContractDelete;
    if (!id) return;
    const item = (state.fieldContracts || []).find((row) => String(row.id) === String(id));
    if (editButton && item) {
      fillFieldContractForm(item);
      showFieldsTab("nuevo");
      setFieldContractMessage("Contrato cargado para editar.", "ok");
    }
    if (useButton && item) {
      useFieldContractInCalculation(item);
      showFieldsTab("calculo");
    }
    if (docButton) openFieldContractPdf(id);
    if (deleteButton) deleteFieldContract(id);
  });
  $("#field-contract-party-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-field-contract-party-remove]");
    if (!button) return;
    state.fieldContractPartyRows = state.fieldContractPartyRows.filter((item) => String(item.id) !== String(button.dataset.fieldContractPartyRemove));
    renderFieldContractPartyRows();
    syncFieldContractFormToActive();
  });
  $("#field-contract-line-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-field-contract-line-edit]");
    const removeButton = event.target.closest("[data-field-contract-line-remove]");
    if (editButton) {
      editFieldContractLineRow(editButton.dataset.fieldContractLineEdit);
      return;
    }
    if (!removeButton) return;
    const removedId = String(removeButton.dataset.fieldContractLineRemove);
    state.fieldContractLineRows = state.fieldContractLineRows.filter((item) => String(item.id) !== removedId);
    if (String(state.editingFieldContractLineId) === removedId) clearFieldContractLineInputs();
    renderFieldContractLineRows();
    syncFieldContractFormToActive();
  });
  $("#field-contract-installment-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-field-contract-installment-edit]");
    const removeButton = event.target.closest("[data-field-contract-installment-remove]");
    if (editButton) {
      editFieldContractInstallmentRow(editButton.dataset.fieldContractInstallmentEdit);
      return;
    }
    if (!removeButton) return;
    const removedId = String(removeButton.dataset.fieldContractInstallmentRemove);
    state.fieldContractInstallmentRows = state.fieldContractInstallmentRows.filter((item) => String(item.id) !== removedId);
    if (String(state.editingFieldContractInstallmentId) === removedId) clearFieldContractInstallmentInputs();
    renderFieldContractInstallmentRows();
    syncFieldContractFormToActive();
  });
  $("#field-lease-form").addEventListener("submit", saveFieldLease);
  $("#field-lease-clear").addEventListener("click", resetFieldLeaseForm);
  $("#field-lease-print-general")?.addEventListener("click", () => printCurrentFieldLeaseReport("GENERAL"));
  $("#field-lease-receipt-landlord")?.addEventListener("click", () => printCurrentFieldLeaseReceipt("ARRENDADOR"));
  $("#field-lease-receipt-tenant")?.addEventListener("click", () => printCurrentFieldLeaseReceipt("ARRENDATARIO"));
  $("#field-receipt-tab-landlord")?.addEventListener("click", () => printCurrentFieldLeaseReceipt("ARRENDADOR"));
  $("#field-receipt-tab-tenant")?.addEventListener("click", () => printCurrentFieldLeaseReceipt("ARRENDATARIO"));
  $("#field-quote-add").addEventListener("click", addFieldQuoteRow);
  $("#field-quote-cancel")?.addEventListener("click", () => {
    clearFieldQuoteInputs();
    renderFieldQuoteRows();
    setFieldLeaseMessage("Edicion de cotizacion cancelada.");
  });
  $("#field-payment-preset-add")?.addEventListener("click", addSelectedFieldLeasePresetPayments);
  $("#field-payment-preset-body")?.addEventListener("change", (event) => {
    if (event.target.closest("[data-field-payment-preset]")) updateSelectedFieldLeasePresetPaymentAmount();
  });
  $("#field-payment-add").addEventListener("click", addFieldLeasePaymentRow);
  $("#field-payment-commission-register")?.addEventListener("click", addFieldLeaseCommissionRow);
  $("#field-adjustment-add")?.addEventListener("click", addFieldLeaseAdjustmentRow);
  ["#field-adjustment-original-amount", "#field-adjustment-new-amount", "#field-adjustment-original-commission", "#field-adjustment-new-commission"].forEach((selector) => {
    $(selector)?.addEventListener("input", syncFieldLeaseAdjustmentDifference);
    $(selector)?.addEventListener("change", syncFieldLeaseAdjustmentDifference);
  });
  $("#field-payment-commission-mode")?.addEventListener("change", syncFieldPaymentCommissionMode);
  $("#field-payment-commission-add")?.addEventListener("change", () => syncFieldPaymentCommissionShortcut("ADD"));
  $("#field-payment-commission-deduct")?.addEventListener("change", () => syncFieldPaymentCommissionShortcut("DEDUCT"));
  $("#field-quote-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-field-quote-edit]");
    if (editButton) {
      editFieldQuoteRow(editButton.dataset.fieldQuoteEdit);
      return;
    }
    const removeButton = event.target.closest("[data-field-quote-remove]");
    if (!removeButton) return;
    const removedId = String(removeButton.dataset.fieldQuoteRemove);
    state.fieldQuoteRows = state.fieldQuoteRows.filter((item) => String(item.id) !== removedId);
    if (String(state.editingFieldQuoteId) === removedId) clearFieldQuoteInputs();
    renderFieldQuoteRows();
    syncFieldQuoteAverageToPrice();
    updateFieldLeasePreview();
  });
  $("#field-payment-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-field-payment-remove]");
    if (!button) return;
    state.fieldLeasePaymentRows = state.fieldLeasePaymentRows.filter((item) => String(item.id) !== String(button.dataset.fieldPaymentRemove));
    updateFieldLeasePreview();
  });
  $("#field-adjustment-body")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-field-adjustment-remove]");
    if (!button) return;
    state.fieldLeaseAdjustmentRows = state.fieldLeaseAdjustmentRows.filter((item) => String(item.id) !== String(button.dataset.fieldAdjustmentRemove));
    renderFieldLeaseAdjustmentRows();
  });
  $("#field-lease-party-distribution-body")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-field-party-receipt]");
    if (!button) return;
    printCurrentFieldLeasePartyReceipt(button.dataset.fieldPartyReceipt || "");
  });
  $("#field-party-receipts-body")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-field-party-receipt]");
    if (!button) return;
    printCurrentFieldLeasePartyReceipt(button.dataset.fieldPartyReceipt || "");
  });
  $("#field-line-quote-body")?.addEventListener("input", (event) => {
    if (!event.target.closest("[data-field-line-quote]")) return;
    updateFieldLeasePreview();
  });
  $("#field-product-quote-body")?.addEventListener("input", (event) => {
    const input = event.target.closest("[data-field-product-quote]");
    if (!input) return;
    const product = String(input.dataset.fieldProductQuote || "");
    if (parseMoneyInput(input.value || 0)) fieldLeaseManualProductQuoteKeys.add(product);
    else fieldLeaseManualProductQuoteKeys.delete(product);
    const body = $("#field-line-quote-body");
    if (body) body.dataset.signature = "";
    updateFieldLeasePreview();
  });
  $("#field-product-quote-body")?.addEventListener("change", (event) => {
    if (!event.target.closest("[data-field-product-quote-unit]")) return;
    const body = $("#field-line-quote-body");
    if (body) body.dataset.signature = "";
    updateFieldLeasePreview();
  });
  $("#field-lease-installment").addEventListener("change", () => {
    const selected = selectedFieldLeaseInstallment();
    if (selected?.vencimiento && $("#field-lease-due-date")) {
      $("#field-lease-due-date").value = formatDateForInput(selected.vencimiento);
    }
    updateFieldLeasePreview();
  });
  $all("#field-lease-form input, #field-lease-form select, #field-lease-form textarea").forEach((node) => {
    node.addEventListener("input", updateFieldLeasePreview);
    node.addEventListener("change", updateFieldLeasePreview);
  });
  $("#field-lease-body").addEventListener("click", (event) => {
    const openButton = event.target.closest("[data-field-lease-open]");
    const printButton = event.target.closest("[data-field-lease-print]");
    const receiptButton = event.target.closest("[data-field-lease-receipt]");
    const deleteButton = event.target.closest("[data-field-lease-delete]");
    if (openButton) {
      const item = (state.fieldLeases || []).find((row) => row.id === openButton.dataset.fieldLeaseOpen);
      fillFieldLeaseForm(item);
    }
    if (printButton) {
      const item = (state.fieldLeases || []).find((row) => row.id === printButton.dataset.fieldLeasePrint);
      if (item) printFieldLeaseReport(item, printButton.dataset.fieldLeaseAudience || "INTERNO");
    }
    if (receiptButton) {
      const item = (state.fieldLeases || []).find((row) => row.id === receiptButton.dataset.fieldLeaseReceipt);
      if (item) printFieldLeaseReceipt(item, receiptButton.dataset.fieldLeaseReceiptRole || "ARRENDADOR");
    }
    const partyReceiptButton = event.target.closest("[data-field-lease-party-receipt]");
    if (partyReceiptButton) {
      const item = (state.fieldLeases || []).find((row) => row.id === partyReceiptButton.dataset.fieldLeasePartyReceipt);
      if (item) printFieldLeaseReceipt(item, "ARRENDADOR", partyReceiptButton.dataset.fieldPartyKey || "");
    }
    if (deleteButton) deleteFieldLease(deleteButton.dataset.fieldLeaseDelete);
  });
  $("#field-due-refresh")?.addEventListener("click", () => {
    loadFieldModuleData(true).catch((error) => {
      const node = $("#field-due-message");
      if (!node) return;
      node.textContent = error.message;
      node.className = "form-message error";
    });
  });
  ["#field-due-from", "#field-due-to", "#field-due-status", "#field-due-search"].forEach((selector) => {
    $(selector)?.addEventListener("input", renderFieldDueAgenda);
    $(selector)?.addEventListener("change", renderFieldDueAgenda);
  });
  $("#field-due-body")?.addEventListener("click", (event) => {
    const openButton = event.target.closest("[data-field-due-open]");
    const calcButton = event.target.closest("[data-field-due-calc]");
    if (openButton) {
      const item = (state.fieldLeases || []).find((row) => String(row.id) === String(openButton.dataset.fieldDueOpen));
      if (item) fillFieldLeaseForm(item, fieldDueAgendaRows().find((row) => row.lease?.id === item.id));
    }
    if (calcButton) {
      openFieldDueCalculation(
        calcButton.dataset.fieldDueCalc || "",
        calcButton.dataset.fieldDueDate || "",
        calcButton.dataset.fieldDueInstallment || ""
      );
    }
  });
  $("#cc-open-external").addEventListener("click", () => openCurrentAccountPanel("#cc-external-panel"));
  $("#cc-close-external").addEventListener("click", () => {
    state.editingExternalMovementId = "";
    $("#cc-external-panel").hidden = true;
  });
  $("#cc-save-external").addEventListener("click", saveExternalCurrentAccountMovement);
  $("#cc-external-concept").addEventListener("change", syncExternalConceptFields);
  $("#cc-external-multiple-due").addEventListener("change", toggleExternalDuePanel);
  $("#cc-external-due-add").addEventListener("click", addExternalDueRow);
  $("#cc-external-due-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-cc-edit-external-due]");
    if (editButton) {
      editExternalDueRow(editButton.dataset.ccEditExternalDue);
      return;
    }
    const button = event.target.closest("[data-cc-remove-external-due]");
    if (!button) return;
    state.externalDueRows = state.externalDueRows.filter((item) => item.id !== button.dataset.ccRemoveExternalDue);
    if (state.editingExternalDueRowId === button.dataset.ccRemoveExternalDue) {
      state.editingExternalDueRowId = "";
      $("#cc-external-due-add").textContent = "Agregar vencimiento";
      setMoneyInput("#cc-external-due-amount", 0);
    }
    renderExternalDueRows();
  });
  $("#cc-external-amount").addEventListener("input", renderExternalDueRows);
  $("#cc-external-mag-net").addEventListener("input", renderExternalDueRows);
  $("#cc-external-mag-iva").addEventListener("input", renderExternalDueRows);
  $("#cc-external-commission-base").addEventListener("input", syncExternalCommissionAmount);
  $("#cc-external-commission-percent").addEventListener("input", syncExternalCommissionAmount);
  $("#cc-open-payment").addEventListener("click", () => openCurrentAccountPanel("#cc-payment-panel"));
  $("#cc-close-payment").addEventListener("click", () => { $("#cc-payment-panel").hidden = true; });
  $("#cc-save-payment").addEventListener("click", () => saveCurrentAccountPayment());
  $("#cc-save-payment-receipt").addEventListener("click", () => saveCurrentAccountPayment(true));
  $("#cc-payment-client").addEventListener("input", () => {
    currentAccountCollectionAmountManual = false;
    renderCurrentAccountImputations();
    if ($("#cc-payment-type").value === "FONDO") renderFundSourceOptions();
    renderCompensationBalancePreview();
  });
  $("#cc-comp-origin").addEventListener("change", refreshPrimaryImputationSummary);
  $("#cc-fund-source").addEventListener("change", syncSelectedFundSource);
  $("#cc-payment-type").addEventListener("change", () => {
    currentAccountCollectionAmountManual = false;
    $("#cc-counterparty-type").value = $("#cc-payment-type").value === "PAGO" ? "COBRO" : "PAGO";
    syncCurrentAccountPaymentMode();
    renderCurrentAccountImputations();
    renderCurrentAccountCounterpartyImputations();
  });
  $("#cc-apply-advance-body").addEventListener("change", (event) => {
    if (event.target.matches("[data-cc-apply-advance]")) {
      event.target.closest("tr").querySelector("[data-cc-advance-amount]").disabled = !event.target.checked;
    }
    refreshCurrentAccountAdvanceSummary({ updateSuggestedAmount: true });
  });
  $("#cc-apply-advance-body").addEventListener("input", (event) => {
    if (event.target.matches("[data-cc-advance-amount]")) refreshCurrentAccountAdvanceSummary({ updateSuggestedAmount: true });
  });
  $("#cc-payment-amount").addEventListener("input", () => {
    if ($("#cc-payment-type").value === "COBRO") currentAccountCollectionAmountManual = true;
    refreshCurrentAccountAdvanceSummary();
  });
  $("#cc-counterparty-enabled").addEventListener("change", () => {
    $("#cc-counterparty-panel").hidden = !$("#cc-counterparty-enabled").checked;
    renderCurrentAccountCounterpartyImputations();
  });
  $("#cc-counterparty-client").addEventListener("input", renderCurrentAccountCounterpartyImputations);
  $("#cc-counterparty-type").addEventListener("change", renderCurrentAccountCounterpartyImputations);
  $("#cc-add-instrument").addEventListener("click", addCurrentAccountInstrument);
  $("#cc-instrument-method").addEventListener("change", toggleCurrentAccountDollarInstrumentFields);
  $("#cc-instrument-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-cc-remove-instrument]");
    if (!button) return;
    currentPaymentInstruments = currentPaymentInstruments.filter((item) => item.id !== button.dataset.ccRemoveInstrument);
    renderCurrentAccountInstruments();
  });
  $("#cc-imputation-body").addEventListener("change", (event) => {
    if (event.target.matches("[data-cc-impute], [data-cc-impute-group]")) {
      refreshPrimaryImputationSummary();
      return;
    }
    if (event.target.matches("[data-cc-apply-amount]")) {
      const checkbox = event.target.closest("tr")?.querySelector("[data-cc-impute], [data-cc-impute-group]");
      const available = Number(checkbox?.dataset.ccPending || 0);
      event.target.value = moneyValue(Math.min(Math.max(parseMoneyInput(event.target.value), 0), available));
      refreshPrimaryImputationSummary();
    }
  });
  $("#cc-imputation-body").addEventListener("input", (event) => {
    if (!event.target.matches("[data-cc-apply-amount]")) return;
    const checkbox = event.target.closest("tr")?.querySelector("[data-cc-impute], [data-cc-impute-group]");
    if (checkbox && !checkbox.checked) checkbox.checked = true;
    refreshPrimaryImputationSummary();
  });
  $("#cc-discount-only").addEventListener("change", refreshPrimaryImputationSummary);
  $("#cc-counterparty-body").addEventListener("change", (event) => {
    if (event.target.matches("[data-cc-counterparty-impute]")) refreshCounterpartyImputationSummary();
  });
  $("#cc-funds-summary-body").addEventListener("click", async (event) => {
    const receiptButton = event.target.closest("[data-cc-fund-receipt]");
    if (receiptButton) {
      const payment = (state.cuenta.pagos || []).find((item) => item.id === receiptButton.dataset.ccFundReceipt);
      if (payment) printCurrentAccountReceipt(payment);
      return;
    }
    const cancelButton = event.target.closest("[data-cc-fund-cancel]");
    if (!cancelButton) return;
    const confirmed = window.confirm("Se anulara este movimiento del fondo disponible. El historial quedara conservado. ¿Continuar?");
    if (!confirmed) return;
    await fetchJson(`/api/cuenta-corriente/pagos-cobros/${encodeURIComponent(cancelButton.dataset.ccFundCancel)}/anular`, { method: "POST" });
    await reloadCurrentAccount();
  });
  $("#cc-movements-body").addEventListener("click", async (event) => {
    const quickPaymentButton = event.target.closest("[data-cc-quick-payment]");
    if (quickPaymentButton) {
      openCurrentAccountQuickPayment(quickPaymentButton.dataset.ccQuickPayment);
      return;
    }
    const attachDocumentButton = event.target.closest("[data-document-attach]");
    if (attachDocumentButton) {
      fillDocumentFormFromMovement(JSON.parse(decodeURIComponent(attachDocumentButton.dataset.documentAttach)));
      return;
    }
    const listDocumentButton = event.target.closest("[data-document-list]");
    if (listDocumentButton) {
      openDocumentsForMovement(JSON.parse(decodeURIComponent(listDocumentButton.dataset.documentList)));
      return;
    }
    const replacementButton = event.target.closest("[data-cc-replace-cheques]");
    if (replacementButton) {
      openCurrentAccountChequeReplacement(replacementButton.dataset.ccReplaceCheques);
      return;
    }
    const receiptButton = event.target.closest("[data-cc-payment-receipt]");
    if (receiptButton) {
      const payment = (state.cuenta.pagos || []).find((item) => item.id === receiptButton.dataset.ccPaymentReceipt);
      if (payment) printCurrentAccountReceipt(payment, false, receiptButton.hasAttribute("data-cc-receipt-original"));
      return;
    }
    const printPaymentButton = event.target.closest("[data-cc-payment-print]");
    if (printPaymentButton) {
      const payment = (state.cuenta.pagos || []).find((item) => item.id === printPaymentButton.dataset.ccPaymentPrint);
      if (payment) printCurrentAccountReceipt(payment, true);
      return;
    }
    const cancelButton = event.target.closest("[data-cc-payment-cancel]");
    if (cancelButton) {
      const confirmed = window.confirm("Se anulará el comprobante y su contrapartida, si existe. Los movimientos imputados volverán a quedar pendientes. ¿Continuar?");
      if (!confirmed) return;
      await fetchJson(`/api/cuenta-corriente/pagos-cobros/${encodeURIComponent(cancelButton.dataset.ccPaymentCancel)}/anular`, { method: "POST" });
      await reloadCurrentAccount();
      return;
    }
    const reportButton = event.target.closest("[data-cc-operation-report]");
    if (reportButton) {
      setView("operaciones");
      await openSale(reportButton.dataset.ccOperationReport, "report");
      return;
    }
    const editExternalButton = event.target.closest("[data-cc-edit-external]");
    if (editExternalButton) {
      openExternalMovementEdit(editExternalButton.dataset.ccEditExternal);
      return;
    }
    const deleteExternalButton = event.target.closest("[data-cc-delete-external]");
    if (deleteExternalButton) {
      const confirmed = window.confirm("Se eliminará este movimiento externo. Si es Venta MAG, también se elimina su renglón asociado. ¿Continuar?");
      if (!confirmed) return;
      await fetchJson(`/api/cuenta-corriente/movimientos-externos/${encodeURIComponent(deleteExternalButton.dataset.ccDeleteExternal)}`, { method: "DELETE" });
      await reloadCurrentAccount();
    }
  });
  $("#cc-due-body").addEventListener("click", (event) => {
    const quickPaymentButton = event.target.closest("[data-cc-quick-payment]");
    if (quickPaymentButton) {
      openCurrentAccountQuickPayment(quickPaymentButton.dataset.ccQuickPayment);
      return;
    }
    const editExternalButton = event.target.closest("[data-cc-edit-external]");
    if (editExternalButton) {
      openExternalMovementEdit(editExternalButton.dataset.ccEditExternal);
      return;
    }
    const deleteExternalButton = event.target.closest("[data-cc-delete-external]");
    if (deleteExternalButton) {
      const confirmed = window.confirm("Se eliminará este movimiento externo. Si es Venta MAG, también se elimina su renglón asociado. ¿Continuar?");
      if (!confirmed) return;
      fetchJson(`/api/cuenta-corriente/movimientos-externos/${encodeURIComponent(deleteExternalButton.dataset.ccDeleteExternal)}`, { method: "DELETE" })
        .then(reloadCurrentAccount)
        .catch((error) => window.alert(error.message));
    }
  });
  $("#dashboard-pending-body")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-dashboard-open-movement]");
    if (!button || !event.target.closest("button")) return;
    await openDashboardPendingMovement(button.dataset.dashboardOpenMovement);
  });
  $("#dashboard-pending-body")?.addEventListener("dblclick", async (event) => {
    const row = event.target.closest("[data-dashboard-open-movement]");
    if (!row) return;
    await openDashboardPendingMovement(row.dataset.dashboardOpenMovement);
  });
  $("#operation-type").addEventListener("change", syncOperationType);
  $("#operation-destination").addEventListener("change", () => {
    syncSaleMode();
    renderSalePreview();
  });
  $("#operation-form").addEventListener("submit", saveOperation);
  $("#operation-new").addEventListener("click", resetOperationForm);
  $("#operation-start-new").addEventListener("click", resetOperationForm);
  $("#operation-show-history").addEventListener("click", showOperationHistory);
  $("#operation-history-search").addEventListener("input", renderOperaciones);
  $all("[data-operation-step]").forEach((button) => {
    button.addEventListener("click", () => setOperationStep(button.dataset.operationStep));
  });
  $("#sale-form").addEventListener("submit", saveSaleLine);
  $("#sale-line-cancel-edit").addEventListener("click", () => {
    resetSaleLineForm();
    setSaleMessage("Edicion cancelada.");
  });
  $("#sale-lines-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-sale-line]");
    if (editButton) {
      const line = (state.currentOperation && state.currentOperation.saleLines || [])
        .find((item) => String(item.id) === String(editButton.dataset.editSaleLine));
      if (line) fillSaleLineForm(line);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-sale-line]");
    if (deleteButton) deleteSaleLine(deleteButton.dataset.deleteSaleLine);
  });
  $("#partial-save").addEventListener("click", savePartialBilling);
  $("#partial-cancel-edit").addEventListener("click", () => {
    resetPartialBillingEditor();
    $("#partial-message").textContent = "Edicion cancelada.";
    $("#partial-message").className = "form-message";
  });
  $("#partial-date").addEventListener("change", () => {
    if (!$("#partial-due").value) $("#partial-due").value = $("#partial-date").value;
  });
  $("#partial-body").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-partial-edit]");
    if (editButton) {
      editPartialBilling(editButton.dataset.partialEdit);
      return;
    }
    const deleteButton = event.target.closest("[data-partial-delete]");
    if (deleteButton) deletePartialBilling(deleteButton.dataset.partialDelete);
  });
  $("#liquidation-form").addEventListener("submit", saveLiquidation);
  $("#liq-efectivo-prod").addEventListener("input", () => { state.liquidationCashProdTouched = true; });
  $("#liq-efectivo-comp").addEventListener("input", () => { state.liquidationCashCompTouched = true; });
  $("#sale-buyer-different").addEventListener("change", syncBuyerDiff);
  $("#sale-buyer-different-faena").addEventListener("change", syncBuyerDiff);
  $("#tab-save").addEventListener("click", saveTabRule);
  $("#sale-category").addEventListener("input", renderCategorySuggestions);
  $("#category-admin-toggle").addEventListener("click", () => {
    const panel = $("#category-admin-panel");
    panel.hidden = !panel.hidden;
    $("#category-admin-toggle").textContent = panel.hidden ? "Abrir listado" : "Cerrar listado";
    if (!panel.hidden) renderCategoryAdmin();
  });
  $("#category-admin-search").addEventListener("input", renderCategoryAdmin);
  $("#category-admin-body").addEventListener("click", (event) => {
    const saveButton = event.target.closest("[data-save-category]");
    if (saveButton) {
      const row = saveButton.closest("tr");
      const input = row.querySelector("[data-category-original]");
      saveCategory(saveButton.dataset.saveCategory, input.value);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-category]");
    if (deleteButton) deleteCategory(deleteButton.dataset.deleteCategory);
  });
  $all("#sale-form input, #sale-form select").forEach((input) => {
    input.addEventListener("input", renderSalePreview);
    input.addEventListener("change", renderSalePreview);
  });
  $all("#liquidation-form input").forEach((input) => {
    input.addEventListener("input", renderLiquidationTotals);
  });
  $("#liq-cash-prod-treatment")?.addEventListener("change", () => {
    if (sellerCashIsCommissionAdjustment() && sellerCommissionBaseMode() === "FACTURADO") {
      $("#liq-comision-fact-prod-base-mode").value = "BRUTO_VENDEDOR";
    }
    renderLiquidationTotals();
  });
  ["#liq-cash-mode", "#liq-cash-percent"].forEach((selector) => {
    $(selector)?.addEventListener("input", () => {
      syncLiquidationFacturadoFromCashPercent();
      syncAutomaticLiquidationIva(true);
      syncLiquidationCashFromFacturado();
      renderLiquidationDetail(buildDetailFromSaleLines());
      renderLiquidationTotals();
    });
    $(selector)?.addEventListener("change", () => {
      syncLiquidationFacturadoFromCashPercent();
      syncAutomaticLiquidationIva(true);
      syncLiquidationCashFromFacturado();
      renderLiquidationDetail(buildDetailFromSaleLines());
      renderLiquidationTotals();
    });
  });
  $("#liq-facturado").addEventListener("input", () => {
    state.liquidationFacturadoTouched = true;
    syncAutomaticLiquidationIva();
    syncLiquidationCashFromFacturado();
    renderLiquidationDetail(buildDetailFromSaleLines());
    renderLiquidationTotals();
  });
  $("#frigo-neto-final").addEventListener("input", () => {
    if (!state.frigoBrutoSinIvaTouched && document.activeElement !== $("#frigo-bruto-sin-iva")) {
      const netoFinal = numberValue("#frigo-neto-final");
      setMoneyInput("#frigo-bruto-sin-iva", netoFinal ? netoFinal / 1.105 : 0);
    }
    syncLiquidationCashFromFacturado();
    renderLiquidationTotals();
  });
  $("#frigo-bruto-sin-iva").addEventListener("input", () => {
    state.frigoBrutoSinIvaTouched = String($("#frigo-bruto-sin-iva").value || "").trim() !== "";
    if (!state.frigoBrutoSinIvaTouched) {
      const netoFinal = numberValue("#frigo-neto-final");
      setMoneyInput("#frigo-bruto-sin-iva", netoFinal ? netoFinal / 1.105 : 0);
    }
    syncLiquidationCashFromFacturado();
    renderLiquidationTotals();
  });
  $all("#liquidation-form select").forEach((select) => {
    select.addEventListener("change", renderLiquidationTotals);
  });
  $("#liq-direct-no-iva").addEventListener("change", () => {
    state.liquidationIvaProdTouched = false;
    state.liquidationIvaCompTouched = false;
    syncAutomaticLiquidationIva();
    renderLiquidationDetail(buildDetailFromSaleLines());
    renderLiquidationTotals();
  });
  $("#liq-different-buyer-receipt").addEventListener("change", () => {
    syncLiquidationReceipts();
  });
  $("#liq-comprobante-prod").addEventListener("input", () => {
    syncLiquidationReceipts("prod");
  });
  $("#liq-comprobante-comp").addEventListener("input", () => syncLiquidationReceipts("comp"));
  $("#liq-consignee-settled-party").addEventListener("change", () => syncLiquidationReceipts());
  $("#liq-iva-prod").addEventListener("input", () => {
    state.liquidationIvaProdTouched = true;
    syncLiquidationReceipts("prod");
    if (isFrigorificoIvaOperation()) syncLiquidationCashFromFacturado();
  });
  $("#liq-iva-comp").addEventListener("input", () => {
    state.liquidationIvaCompTouched = true;
    syncLiquidationReceipts("comp");
    if (isFrigorificoIvaOperation()) syncLiquidationCashFromFacturado();
  });
  document.addEventListener("focusin", (event) => {
    if (!event.target.classList || !event.target.classList.contains("money-input")) return;
    if (event.target.id === "field-quote-price" && isFieldQuoteWithoutPrice({ cotizacionTexto: event.target.value })) return;
    unformatMoneyInput(event.target);
  });
  document.addEventListener("focusout", (event) => {
    if (!event.target.classList || !event.target.classList.contains("money-input")) return;
    if (event.target.id === "field-quote-price" && isFieldQuoteWithoutPrice({ cotizacionTexto: event.target.value })) {
      event.target.value = "s/cotizacion";
      return;
    }
    formatMoneyInput(event.target);
    renderLiquidationTotals();
    renderReport();
  });
  $("#client-form").addEventListener("submit", saveClient);
  $("#client-cancel").addEventListener("click", resetClientForm);
  $("#client-merge").addEventListener("click", applyClientMaintenance);
  $("#renspa-add").addEventListener("click", addRenspa);
  $("#renspa-cancel").addEventListener("click", () => {
    resetRenspaForm();
    setRenspaMessage("");
  });
  $("#renspa-list").addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-renspa-edit]");
    if (editButton) {
      editRenspaFromButton(editButton);
      return;
    }
    const deleteButton = event.target.closest("[data-renspa-delete]");
    if (deleteButton) deleteRenspa(deleteButton.dataset.renspaDelete);
  });
  $("#clientes-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-edit-client]");
    if (!button) return;
    editClient(button.dataset.editClient);
  });
  $("#operaciones-body").addEventListener("click", (event) => {
    const viewButton = event.target.closest("[data-view-derived-operation]");
    if (viewButton) {
      openSale(viewButton.dataset.viewDerivedOperation, "sale");
      return;
    }
    const reactivateButton = event.target.closest("[data-reactivate-operation]");
    if (reactivateButton) {
      reactivateDerivedOperation(reactivateButton.dataset.reactivateOperation);
      return;
    }
    const deriveButton = event.target.closest("[data-derive-operation]");
    if (deriveButton) {
      deriveOperationToExternal(deriveButton.dataset.deriveOperation);
      return;
    }
    const button = event.target.closest("[data-open-sale]");
    if (!button) return;
    openSale(button.dataset.openSale);
  });
  $("#operation-search-body").addEventListener("click", (event) => {
    const viewButton = event.target.closest("[data-view-derived-operation]");
    if (viewButton) {
      setView("operaciones");
      openSale(viewButton.dataset.viewDerivedOperation, "sale");
      return;
    }
    const reactivateButton = event.target.closest("[data-reactivate-operation]");
    if (reactivateButton) {
      reactivateDerivedOperation(reactivateButton.dataset.reactivateOperation);
      return;
    }
    const button = event.target.closest("[data-open-operation-search]");
    if (!button) return;
    setView("operaciones");
    openSale(button.dataset.openOperationSearch);
  });
  document.body.addEventListener("click", (event) => {
    const cashApplicationButton = event.target.closest("[data-cash-rec-edit-app]");
    if (cashApplicationButton) {
      event.preventDefault();
      openCashReconciliationApplicationEdit(cashApplicationButton.dataset.cashRecEditApp, cashApplicationButton.dataset.cashRecAppId);
      return;
    }
    const cashApplicationsButton = event.target.closest("[data-cash-rec-edit-apps]");
    if (cashApplicationsButton) {
      event.preventDefault();
      openCashReconciliationApplicationEdit(cashApplicationsButton.dataset.cashRecEditApps, "");
      return;
    }
    const button = event.target.closest("[data-page-action]");
    if (!button) return;
    const direction = button.dataset.pageDirection === "next" ? 1 : -1;
    if (button.dataset.pageAction === "operation-search") {
      state.operationSearchPage += direction;
      renderOperationSearchPage();
      return;
    }
    if (button.dataset.pageAction === "commissionist") {
      state.commissionistPage += direction;
      renderCommissionistRows();
    }
  });
  $("#client-name-suggestions").addEventListener("click", (event) => {
    const button = event.target.closest("[data-suggest-client]");
    if (!button) return;
    editClient(button.dataset.suggestClient);
  });
  $all("#operation-seller-suggestions, #operation-buyer-suggestions, #operation-consignee-suggestions").forEach((node) => {
    node.addEventListener("click", (event) => {
      const button = event.target.closest("[data-pick-client]");
      if (!button) return;
      pickOperationClient(button.dataset.pickClient, button.dataset.input, button.dataset.hidden);
    });
  });
  $("#sale-category-suggestions").addEventListener("click", (event) => {
    const button = event.target.closest("[data-pick-category]");
    if (!button) return;
    $("#sale-category").value = button.dataset.pickCategory;
    $("#sale-category-suggestions").hidden = true;
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest(".suggestions") || event.target.closest("#operation-seller-name, #operation-buyer-name, #operation-consignee-name, #client-name, #sale-category")) return;
    closeSuggestions();
  });
  $("#liq-rebuild-detail").addEventListener("click", () => {
    renderLiquidationDetail(buildDetailFromSaleLines());
    renderReport();
  });
  $("#liq-add-detail-line").addEventListener("click", () => appendLiquidationDetailLine());
  $("#liq-detail-body").addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-liq-detail-remove]");
    const copyButton = event.target.closest("[data-liq-detail-copy]");
    if (!removeButton && !copyButton) return;
    const row = event.target.closest("tr");
    if (copyButton) {
      appendLiquidationDetailLine(liquidationDetailRowValues(row));
      return;
    }
    row?.remove();
    if (!$("#liq-detail-body").querySelector("tr")) {
      $("#liq-detail-body").innerHTML = `<tr><td colspan="7">Sin detalle para liquidar.</td></tr>`;
    }
    renderReport();
  });
  $("#liq-detail-body").addEventListener("input", renderReport);
  $("#liq-detail-body").addEventListener("change", (event) => {
    if (!event.target.matches("[data-detail-field]")) return;
    recalculateLiquidationDetailRow(event.target);
  });
  $("#print-report").addEventListener("click", printReportSheet);
  $("#report-control-mode").addEventListener("click", () => {
    state.reportMode = "control";
    renderReport();
  });
  $("#report-final-mode").addEventListener("click", () => {
    state.reportMode = "final";
    renderReport();
  });
  $("#report-sheet").addEventListener("click", (event) => {
    const button = event.target.closest("[data-report-party-pdf]");
    if (button) printReportParty(button.dataset.reportPartyPdf);
  });

  const health = await fetchJson("/api/health");
  $("#status").textContent = health.modo === "postgres" ? "PostgreSQL conectado" : "Backup local";
  await loadBackupAutomationStatus();

  await reloadAppData();
  setSelectOptions("#operation-renspa-origin-select", [], "Elegir RENSPA origen");
  setSelectOptions("#operation-renspa-destination-select", [], "Elegir RENSPA destino");
  $("#operation-date").value = new Date().toISOString().slice(0, 10);
  $("#operation-load-date").value = $("#operation-date").value;
  const today = new Date().toISOString().slice(0, 10);
  $("#dashboard-period-from").value = today.slice(0, 8) + "01";
  $("#dashboard-period-to").value = today;
  $("#operation-search-from").value = today.slice(0, 8) + "01";
  $("#operation-search-to").value = today;
  $("#buyer-summary-from").value = today.slice(0, 8) + "01";
  $("#buyer-summary-to").value = today;
  $("#cash-rec-report-from").value = today.slice(0, 8) + "01";
  $("#cash-rec-report-to").value = today;
  $("#cc-calendar-from").value = dateToInputValue(new Date());
  $("#cc-calendar-to").value = dateToInputValue(addDateDays(new Date(), 7));
  if ($("#dashboard-due-from")) $("#dashboard-due-from").value = dateToInputValue(new Date());
  if ($("#dashboard-due-to")) $("#dashboard-due-to").value = dateToInputValue(addDateDays(new Date(), 7));
  $("#real-commission-from").value = today.slice(0, 8) + "01";
  $("#real-commission-to").value = today;
  $("#commissionist-from").value = today.slice(0, 8) + "01";
  $("#commissionist-to").value = today;
  $("#commissionist-due").value = today;
  $("#commissionist-invoice-date").value = today;
  const currentMonthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  if ($("#field-due-from")) $("#field-due-from").value = dateToInputValue(currentMonthStart);
  if ($("#field-due-to")) $("#field-due-to").value = dateToInputValue(addFieldMonths(currentMonthStart, 6));
  renderOperationSearch();
  renderRealCommissionSummary();
  renderCommissionistStatus();
  resetCashForm();
  resetCashReconciliationForm();
  setCashTab("diaria");
  syncOperationType();
  setOperationModeNew();
  showOperationWorkspace();
  setOperationStep("operation");
  setView(preferredInitialView());
  syncBuyerDiff();
}

async function bootstrap() {
  $("#login-form").addEventListener("submit", login);
  $("#logout-button").addEventListener("click", logout);
  const session = await fetchJson("/api/auth/session").catch(() => null);
  if (!session) {
    $("#login-screen").hidden = false;
    return;
  }
  $("#login-screen").hidden = true;
  applyUserRole(session.usuario);
  await init();
}

bootstrap().catch((error) => {
  $("#status").textContent = error.message;
  $("#status").style.color = "#9b1c1c";
});



