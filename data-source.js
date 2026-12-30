const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { isDeepStrictEqual } = require("node:util");

const DEFAULT_BACKUP_PATH = path.join(__dirname, "..", "database", "backup-gonzalo-espinosa-2026-05-29.json");
const DEFAULT_APP_DATA_PATH = path.join(__dirname, "data", "local-db.json");

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const parsed = JSON.parse(raw);
  return repairLegacyOperationAmounts(parsed.data || parsed);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function repairLegacyOperationAmounts(data) {
  asArray(data.operations).forEach((operation) => repairLegacyOperation(operation));
  return data;
}

function repairLegacyOperation(operation) {
  const draft = operation.draftData || {};
  const lines = asArray(draft.saleLines);
  if (!lines.length) {
    mirrorSinglePartyConsignedLiquidacion(operation);
    return;
  }

  lines.forEach((line) => {
    const tipoVend = normalizeText(line.tipoPrecioVend || draft.tipoPrecioVend || "KG").toUpperCase();
    const tipoComp = normalizeText(line.tipoPrecioComp || draft.tipoPrecioComp || tipoVend).toUpperCase();
    const cabezas = Number(line.cabezas || draft.cabezas || 0);
    const kgBruto = parseMoney(line.kgBruto || draft.kgBruto);
    const desbasteVend = parseMoney(line.desbasteVend || draft.desbasteVend);
    const desbasteComp = parseMoney(line.desbasteComp || draft.desbasteComp);
    const kgNetoVend = parseMoney(line.kgNetoVend) || roundCommercial(kgBruto * (1 - desbasteVend / 100));
    const kgComp = parseMoney(line.kgComp) || roundCommercial(kgBruto * (1 - desbasteComp / 100));
    const kgCalculoVend = parseMoney(line.kgCalculoVend) || kgNetoVend;
    const kgCalculoComp = parseMoney(line.kgCalculoComp) || kgComp || kgCalculoVend;
    const precioFinalVend = parseMoney(line.precioFinalManualVend || line.precioFinalVend);
    const precioFinalComp = parseMoney(line.precioFinalManualComp || line.precioFinalComp) || precioFinalVend;
    const precioBaseVend = parseMoney(line.precioVend || draft.precioVend) || precioFinalVend;
    const precioBaseComp = parseMoney(line.precioComp || draft.precioComp) || precioFinalComp || precioBaseVend;

    if (precioFinalVend && !Number(line.importeVend || 0)) {
      line.precioVend = precioBaseVend;
      line.precioFinalVend = precioFinalVend;
      line.importeVend = tipoVend === "CAB" ? cabezas * precioFinalVend : kgCalculoVend * precioFinalVend;
    }
    if (precioFinalComp && !Number(line.importeComp || 0)) {
      line.precioComp = precioBaseComp;
      line.precioFinalComp = precioFinalComp;
      line.importeComp = tipoComp === "CAB" ? cabezas * precioFinalComp : kgCalculoComp * precioFinalComp;
    }
  });

  const totalVend = lines.reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
  const totalComp = lines.reduce((sum, line) => sum + Number(line.importeComp || line.importeVend || 0), 0);
  if (totalVend) {
    draft.totalVentaVend = totalVend;
    operation.total = formatMoney(totalVend);
  }

  const liq = draft.liquidacion;
  if (liq && totalVend) {
    liq.brutoVend = totalVend;
    liq.brutoComp = totalComp || totalVend;
    const detailIsEmpty = !asArray(liq.detalleLiquidar).length
      || asArray(liq.detalleLiquidar).every((item) => !Number(item.importeNeto || 0) && !Number(item.precioCabeza || 0));
    if (detailIsEmpty) liq.detalleLiquidar = buildDetalleLiquidar(lines, parseMoney(liq.importeFacturado || totalVend));
  }
  mirrorSinglePartyConsignedLiquidacion(operation);
}

function mirrorSinglePartyConsignedLiquidacion(operation) {
  const draft = operation.draftData || {};
  const liq = draft.liquidacion;
  if (!liq) return;
  const operationType = normalizeKey(operation.tipo || draft.tipo);
  const consigned = operationType === "CONSIGNADA"
    || (operationType.includes("ANTICIPADA") && Boolean(operation.consignataria || draft.consignataria));
  if (!consigned) return;
  const settledParty = normalizeKey(liq.liquidacionConsignatariaA || draft.liquidacionConsignatariaA || "VENDEDOR");
  liq.liquidacionConsignatariaA = settledParty;
  if (settledParty === "VENDEDOR") {
    liq.netoLiquidacionComp = liq.netoLiquidacionProd;
    liq.netoTotalComp = liq.netoTotalProd;
  }
  if (settledParty === "COMPRADOR") {
    liq.netoLiquidacionProd = liq.netoLiquidacionComp;
    liq.netoTotalProd = liq.netoTotalComp;
  }
}

function normalizeKey(value) {
  return normalizeText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

function normalizeCuit(value) {
  return String(value || "").replace(/\D/g, "");
}

function clientRecordId(client) {
  if (client && client.id) return String(client.id);
  const nameKey = normalizeKey(client && client.nombre);
  const cuit = normalizeCuit(client && client.cuit);
  const nameSignature = crypto.createHash("sha1")
    .update(normalizeText(client && client.nombre))
    .digest("hex")
    .slice(0, 10);
  return `${nameKey}__${cuit || "SIN_CUIT"}__${nameSignature}`;
}

function normalizeText(value) {
  return String(value || "").trim().replace(/\s+/g, " ");
}

function parseCommissionistDetail(value) {
  const text = String(value || "").trim();
  const prefix = "COMISIONISTA_DETALLE:";
  if (!text.startsWith(prefix)) return null;
  try {
    return JSON.parse(text.slice(prefix.length));
  } catch (error) {
    return null;
  }
}

function normalizePartialText(value) {
  const text = normalizeText(value);
  return text === "-" ? "" : text;
}

function partialBillingKey(line) {
  return [
    normalizePartialText(line.fecha).toUpperCase(),
    normalizePartialText(line.planVencimientos || line.vencimiento).toUpperCase(),
    normalizePartialText(line.comprobante).toUpperCase(),
    Number(parseMoney(line.cantidad) || 0).toFixed(2),
    Number(parseMoney(line.importeBruto) || 0).toFixed(2),
    Number(parseMoney(line.importeNeto) || 0).toFixed(2),
    Number(parseMoney(line.iva) || 0).toFixed(2)
  ].join("|");
}

function mergePartialParty(current, incoming) {
  const a = normalizeKey(current || "");
  const b = normalizeKey(incoming || "");
  if (!a) return incoming || "";
  if (!b || a === b) return current || incoming || "";
  if (a === "AMBAS" || b === "AMBAS") return "AMBAS";
  if ((a === "VENDEDOR" && b === "COMPRADOR") || (a === "COMPRADOR" && b === "VENDEDOR")) return "AMBAS";
  return current || incoming || "";
}

function dedupePartialBillingLines(lines = []) {
  const result = [];
  lines.forEach((line) => {
    const key = partialBillingKey(line);
    const existing = result.find((item) => partialBillingKey(item) === key);
    if (existing) {
      existing.parteCuenta = mergePartialParty(existing.parteCuenta, line.parteCuenta);
      if (!existing.comprobante && line.comprobante) existing.comprobante = line.comprobante;
      if (!existing.vencimiento && line.vencimiento) existing.vencimiento = line.vencimiento;
      if (!existing.planVencimientos && line.planVencimientos) existing.planVencimientos = line.planVencimientos;
      return;
    }
    result.push({ ...line });
  });
  return result;
}

function operationPartialBillingLines(operation = {}) {
  const draft = operation.draftData || {};
  return dedupePartialBillingLines([
    ...asArray(operation.facturacionParcial),
    ...asArray(draft.facturacionParcial)
  ]);
}

function parseMoney(value) {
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

function parseDecimal(value) {
  return parseMoney(value);
}

const GAHAN_ACCOUNTS = ["A", "B", "IVA"];
const GAHAN_ENTRY_TYPES = ["COMISION", "GASTO", "ENTREGA", "IVA_FACTURA", "IVA_DEVUELTO"];

function gahanCents(value, { signed = false } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw Object.assign(new Error("Ingrese un importe valido, con hasta dos decimales."), { statusCode: 400 });
  }
  const cents = Math.sign(value) * Math.round(Math.abs(value) * 100);
  if (!Number.isSafeInteger(cents)
    || Math.abs(cents) > 1e12 || (!signed && cents <= 0)
    || Math.abs(value - cents / 100) > 1e-8) {
    throw Object.assign(new Error("Ingrese un importe valido, con hasta dos decimales."), { statusCode: 400 });
  }
  return cents || 0;
}

function gahanAccountSummary(account = {}) {
  const initial = Object.fromEntries(GAHAN_ACCOUNTS.map((key) => [key, account.saldosIniciales?.[key] ?? null]));
  const balances = Object.fromEntries(GAHAN_ACCOUNTS.map((key) => [key, initial[key] ?? 0]));
  const items = [];
  const movements = [...asArray(account.movimientos)].sort((a, b) => a.fecha.localeCompare(b.fecha));
  for (const movement of movements) {
    const { cuenta, tipo, centavos, ivaCentavos, anuladoEn } = movement;
    const entries = [[cuenta, ["COMISION", "IVA_FACTURA"].includes(tipo) ? centavos : -centavos]];
    if (ivaCentavos) entries.push(["IVA", ivaCentavos]);
    for (const [key, delta] of entries) {
      if (!anuladoEn) balances[key] += delta;
      items.push({ ...movement, cuenta: key, tipo: key === "IVA" && tipo === "GASTO" ? "IVA_FACTURA" : tipo,
        importe: delta / 100, saldo: balances[key] / 100 });
    }
  }
  return {
    fechaCierre: "2026-12-31",
    saldosIniciales: Object.fromEntries(GAHAN_ACCOUNTS.map((key) => [key, initial[key] === null ? null : initial[key] / 100])),
    saldos: Object.fromEntries(GAHAN_ACCOUNTS.map((key) => [key, balances[key] / 100])),
    items: items.reverse()
  };
}

function normalizeFrigorificoEfectivoSinIva(value, expectedWithoutIva, frigo) {
  const parsed = parseMoney(value);
  if (!frigo || !parsed) return parsed;
  const expected = Math.max(Number(expectedWithoutIva || 0), 0);
  const expectedWithIva = expected * 1.105;
  const tolerance = Math.max(2, expectedWithIva * 0.002);
  return Math.abs(parsed - expectedWithIva) <= tolerance ? expected : parsed;
}

function formatDateFromDb(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getUTCFullYear()}`;
}

function formatDateForDisplay(value) {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return text;
}

function formatDateForDb(value) {
  const text = String(value || "").trim();
  const ar = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (ar) return `${ar[3]}-${ar[2].padStart(2, "0")}-${ar[1].padStart(2, "0")}`;
  return text;
}

function formatMoney(value) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    minimumFractionDigits: 2
  }).format(Number(value || 0));
}

function parseDateLoose(value) {
  const text = String(value || "").trim();
  const ar = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (ar) return new Date(Number(ar[3]), Number(ar[2]) - 1, Number(ar[1]));
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateLocal(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getFullYear()}`;
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + Number(days || 0));
  return next;
}

function parsePlanItems(plan, baseAmount, baseDate) {
  const amount = Math.abs(Number(baseAmount || 0));
  if (!amount) return [];
  const date = parseDateLoose(baseDate) || new Date();
  const text = String(plan || "0").trim();
  if (!text) return [{ vencimiento: formatDateLocal(date), porcentaje: 100, importe: amount }];

  const parts = text.split("-").map((item) => item.trim()).filter(Boolean);
  if (!parts.length) return [{ vencimiento: formatDateLocal(date), porcentaje: 100, importe: amount }];

  if (parts.some((part) => part.includes("@"))) {
    const parsed = parts.map((part) => {
      const [valueRaw, daysRaw] = part.split("@");
      return {
        value: String(valueRaw || "").includes("$") ? parseMoney(valueRaw) : parseDecimal(valueRaw),
        days: parseDecimal(daysRaw),
        manual: String(valueRaw || "").includes("$")
      };
    });
    const valuesAreAmounts = parsed.some((item) => item.manual) || parsed.reduce((sum, item) => sum + item.value, 0) > 100.001;
    return parsed.map((item) => {
      const importe = valuesAreAmounts ? item.value : amount * item.value / 100;
      return {
        vencimiento: formatDateLocal(addDays(date, item.days)),
        porcentaje: valuesAreAmounts && amount ? importe / amount * 100 : item.value,
        importe
      };
    });
  }

  const percent = 100 / parts.length;
  return parts.map((daysRaw) => ({
    vencimiento: formatDateLocal(addDays(date, parseDecimal(daysRaw))),
    porcentaje: percent,
    importe: amount * percent / 100
  }));
}

function signedExternalMovement(item) {
  const direction = normalizeKey(item.direccion);
  const amount = Math.abs(parseMoney(item.importe));
  return direction === "COBRAR" ? amount : -amount;
}

function signedPayment(item) {
  if (normalizeKey(item.tipo) === "FONDO") return 0;
  if (item.importeFirmado !== undefined && item.importeFirmado !== "") return parseMoney(item.importeFirmado);
  const type = normalizeKey(item.tipo);
  const amount = Math.abs(parseMoney(item.importe));
  if (type === "COMPENSACION") return amount;
  return type === "PAGO" ? amount : -amount;
}

function advanceUsageByReceipt(payments) {
  const usage = new Map();
  for (const payment of payments) {
    if (payment.anulado || payment.tipo !== "COBRO") continue;
    for (const item of asArray(payment.aplicacionesSaldoFavor)) {
      const id = item.reciboOrigen;
      if (!usage.has(id)) usage.set(id, []);
      usage.get(id).push({ recibo: payment.id, fecha: payment.fecha, importe: item.importe });
    }
  }
  return usage;
}

function receiptAdvanceInCents(payment, usage) {
  const used = (usage.get(payment.id) || []).reduce((sum, item) => sum + Math.round(parseMoney(item.importe) * 100), 0);
  return Math.max(0, Math.round(parseMoney(payment.saldoFavor) * 100) - used);
}

function externalMovementBaseId(id) {
  return normalizeText(id).replace(/-(NETO(?:-\d+)?|IVA|VTO-\d+)$/i, "");
}

function parseExternalDueRows(input) {
  return asArray(input.vencimientos)
    .map((item) => ({
      vencimiento: formatDateForDisplay(item.vencimiento),
      importe: Math.abs(parseMoney(item.importe))
    }))
    .filter((item) => item.vencimiento && item.importe > 0);
}

function assertExternalDueTotal(rows, expectedAmount) {
  if (!rows.length) return;
  const total = rows.reduce((sum, item) => sum + Number(item.importe || 0), 0);
  if (!approxMoney(total, expectedAmount)) {
    const error = new Error(`La suma de los vencimientos (${formatMoney(total)}) debe coincidir con el neto que impacta en cuenta corriente (${formatMoney(expectedAmount)}).`);
    error.statusCode = 400;
    throw error;
  }
}

function commissionFieldsForSplit(common, index) {
  if (index === 0) {
    return {
      comisionista: common.comisionista,
      baseComision: common.baseComision,
      porcComision: common.porcComision,
      importeComision: common.importeComision
    };
  }
  return {
    comisionista: "",
    baseComision: 0,
    porcComision: 0,
    importeComision: 0
  };
}

function buildExternalMovementItems(input, baseId) {
  const cliente = normalizeText(input.cliente);
  const importe = Math.abs(parseMoney(input.importe));
  const ivaFiscal = Math.abs(parseMoney(input.ivaFiscal));
  const concepto = normalizeText(input.concepto || "Movimiento externo");
  const isVentaMag = normalizeKey(concepto) === "VENTA MAG";
  const vencimientos = parseExternalDueRows(input);
  if (!cliente || (!importe && !ivaFiscal)) {
    const error = new Error("Falta seleccionar cliente o cargar un importe mayor a cero.");
    error.statusCode = 400;
    throw error;
  }
  if (isVentaMag && ivaFiscal > importe) {
    const error = new Error("En Venta MAG, el IVA no puede ser mayor al Importe Neto.");
    error.statusCode = 400;
    throw error;
  }
  const common = {
    cliente,
    direccion: normalizeText(input.direccion || "PAGAR"),
    comprobante: normalizeText(input.comprobante),
    fechaVenta: formatDateForDisplay(input.fechaVenta),
    vencimiento: formatDateForDisplay(input.vencimiento),
    comisionista: normalizeText(input.comisionista),
    baseComision: parseMoney(input.baseComision),
    porcComision: parseMoney(input.porcComision),
    importeComision: parseMoney(input.importeComision),
    cuentaAsociada: normalizeText(input.cuentaAsociada),
    tipoOrigen: normalizeText(input.tipoOrigen),
    observacion: normalizeText(input.observacion)
  };
  if (isVentaMag) {
    const netoACobrar = Math.max(importe - ivaFiscal, 0);
    const netRows = [netoACobrar ? {
        id: `${baseId}-NETO`,
        ...common,
        concepto: "Venta MAG - Neto a cobrar",
        importe: netoACobrar,
        tipoDesglose: "NETO"
      } : null].filter(Boolean);
    return [
      ...netRows,
      ivaFiscal ? {
        id: `${baseId}-IVA`,
        ...common,
        concepto: "Venta MAG - IVA fiscal",
        importe: ivaFiscal,
        tipoDesglose: "IVA_FISCAL",
        comisionista: "",
        baseComision: 0,
        porcComision: 0,
        importeComision: 0
      } : null
    ].filter(Boolean);
  }
  assertExternalDueTotal(vencimientos, importe);
  if (vencimientos.length) {
    return vencimientos.map((row, index) => ({
      id: `${baseId}-VTO-${index + 1}`,
      ...common,
      ...commissionFieldsForSplit(common, index),
      vencimiento: row.vencimiento,
      concepto,
      importe: row.importe,
      tipoDesglose: "VENCIMIENTO"
    }));
  }
  return [{
    id: baseId,
    ...common,
    concepto,
    importe
  }];
}

function externalMovementAccountingSignature(item) {
  return {
    id: normalizeText(item.id),
    cliente: normalizeKey(item.cliente),
    direccion: normalizeKey(item.direccion),
    concepto: normalizeKey(item.concepto),
    comprobante: normalizeKey(item.comprobante),
    fechaVenta: formatDateForDisplay(item.fechaVenta),
    vencimiento: formatDateForDisplay(item.vencimiento),
    importe: Math.round(Number(item.importe || 0) * 100) / 100,
    tipoDesglose: normalizeKey(item.tipoDesglose)
  };
}

function sameExternalMovementAccounting(currentItems, nextItems) {
  if (currentItems.length !== nextItems.length) return false;
  const currentById = new Map(currentItems.map((item) => [normalizeText(item.id), externalMovementAccountingSignature(item)]));
  return nextItems.every((item) => {
    const current = currentById.get(normalizeText(item.id));
    if (!current) return false;
    const next = externalMovementAccountingSignature(item);
    return Object.keys(current).every((key) => current[key] === next[key]);
  });
}

function externalMovementItemsForImputedUpdate(input, baseId, currentItems) {
  const primary = currentItems.find((item) => normalizeKey(item.tipoDesglose) !== "IVA_FISCAL") || currentItems[0] || {};
  return buildExternalMovementItems({
    ...input,
    cliente: input.cliente || primary.cliente,
    direccion: input.direccion || primary.direccion,
    concepto: input.concepto || primary.concepto,
    comprobante: input.comprobante || primary.comprobante,
    fechaVenta: input.fechaVenta || primary.fechaVenta,
    vencimiento: input.vencimiento || primary.vencimiento
  }, baseId);
}

function mergeExternalMovementCommissionFields(currentItems, nextItems) {
  const nextById = new Map(nextItems.map((item) => [normalizeText(item.id), item]));
  return currentItems.map((item) => {
    const next = nextById.get(normalizeText(item.id));
    if (!next) return item;
    return {
      ...item,
      comisionista: next.comisionista || "",
      baseComision: Number(next.baseComision || 0),
      porcComision: Number(next.porcComision || 0),
      importeComision: Number(next.importeComision || 0),
      observacion: next.observacion || item.observacion || ""
    };
  });
}

function operationHasConsigneeCommission(operation = {}) {
  const draft = operation.draftData || {};
  const liquidacion = draft.liquidacion || operation.liquidacion || {};
  return [
    draft.porcComisionConsignataria,
    draft.comisionConsignataria,
    draft.ajusteConsignataria,
    draft.totalCobrarConsignataria,
    liquidacion.porcComisionConsignataria,
    liquidacion.comisionConsignataria,
    liquidacion.ajusteConsignataria,
    liquidacion.totalCobrarConsignataria
  ].some((value) => Math.abs(parseMoney(value)) > 0.01);
}

function pushMovement(list, movement) {
  if (!movement.cliente || (!Number(movement.importe) && movement.estado !== "ANULADO")) return;
  list.push({
    id: movement.id,
    cliente: normalizeText(movement.cliente),
    fecha: movement.fecha || "",
    vencimiento: movement.vencimiento || movement.fecha || "",
    origen: movement.origen || "",
    concepto: movement.concepto || "",
    comprobante: movement.comprobante || "",
    operacion: movement.operacion || "",
    cabezasOperacion: Number(movement.cabezasOperacion || 0),
    paymentId: movement.paymentId || "",
    contraparte: movement.contraparte || "",
    vendedor: movement.vendedor || "",
    comprador: movement.comprador || "",
    consignataria: movement.consignataria || "",
    liquidacionConsignatariaA: movement.liquidacionConsignatariaA || "",
    parteLiquidadaVencimiento: movement.parteLiquidadaVencimiento || "",
    tipoOperacion: movement.tipoOperacion || "",
    destinoOperacion: movement.destinoOperacion || "",
    consignatariaCuenta: Boolean(movement.consignatariaCuenta),
    comisionista: movement.comisionista || "",
    baseComision: Number(movement.baseComision || 0),
    porcComision: Number(movement.porcComision || 0),
    importeComision: Number(movement.importeComision || 0),
    tipoDesglose: movement.tipoDesglose || "",
    cuentaAsociada: movement.cuentaAsociada || "",
    tipoOrigen: movement.tipoOrigen || "",
    tipoAjuste: movement.tipoAjuste || "",
    compensableConComision: Boolean(movement.compensableConComision),
    comisionTotal: Number(movement.comisionTotal || 0),
    ajusteCompensado: Number(movement.ajusteCompensado || 0),
    diferenciaFacturar: Number(movement.diferenciaFacturar || 0),
    importe: Math.round(Number(movement.importe || 0) * 100) / 100,
    estado: movement.estado || "PENDIENTE",
    observacion: movement.observacion || ""
  });
}

function pairedAccountMovementId(movementId, targetClient, movements) {
  const id = normalizeText(movementId);
  if (!id) return "";
  const replacements = [
    ["-VENDEDOR-FACT-", "-COMPRADOR-FACT-"],
    ["-COMPRADOR-FACT-", "-VENDEDOR-FACT-"],
    ["-VENDEDOR-EFEC-", "-COMPRADOR-EFEC-"],
    ["-COMPRADOR-EFEC-", "-VENDEDOR-EFEC-"],
    ["-FP-VENDEDOR", "-FP-COMPRADOR"],
    ["-FP-COMPRADOR", "-FP-VENDEDOR"]
  ];
  for (const [from, to] of replacements) {
    if (!id.includes(from)) continue;
    const candidateId = id.replace(from, to);
    const candidate = movements.find((movement) => String(movement.id) === candidateId);
    if (candidate && (!targetClient || normalizeKey(candidate.cliente) === normalizeKey(targetClient))) {
      return candidateId;
    }
  }
  return "";
}

function mirrorPaymentPairImputations(primary, counterparty, movements) {
  if (!primary || !counterparty) return;
  const primaryItems = asArray(primary.imputaciones);
  const counterpartyItems = asArray(counterparty.imputaciones);
  const copyFrom = (sourceItems, targetPayment) => sourceItems
    .map((item) => {
      const movementId = pairedAccountMovementId(item.movementId || item.rowId, targetPayment.cliente, movements);
      return movementId ? { movementId, importe: Math.abs(parseMoney(item.importe)) } : null;
    })
    .filter(Boolean);
  if (!primaryItems.length && counterpartyItems.length) primary.imputaciones = copyFrom(counterpartyItems, primary);
  if (!counterpartyItems.length && primaryItems.length) counterparty.imputaciones = copyFrom(primaryItems, counterparty);
}

function repairPaymentPairImputations(payments, movements) {
  const cloned = asArray(payments).map((payment) => ({
    ...payment,
    instrumentos: asArray(payment.instrumentos).map((item) => ({ ...item })),
    imputaciones: asArray(payment.imputaciones).map((item) => ({ ...item }))
  }));
  const byId = new Map(cloned.map((payment) => [payment.id, payment]));
  cloned.forEach((payment) => {
    if (String(payment.id || "").endsWith("-CP")) return;
    mirrorPaymentPairImputations(payment, byId.get(`${payment.id}-CP`), movements);
  });
  return cloned;
}

function movementForPaymentImputation(item, movements, resolveMovementId = (id) => id) {
  const id = resolveMovementId(item.movementId || item.rowId || "");
  return movements.find((movement) => String(movement.id) === String(id));
}

function allocatePaymentImputations(items, budget) {
  let remaining = Math.abs(parseMoney(budget));
  return items.map((item) => {
    const importe = Math.min(Math.abs(parseMoney(item.importe)), remaining);
    remaining -= importe;
    return { ...item, importe };
  }).filter((item) => parseMoney(item.importe) > 0.01);
}

function normalizeCompensationImputations(payment, movements, resolveMovementId = (id) => id) {
  const partialRefund = payment?.rectificacion?.reciboReemplazo === payment?.id && payment?.rectificacion?.importeDevuelto > 0;
  const minimum = String(payment?.compensationOriginId || "").startsWith("FONDO:") || partialRefund
    || asArray(payment?.aplicacionesSaldoFavor).length ? 0 : 0.01;
  const items = asArray(payment?.imputaciones)
    .map((item) => {
      const movement = movementForPaymentImputation(item, movements, resolveMovementId);
      const movementAmount = movement ? Math.abs(parseMoney(movement.importe)) : Math.abs(parseMoney(item.importe));
      return {
        ...item,
        movementId: normalizeText(item.movementId || item.rowId),
        importe: Math.min(Math.abs(parseMoney(item.importe)), movementAmount),
        signoMovimiento: Math.sign(parseMoney(movement?.importe || 0))
      };
    })
    .filter((item) => item.movementId && parseMoney(item.importe) > minimum);
  if (normalizeKey(payment?.tipo) !== "COMPENSACION") return items.map(({ signoMovimiento, ...item }) => item);
  const positiveItems = items.filter((item) => item.signoMovimiento > 0);
  const negativeItems = items.filter((item) => item.signoMovimiento < 0);
  if (!positiveItems.length || !negativeItems.length) return items.map(({ signoMovimiento, ...item }) => item);
  const positiveTotal = positiveItems.reduce((sum, item) => sum + parseMoney(item.importe), 0);
  const negativeTotal = negativeItems.reduce((sum, item) => sum + parseMoney(item.importe), 0);
  const offset = Math.min(positiveTotal, negativeTotal);
  return [
    ...allocatePaymentImputations(positiveItems, offset),
    ...allocatePaymentImputations(negativeItems, offset)
  ].map(({ signoMovimiento, ...item }) => item);
}

function compensationImputationOffset(items, movements, resolveMovementId = (id) => id) {
  const totals = asArray(items).reduce((acc, item) => {
    const movement = movementForPaymentImputation(item, movements, resolveMovementId);
    const amount = Math.abs(parseMoney(item.importe));
    if (Math.sign(parseMoney(movement?.importe || 0)) > 0) acc.positive += amount;
    if (Math.sign(parseMoney(movement?.importe || 0)) < 0) acc.negative += amount;
    return acc;
  }, { positive: 0, negative: 0 });
  if (totals.positive && totals.negative) return Math.min(totals.positive, totals.negative);
  return Math.max(totals.positive, totals.negative);
}

function buildOperationAccountMovements(operation, options = {}) {
  const draft = operation.draftData || {};
  const saleLines = asArray(draft.saleLines).length ? draft.saleLines : asArray(operation.saleLines);
  const cabezasOperacion = saleLines.reduce((sum, line) => {
    const heads = Number(line.cabezas);
    return sum + (Number.isSafeInteger(heads) && heads > 0 ? heads : 0);
  }, 0);
  const liq = draft.liquidacion || {};
  const liquidationConfirmed = Boolean(draft.liquidacionConfirmada)
    || normalizeKey(operation.liquidacionEstado) === "CONFIRMADA"
    || Boolean(options.forceAccount);
  if (!liquidationConfirmed) return [];
  const operationDate = operation.fecha || draft.fecha || "";
  const dueBaseDate = draft.fechaCarga || operationDate;
  const typeText = `${operation.tipo || draft.tipo || "Operacion"} ${operation.destino || draft.destino || ""}`.trim();
  const operationConsignee = operation.consignataria || draft.consignataria || "";
  const settledByConsignee = normalizeKey(liq.liquidacionConsignatariaA || draft.liquidacionConsignatariaA || "VENDEDOR");
  const frigo = normalizeKey(draft.calculoFrigorificoComp || liq.calculoFrigorificoComp) === "SI";
  const frigoNetoFinal = parseMoney(liq.netoFinalFrigorificoComp || draft.netoFinalFrigorificoComp || liq.brutoVend || operationTotal(operation));
  const frigoBrutoSinIva = parseMoney(liq.brutoSinIvaFrigorificoComp || draft.brutoSinIvaFrigorificoComp);
  const frigoFacturado = parseMoney(liq.importeFacturado);
  const frigoEfectivoBase = frigo && frigoNetoFinal
    ? Math.max((frigoBrutoSinIva || frigoNetoFinal / 1.105) - frigoFacturado, 0)
    : 0;
  const anticipated = Boolean(operation.ventaAnticipada || draft.ventaAnticipada)
    || normalizeKey(operation.tipo || draft.tipo).includes("ANTICIPADA");
  const efectivoModo = normalizeKey(liq.efectivoModo || draft.efectivoModo || "MONTO");
  const efectivoPorc = parseMoney(liq.efectivoPorc !== undefined ? liq.efectivoPorc : draft.efectivoPorc);
  const brutoBaseProd = frigo
    ? (frigoBrutoSinIva || (frigoNetoFinal ? frigoNetoFinal / 1.105 : 0))
    : (parseMoney(liq.brutoVend) || operationTotal(operation));
  const efectivoProdAutomatico = anticipated
    ? 0
    : efectivoModo === "PORCENTAJE"
    ? Math.max(brutoBaseProd * efectivoPorc / 100, 0)
    : Math.max(brutoBaseProd - parseMoney(liq.importeFacturado), 0);
  const efectivoProdGuardado = normalizeFrigorificoEfectivoSinIva(liq.efectivoProd, frigoEfectivoBase, frigo);
  const efectivoProdEsAutomatico = Object.prototype.hasOwnProperty.call(liq, "efectivoProdManual")
    && !Boolean(liq.efectivoProdManual);
  const efectivoProdSinIva = efectivoProdEsAutomatico && efectivoProdGuardado <= 0.01 && efectivoProdAutomatico > 0.01
    ? efectivoProdAutomatico
    : efectivoProdGuardado;
  const efectivoProdCuenta = frigo ? efectivoProdSinIva * 1.105 : efectivoProdSinIva;
  const efectivoProdTratamiento = normalizeKey(liq.efectivoProdTratamiento || draft.efectivoProdTratamiento) === "AJUSTE_COMISION"
    ? "AJUSTE_COMISION"
    : "EFECTIVO";
  const consignada = normalizeKey(operation.tipo || draft.tipo) === "CONSIGNADA";
  const facturadoCuentaProd = consignada
    ? parseMoney(liq.netoLiquidacionProd)
    : parseMoney(liq.importeFacturado) + parseMoney(liq.ivaProd);
  const facturadoCuentaComp = consignada
    ? parseMoney(liq.netoLiquidacionComp)
    : parseMoney(liq.importeFacturado) + parseMoney(liq.ivaComp) + parseMoney(liq.totalGastosComp);
  const movements = [];
  const partialAccountLines = operationPartialBillingLines(operation).filter((line) => {
    const parteCuenta = normalizeKey(line.parteCuenta || "NINGUNA");
    const amount = Math.abs(parseMoney(line.importeNeto) || (parseMoney(line.importeBruto) + parseMoney(line.iva)));
    return ["VENDEDOR", "COMPRADOR", "AMBAS"].includes(parteCuenta) && amount;
  });
  const accountByPartialBillingProd = partialAccountLines.some((line) => {
    const parteCuenta = normalizeKey(line.parteCuenta || "NINGUNA");
    return parteCuenta === "VENDEDOR" || parteCuenta === "AMBAS";
  });
  const accountByPartialBillingComp = partialAccountLines.some((line) => {
    const parteCuenta = normalizeKey(line.parteCuenta || "NINGUNA");
    return parteCuenta === "COMPRADOR" || parteCuenta === "AMBAS";
  });
  const conceptWithCounterpart = (suffix, counterpart) => `${typeText} - ${suffix}${counterpart ? ` - por ${counterpart}` : ""}`;
  const consigneeAppliesToRole = (role) => {
    if (!operationConsignee) return false;
    if (settledByConsignee === "AMBAS") return true;
    if (String(role || "").startsWith("VENDEDOR")) return settledByConsignee === "VENDEDOR";
    if (String(role || "").startsWith("COMPRADOR")) return settledByConsignee === "COMPRADOR";
    return false;
  };
  const counterpartForRole = (role, fallback) => consigneeAppliesToRole(role) ? operationConsignee : fallback;
  const firstPlanDue = (plan, fallbackDate = dueBaseDate) => {
    const first = parsePlanItems(plan || "0", 1, dueBaseDate)[0];
    return first?.vencimiento || formatDateLocal(parseDateLoose(fallbackDate)) || fallbackDate;
  };
  const commissionDueForRole = (role) => {
    const key = String(role || "").toUpperCase();
    if (key.startsWith("VENDEDOR-COM-EFEC")) return firstPlanDue(draft.planEfectivoProd || liq.planEfectivoProd || "0");
    if (key.startsWith("COMPRADOR-COM-EFEC")) return firstPlanDue(draft.planEfectivoComp || liq.planEfectivoComp || "0");
    if (key.startsWith("COMPRADOR")) return firstPlanDue(draft.planFacturadoComp || liq.planFacturadoComp || "0");
    return firstPlanDue(draft.planFacturadoProd || liq.planFacturadoProd || "0");
  };

  const addPlan = ({ cliente, role, amount, plan, comprobante, counterpart, conceptSuffix, tipoAjuste = "", compensableConComision = false }) => {
    parsePlanItems(plan, amount, dueBaseDate).forEach((item, index) => {
      const signedAmount = amount < 0 ? -item.importe : item.importe;
      pushMovement(movements, {
        id: `${operation.id}-${role}-${index}`,
        cliente,
        fecha: operationDate,
        vencimiento: item.vencimiento,
        origen: "OPERACION",
        concepto: conceptWithCounterpart(conceptSuffix, counterpart),
        comprobante,
        operacion: operation.id,
        cabezasOperacion: tipoAjuste ? 0 : cabezasOperacion,
        parte: String(role || "").startsWith("VENDEDOR") ? "VENDEDOR" : String(role || "").startsWith("COMPRADOR") ? "COMPRADOR" : "",
        contraparte: counterpart,
        vendedor: operation.vendedor || draft.vendedor || "",
        comprador: operation.comprador || draft.comprador || "",
        consignataria: operationConsignee,
        tipoOperacion: operation.tipo || draft.tipo || "",
        destinoOperacion: operation.destino || draft.destino || "",
        parteLiquidadaVencimiento: operationConsignee ? settledByConsignee : "",
        consignatariaCuenta: consigneeAppliesToRole(role),
        tipoAjuste,
        compensableConComision,
        importe: signedAmount,
        estado: "PENDIENTE"
      });
    });
  };

  if (!accountByPartialBillingProd && facturadoCuentaProd) {
    addPlan({
      cliente: operation.vendedor || draft.vendedor,
      role: "VENDEDOR-FACT",
      amount: -Math.abs(Number(facturadoCuentaProd || 0)),
      plan: draft.planFacturadoProd || liq.planFacturadoProd || "0",
      comprobante: liq.comprobanteProd || draft.comprobanteProd,
      counterpart: counterpartForRole("VENDEDOR-FACT", operation.comprador || draft.comprador || operationConsignee),
      conceptSuffix: "liquidacion vendedor"
    });
  }
  if (efectivoProdCuenta) {
    addPlan({
      cliente: operation.vendedor || draft.vendedor,
      role: "VENDEDOR-EFEC",
      amount: -Math.abs(Number(efectivoProdCuenta || 0)),
      plan: draft.planEfectivoProd || liq.planEfectivoProd || "0",
      comprobante: liq.comprobanteProd || draft.comprobanteProd,
      counterpart: counterpartForRole("VENDEDOR-EFEC", operation.comprador || draft.comprador || operationConsignee),
      conceptSuffix: efectivoProdTratamiento === "AJUSTE_COMISION"
        ? "ajuste de precio a cargo de la consignataria - a compensar con comision"
        : "efectivo vendedor",
      tipoAjuste: efectivoProdTratamiento === "AJUSTE_COMISION" ? "DIFERENCIA_PRECIO_COMISION" : "",
      compensableConComision: efectivoProdTratamiento === "AJUSTE_COMISION"
    });
  }
  if (!accountByPartialBillingComp && facturadoCuentaComp) {
    addPlan({
      cliente: operation.comprador || draft.comprador,
      role: "COMPRADOR-FACT",
      amount: Math.abs(Number(facturadoCuentaComp || 0)),
      plan: draft.planFacturadoComp || liq.planFacturadoComp || "0",
      comprobante: liq.comprobanteComp || draft.comprobanteComp,
      counterpart: counterpartForRole("COMPRADOR-FACT", operation.vendedor || draft.vendedor || operationConsignee),
      conceptSuffix: "liquidacion comprador"
    });
  }
  if (liq.efectivoComp) {
    addPlan({
      cliente: operation.comprador || draft.comprador,
      role: "COMPRADOR-EFEC",
      amount: Math.abs(Number(liq.efectivoComp || 0)),
      plan: draft.planEfectivoComp || liq.planEfectivoComp || "0",
      comprobante: liq.comprobanteComp || draft.comprobanteComp,
      counterpart: counterpartForRole("COMPRADOR-EFEC", operation.vendedor || draft.vendedor || operationConsignee),
      conceptSuffix: "efectivo comprador"
    });
  }

  const addCommission = ({ cliente, role, amount, comprobante, counterpart, conceptSuffix, baseComision = 0, porcComision = 0, tipoDesglose = "", comisionTotal = 0, ajusteCompensado = 0, diferenciaFacturar = 0 }) => {
    if (!Number(amount)) return;
    if (operationConsignee) {
      if (settledByConsignee === "VENDEDOR" && !String(role || "").startsWith("VENDEDOR")) return;
      if (settledByConsignee === "COMPRADOR" && !String(role || "").startsWith("COMPRADOR")) return;
      if (settledByConsignee === "NINGUNA") return;
    }
    pushMovement(movements, {
      id: `${operation.id}-${role}`,
      cliente,
      fecha: operationDate,
      vencimiento: commissionDueForRole(role),
      origen: "COMISION",
      concepto: conceptWithCounterpart(conceptSuffix, counterpart),
      comprobante,
      operacion: operation.id,
      parte: String(role || "").startsWith("VENDEDOR") ? "VENDEDOR" : String(role || "").startsWith("COMPRADOR") ? "COMPRADOR" : "",
      contraparte: counterpart,
      vendedor: operation.vendedor || draft.vendedor || "",
      comprador: operation.comprador || draft.comprador || "",
      consignataria: operationConsignee,
      tipoOperacion: operation.tipo || draft.tipo || "",
      destinoOperacion: operation.destino || draft.destino || "",
      consignatariaCuenta: false,
      baseComision,
      porcComision,
      importeComision: amount,
      tipoDesglose,
      comisionTotal,
      ajusteCompensado,
      diferenciaFacturar,
      importe: Math.abs(Number(amount || 0)),
      estado: "PENDIENTE"
    });
  };
  addCommission({
    cliente: operation.vendedor || draft.vendedor,
    role: "VENDEDOR-COM-FACT",
    amount: liq.comisionFacturadoProd,
    comprobante: liq.comprobanteProd || draft.comprobanteProd,
    counterpart: counterpartForRole("VENDEDOR-COM-FACT", operation.comprador || draft.comprador || operationConsignee),
    conceptSuffix: efectivoProdTratamiento === "AJUSTE_COMISION"
      ? `comision total vendedor - base ${formatMoney(liq.comisionFacturadoProdBase || liq.importeFacturado)} - ajuste ${formatMoney(Math.min(efectivoProdCuenta, parseMoney(liq.comisionFacturadoProd)))} - diferencia a facturar ${formatMoney(Math.max(parseMoney(liq.comisionFacturadoProd) - efectivoProdCuenta, 0))}`
      : "comision sobre facturado vendedor",
    baseComision: parseMoney(liq.comisionFacturadoProdBase || liq.importeFacturado),
    porcComision: parseMoney(liq.comisionFacturadoProdPct),
    tipoDesglose: efectivoProdTratamiento === "AJUSTE_COMISION" ? "COMISION_VENDEDOR_TOTAL" : "",
    comisionTotal: parseMoney(liq.comisionFacturadoProd),
    ajusteCompensado: efectivoProdTratamiento === "AJUSTE_COMISION" ? Math.min(efectivoProdCuenta, parseMoney(liq.comisionFacturadoProd)) : 0,
    diferenciaFacturar: efectivoProdTratamiento === "AJUSTE_COMISION" ? Math.max(parseMoney(liq.comisionFacturadoProd) - efectivoProdCuenta, 0) : parseMoney(liq.comisionFacturadoProd)
  });
  addCommission({
    cliente: operation.vendedor || draft.vendedor,
    role: "VENDEDOR-COM-EFEC",
    amount: liq.comisionEfectivoProd,
    comprobante: liq.comprobanteProd || draft.comprobanteProd,
    counterpart: counterpartForRole("VENDEDOR-COM-EFEC", operation.comprador || draft.comprador || operationConsignee),
    conceptSuffix: "comision sobre efectivo vendedor"
  });
  addCommission({
    cliente: operation.comprador || draft.comprador,
    role: "COMPRADOR-COM-FACT",
    amount: liq.comisionFacturadoComp,
    comprobante: liq.comprobanteComp || draft.comprobanteComp,
    counterpart: counterpartForRole("COMPRADOR-COM-FACT", operation.vendedor || draft.vendedor || operationConsignee),
    conceptSuffix: "comision sobre facturado comprador"
  });
  addCommission({
    cliente: operation.comprador || draft.comprador,
    role: "COMPRADOR-COM-EFEC",
    amount: liq.comisionEfectivoComp,
    comprobante: liq.comprobanteComp || draft.comprobanteComp,
    counterpart: counterpartForRole("COMPRADOR-COM-EFEC", operation.vendedor || draft.vendedor || operationConsignee),
    conceptSuffix: "comision sobre efectivo comprador"
  });

  partialAccountLines.forEach((line) => {
    const parteCuenta = normalizeKey(line.parteCuenta || "NINGUNA");
    if (!["VENDEDOR", "COMPRADOR", "AMBAS"].includes(parteCuenta)) return;
    const amount = Math.abs(parseMoney(line.importeNeto) || (parseMoney(line.importeBruto) + parseMoney(line.iva)));
    if (!amount) return;
    const fecha = line.fecha || operationDate;
    const planVencimientos = normalizePartialText(line.planVencimientos);
    const planItems = parsePlanItems(planVencimientos, amount, planVencimientos ? fecha : line.vencimiento || line.fecha || dueBaseDate);
    const comprobante = normalizePartialText(line.comprobante) || `Parcial ${line.id || ""}`.trim();
    const baseConcept = `facturacion parcial${line.cantidad ? ` ${line.cantidad} cab.` : ""} sobre operacion total`;
    const pushPartial = ({ role, cliente, counterpart, sign }) => {
      if (!cliente) return;
      planItems.forEach((item, index) => {
        const multiple = planItems.length > 1 || Boolean(planVencimientos);
        pushMovement(movements, {
          id: `${operation.id}-${line.id}-${role}${multiple ? `-${index}` : ""}`,
          cliente,
          fecha,
          vencimiento: item.vencimiento || line.vencimiento || line.fecha || dueBaseDate,
          origen: "FACTURACION_PARCIAL",
          concepto: conceptWithCounterpart(`${baseConcept}${multiple ? ` cuota ${index + 1}` : ""}`, counterpart),
          comprobante,
          operacion: operation.id,
          cabezasOperacion,
          parte: String(role || "").includes("VENDEDOR") ? "VENDEDOR" : String(role || "").includes("COMPRADOR") ? "COMPRADOR" : "",
          contraparte: counterpart,
          vendedor: operation.vendedor || draft.vendedor || "",
          comprador: operation.comprador || draft.comprador || "",
          consignataria: operationConsignee,
          tipoOperacion: operation.tipo || draft.tipo || "",
          destinoOperacion: operation.destino || draft.destino || "",
          parteLiquidadaVencimiento: operationConsignee ? settledByConsignee : "",
          consignatariaCuenta: false,
          importe: sign * Math.abs(Number(item.importe || 0)),
          estado: "PENDIENTE"
        });
      });
    };
    if (parteCuenta === "VENDEDOR" || parteCuenta === "AMBAS") {
      pushPartial({
        role: "FP-VENDEDOR",
        cliente: operation.vendedor || draft.vendedor,
        counterpart: operation.comprador || draft.comprador || operationConsignee,
        sign: -1
      });
    }
    if (parteCuenta === "COMPRADOR" || parteCuenta === "AMBAS") {
      pushPartial({
        role: "FP-COMPRADOR",
        cliente: operation.comprador || draft.comprador,
        counterpart: operation.vendedor || draft.vendedor || operationConsignee,
        sign: 1
      });
    }
  });

  const totalCobrarConsignataria = Number(liq.totalCobrarConsignataria || draft.totalCobrarConsignataria || draft.ajusteConsignataria || 0);
  if (operationConsignee && totalCobrarConsignataria) {
    const consigneeCounterpart = settledByConsignee === "COMPRADOR"
      ? operation.comprador || draft.comprador || operation.vendedor || draft.vendedor
      : operation.vendedor || draft.vendedor || operation.comprador || draft.comprador;
    const consigneeDue = settledByConsignee === "COMPRADOR"
      ? firstPlanDue(draft.planFacturadoComp || liq.planFacturadoComp || "0")
      : firstPlanDue(draft.planFacturadoProd || liq.planFacturadoProd || "0");
    pushMovement(movements, {
      id: `${operation.id}-CONSIGNATARIA`,
      cliente: operationConsignee,
      fecha: operationDate,
      vencimiento: consigneeDue,
      origen: "CONSIGNATARIA",
      concepto: conceptWithCounterpart("comision/diferencia consignataria", consigneeCounterpart),
      comprobante: liq.comprobanteProd || draft.comprobanteProd || liq.comprobanteComp || draft.comprobanteComp,
      operacion: operation.id,
      parte: "CONSIGNATARIA",
      contraparte: consigneeCounterpart,
      consignataria: operationConsignee,
      liquidacionConsignatariaA: settledByConsignee,
      consignatariaCuenta: true,
      importe: Math.abs(totalCobrarConsignataria),
      estado: "PENDIENTE"
    });
  }

  return movements;
}

function buildAccountData(data) {
  const movements = [];
  const commissionInvoiceByMovement = new Map();
  const operationIdsWithPayment = new Set();
  asArray(data.currentAccountPayments).forEach((payment) => {
    if (payment.anulado) return;
    asArray(payment.imputaciones).forEach((item) => {
      const match = String(item.movementId || item.rowId || "").match(/^(20\d{2}-\d{4,})-/);
      if (match) operationIdsWithPayment.add(match[1]);
    });
  });
  asArray(data.commissionInvoices).forEach((invoice) => {
    if (invoice.anulado) return;
    asArray(invoice.movimientos).forEach((item) => {
      const movementId = normalizeText(item.movementId || item.id);
      if (!movementId) return;
      commissionInvoiceByMovement.set(movementId, {
        id: invoice.id,
        numero: invoice.numero,
        fecha: invoice.fecha,
        cliente: invoice.cliente,
        periodoDesde: invoice.periodoDesde,
        periodoHasta: invoice.periodoHasta,
        detalleComisionista: item.detalleComisionista || null
      });
    });
  });
  asArray(data.operations).forEach((operation) => {
    buildOperationAccountMovements(operation, { forceAccount: operationIdsWithPayment.has(String(operation.id || "")) })
      .forEach((movement) => pushMovement(movements, movement));
  });
  asArray(data.currentAccountManualMovements).forEach((item) => {
    pushMovement(movements, {
      id: item.id,
      cliente: item.cliente,
      fecha: item.fechaVenta,
      vencimiento: item.vencimiento,
      origen: "EXTERNO",
      concepto: item.concepto || "Movimiento externo",
      comprobante: item.comprobante,
      comisionista: item.comisionista,
      baseComision: item.baseComision,
      porcComision: item.porcComision,
      importeComision: item.importeComision,
      tipoDesglose: item.tipoDesglose,
      cuentaAsociada: item.cuentaAsociada,
      tipoOrigen: item.tipoOrigen,
      importe: signedExternalMovement(item),
      estado: "PENDIENTE",
      observacion: item.observacion
    });
  });
  const payments = repairPaymentPairImputations(data.currentAccountPayments, movements);
  const activePayments = payments.filter((payment) => !payment.anulado);
  const allocations = new Map();
  const paymentAllocations = new Map();
  const resolveMovementId = (rawId) => {
    const id = String(rawId || "");
    if (!id) return "";
    if (movements.some((row) => String(row.id) === id)) return id;
    const parts = id.split("|");
    const prefix = parts[0];
    if (prefix.startsWith("EXT-") && movements.some((row) => String(row.id) === prefix)) return prefix;
    if (!/^20\d{2}-\d{4,}$/.test(prefix) || parts.length < 7) return id;
    const client = normalizeKey(parts[2]);
    const dueDate = formatDateLocal(parseDateLoose(parts[5]));
    const amount = Math.abs(Number(parts[6] || 0)) / 100;
    const match = movements.find((row) => row.operacion === prefix
      && normalizeKey(row.cliente) === client
      && formatDateLocal(parseDateLoose(row.vencimiento)) === dueDate
      && Math.abs(Math.abs(Number(row.importe || 0)) - amount) < 0.01);
    return match ? String(match.id) : id;
  };
  const addAllocation = (payment, movementId, amount) => {
    const resolvedId = resolveMovementId(movementId);
    if (!resolvedId || !Number(amount)) return;
    const movement = movements.find((row) => String(row.id) === resolvedId);
    if (movement && payment) {
      if (!movement.cuentaAsociada && payment.cuentaAsociada) movement.cuentaAsociada = normalizeText(payment.cuentaAsociada);
      if (!movement.tipoOrigen && payment.tipoOrigen) movement.tipoOrigen = normalizeText(payment.tipoOrigen);
    }
    const previous = allocations.get(resolvedId) || 0;
    const available = movement ? Math.max(Math.abs(movement.importe) - previous, 0) : Math.abs(Number(amount));
    const applied = Math.min(Math.abs(Number(amount)), available);
    if (!applied) return;
    allocations.set(resolvedId, previous + applied);
    if (!paymentAllocations.has(payment.id)) paymentAllocations.set(payment.id, []);
    paymentAllocations.get(payment.id).push({ movementId: resolvedId, importe: applied });
  };
  activePayments.forEach((payment) => {
    const items = normalizeCompensationImputations(payment, movements, resolveMovementId);
    payment.imputaciones = items;
    if (items.length) {
      items.forEach((item) => {
        const movement = movements.find((row) => String(row.id) === String(item.movementId || item.rowId || ""));
        addAllocation(payment, item.movementId || item.rowId, item.importe || (movement ? Math.abs(movement.importe) : 0));
      });
      return;
    }
    const operationMatch = String(payment.observacion || "").match(/\b20\d{2}-\d{4,}\b/);
    if (!operationMatch) return;
    let remaining = Math.abs(signedPayment(payment));
    movements
      .filter((movement) => movement.operacion === operationMatch[0]
        && normalizeKey(movement.cliente) === normalizeKey(payment.cliente)
        && Math.sign(movement.importe) === -Math.sign(signedPayment(payment))
        && movement.origen !== "COMISION")
      .forEach((movement) => {
        const amount = Math.min(Math.abs(movement.importe), remaining);
        addAllocation(payment, movement.id, amount);
        remaining -= amount;
      });
  });
  movements
    .filter((movement) => movement.tipoDesglose === "COMISION_VENDEDOR_TOTAL" && movement.operacion)
    .forEach((commissionMovement) => {
      const commissionAvailable = Math.max(
        Math.abs(parseMoney(commissionMovement.importe)) - (allocations.get(String(commissionMovement.id)) || 0),
        0
      );
      if (commissionAvailable <= 0.01) return;
      const adjustmentMovements = movements.filter((movement) => movement.operacion === commissionMovement.operacion
        && normalizeKey(movement.cliente) === normalizeKey(commissionMovement.cliente)
        && movement.tipoAjuste === "DIFERENCIA_PRECIO_COMISION");
      const adjustmentAvailable = adjustmentMovements.reduce((sum, movement) => sum + Math.max(
        Math.abs(parseMoney(movement.importe)) - (allocations.get(String(movement.id)) || 0),
        0
      ), 0);
      let remaining = Math.min(commissionAvailable, adjustmentAvailable);
      if (remaining <= 0.01) return;
      const automaticCompensation = { id: `AUTO-COMP-${commissionMovement.operacion}`, tipo: "COMPENSACION" };
      addAllocation(automaticCompensation, commissionMovement.id, remaining);
      adjustmentMovements.forEach((movement) => {
        if (remaining <= 0.01) return;
        const available = Math.max(
          Math.abs(parseMoney(movement.importe)) - (allocations.get(String(movement.id)) || 0),
          0
        );
        const amount = Math.min(available, remaining);
        addAllocation(automaticCompensation, movement.id, amount);
        remaining -= amount;
      });
    });
  const movementsById = new Map(movements.map((movement) => [String(movement.id), movement]));
  const commissionInvoices = asArray(data.commissionInvoices).filter((invoice) => !invoice.anulado).map((invoice) => {
    const items = new Map();
    let eligible = Boolean(asArray(invoice.movimientos).length);
    for (const item of asArray(invoice.movimientos)) {
      const id = String(item.movementId || item.id || "");
      const movement = movementsById.get(id);
      const originalCents = Math.round(parseMoney(item.importe) * 100);
      if (!movement || movement.importe <= 0 || originalCents <= 0 || normalizeKey(movement.cliente) !== normalizeKey(invoice.cliente)
        || items.has(id) || commissionInvoiceByMovement.get(id)?.id !== invoice.id) {
        eligible = false;
        continue;
      }
      items.set(id, Math.min(originalCents,
        Math.max(0, Math.round((movement.importe - (allocations.get(id) || 0)) * 100))));
    }
    const original = Math.round(parseMoney(invoice.total) * 100);
    let pending = eligible ? Math.min(original, [...items.values()].reduce((sum, amount) => sum + amount, 0)) : 0;
    const otherApplied = eligible ? (original - pending) / 100 : null;
    let creditCents = 0;
    const creditNotes = asArray(invoice.notasCredito).map((note) => {
      let remaining = Math.min(pending, Math.round(parseMoney(note.importe) * 100));
      let applied = 0;
      for (const [id, available] of items) {
        const cents = Math.min(available, remaining);
        if (cents <= 0) continue;
        items.set(id, available - cents);
        allocations.set(id, (allocations.get(id) || 0) + cents / 100);
        applied += cents;
        remaining -= cents;
        if (!remaining) break;
      }
      pending -= applied;
      creditCents += applied;
      if (applied) {
        pushMovement(movements, {
          id: note.id, cliente: invoice.cliente, fecha: note.fecha,
          origen: "NOTA_CREDITO_COMISION", concepto: `Nota de credito - Factura ${invoice.numero}`,
          comprobante: note.numero, importe: -applied / 100, estado: "IMPUTADO"
        });
      }
      return { ...note, importeAplicado: applied / 100 };
    });
    return {
      ...invoice, notasCredito: creditNotes, admiteNotaCredito: eligible,
      importeOtrasImputaciones: otherApplied,
      importeNotasCredito: creditCents / 100,
      saldoPendiente: eligible ? pending / 100 : null
    };
  });
  movements.forEach((movement) => {
    if (movement.origen === "NOTA_CREDITO_COMISION") {
      movement.importeImputado = Math.abs(movement.importe);
      movement.importePendiente = 0;
      return;
    }
    const imputed = Math.min(Math.abs(movement.importe), allocations.get(String(movement.id)) || 0);
    movement.importeImputado = imputed;
    movement.importePendiente = Math.max(Math.abs(movement.importe) - imputed, 0);
    const commissionInvoice = commissionInvoiceByMovement.get(String(movement.id));
    if (commissionInvoice) {
      movement.facturaComisionId = commissionInvoice.id;
      movement.facturaComision = commissionInvoice.numero;
      movement.fechaFacturaComision = commissionInvoice.fecha;
      movement.estadoFacturacionComision = "FACTURADO";
      movement.detalleFacturaComision = commissionInvoice.detalleComisionista || null;
    }
    if (imputed >= Math.abs(movement.importe) - 0.01) movement.estado = "IMPUTADO";
    else if (imputed > 0.01) movement.estado = "PARCIAL";
  });
  const advanceUsage = advanceUsageByReceipt(payments);
  payments.forEach((item) => {
    if (normalizeKey(item.tipo) === "FONDO") return;
    const collectedAdvance = item.tipo === "COBRO" && parseMoney(item.saldoFavor) > 0 && !item.anulado;
    const advanceAvailable = collectedAdvance ? receiptAdvanceInCents(item, advanceUsage) : 0;
    const advanceLabel = collectedAdvance
      ? advanceAvailable ? ` | Saldo a favor disponible: ${formatMoney(advanceAvailable / 100)}` : " | Saldo a favor aplicado"
      : item.tipo === "PAGO" && Number(item.saldoFavor || 0) > 0.01 ? ` | Adelanto a recuperar: ${formatMoney(item.saldoFavor)}` : "";
    pushMovement(movements, {
      id: item.id,
      cliente: item.cliente,
      fecha: item.fecha,
      vencimiento: item.fecha,
      origen: item.tipo || "PAGO/COBRO",
      concepto: item.tipo === "COMPENSACION"
        ? "COMPENSACION / aplicacion de saldo cobrado por fuera"
        : `${`${item.tipo || "Movimiento"} - ${item.medio || ""}`.trim()}${advanceLabel}`,
      comprobante: item.referencia,
      paymentId: item.id,
      cuentaAsociada: item.cuentaAsociada,
      tipoOrigen: item.tipoOrigen,
      importe: item.anulado ? 0 : signedPayment(item),
      estado: item.anulado ? "ANULADO" : "IMPUTADO",
      observacion: item.observacion
    });
  });

  const byClient = new Map();
  movements.forEach((movement) => {
    const key = normalizeKey(movement.cliente);
    if (!byClient.has(key)) {
      byClient.set(key, { cliente: movement.cliente, saldo: 0, movimientos: 0, vencido: 0, aVencer: 0 });
    }
    const row = byClient.get(key);
    row.saldo += movement.importe;
    row.movimientos += 1;
    const dueDate = parseDateLoose(movement.vencimiento);
    if (dueDate && dueDate < new Date()) row.vencido += movement.importe;
    else row.aVencer += movement.importe;
  });

  const clientes = Array.from(byClient.values()).sort((a, b) => Math.abs(b.saldo) - Math.abs(a.saldo));
  const vencimientos = movements
    .filter((movement) => movement.estado !== "IMPUTADO" && movement.vencimiento)
    .sort((a, b) => {
      const da = parseDateLoose(a.vencimiento);
      const db = parseDateLoose(b.vencimiento);
      return (da ? da.getTime() : 0) - (db ? db.getTime() : 0);
    });

  const pagos = payments.map((payment) => ({
    ...payment,
    ...(payment.tipo === "COBRO" && parseMoney(payment.saldoFavor) > 0 ? {
      saldoFavorDisponible: payment.anulado ? 0 : receiptAdvanceInCents(payment, advanceUsage) / 100,
      usosSaldoFavor: advanceUsage.get(payment.id) || []
    } : {}),
    imputaciones: asArray(paymentAllocations.get(payment.id)).map((item) => {
      const movement = movements.find((row) => String(row.id) === item.movementId);
      return {
        ...item,
        vencimiento: movement ? movement.vencimiento : "",
        comprobante: movement ? movement.comprobante : "",
        concepto: movement ? movement.concepto : "",
        importeOriginal: movement ? Math.abs(movement.importe) : item.importe,
        importeOriginalFirmado: movement ? movement.importe : item.importe,
        origen: movement ? movement.origen : "",
        saldoPendiente: movement ? movement.importePendiente : 0
      };
    })
  }));

  return { movimientos: movements, clientes, vencimientos, pagos, commissionInvoices };
}

function roundCommercial(value) {
  const number = Number(value || 0);
  if (number >= 0) return Math.floor(number + 0.5);
  return -Math.floor(Math.abs(number) + 0.5);
}

function formatOperationCode(number, date = new Date()) {
  const year = new Intl.DateTimeFormat("en", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric" }).format(date);
  return `${year}-${String(number).padStart(4, "0")}`;
}

function getNextOperationCode(operations) {
  const maxNumber = asArray(operations).reduce((max, operation) => {
    const match = String(operation.id || "").match(/^20\d{2}-(\d+)$/);
    if (!match) return max;
    return Math.max(max, Number(match[1] || 0));
  }, 0);
  return formatOperationCode(maxNumber + 1);
}

function findTabRule(tabRules, code) {
  const key = normalizeKey(code);
  return asArray(tabRules).find((rule) => normalizeKey(rule.codigo) === key);
}

function getTabDelta(tabRules, code, average) {
  const rule = findTabRule(tabRules, code);
  const prom = roundCommercial(average);
  if (!rule || prom <= 0) return 0;
  const min = Number(rule.promMin || 0);
  const max = Number(rule.promMax || 0);
  const step = Number(rule.pasoKg || 0);
  if (step <= 0 || prom < min) return 0;
  const applicableAverage = max > 0 ? Math.min(prom, max) : prom;
  const baseUnits = (applicableAverage - min) / step;
  if (baseUnits <= 0) return 0;
  const mode = normalizeKey(rule.modoCalculo);
  const units = mode === "DECIMAL" ? baseUnits : mode === "ENTERO_ARRIBA" ? Math.ceil(baseUnits) : Math.floor(baseUnits);
  return Math.round(Number(rule.ajustePorPaso || 0) * units);
}

function optionalNumber(value, fallback) {
  return value !== undefined && value !== null && String(value).trim() !== "" ? parseMoney(value) : fallback;
}

function calculateSaleLine(input, tabRules = []) {
  const cabezas = Number(input.cabezas || 0);
  const kgBruto = Number(input.kgBruto || 0);
  const desbasteVend = Number(input.desbasteVend || 0);
  const kgNetoVendManual = input.kgNetoVend != null && String(input.kgNetoVend).trim() !== "";
  const kgNetoVend = kgNetoVendManual
    ? Number(input.kgNetoVend || 0)
    : roundCommercial(kgBruto * (1 - desbasteVend / 100));
  const tipoPrecioVend = input.tipoPrecioVend || "KG";
  const precioVend = Number(input.precioVend || 0);
  const usarKgRealVend = Boolean(input.usarKgRealVend);
  const kgCalculoVend = optionalNumber(input.kgCalculoVend, usarKgRealVend ? kgBruto * (1 - desbasteVend / 100) : kgNetoVend);
  const promUsadoVend = optionalNumber(input.promUsadoVend, cabezas ? kgCalculoVend / cabezas : 0);
  const tabVend = normalizeText(input.tabVend);
  const precioFinalVend = optionalNumber(input.precioFinalManualVend, Math.max(precioVend + (tipoPrecioVend === "CAB" ? 0 : getTabDelta(tabRules, tabVend, promUsadoVend)), 0));
  const importeVend = optionalNumber(input.importeManualVend, tipoPrecioVend === "CAB" ? cabezas * precioFinalVend : kgCalculoVend * precioFinalVend);

  const compradorDiferente = Boolean(input.compradorDiferente);
  const desbasteComp = compradorDiferente ? Number(input.desbasteComp || 0) : desbasteVend;
  const kgCompManual = compradorDiferente && input.kgComp != null && String(input.kgComp).trim() !== "";
  const kgComp = compradorDiferente
    ? (kgCompManual ? Number(input.kgComp || 0) : roundCommercial(kgBruto * (1 - desbasteComp / 100)))
    : kgNetoVend;
  const tipoPrecioComp = compradorDiferente ? (input.tipoPrecioComp || tipoPrecioVend) : tipoPrecioVend;
  const precioComp = compradorDiferente ? Number(input.precioComp || 0) : precioVend;
  const usarKgRealComp = compradorDiferente ? Boolean(input.usarKgRealComp) : usarKgRealVend;
  const kgCalculoComp = compradorDiferente
    ? optionalNumber(input.kgCalculoComp, usarKgRealComp ? kgBruto * (1 - desbasteComp / 100) : kgComp)
    : kgCalculoVend;
  const promUsadoComp = compradorDiferente ? optionalNumber(input.promUsadoComp, cabezas ? kgCalculoComp / cabezas : 0) : promUsadoVend;
  const tabComp = compradorDiferente ? normalizeText(input.tabComp) : tabVend;
  const precioFinalComp = compradorDiferente
    ? optionalNumber(input.precioFinalManualComp, Math.max(precioComp + (tipoPrecioComp === "CAB" ? 0 : getTabDelta(tabRules, tabComp, promUsadoComp)), 0))
    : precioFinalVend;
  const importeComp = compradorDiferente
    ? optionalNumber(input.importeManualComp, tipoPrecioComp === "CAB" ? cabezas * precioFinalComp : kgCalculoComp * precioFinalComp)
    : importeVend;

  return {
    id: input.id || `LIN-${Date.now()}`,
    categoria: normalizeText(input.categoria),
    cabezas,
    kgBruto,
    desbasteVend,
    kgNetoVend,
    kgNetoVendManual,
    precioVend,
    precioFinalVend,
    tipoPrecioVend,
    tabVend,
    usarKgRealVend,
    kgCalculoVend: normalizeText(input.kgCalculoVend),
    promUsadoVend: normalizeText(input.promUsadoVend),
    precioFinalManualVend: normalizeText(input.precioFinalManualVend),
    importeManualVend: normalizeText(input.importeManualVend),
    importeVend,
    compradorDiferente,
    desbasteComp,
    kgComp,
    kgCompManual,
    precioComp,
    precioFinalComp,
    tipoPrecioComp,
    tabComp,
    usarKgRealComp,
    kgCalculoComp: compradorDiferente ? normalizeText(input.kgCalculoComp) : normalizeText(input.kgCalculoVend),
    promUsadoComp: compradorDiferente ? normalizeText(input.promUsadoComp) : normalizeText(input.promUsadoVend),
    precioFinalManualComp: compradorDiferente ? normalizeText(input.precioFinalManualComp) : normalizeText(input.precioFinalManualVend),
    importeManualComp: compradorDiferente ? normalizeText(input.importeManualComp) : normalizeText(input.importeManualVend),
    importeComp
  };
}

function operationTotal(operation) {
  return asArray(operation.draftData && operation.draftData.saleLines)
    .reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
}

function operationBuyerTotal(operation) {
  return asArray(operation.draftData && operation.draftData.saleLines)
    .reduce((sum, line) => sum + Number(line.importeComp || line.importeVend || 0), 0);
}

function saleInputForOperation(operation, input) {
  const isFaena = normalizeKey(operation.destino || operation.draftData.destino).includes("FAENA");
  if (!isFaena) return input;
  return {
    ...input,
    desbasteVend: 0,
    kgNetoVend: "",
    tipoPrecioVend: "KG",
    tabVend: "",
    compradorDiferente: Boolean(input.compradorDiferente),
    desbasteComp: 0,
    kgComp: "",
    tipoPrecioComp: "KG",
    tabComp: "",
    usarKgRealVend: false,
    usarKgRealComp: false,
    kgCalculoVend: "",
    kgCalculoComp: "",
    promUsadoVend: "",
    promUsadoComp: ""
  };
}

function approxMoney(a, b, tolerance = 0.02) {
  return Math.abs(parseMoney(a) - parseMoney(b)) <= tolerance;
}

function automaticFacturadoForOperation(operation, fallbackTotal = null) {
  const draft = operation.draftData || {};
  const total = fallbackTotal !== null ? parseMoney(fallbackTotal) : operationTotal(operation);
  const frigo = String(draft.calculoFrigorificoComp || "").toUpperCase() === "SI";
  const netoFinalFrigorifico = parseMoney(draft.netoFinalFrigorificoComp || total);
  const brutoSinIvaManual = Boolean(draft.brutoSinIvaFrigorificoManual);
  const brutoSinIvaFrigorifico = brutoSinIvaManual ? parseMoney(draft.brutoSinIvaFrigorificoComp) : 0;
  return frigo && netoFinalFrigorifico ? (brutoSinIvaFrigorifico || netoFinalFrigorifico / 1.105) : total;
}

function shouldRefreshAutoFacturado(liq, previousAutoFacturado) {
  if (liq && liq.importeFacturadoManual) return false;
  const currentFacturado = parseMoney(liq && liq.importeFacturado);
  if (!currentFacturado) return true;
  if (liq && liq.importeFacturadoManual === undefined) return true;
  const oldAuto = parseMoney(previousAutoFacturado);
  const oldBruto = parseMoney(liq && liq.brutoVend);
  return (oldAuto && approxMoney(currentFacturado, oldAuto)) || (oldBruto && approxMoney(currentFacturado, oldBruto));
}

function automaticIvaForLiquidacion(operation, liq) {
  const draft = operation.draftData || {};
  const operationType = normalizeKey(operation.tipo || draft.tipo);
  const consignada = operationType === "CONSIGNADA"
    || (operationType.includes("ANTICIPADA") && Boolean(operation.consignataria || draft.consignataria));
  const facturado = parseMoney(liq && liq.importeFacturado);
  const ivaDirectaSinIva = Boolean(liq && liq.ivaDirectaSinIva);
  const gastosBaseProd = parseMoney(liq && liq.comisionDetalleProd)
    + parseMoney(liq && liq.fondoGarantiaProd)
    + parseMoney(liq && liq.controlEntregaProd)
    + parseMoney(liq && liq.fondoCompGastosProd)
    + parseMoney(liq && liq.otrosGastosProd);
  const netoGravadoProd = consignada ? Math.max(facturado - gastosBaseProd, 0) : facturado;
  return {
    prod: ivaDirectaSinIva ? 0 : netoGravadoProd * 0.105,
    comp: ivaDirectaSinIva ? 0 : facturado * 0.105
  };
}

function touchOperationSale(operation, previousAutoFacturado = null) {
  const total = operationTotal(operation);
  operation.total = formatMoney(total);
  operation.estado = "BORRADOR";
  if (!operation.draftData) operation.draftData = {};
  const liq = operation.draftData.liquidacion;
  const totalComp = operationBuyerTotal(operation);
  if (liq) {
    const refreshFacturado = shouldRefreshAutoFacturado(liq, previousAutoFacturado);
    const newFacturado = automaticFacturadoForOperation(operation, total);
    const detailWasAuto = !asArray(liq.detalleLiquidar).length
      || approxMoney(
        asArray(liq.detalleLiquidar).reduce((sum, item) => sum + parseMoney(item.importeNeto), 0),
        parseMoney(liq.importeFacturado)
      );
    liq.brutoVend = total;
    liq.brutoComp = totalComp || total;
    if (refreshFacturado) {
      liq.importeFacturado = newFacturado;
      if (detailWasAuto) liq.detalleLiquidar = buildDetalleLiquidar(asArray(operation.draftData.saleLines), newFacturado);
    }
    const autoIva = automaticIvaForLiquidacion(operation, liq);
    if (!liq.ivaProdManual) liq.ivaProd = autoIva.prod;
    if (!liq.ivaCompManual) liq.ivaComp = autoIva.comp;
  }
  if (operation.draftData) operation.draftData.liquidacionConfirmada = false;
  operation.draftData.totalVentaVend = total;
  operation.liquidacionEstado = "BORRADOR";
  return total;
}

function calculateLiquidacion(operation, input = {}) {
  const draft = operation.draftData || {};
  const source = { ...draft, ...input };
  const brutoVend = operationTotal(operation);
  const brutoComp = operationBuyerTotal(operation);
  const frigo = String(source.calculoFrigorificoComp || "").toUpperCase() === "SI";
  const operationType = String(operation.tipo || draft.tipo || "").toUpperCase();
  const anticipated = Boolean(operation.ventaAnticipada || draft.ventaAnticipada)
    || operationType.includes("ANTICIPADA")
    || String(source.tipoLiquidacion || "").toUpperCase().includes("ANTICIPADA");
  const consignada = operationType === "CONSIGNADA"
    || (operationType.includes("ANTICIPADA") && Boolean(operation.consignataria || draft.consignataria));
  const netoFinalFrigorifico = parseMoney(source.netoFinalFrigorificoComp || brutoVend);
  const brutoSinIvaFrigorificoManual = Boolean(source.brutoSinIvaFrigorificoManual);
  const brutoSinIvaFrigorifico = brutoSinIvaFrigorificoManual ? parseMoney(source.brutoSinIvaFrigorificoComp) : 0;
  const brutoBaseProd = frigo && netoFinalFrigorifico
    ? (brutoSinIvaFrigorifico || netoFinalFrigorifico / 1.105)
    : brutoVend;
  const efectivoModo = normalizeKey(source.efectivoModo || "MONTO");
  const efectivoPorc = parseMoney(source.efectivoPorc);
  const facturadoPorPorcentaje = brutoBaseProd * Math.max(100 - Math.min(Math.max(efectivoPorc, 0), 100), 0) / 100;
  const facturado = efectivoModo === "PORCENTAJE"
    ? facturadoPorPorcentaje
    : source.importeFacturado !== undefined && source.importeFacturado !== ""
    ? parseMoney(source.importeFacturado)
    : brutoBaseProd;
  const ivaDirectaSinIva = Boolean(source.ivaDirectaSinIva);
  const comisionDetalleProd = parseMoney(source.comisionDetalleProd);
  const fondoGarantiaProd = parseMoney(source.fondoGarantiaProd);
  const controlEntregaProd = parseMoney(source.controlEntregaProd);
  const fondoCompGastosProd = parseMoney(source.fondoCompGastosProd);
  const retIibbProd = parseMoney(source.retIibbProd);
  const retGananciasProd = parseMoney(source.retGananciasProd);
  const otrosGastosProd = parseMoney(source.otrosGastosProd);
  const ivaGastosProd = parseMoney(source.ivaGastosProd);
  const liquidacionConsignatariaA = normalizeText(source.liquidacionConsignatariaA || "VENDEDOR");
  let comprobanteProd = normalizeText(source.comprobanteProd);
  let comprobanteComp = normalizeText(source.comprobanteComp);
  if (consignada && liquidacionConsignatariaA === "VENDEDOR") comprobanteComp = comprobanteProd;
  if (consignada && liquidacionConsignatariaA === "COMPRADOR") comprobanteProd = comprobanteComp;
  const buyerExpensesApply = consignada && (liquidacionConsignatariaA === "COMPRADOR" || liquidacionConsignatariaA === "AMBAS");
  const gastoProcesamientoComp = parseMoney(source.gastoProcesamientoComp !== undefined ? source.gastoProcesamientoComp : source.gastoGuiasDteComp);
  const otrosGastosComp1 = parseMoney(source.otrosGastosComp1 !== undefined ? source.otrosGastosComp1 : source.gastoFleteComp);
  const otrosGastosComp2 = parseMoney(source.otrosGastosComp2 !== undefined ? source.otrosGastosComp2 : source.gastoPesadaComp);
  const totalGastosComp = buyerExpensesApply
    ? gastoProcesamientoComp + otrosGastosComp1 + otrosGastosComp2
    : 0;
  const gastosBaseProd = comisionDetalleProd + fondoGarantiaProd + controlEntregaProd + fondoCompGastosProd + otrosGastosProd;
  const netoGravadoProd = consignada ? Math.max(facturado - gastosBaseProd, 0) : facturado;
  const ivaProdAuto = ivaDirectaSinIva ? 0 : netoGravadoProd * 0.105;
  const ivaCompAuto = ivaDirectaSinIva ? 0 : facturado * 0.105;
  const ivaProd = source.ivaProd !== undefined && source.ivaProd !== "" ? parseMoney(source.ivaProd) : ivaProdAuto;
  const ivaComp = source.ivaComp !== undefined && source.ivaComp !== "" ? parseMoney(source.ivaComp) : ivaCompAuto;
  const efectivoProdBase = Math.max(brutoBaseProd - facturado, 0);
  const efectivoProdPorcentaje = brutoBaseProd * efectivoPorc / 100;
  const efectivoProd = anticipated ? 0 : efectivoModo === "PORCENTAJE"
    ? efectivoProdPorcentaje
    : source.efectivoProd !== undefined && source.efectivoProd !== ""
    ? normalizeFrigorificoEfectivoSinIva(source.efectivoProd, efectivoProdBase, frigo)
    : efectivoProdBase;
  const efectivoProdTratamiento = normalizeKey(source.efectivoProdTratamiento) === "AJUSTE_COMISION"
    ? "AJUSTE_COMISION"
    : "EFECTIVO";
  const ivaCompFrigorificoControl = facturado * 0.105;
  const efectivoCompBase = frigo
    ? Math.max(brutoComp - (facturado + ivaCompFrigorificoControl), 0)
    : Math.max(brutoComp - facturado, 0);
  const efectivoCompPorcentaje = brutoComp * efectivoPorc / 100;
  const efectivoComp = anticipated ? 0 : efectivoModo === "PORCENTAJE"
    ? efectivoCompPorcentaje
    : !frigo && source.efectivoComp !== undefined && source.efectivoComp !== ""
    ? parseMoney(source.efectivoComp)
    : efectivoCompBase;
  const hasInput = (key) => Object.prototype.hasOwnProperty.call(input, key);
  const hasSource = (key) => Object.prototype.hasOwnProperty.call(source, key);
  const commissionApplies = (flagKey, percentKey, legacyPercentKey, amountKey) => {
    if (hasSource(flagKey)) return Boolean(source[flagKey]);
    const percent = parseMoney(source[percentKey] !== undefined ? source[percentKey] : source[legacyPercentKey]);
    return percent > 0 || parseMoney(source[amountKey]) > 0;
  };
  const aplicaComisionFacturadoProd = commissionApplies("aplicaComisionFacturadoProd", "comisionFacturadoProdPct", "comisionProd", "comisionFacturadoProd");
  const aplicaComisionFacturadoComp = commissionApplies("aplicaComisionFacturadoComp", "comisionFacturadoCompPct", "comisionComp", "comisionFacturadoComp");
  const aplicaComisionEfectivoProd = efectivoProdTratamiento !== "AJUSTE_COMISION"
    && commissionApplies("aplicaComisionEfectivoProd", "comisionEfectivoProdPct", "", "comisionEfectivoProd");
  const aplicaComisionEfectivoComp = commissionApplies("aplicaComisionEfectivoComp", "comisionEfectivoCompPct", "", "comisionEfectivoComp");
  const comisionFacturadoProdPct = aplicaComisionFacturadoProd
    ? parseMoney(source.comisionFacturadoProdPct !== undefined ? source.comisionFacturadoProdPct : source.comisionProd)
    : 0;
  const comisionFacturadoCompPct = aplicaComisionFacturadoComp
    ? parseMoney(source.comisionFacturadoCompPct !== undefined ? source.comisionFacturadoCompPct : source.comisionComp)
    : 0;
  const comisionEfectivoProdPct = aplicaComisionEfectivoProd ? parseMoney(source.comisionEfectivoProdPct) : 0;
  const comisionEfectivoCompPct = aplicaComisionEfectivoComp ? parseMoney(source.comisionEfectivoCompPct) : 0;
  const comisionFacturadoProdBaseModoInput = normalizeKey(source.comisionFacturadoProdBaseModo);
  const comisionFacturadoProdBaseModo = ["FACTURADO", "BRUTO_VENDEDOR", "MANUAL"].includes(comisionFacturadoProdBaseModoInput)
    ? comisionFacturadoProdBaseModoInput
    : efectivoProdTratamiento === "AJUSTE_COMISION" ? "BRUTO_VENDEDOR" : "FACTURADO";
  const comisionFacturadoProdBase = comisionFacturadoProdBaseModo === "BRUTO_VENDEDOR"
    ? brutoVend
    : comisionFacturadoProdBaseModo === "MANUAL"
      ? parseMoney(source.comisionFacturadoProdBase)
      : facturado;
  const comisionFacturadoProd = aplicaComisionFacturadoProd
    ? (hasInput("comisionFacturadoProd") ? parseMoney(input.comisionFacturadoProd) : comisionFacturadoProdBase * comisionFacturadoProdPct / 100)
    : 0;
  const comisionFacturadoComp = aplicaComisionFacturadoComp
    ? (hasInput("comisionFacturadoComp") ? parseMoney(input.comisionFacturadoComp) : facturado * comisionFacturadoCompPct / 100)
    : 0;
  const efectivoConIvaProd = efectivoProd + (frigo ? efectivoProd * 0.105 : 0);
  const comisionEfectivoProd = aplicaComisionEfectivoProd
    ? (hasInput("comisionEfectivoProd") ? parseMoney(input.comisionEfectivoProd) : efectivoConIvaProd * comisionEfectivoProdPct / 100)
    : 0;
  const comisionEfectivoComp = aplicaComisionEfectivoComp
    ? (hasInput("comisionEfectivoComp") ? parseMoney(input.comisionEfectivoComp) : efectivoComp * comisionEfectivoCompPct / 100)
    : 0;
  const gastoEfectivoProd = parseMoney(source.gastoEfectivoProd);
  const porcComisionConsignataria = parseMoney(source.porcComisionConsignataria);
  const ajusteConsignataria = parseMoney(source.ajusteConsignataria);
  const comisionConsignataria = facturado * porcComisionConsignataria / 100;
  let netoLiquidacionProd = consignada
    ? netoGravadoProd + ivaProd - retIibbProd - retGananciasProd - ivaGastosProd
    : facturado + ivaProd;
  let netoLiquidacionComp = facturado + ivaComp + totalGastosComp;
  let netoTotalProd = netoLiquidacionProd + efectivoConIvaProd - gastoEfectivoProd - comisionEfectivoProd;
  let netoTotalComp = netoLiquidacionComp + efectivoComp;
  if (consignada && liquidacionConsignatariaA === "VENDEDOR") {
    netoLiquidacionComp = netoLiquidacionProd;
    netoTotalComp = netoTotalProd;
  }
  if (consignada && liquidacionConsignatariaA === "COMPRADOR") {
    netoLiquidacionProd = netoLiquidacionComp;
    netoTotalProd = netoTotalComp;
  }
  const detalleLiquidar = normalizeDetalleLiquidar(operation, source.detalleLiquidar, facturado);

  return {
    comprobanteProd,
    comprobanteComp,
    brutoVend,
    brutoComp,
    importeFacturado: facturado,
    importeFacturadoManual: Boolean(source.importeFacturadoManual),
    ivaProd,
    ivaProdManual: Boolean(source.ivaProdManual),
    ivaComp,
    ivaCompManual: Boolean(source.ivaCompManual),
    efectivoProd,
    efectivoProdManual: Boolean(source.efectivoProdManual),
    efectivoProdTratamiento,
    efectivoConIvaProd,
    efectivoComp,
    efectivoCompManual: Boolean(source.efectivoCompManual),
    efectivoManualVersion: Number(source.efectivoManualVersion || 0),
    comisionFacturadoProd,
    comisionFacturadoProdBaseModo,
    comisionFacturadoProdBase,
    comisionFacturadoComp,
    comisionEfectivoProd,
    comisionEfectivoComp,
    aplicaComisionFacturadoProd,
    aplicaComisionFacturadoComp,
    aplicaComisionEfectivoProd,
    aplicaComisionEfectivoComp,
    comisionFacturadoProdPct,
    comisionFacturadoCompPct,
    comisionEfectivoProdPct,
    comisionEfectivoCompPct,
    liquidacionConsignatariaA,
    comprobanteCompDiferente: Boolean(source.comprobanteCompDiferente),
    netoFinalFrigorificoComp: netoFinalFrigorifico,
    brutoSinIvaFrigorificoComp: frigo ? brutoBaseProd : 0,
    brutoSinIvaFrigorificoManual,
    efectivoModo: normalizeText(source.efectivoModo || "MONTO"),
    efectivoPorc: normalizeText(source.efectivoPorc),
    planFacturadoProd: normalizeText(source.planFacturadoProd || "30"),
    planFacturadoComp: normalizeText(source.planFacturadoComp || "30"),
    planEfectivoProd: normalizeText(source.planEfectivoProd || "0"),
    planEfectivoComp: normalizeText(source.planEfectivoComp || "0"),
    ivaDirectaSinIva,
    netoGravadoProd,
    comisionDetalleProd,
    fondoGarantiaProd,
    controlEntregaProd,
    fondoCompGastosProd,
    retIibbProd,
    retGananciasProd,
    otrosGastosProd,
    ivaGastosProd,
    observGastosProd: normalizeText(source.observGastosProd),
    gastoProcesamientoComp,
    otrosGastosComp1,
    otrosGastosComp2,
    observGastosComp: normalizeText(source.observGastosComp),
    totalGastosComp,
    conceptoGastoEfectivoProd: normalizeText(source.conceptoGastoEfectivoProd),
    gastoEfectivoProd,
    porcComisionConsignataria,
    comisionConsignataria,
    conceptoAjusteConsignataria: normalizeText(source.conceptoAjusteConsignataria),
    ajusteConsignataria,
    totalCobrarConsignataria: comisionConsignataria + ajusteConsignataria,
    detalleLiquidacionDirectaProd: normalizeText(source.detalleLiquidacionDirectaProd),
    netoLiquidacionProd,
    netoLiquidacionComp,
    netoTotalProd,
    netoTotalComp,
    detalleLiquidar,
    observaciones: normalizeText(source.observaciones),
    observacionesProd: normalizeText(source.observacionesProd),
    observacionesComp: normalizeText(source.observacionesComp),
    confirmadoEn: new Date().toISOString()
  };
}

function normalizeDetalleLiquidar(operation, detalle, facturado) {
  const lines = asArray(operation.draftData && operation.draftData.saleLines);
  const source = asArray(detalle).length ? asArray(detalle) : buildDetalleLiquidar(lines, facturado);
  return source
    .map((item) => {
      const cantidad = Number(item.cantidad || item.cabezas || 0);
      const precioCabeza = parseMoney(item.precioCabeza);
      const importeNeto = item.importeNeto !== undefined && item.importeNeto !== ""
        ? parseMoney(item.importeNeto)
        : cantidad * precioCabeza;
      const iva = item.iva !== undefined && item.iva !== "" ? parseMoney(item.iva) : importeNeto * 0.105;
      return {
        cantidad,
        categoria: normalizeText(item.categoria),
        precioCabeza,
        importeNeto,
        iva,
        importeBruto: importeNeto + iva
      };
    })
    .filter((item) => item.categoria || item.cantidad || item.importeNeto);
}

function buildDetalleLiquidar(lines, facturado) {
  const totalVend = asArray(lines).reduce((sum, line) => sum + Number(line.importeVend || 0), 0);
  return asArray(lines).map((line) => {
    const cantidad = Number(line.cabezas || 0);
    const factor = totalVend > 0 ? Number(line.importeVend || 0) / totalVend : 0;
    const importeNeto = facturado > 0 ? facturado * factor : Number(line.importeVend || 0);
    const precioCabeza = cantidad > 0 ? importeNeto / cantidad : 0;
    return {
      cantidad,
      categoria: line.categoria,
      precioCabeza,
      importeNeto,
      iva: importeNeto * 0.105,
      importeBruto: importeNeto * 1.105
    };
  });
}

class BackupDataSource {
  constructor(backupPath, appDataPath) {
    this.backupPath = backupPath || DEFAULT_BACKUP_PATH;
    this.appDataPath = appDataPath || DEFAULT_APP_DATA_PATH;
  }

  mode() {
    return "backup-local";
  }

  readData() {
    this.ensureLocalData();
    return readJson(this.appDataPath);
  }

  ensureLocalData() {
    if (fs.existsSync(this.appDataPath)) return;
    const backup = readJson(this.backupPath);
    writeJson(this.appDataPath, {
      version: 1,
      creadoDesdeBackup: this.backupPath,
      creadoEn: new Date().toISOString(),
      clients: asArray(backup.clients),
      establishments: asArray(backup.establishments),
      operations: asArray(backup.operations),
      categories: asArray(backup.categories),
      tabRules: asArray(backup.tabRules),
      currentAccountPayments: asArray(backup.currentAccountPayments),
      currentAccountManualMovements: asArray(backup.currentAccountManualMovements),
      commissionInvoices: asArray(backup.commissionInvoices),
      cajaDiaria: asArray(backup.cajaDiaria),
      cajaConciliaciones: asArray(backup.cajaConciliaciones),
      recibosInternos: asArray(backup.recibosInternos),
      ...(backup.cuentaGahan ? { cuentaGahan: backup.cuentaGahan } : {}),
      fieldContracts: asArray(backup.fieldContracts),
      fieldLeases: asArray(backup.fieldLeases),
      fieldCretalBills: asArray(backup.fieldCretalBills),
      documentos: asArray(backup.documentos)
    });
  }

  saveData(data) {
    writeJson(this.appDataPath, data);
  }

  async exportBackup() {
    const data = this.readData();
    return {
      ...data,
      exportadoEn: new Date().toISOString(),
      origen: this.mode()
    };
  }

  async health() {
    return {
      ok: true,
      modo: this.mode(),
      fuente: this.appDataPath,
      fecha: new Date().toISOString()
    };
  }

  async getClientes() {
    const data = this.readData();
    return asArray(data.clients)
      .map((client) => ({
        id: clientRecordId(client),
        nombre: normalizeText(client.nombre),
        cuit: client.cuit || "",
        tipo: client.tipo || "Cliente",
        observaciones: client.observaciones || ""
      }))
      .filter((client) => client.nombre)
      .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  }

  async saveCliente(input) {
    const data = this.readData();
    const clients = asArray(data.clients);
    const name = normalizeText(input.nombre);
    const cuit = normalizeText(input.cuit);
    const tipo = normalizeText(input.tipo) || "Cliente";
    const observaciones = normalizeText(input.observaciones);
    const id = input.id || normalizeKey(name);

    if (!name) {
      const error = new Error("Falta cargar la razon social.");
      error.statusCode = 400;
      throw error;
    }

    const duplicateByName = clients.find((client) => normalizeKey(client.nombre) === normalizeKey(name) && clientRecordId(client) !== String(id));
    if (duplicateByName) {
      const error = new Error(`Ya existe un cliente con ese nombre: ${duplicateByName.nombre}`);
      error.statusCode = 409;
      error.code = "DUPLICATE_NAME";
      throw error;
    }

    const cuitDigits = normalizeCuit(cuit);
    if (cuitDigits) {
      const duplicateByCuit = clients.find((client) => normalizeCuit(client.cuit) === cuitDigits && clientRecordId(client) !== String(id));
      if (duplicateByCuit) {
        const error = new Error(`Ya existe un cliente con ese CUIT: ${duplicateByCuit.nombre}`);
        error.statusCode = 409;
        error.code = "DUPLICATE_CUIT";
        throw error;
      }
    }

    const index = clients.findIndex((client) => clientRecordId(client) === String(id));
    const saved = {
      id,
      nombre: name,
      cuit,
      tipo,
      observaciones,
      actualizadoEn: new Date().toISOString()
    };

    if (index >= 0) {
      clients[index] = { ...clients[index], ...saved };
    } else {
      saved.id = `CLI-${Date.now()}`;
      saved.creadoEn = saved.actualizadoEn;
      clients.push(saved);
    }

    data.clients = clients;
    this.saveData(data);
    return saved;
  }

  clientReferenceCount(data, clientName) {
    const key = normalizeKey(clientName);
    let count = 0;
    asArray(data.operations).forEach((operation) => {
      const draft = operation.draftData || {};
      [operation.vendedor, operation.comprador, operation.consignataria, draft.vendedor, draft.comprador, draft.consignataria]
        .forEach((name) => { if (normalizeKey(name) === key) count += 1; });
    });
    asArray(data.currentAccountManualMovements).forEach((movement) => {
      if (normalizeKey(movement.cliente) === key) count += 1;
    });
    asArray(data.currentAccountPayments).forEach((payment) => {
      if (normalizeKey(payment.cliente) === key) count += 1;
      const counterparty = payment.contrapartida || {};
      if (normalizeKey(counterparty.cliente) === key) count += 1;
    });
    return count;
  }

  replaceClientNameReferences(data, sourceName, targetClient) {
    const sourceKey = normalizeKey(sourceName);
    const targetName = targetClient.nombre;
    const targetCuit = targetClient.cuit || "";
    const replaceName = (name) => normalizeKey(name) === sourceKey ? targetName : name;
    asArray(data.establishments).forEach((item) => {
      item.cliente = replaceName(item.cliente);
    });
    asArray(data.operations).forEach((operation) => {
      const draft = operation.draftData || {};
      if (normalizeKey(operation.vendedor) === sourceKey) {
        operation.vendedor = targetName;
        operation.vendedorCuit = targetCuit;
      }
      if (normalizeKey(operation.comprador) === sourceKey) {
        operation.comprador = targetName;
        operation.compradorCuit = targetCuit;
      }
      if (normalizeKey(operation.consignataria) === sourceKey) operation.consignataria = targetName;
      if (normalizeKey(draft.vendedor) === sourceKey) {
        draft.vendedor = targetName;
        draft.vendedorCuit = targetCuit;
      }
      if (normalizeKey(draft.comprador) === sourceKey) {
        draft.comprador = targetName;
        draft.compradorCuit = targetCuit;
      }
      if (normalizeKey(draft.consignataria) === sourceKey) draft.consignataria = targetName;
    });
    asArray(data.currentAccountManualMovements).forEach((movement) => {
      movement.cliente = replaceName(movement.cliente);
    });
    asArray(data.currentAccountPayments).forEach((payment) => {
      payment.cliente = replaceName(payment.cliente);
      if (payment.contrapartida) payment.contrapartida.cliente = replaceName(payment.contrapartida.cliente);
    });
  }

  async mergeCliente(sourceId, input) {
    const data = this.readData();
    const clients = asArray(data.clients);
    const sourceIndex = clients.findIndex((client) => clientRecordId(client) === String(sourceId));
    const source = clients[sourceIndex];
    if (!source) {
      const error = new Error("No se encontro el cliente a fusionar.");
      error.statusCode = 404;
      throw error;
    }
    const targetName = normalizeText(input.targetName);
    const targetId = normalizeText(input.targetId);
    const target = targetId
      ? clients.find((client) => clientRecordId(client) === String(targetId))
      : clients.find((client) => normalizeKey(client.nombre) === normalizeKey(targetName) && clientRecordId(client) !== clientRecordId(source));
    if (!target) {
      const error = new Error("No se encontro el cliente correcto de destino.");
      error.statusCode = 404;
      throw error;
    }
    if (clientRecordId(target) === clientRecordId(source)) {
      const error = new Error("El cliente destino no puede ser el mismo registro.");
      error.statusCode = 400;
      throw error;
    }
    this.replaceClientNameReferences(data, source.nombre, {
      nombre: normalizeText(target.nombre),
      cuit: target.cuit || ""
    });
    clients.splice(sourceIndex, 1);
    data.clients = clients;
    this.saveData(data);
    return { fusionado: source.nombre, destino: target.nombre };
  }

  async deleteCliente(clientId) {
    const data = this.readData();
    const clients = asArray(data.clients);
    const index = clients.findIndex((client) => clientRecordId(client) === String(clientId));
    const client = clients[index];
    if (!client) {
      const error = new Error("No se encontro el cliente.");
      error.statusCode = 404;
      throw error;
    }
    const references = this.clientReferenceCount(data, client.nombre);
    if (references > 0) {
      const error = new Error("El cliente tiene operaciones o movimientos. Primero fusionelo con el cliente correcto.");
      error.statusCode = 409;
      throw error;
    }
    data.establishments = asArray(data.establishments).filter((item) => normalizeKey(item.cliente) !== normalizeKey(client.nombre));
    clients.splice(index, 1);
    data.clients = clients;
    this.saveData(data);
    return { eliminado: client.nombre };
  }

  async getEstablecimientos(clienteId) {
    const data = this.readData();
    const clientes = await this.getClientes();
    const cliente = clientes.find((item) => String(item.id) === String(clienteId));
    if (!cliente) return [];
    return asArray(data.establishments)
      .filter((item) => normalizeKey(item.cliente) === normalizeKey(cliente.nombre))
      .map((item) => ({
        cliente: item.cliente,
        nombre: item.nombre || "Establecimiento",
        renspa: item.renspa || "",
        observaciones: item.observaciones || ""
      }));
  }

  async saveEstablecimiento(clienteId, input) {
    const data = this.readData();
    const clientes = await this.getClientes();
    const cliente = clientes.find((item) => String(item.id) === String(clienteId));
    if (!cliente) {
      const error = new Error("Primero hay que guardar o seleccionar el cliente.");
      error.statusCode = 404;
      throw error;
    }

    const nombre = normalizeText(input.nombre) || "Establecimiento";
    const renspa = normalizeText(input.renspa);
    const observaciones = normalizeText(input.observaciones);
    if (!renspa) {
      const error = new Error("Falta cargar el RENSPA.");
      error.statusCode = 400;
      throw error;
    }

    const establishments = asArray(data.establishments);
    const duplicate = establishments.find((item) => normalizeKey(item.cliente) === normalizeKey(cliente.nombre) && normalizeKey(item.renspa) === normalizeKey(renspa));
    if (duplicate) {
      const error = new Error("Ese RENSPA ya esta asociado al cliente.");
      error.statusCode = 409;
      error.code = "DUPLICATE_RENSPA";
      throw error;
    }

    const saved = {
      id: `EST-${Date.now()}`,
      cliente: cliente.nombre,
      nombre,
      renspa,
      observaciones,
      creadoEn: new Date().toISOString()
    };
    establishments.push(saved);
    data.establishments = establishments;
    this.saveData(data);
    return saved;
  }

  async updateEstablecimiento(clienteId, renspaActual, input) {
    const data = this.readData();
    const clientes = await this.getClientes();
    const cliente = clientes.find((item) => String(item.id) === String(clienteId));
    if (!cliente) {
      const error = new Error("Primero hay que guardar o seleccionar el cliente.");
      error.statusCode = 404;
      throw error;
    }
    const cleanRenspa = normalizeText(renspaActual);
    const newRenspa = normalizeText(input.renspa) || cleanRenspa;
    const establishments = asArray(data.establishments);
    const index = establishments.findIndex((item) => normalizeKey(item.cliente) === normalizeKey(cliente.nombre) && normalizeKey(item.renspa) === normalizeKey(cleanRenspa));
    if (index < 0) {
      const error = new Error("No se encontro el RENSPA para modificar.");
      error.statusCode = 404;
      throw error;
    }
    const duplicate = establishments.find((item, itemIndex) => itemIndex !== index && normalizeKey(item.cliente) === normalizeKey(cliente.nombre) && normalizeKey(item.renspa) === normalizeKey(newRenspa));
    if (duplicate) {
      const error = new Error("Ese RENSPA ya esta asociado al cliente.");
      error.statusCode = 409;
      throw error;
    }
    establishments[index] = {
      ...establishments[index],
      nombre: normalizeText(input.nombre) || "Establecimiento",
      renspa: newRenspa,
      observaciones: normalizeText(input.observaciones),
      actualizadoEn: new Date().toISOString()
    };
    data.establishments = establishments;
    this.saveData(data);
    return establishments[index];
  }

  async deleteEstablecimiento(clienteId, renspaActual) {
    const data = this.readData();
    const clientes = await this.getClientes();
    const cliente = clientes.find((item) => String(item.id) === String(clienteId));
    if (!cliente) {
      const error = new Error("Primero hay que guardar o seleccionar el cliente.");
      error.statusCode = 404;
      throw error;
    }
    const cleanRenspa = normalizeText(renspaActual);
    const establishments = asArray(data.establishments);
    const existing = establishments.find((item) => normalizeKey(item.cliente) === normalizeKey(cliente.nombre) && normalizeKey(item.renspa) === normalizeKey(cleanRenspa));
    if (!existing) {
      const error = new Error("No se encontro el RENSPA para dar de baja.");
      error.statusCode = 404;
      throw error;
    }
    data.establishments = establishments.filter((item) => !(normalizeKey(item.cliente) === normalizeKey(cliente.nombre) && normalizeKey(item.renspa) === normalizeKey(cleanRenspa)));
    this.saveData(data);
    return existing;
  }

  async ensureEstablecimiento(clienteId, renspa, nombre) {
    const cleanRenspa = normalizeText(renspa);
    if (!cleanRenspa) return null;
    const current = await this.getEstablecimientos(clienteId);
    const existing = current.find((item) => normalizeKey(item.renspa) === normalizeKey(cleanRenspa));
    if (existing) return existing;
    return this.saveEstablecimiento(clienteId, {
      nombre: nombre || "Carga manual",
      renspa: cleanRenspa,
      observaciones: "Agregado desde alta de operacion."
    });
  }

  async saveOperacion(input) {
    let data = this.readData();
    const clients = await this.getClientes();
    const findClient = (id) => clients.find((client) => String(client.id) === String(id));
    const vendedor = findClient(input.vendedorId);
    const comprador = findClient(input.compradorId);
    const consignataria = findClient(input.consignatariaId);

    if (!vendedor) {
      const error = new Error("Falta seleccionar el vendedor.");
      error.statusCode = 400;
      throw error;
    }
    if (!comprador) {
      const error = new Error("Falta seleccionar el comprador.");
      error.statusCode = 400;
      throw error;
    }

    if (input.guardarRenspaOrigen) {
      await this.ensureEstablecimiento(vendedor.id, input.renspaOrigen, input.establecimientoOrigen);
    }
    if (input.guardarRenspaDestino) {
      await this.ensureEstablecimiento(comprador.id, input.renspaDestino, input.establecimientoDestino);
    }

    data = this.readData();
    const operations = asArray(data.operations);
    const id = input.id || getNextOperationCode(operations);
    const index = operations.findIndex((item) => String(item.id) === String(id));
    const previous = index >= 0 ? operations[index] : {};
    const previousDraft = previous.draftData || {};
    const fecha = formatDateForDisplay(input.fecha) || formatDateForDisplay(new Date().toISOString().slice(0, 10));
    const operation = {
      ...previous,
      id,
      fecha,
      vendedor: vendedor.nombre,
      vendedorCuit: vendedor.cuit || "",
      comprador: comprador.nombre,
      compradorCuit: comprador.cuit || "",
      destino: input.destino || "INVERNADA",
      tipo: input.tipo || "DIRECTA",
      estado: previous.estado || "BORRADOR",
      total: previous.total || "$ 0,00",
      dte: normalizeText(input.dte),
      renspaOrigen: normalizeText(input.renspaOrigen),
      renspaDestino: normalizeText(input.renspaDestino),
      draftData: {
        ...previousDraft,
        id,
        fecha,
        fechaCarga: formatDateForDisplay(input.fechaCarga) || previousDraft.fechaCarga || fecha,
        tipo: input.tipo || "DIRECTA",
        ventaAnticipada: Boolean(input.ventaAnticipada),
        destino: input.destino || "INVERNADA",
        vendedor: vendedor.nombre,
        vendedorCuit: vendedor.cuit || "",
        comprador: comprador.nombre,
        compradorCuit: comprador.cuit || "",
        consignataria: consignataria ? consignataria.nombre : "",
        dte: normalizeText(input.dte),
        renspaOrigen: normalizeText(input.renspaOrigen),
        renspaDestino: normalizeText(input.renspaDestino),
        condicionesOperacion: normalizeText(input.condiciones),
        establecimientoOrigen: normalizeText(input.establecimientoOrigen),
        establecimientoDestino: normalizeText(input.establecimientoDestino),
        calculoFrigorificoComp: input.calculoFrigorificoComp || previousDraft.calculoFrigorificoComp || "NO",
        saleLines: asArray(previousDraft.saleLines)
      },
      liquidacionEstado: previous.liquidacionEstado || "BORRADOR"
    };

    if (index >= 0) operations[index] = { ...operations[index], ...operation };
    else operations.unshift(operation);

    data.operations = operations;
    this.saveData(data);
    return operation;
  }

  async derivarOperacionExterna(operationId, input = {}) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (normalizeKey(operation.estado) === "DERIVADA_EXTERNO") return operation;

    const draft = operation.draftData || {};
    const liquidationConfirmed = Boolean(draft.liquidacionConfirmada)
      || normalizeKey(operation.liquidacionEstado) === "CONFIRMADA";
    const hasAccountMovements = buildOperationAccountMovements(operation).length > 0
      || asArray(data.currentAccountManualMovements).some((item) => String(item.operacion || "") === String(operationId));
    const operationMovementPrefix = `${operationId}-`;
    const hasActiveImputations = asArray(data.currentAccountPayments)
      .filter((payment) => !payment.anulado)
      .some((payment) => asArray(payment.imputaciones).some((item) => {
        const movementId = String(item.movementId || item.rowId || "");
        return movementId === String(operationId) || movementId.startsWith(operationMovementPrefix);
      }));
    if (liquidationConfirmed || hasAccountMovements || hasActiveImputations) {
      const error = new Error("La operacion ya tiene liquidacion o movimientos en cuenta corriente y no se puede derivar a movimiento externo.");
      error.statusCode = 409;
      throw error;
    }

    const derivadaExternoEn = new Date().toISOString();
    operation.estado = "DERIVADA_EXTERNO";
    operation.derivadaExternoEn = derivadaExternoEn;
    operation.motivoDerivacion = normalizeText(input.motivo) || "Operacion comercial registrada; liquidacion cargada como movimiento externo";
    operation.draftData = {
      ...draft,
      estado: "DERIVADA_EXTERNO",
      derivadaExternoEn,
      motivoDerivacion: operation.motivoDerivacion
    };
    data.operations = operations;
    this.saveData(data);
    return operation;
  }

  async reactivarOperacion(operationId) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (normalizeKey(operation.estado) !== "DERIVADA_EXTERNO") {
      const error = new Error("Solo se pueden reactivar operaciones derivadas a movimiento externo.");
      error.statusCode = 409;
      throw error;
    }

    const hasAccountMovements = buildOperationAccountMovements(operation).length > 0
      || asArray(data.currentAccountManualMovements).some((item) => String(item.operacion || "") === String(operationId));
    const operationMovementPrefix = `${operationId}-`;
    const hasActiveImputations = asArray(data.currentAccountPayments)
      .filter((payment) => !payment.anulado)
      .some((payment) => asArray(payment.imputaciones).some((item) => {
        const movementId = String(item.movementId || item.rowId || "");
        return movementId === String(operationId) || movementId.startsWith(operationMovementPrefix);
      }));
    if (hasAccountMovements || hasActiveImputations) {
      const error = new Error("La operacion ya tiene movimientos o imputaciones en cuenta corriente y no se puede reactivar.");
      error.statusCode = 409;
      throw error;
    }

    const reactivadaEn = new Date().toISOString();
    operation.estado = "BORRADOR";
    operation.reactivadaEn = reactivadaEn;
    delete operation.derivadaExternoEn;
    delete operation.motivoDerivacion;
    operation.draftData = {
      ...(operation.draftData || {}),
      estado: "BORRADOR",
      reactivadaEn
    };
    delete operation.draftData.derivadaExternoEn;
    delete operation.draftData.motivoDerivacion;
    data.operations = operations;
    this.saveData(data);
    return operation;
  }

  async anularOperacion(operationId, input = {}) {
    return this.derivarOperacionExterna(operationId, input);
  }

  async getCategorias() {
    const data = this.readData();
    return [...new Set(asArray(data.categories).map((item) => normalizeText(item)).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "es"));
  }

  async saveCategoria(currentName, input) {
    const data = this.readData();
    const current = normalizeText(currentName);
    const nombre = normalizeText(input.nombre).toUpperCase();
    if (!current || !nombre) {
      const error = new Error("La categoria no puede quedar vacia.");
      error.statusCode = 400;
      throw error;
    }
    const categories = asArray(data.categories);
    const currentIndex = categories.findIndex((item) => normalizeKey(item) === normalizeKey(current));
    if (currentIndex < 0) {
      const error = new Error("No se encontro la categoria.");
      error.statusCode = 404;
      throw error;
    }
    const duplicate = categories.some((item, index) => index !== currentIndex && normalizeKey(item) === normalizeKey(nombre));
    if (duplicate) {
      const error = new Error("Ya existe otra categoria con ese nombre.");
      error.statusCode = 400;
      throw error;
    }
    categories[currentIndex] = nombre;
    data.categories = categories.sort((a, b) => String(a).localeCompare(String(b), "es"));
    this.saveData(data);
    return nombre;
  }

  async deleteCategoria(currentName) {
    const data = this.readData();
    const current = normalizeText(currentName);
    data.categories = asArray(data.categories).filter((item) => normalizeKey(item) !== normalizeKey(current));
    this.saveData(data);
    return { nombre: current };
  }

  async getTabRules() {
    const data = this.readData();
    return asArray(data.tabRules).slice().sort((a, b) => String(a.codigo || "").localeCompare(String(b.codigo || ""), "es"));
  }

  async saveTabRule(input) {
    const data = this.readData();
    const codigo = normalizeText(input.codigo).toUpperCase();
    if (!codigo || !Number(input.promMin) || !Number(input.ajustePorPaso)) {
      const error = new Error("Faltan datos para guardar la TAB.");
      error.statusCode = 400;
      throw error;
    }
    const saved = {
      codigo,
      refProm: Number(input.promMin),
      promMin: Number(input.promMin),
      promMax: input.promMax !== undefined && input.promMax !== "" ? Number(input.promMax) : 9999,
      pasoKg: Number(input.pasoKg || 1),
      ajustePorPaso: Number(input.ajustePorPaso),
      modo: "EXCEDENTE",
      modoCalculo: normalizeText(input.modoCalculo || "ENTERO_ABAJO")
    };
    const rules = asArray(data.tabRules);
    const index = rules.findIndex((rule) => normalizeKey(rule.codigo) === normalizeKey(codigo));
    if (index >= 0) rules[index] = saved;
    else rules.push(saved);
    data.tabRules = rules;
    this.saveData(data);
    return saved;
  }

  async getOperacionDetalle(operationId) {
    const data = this.readData();
    const operation = asArray(data.operations).find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    return {
      ...operation,
      vendedor: operation.vendedor || (operation.draftData && operation.draftData.vendedor) || "",
      comprador: operation.comprador || (operation.draftData && operation.draftData.comprador) || "",
      consignataria: operation.consignataria || (operation.draftData && operation.draftData.consignataria) || "",
      tipo: operation.tipo || (operation.draftData && operation.draftData.tipo) || "DIRECTA",
      destino: operation.destino || (operation.draftData && operation.draftData.destino) || "INVERNADA",
      dte: operation.dte || (operation.draftData && operation.draftData.dte) || "",
      renspaOrigen: operation.renspaOrigen || (operation.draftData && operation.draftData.renspaOrigen) || "",
      renspaDestino: operation.renspaDestino || (operation.draftData && operation.draftData.renspaDestino) || "",
      saleLines: asArray(operation.draftData && operation.draftData.saleLines),
      facturacionParcial: asArray(operation.draftData && operation.draftData.facturacionParcial),
      liquidacion: operation.draftData && operation.draftData.liquidacion ? operation.draftData.liquidacion : calculateLiquidacion(operation),
      liquidacionConfirmada: Boolean(operation.draftData && operation.draftData.liquidacionConfirmada),
      condiciones: operation.draftData && operation.draftData.condicionesOperacion ? operation.draftData.condicionesOperacion : "",
      establecimientoOrigen: operation.draftData && operation.draftData.establecimientoOrigen ? operation.draftData.establecimientoOrigen : "",
      establecimientoDestino: operation.draftData && operation.draftData.establecimientoDestino ? operation.draftData.establecimientoDestino : ""
    };
  }

  async saveVentaLinea(operationId, input) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    if (!Array.isArray(operation.draftData.saleLines)) operation.draftData.saleLines = [];
    const previousAutoFacturado = automaticFacturadoForOperation(operation);

    const line = calculateSaleLine(saleInputForOperation(operation, input), data.tabRules);
    if (!line.categoria) {
      const error = new Error("Falta cargar la categoria.");
      error.statusCode = 400;
      throw error;
    }
    operation.draftData.saleLines.push(line);

    const categories = asArray(data.categories);
    if (!categories.some((item) => normalizeKey(item) === normalizeKey(line.categoria))) {
      categories.push(line.categoria);
      data.categories = categories.sort((a, b) => String(a).localeCompare(String(b), "es"));
    }

    touchOperationSale(operation, previousAutoFacturado);
    data.operations = operations;
    this.saveData(data);
    return { operation, line };
  }

  async updateVentaLinea(operationId, lineId, input) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    if (!Array.isArray(operation.draftData.saleLines)) operation.draftData.saleLines = [];
    const previousAutoFacturado = automaticFacturadoForOperation(operation);

    const index = operation.draftData.saleLines.findIndex((line) => String(line.id) === String(lineId));
    if (index < 0) {
      const error = new Error("No se encontro la linea de venta.");
      error.statusCode = 404;
      throw error;
    }

    const line = calculateSaleLine(saleInputForOperation(operation, { ...input, id: lineId }), data.tabRules);
    if (!line.categoria) {
      const error = new Error("Falta cargar la categoria.");
      error.statusCode = 400;
      throw error;
    }
    operation.draftData.saleLines[index] = line;

    const categories = asArray(data.categories);
    if (!categories.some((item) => normalizeKey(item) === normalizeKey(line.categoria))) {
      categories.push(line.categoria);
      data.categories = categories.sort((a, b) => String(a).localeCompare(String(b), "es"));
    }

    touchOperationSale(operation, previousAutoFacturado);
    data.operations = operations;
    this.saveData(data);
    return { operation, line };
  }

  async deleteVentaLinea(operationId, lineId) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    if (!Array.isArray(operation.draftData.saleLines)) operation.draftData.saleLines = [];
    const previousAutoFacturado = automaticFacturadoForOperation(operation);
    const originalLength = operation.draftData.saleLines.length;
    operation.draftData.saleLines = operation.draftData.saleLines.filter((line) => String(line.id) !== String(lineId));
    if (operation.draftData.saleLines.length === originalLength) {
      const error = new Error("No se encontro la linea de venta.");
      error.statusCode = 404;
      throw error;
    }
    touchOperationSale(operation, previousAutoFacturado);
    data.operations = operations;
    this.saveData(data);
    return { operation };
  }

  async saveFacturacionParcial(operationId, input) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    if (!Array.isArray(operation.draftData.facturacionParcial)) operation.draftData.facturacionParcial = [];
    const line = {
      id: `FP-${Date.now()}`,
      fecha: formatDateForDisplay(input.fecha),
      vencimiento: formatDateForDisplay(input.vencimiento || input.fecha),
      planVencimientos: normalizePartialText(input.planVencimientos),
      comprobante: normalizeText(input.comprobante),
      parteCuenta: normalizeKey(input.parteCuenta || "AMBAS"),
      cantidad: parseMoney(input.cantidad),
      importeBruto: parseMoney(input.importeBruto),
      importeNeto: parseMoney(input.importeNeto),
      iva: parseMoney(input.iva),
      observaciones: normalizeText(input.observaciones)
    };
    if (!line.fecha || (!line.cantidad && !line.importeBruto && !line.importeNeto && !line.iva)) {
      const error = new Error("Falta cargar fecha y al menos cantidad o importe.");
      error.statusCode = 400;
      throw error;
    }
    operation.draftData.facturacionParcial = dedupePartialBillingLines([
      ...operation.draftData.facturacionParcial,
      line
    ]);
    data.operations = operations;
    this.saveData(data);
    return { operation, line };
  }

  async deleteFacturacionParcial(operationId, lineId) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    const originalLength = asArray(operation.draftData.facturacionParcial).length;
    operation.draftData.facturacionParcial = asArray(operation.draftData.facturacionParcial)
      .filter((line) => String(line.id) !== String(lineId));
    if (operation.draftData.facturacionParcial.length === originalLength) {
      const error = new Error("No se encontro el parcial.");
      error.statusCode = 404;
      throw error;
    }
    data.operations = operations;
    this.saveData(data);
    return { operation };
  }

  async updateFacturacionParcial(operationId, lineId, input) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    const draftLines = asArray(operation.draftData.facturacionParcial);
    const directLines = asArray(operation.facturacionParcial);
    let lineIndex = draftLines.findIndex((line) => String(line.id) === String(lineId));
    let targetLines = draftLines;
    if (lineIndex < 0) {
      lineIndex = directLines.findIndex((line) => String(line.id) === String(lineId));
      targetLines = directLines;
    }
    if (lineIndex < 0) {
      const error = new Error("No se encontro el parcial.");
      error.statusCode = 404;
      throw error;
    }
    const updatedLine = {
      ...targetLines[lineIndex],
      id: targetLines[lineIndex].id,
      fecha: formatDateForDisplay(input.fecha),
      vencimiento: formatDateForDisplay(input.vencimiento || input.fecha),
      planVencimientos: normalizePartialText(input.planVencimientos),
      comprobante: normalizeText(input.comprobante),
      parteCuenta: normalizeKey(input.parteCuenta || "AMBAS"),
      cantidad: parseMoney(input.cantidad),
      importeBruto: parseMoney(input.importeBruto),
      importeNeto: parseMoney(input.importeNeto),
      iva: parseMoney(input.iva),
      observaciones: normalizeText(input.observaciones)
    };
    if (!updatedLine.fecha || (!updatedLine.cantidad && !updatedLine.importeBruto && !updatedLine.importeNeto && !updatedLine.iva)) {
      const error = new Error("Falta cargar fecha y al menos cantidad o importe.");
      error.statusCode = 400;
      throw error;
    }
    targetLines[lineIndex] = updatedLine;
    if (targetLines === draftLines) operation.draftData.facturacionParcial = draftLines;
    else operation.facturacionParcial = directLines;
    data.operations = operations;
    this.saveData(data);
    return { operation, line: updatedLine };
  }

  async saveLiquidacion(operationId, input) {
    const data = this.readData();
    const operations = asArray(data.operations);
    const operation = operations.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    if (!operation.draftData) operation.draftData = {};
    const liquidacion = calculateLiquidacion(operation, input);
    operation.draftData.liquidacion = liquidacion;
    Object.assign(operation.draftData, {
      liquidacionConsignatariaA: liquidacion.liquidacionConsignatariaA,
      comprobanteCompDiferente: liquidacion.comprobanteCompDiferente,
      netoFinalFrigorificoComp: liquidacion.netoFinalFrigorificoComp,
      brutoSinIvaFrigorificoComp: liquidacion.brutoSinIvaFrigorificoComp,
      brutoSinIvaFrigorificoManual: liquidacion.brutoSinIvaFrigorificoManual,
      efectivoModo: liquidacion.efectivoModo,
      efectivoPorc: liquidacion.efectivoPorc,
      efectivoProdTratamiento: liquidacion.efectivoProdTratamiento,
      comisionFacturadoProdBaseModo: liquidacion.comisionFacturadoProdBaseModo,
      comisionFacturadoProdBase: liquidacion.comisionFacturadoProdBase,
      planFacturadoProd: liquidacion.planFacturadoProd,
      planFacturadoComp: liquidacion.planFacturadoComp,
      planEfectivoProd: liquidacion.planEfectivoProd,
      planEfectivoComp: liquidacion.planEfectivoComp,
      ivaDirectaSinIva: liquidacion.ivaDirectaSinIva,
      aplicaComisionFacturadoProd: liquidacion.aplicaComisionFacturadoProd,
      aplicaComisionFacturadoComp: liquidacion.aplicaComisionFacturadoComp,
      aplicaComisionEfectivoProd: liquidacion.aplicaComisionEfectivoProd,
      aplicaComisionEfectivoComp: liquidacion.aplicaComisionEfectivoComp,
      comisionProd: liquidacion.comisionFacturadoProdPct,
      comisionComp: liquidacion.comisionFacturadoCompPct,
      comisionEfectivoProd: liquidacion.comisionEfectivoProdPct,
      comisionEfectivoComp: liquidacion.comisionEfectivoCompPct,
      comisionDetalleProd: liquidacion.comisionDetalleProd,
      fondoGarantiaProd: liquidacion.fondoGarantiaProd,
      controlEntregaProd: liquidacion.controlEntregaProd,
      fondoCompGastosProd: liquidacion.fondoCompGastosProd,
      retIibbProd: liquidacion.retIibbProd,
      retGananciasProd: liquidacion.retGananciasProd,
      otrosGastosProd: liquidacion.otrosGastosProd,
      ivaGastosProd: liquidacion.ivaGastosProd,
      observGastosProd: liquidacion.observGastosProd,
      gastoProcesamientoComp: liquidacion.gastoProcesamientoComp,
      otrosGastosComp1: liquidacion.otrosGastosComp1,
      otrosGastosComp2: liquidacion.otrosGastosComp2,
      observGastosComp: liquidacion.observGastosComp,
      conceptoGastoEfectivoProd: liquidacion.conceptoGastoEfectivoProd,
      gastoEfectivoProd: liquidacion.gastoEfectivoProd,
      porcComisionConsignataria: liquidacion.porcComisionConsignataria,
      conceptoAjusteConsignataria: liquidacion.conceptoAjusteConsignataria,
      ajusteConsignataria: liquidacion.ajusteConsignataria,
      detalleLiquidacionDirectaProd: liquidacion.detalleLiquidacionDirectaProd,
      observacionesProd: liquidacion.observacionesProd,
      observacionesComp: liquidacion.observacionesComp
    });
    operation.draftData.liquidacionConfirmada = true;
    operation.liquidacionEstado = "CONFIRMADA";
    data.operations = operations;
    this.saveData(data);
    return liquidacion;
  }

  async getOperaciones() {
    const data = this.readData();
    return asArray(data.operations)
      .map((operation) => {
        const enCuentaCorriente = buildOperationAccountMovements(operation).length > 0
          || asArray(data.currentAccountManualMovements).some((item) => String(item.operacion || "") === String(operation.id));
        return ({
        id: operation.id,
        fecha: operation.fecha,
        tipo: operation.tipo,
        destino: operation.destino,
        estado: operation.estado,
        motivoAnulacion: operation.motivoAnulacion || (operation.draftData && operation.draftData.motivoAnulacion) || "",
        motivoDerivacion: operation.motivoDerivacion || (operation.draftData && operation.draftData.motivoDerivacion) || "",
        derivadaExternoEn: operation.derivadaExternoEn || (operation.draftData && operation.draftData.derivadaExternoEn) || "",
        liquidacionEstado: operation.liquidacionEstado,
        liquidacionConfirmada: Boolean(operation.draftData && operation.draftData.liquidacionConfirmada),
        enCuentaCorriente,
        vendedor: operation.vendedor,
        comprador: operation.comprador,
        consignataria: operation.draftData && operation.draftData.consignataria,
        ventaAnticipada: Boolean(operation.draftData && operation.draftData.ventaAnticipada)
          || String(operation.tipo || "").toUpperCase().includes("ANTICIPADA"),
        total: operation.total,
        lineas: asArray(operation.draftData && operation.draftData.saleLines).length,
        dte: operation.dte,
        renspaOrigen: operation.renspaOrigen,
        renspaDestino: operation.renspaDestino
      });})
      .filter((operation) => operation.id);
  }

  async getComisionistaOperaciones(filters = {}) {
    const data = this.readData();
    const commissionist = normalizeText(filters.cliente || filters.comisionista);
    const commissionistKey = normalizeKey(commissionist);
    const from = parseDateLoose(filters.desde);
    const to = parseDateLoose(filters.hasta);
    if (!commissionistKey) return [];

    return asArray(data.operations)
      .filter((operation) => !["ANULADA", "DERIVADA_EXTERNO"].includes(String(operation.estado || "").toUpperCase()))
      .map((operation) => {
        const draft = operation.draftData || {};
        const fecha = operation.fecha || draft.fecha || draft.fechaOperacion || "";
        const date = parseDateLoose(fecha);
        return {
          ...operation,
          fecha,
          vendedor: operation.vendedor || draft.vendedor || "",
          comprador: operation.comprador || draft.comprador || "",
          consignataria: operation.consignataria || draft.consignataria || "",
          _date: date
        };
      })
      .filter((operation) => {
        if (from && (!operation._date || operation._date < from)) return false;
        if (to && (!operation._date || operation._date > to)) return false;
        const draft = operation.draftData || {};
        const liquidacion = draft.liquidacion || {};
        const explicitKeys = [
          draft.comisionista,
          draft.comisionistaAsociado,
          draft.comisionistaNombre,
          liquidacion.comisionista,
          liquidacion.comisionistaAsociado
        ].map(normalizeKey).filter(Boolean);
        const keys = operationHasConsigneeCommission(operation)
          ? [...explicitKeys, normalizeKey(operation.consignataria)].filter(Boolean)
          : explicitKeys;
        return keys.includes(commissionistKey);
      })
      .map((operation) => {
        const liquidacion = operation.draftData && operation.draftData.liquidacion
          ? operation.draftData.liquidacion
          : calculateLiquidacion(operation);
        const netProd = Number(liquidacion.netoTotalProd || liquidacion.netoLiquidacionProd || 0);
        const netComp = Number(liquidacion.netoTotalComp || liquidacion.netoLiquidacionComp || 0);
        const base = netProd && netComp
          ? Math.max(Math.abs(netProd), Math.abs(netComp))
          : Math.abs(netProd || netComp || parseMoney(operation.total));
        return {
          id: operation.id,
          operacion: operation.id,
          fecha: operation.fecha,
          origen: "Operacion",
          cuenta: commissionist,
          liquidoA: "Operacion a liquidar",
          clienteLiquidado: operation.vendedor,
          contraparteOperacion: operation.comprador,
          vendedor: operation.vendedor,
          comprador: operation.comprador,
          comprobante: liquidacion.comprobanteProd || liquidacion.comprobanteComp || "",
          base,
          selected: true
        };
      })
      .filter((row) => Number(row.base || 0) > 0);
  }

  async getCuentaCorrienteResumen() {
    const data = this.readData();
    const movimientos = asArray(data.currentAccountManualMovements);
    const pagos = asArray(data.currentAccountPayments);
    const pagosVigentes = pagos.filter((pago) => !pago.anulado);
    const pagosConMovimientoDeDinero = pagosVigentes.filter(
      (pago) => !["FONDO", "COMPENSACION"].includes(normalizeKey(pago.tipo))
    );
    const cuenta = buildAccountData(data);
    return {
      movimientosExternos: movimientos.length,
      pagosCobros: pagosConMovimientoDeDinero.length,
      totalMovimientos: movimientos.reduce((sum, item) => sum + parseMoney(item.importe), 0),
      totalPagos: pagosConMovimientoDeDinero.reduce((sum, item) => sum + parseMoney(item.importe), 0),
      clientes: cuenta.clientes,
      movimientos: cuenta.movimientos,
      vencimientos: cuenta.vencimientos,
      pagos: cuenta.pagos,
      commissionInvoices: cuenta.commissionInvoices
    };
  }

  async saveCommissionInvoice(input) {
    const data = this.readData();
    const saved = this.addCommissionInvoice(data, input);
    this.saveData(data);
    return saved;
  }

  addCommissionInvoice(data, input) {
    const cuenta = buildAccountData(data);
    const cliente = normalizeText(input.cliente);
    const numero = normalizeText(input.numero);
    const movementIds = asArray(input.movimientos)
      .map((item) => normalizeText(item.movementId || item.id || item))
      .filter(Boolean);
    if (!cliente || !numero || !movementIds.length) {
      const error = new Error("Falta cliente, consignataria o comisionista, numero de factura o movimientos seleccionados.");
      error.statusCode = 400;
      throw error;
    }
    const activeInvoices = asArray(data.commissionInvoices).filter((invoice) => !invoice.anulado);
    const alreadyInvoiced = new Set();
    activeInvoices.forEach((invoice) => {
      asArray(invoice.movimientos).forEach((item) => {
        const id = normalizeText(item.movementId || item.id);
        if (id) alreadyInvoiced.add(id);
      });
    });
    const selected = movementIds.map((id) => {
      const movement = asArray(cuenta.movimientos).find((row) => String(row.id) === String(id));
      if (!movement) {
        const error = new Error(`No se encontro el movimiento ${id}.`);
        error.statusCode = 404;
        throw error;
      }
      if (alreadyInvoiced.has(id)) {
        const error = new Error(`El movimiento ${movement.comprobante || id} ya esta incluido en una factura de comisiones.`);
        error.statusCode = 409;
        throw error;
      }
      if (Math.abs(parseMoney(movement.importePendiente ?? movement.importe)) <= 0.01) {
        const error = new Error(`El movimiento ${movement.comprobante || id} no tiene saldo pendiente.`);
        error.statusCode = 409;
        throw error;
      }
      const detalleComisionista = parseCommissionistDetail(movement.observacion);
      return {
        movementId: id,
        fecha: movement.fecha,
        vencimiento: movement.vencimiento,
        concepto: movement.concepto,
        comprobante: movement.comprobante,
        operacion: movement.operacion,
        contraparte: movement.contraparte || movement.vendedor || movement.comprador || "",
        importe: Math.abs(parseMoney(movement.importePendiente ?? movement.importe)),
        detalleComisionista
      };
    });
    const now = new Date().toISOString();
    const saved = {
      id: normalizeText(input.id) || `FCOM-${Date.now()}`,
      cliente,
      numero,
      fecha: input.fecha ? formatDateForDisplay(input.fecha) : formatDateLocal(new Date()),
      periodoDesde: input.periodoDesde ? formatDateForDisplay(input.periodoDesde) : normalizeText(input.periodoDesde),
      periodoHasta: input.periodoHasta ? formatDateForDisplay(input.periodoHasta) : normalizeText(input.periodoHasta),
      observacion: normalizeText(input.observacion),
      movimientos: selected,
      total: selected.reduce((sum, item) => sum + parseMoney(item.importe), 0),
      creadoEn: now,
      actualizadoEn: now
    };
    data.commissionInvoices = asArray(data.commissionInvoices);
    data.commissionInvoices.push(saved);
    return saved;
  }

  async saveCommissionCreditNote(invoiceId, input) {
    const data = this.readData();
    const invoices = asArray(data.commissionInvoices);
    const invoice = invoices.find((item) => String(item.id) === String(invoiceId) && !item.anulado);
    if (!invoice) throw Object.assign(new Error("No se encontro la factura de comisiones."), { statusCode: 404 });
    const numero = normalizeText(input.numero);
    const fecha = formatDateForDisplay(input.fecha);
    const importe = Math.round(parseMoney(input.importe) * 100) / 100;
    if (!numero || !fecha || formatDateLocal(parseDateLoose(fecha)) !== fecha || !(importe > 0)) {
      throw Object.assign(new Error("Ingrese numero, fecha valida e importe positivo de la nota de credito."), { statusCode: 400 });
    }
    const invoiceDate = parseDateLoose(invoice.fecha);
    if (invoiceDate && parseDateLoose(fecha) < invoiceDate) {
      throw Object.assign(new Error("La nota de credito no puede tener fecha anterior a la factura."), { statusCode: 400 });
    }
    const noteKey = (value) => normalizeKey(value).replace(/[^A-Z0-9]/g, "");
    if (!noteKey(numero) || invoices.some((item) => asArray(item.notasCredito).some((note) => noteKey(note.numero) === noteKey(numero)))) {
      throw Object.assign(new Error("El numero de nota de credito no es valido o ya fue registrado."), { statusCode: 409 });
    }
    const balance = buildAccountData(data).commissionInvoices.find((item) => item.id === invoice.id);
    if (!balance?.admiteNotaCredito || importe > balance.saldoPendiente) {
      throw Object.assign(new Error("La factura no admite la nota de credito o el importe supera su saldo pendiente."), { statusCode: 409 });
    }
    const note = { id: `NC-COM-${crypto.randomUUID()}`, numero, fecha, importe };
    invoice.notasCredito = [...asArray(invoice.notasCredito), note];
    this.saveData(data);
    return note;
  }

  normalizeFieldContract(input = {}) {
    const firstText = (...keys) => {
      for (const key of keys) {
        const value = input[key];
        if (value !== undefined && value !== null && String(value).trim() !== "") return normalizeText(value);
      }
      return "";
    };
    const firstDate = (...keys) => {
      const value = firstText(...keys);
      return value ? formatDateForDisplay(value) : "";
    };
    return {
      id: normalizeText(input.id) || `CAMPOS-CONTR-${Date.now()}`,
      nombre: normalizeText(input.nombre),
      arrendador: normalizeText(input.arrendador),
      arrendatario: normalizeText(input.arrendatario),
      campo: normalizeText(input.campo),
      hectareas: parseMoney(input.hectareas),
      inicio: firstDate("inicio", "fechaInicio", "fechaDesde", "vigenciaDesde", "vigenciaContratoDesde", "vigencia_contrato_desde", "vigencia contrato desde", "vigencia desde", "contratoDesde", "periodoDesde", "periodo desde", "desde", "start"),
      fin: firstDate("fin", "fechaFin", "fechaHasta", "vigenciaHasta", "vigenciaContratoHasta", "vigencia_contrato_hasta", "vigencia contrato hasta", "vigencia hasta", "contratoHasta", "periodoHasta", "periodo hasta", "hasta", "end"),
      frecuencia: (firstText("frecuencia", "frecuenciaBase", "frecuencia_base", "frecuencia base", "periodicidad", "formaPago", "forma_pago", "forma de pago") || "MENSUAL").toUpperCase(),
      vencimientoHabitual: firstText("vencimientoHabitual", "vencimiento_habitual", "vencimiento habitual", "vencimientoBase", "vencimiento_base", "diaVencimiento", "dia_vencimiento", "diaVto", "dia_vto", "vencimientoTexto", "vencimiento"),
      proximoVencimiento: firstDate("proximoVencimiento", "proximoVto", "siguienteVencimiento"),
      criterioCotizacion: normalizeText(input.criterioCotizacion),
      facturadoModo: normalizeText(input.facturadoModo || "HECTAREAS").toUpperCase(),
      facturadoValor: parseMoney(input.facturadoValor),
      facturadoBase: normalizeText(input.facturadoBase || "KG_SOJA").toUpperCase(),
      facturadoTasa: parseMoney(input.facturadoTasa),
      efectivoModo: normalizeText(input.efectivoModo || "NINGUNO").toUpperCase(),
      efectivoValor: parseMoney(input.efectivoValor),
      efectivoBase: normalizeText(input.efectivoBase || "MISMA_FACTURADA").toUpperCase(),
      efectivoTasa: parseMoney(input.efectivoTasa),
      condiciones: normalizeText(input.condiciones),
      partes: asArray(input.partes).map((item, index) => ({
        id: normalizeText(item.id) || `PARTE-CAMPO-${Date.now()}-${index}`,
        tipo: normalizeText(item.tipo || "ARRENDADOR").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR",
        nombre: normalizeText(item.nombre),
        cuit: normalizeText(item.cuit),
        porcentaje: parseMoney(item.porcentaje),
        observaciones: normalizeText(item.observaciones)
      })).filter((item) => item.nombre || item.porcentaje),
      lineas: asArray(input.lineas).map((item, index) => ({
        id: normalizeText(item.id) || `LINEA-CAMPO-${Date.now()}-${index}`,
        aplicaA: ["EFECTIVO", "AMBAS"].includes(normalizeText(item.aplicaA || item.aplica).toUpperCase())
          ? normalizeText(item.aplicaA || item.aplica).toUpperCase()
          : "FACTURADO",
        detalle: normalizeText(item.detalle),
        hectareas: parseMoney(item.hectareas),
        base: normalizeText(item.base || "KG_CARNE").toUpperCase(),
        tasa: parseMoney(item.tasa),
        cotizacion: parseMoney(item.cotizacion),
        observaciones: normalizeText(item.observaciones)
      })).filter((item) => item.detalle || item.hectareas || item.tasa),
      cuotas: asArray(input.cuotas).map((item, index) => ({
        id: normalizeText(item.id) || `CUOTA-CAMPO-${Date.now()}-${index}`,
        numero: parseMoney(item.numero),
        vencimiento: item.vencimiento ? formatDateForDisplay(item.vencimiento) : "",
        tipo: ["EFECTIVO", "MIXTA", "INFORMATIVA"].includes(normalizeText(item.tipo).toUpperCase())
          ? normalizeText(item.tipo).toUpperCase()
          : "FACTURADO",
        porcentaje: parseMoney(item.porcentaje),
        cantidadFija: parseMoney(item.cantidadFija || item.cantidad),
        unidadCantidad: ["TN"].includes(normalizeText(item.unidadCantidad).toUpperCase()) ? "TN" : "KG",
        importeFijo: parseMoney(item.importeFijo),
        detalle: normalizeText(item.detalle)
      })).filter((item) => item.numero || item.vencimiento || item.porcentaje || item.cantidadFija || item.importeFijo),
      creadoEn: input.creadoEn || new Date().toISOString(),
      actualizadoEn: new Date().toISOString()
    };
  }

  async getFieldContracts() {
    const data = this.readData();
    return asArray(data.fieldContracts)
      .map((item) => this.normalizeFieldContract(item))
      .sort((a, b) => String(a.nombre || a.arrendador || "").localeCompare(String(b.nombre || b.arrendador || ""), "es"));
  }

  async saveFieldContract(input) {
    const data = this.readData();
    const items = asArray(data.fieldContracts);
    const saved = this.normalizeFieldContract(input);
    const index = items.findIndex((item) => String(item.id) === String(saved.id));
    if (index >= 0) items[index] = { ...items[index], ...saved, creadoEn: items[index].creadoEn || saved.creadoEn };
    else items.unshift(saved);
    data.fieldContracts = items;
    this.saveData(data);
    return saved;
  }

  async deleteFieldContract(itemId) {
    const data = this.readData();
    const id = normalizeText(itemId);
    data.fieldContracts = asArray(data.fieldContracts).filter((item) => String(item.id) !== id);
    this.saveData(data);
    return { id };
  }

  normalizeFieldLease(input = {}) {
    const fieldDate = (value) => {
      if (!value) return "";
      const text = String(value || "").trim();
      const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
      return text;
    };
    const hectareas = parseMoney(input.hectareas);
    const kgPorHa = parseMoney(input.kgPorHa ?? input.qqPorHa);
    const unidadCotizacion = normalizeText(input.unidadCotizacion || "KG").toUpperCase() === "TN" ? "TN" : "KG";
    const moneda = normalizeText(input.moneda || "ARS").toUpperCase();
    const cotizacion = parseMoney(input.cotizacion);
    const tipoCambio = parseMoney(input.tipoCambio);
    const cuotas = Math.max(Number(input.cuotas || 1), 1);
    const totalKg = hectareas * kgPorHa;
    const totalTn = totalKg / 1000;
    const cotizacionPesos = moneda === "USD" ? cotizacion * tipoCambio : cotizacion;
    const calculatedTotal = unidadCotizacion === "TN" ? totalTn * cotizacionPesos : totalKg * cotizacionPesos;
    const providedFacturado = parseMoney(input.facturadoTotal);
    const providedEfectivo = parseMoney(input.efectivoTotal);
    const facturadoAnualTotal = parseMoney(input.facturadoAnualTotal);
    const efectivoAnualTotal = parseMoney(input.efectivoAnualTotal);
    const totalAnual = parseMoney(input.totalAnual) || facturadoAnualTotal + efectivoAnualTotal;
    const totalPesos = providedFacturado || providedEfectivo
      ? providedFacturado + providedEfectivo
      : parseMoney(input.totalPesos) || calculatedTotal;
    const comisionBase = normalizeText(input.comisionBase || "NINGUNA").toUpperCase();
    const comisionPorcentaje = parseMoney(input.comisionPorcentaje);
    const comisionBaseImporte = parseMoney(input.comisionBaseImporte);
    const comisionGeneralImporte = parseMoney(input.comisionGeneralImporte);
    const comisionFacturadoPorcentaje = parseMoney(input.comisionFacturadoPorcentaje);
    const comisionFacturadoImporte = parseMoney(input.comisionFacturadoImporte);
    const comisionEfectivoPorcentaje = parseMoney(input.comisionEfectivoPorcentaje);
    const comisionEfectivoImporte = parseMoney(input.comisionEfectivoImporte);
    const comisionImporte = parseMoney(input.comisionImporte);
    const totalConComision = parseMoney(input.totalConComision) || (totalPesos + comisionImporte);
    const importeCuota = cuotas ? totalPesos / cuotas : totalPesos;
    return {
      id: normalizeText(input.id) || `ARR-${Date.now()}`,
      contratoId: normalizeText(input.contratoId),
      contrato: normalizeText(input.contrato),
      cliente: normalizeText(input.cliente),
      arrendatario: normalizeText(input.arrendatario),
      campo: normalizeText(input.campo),
      fecha: input.fecha ? fieldDate(input.fecha) : formatDateLocal(new Date()),
      periodoDesde: input.periodoDesde ? fieldDate(input.periodoDesde) : "",
      periodoHasta: input.periodoHasta ? fieldDate(input.periodoHasta) : "",
      vencimiento: input.vencimiento ? fieldDate(input.vencimiento) : "",
      vencimientoAgenda: input.vencimientoAgenda ? fieldDate(input.vencimientoAgenda) : "",
      cuotaManualIdAgenda: normalizeText(input.cuotaManualIdAgenda),
      proximoVencimiento: input.proximoVencimiento ? fieldDate(input.proximoVencimiento) : "",
      cuotaManualId: normalizeText(input.cuotaManualId),
      cuotaManual: input.cuotaManual ? {
        id: normalizeText(input.cuotaManual.id),
        numero: parseMoney(input.cuotaManual.numero),
        vencimiento: input.cuotaManual.vencimiento ? fieldDate(input.cuotaManual.vencimiento) : "",
        tipo: ["EFECTIVO", "MIXTA", "INFORMATIVA"].includes(normalizeText(input.cuotaManual.tipo).toUpperCase())
          ? normalizeText(input.cuotaManual.tipo).toUpperCase()
          : "FACTURADO",
        porcentaje: parseMoney(input.cuotaManual.porcentaje),
        cantidadFija: parseMoney(input.cuotaManual.cantidadFija || input.cuotaManual.cantidad),
        unidadCantidad: ["TN"].includes(normalizeText(input.cuotaManual.unidadCantidad).toUpperCase()) ? "TN" : "KG",
        importeFijo: parseMoney(input.cuotaManual.importeFijo),
        detalle: normalizeText(input.cuotaManual.detalle)
      } : null,
      hectareas,
      cereal: normalizeText(input.cereal || "SOJA").toUpperCase(),
      mercado: normalizeText(input.mercado),
      kgPorHa,
      unidadCotizacion,
      moneda,
      cotizacion,
      tipoCambio,
      cuotas,
      frecuencia: normalizeText(input.frecuencia || "MENSUAL").toUpperCase(),
      vencimientoHabitual: normalizeText(input.vencimientoHabitual),
      criterioCotizacion: normalizeText(input.criterioCotizacion),
      observaciones: normalizeText(input.observaciones),
      cotizaciones: asArray(input.cotizaciones).map((item) => ({
        id: normalizeText(item.id) || `COT-${Date.now()}`,
        fecha: item.fecha ? fieldDate(item.fecha) : "",
        mercado: normalizeText(item.mercado),
        producto: normalizeText(item.producto),
        cotizacion: parseMoney(item.cotizacion)
      })),
      pagos: asArray(input.pagos).map((item, index) => ({
        id: normalizeText(item.id) || `PAGO-CAMPO-${Date.now()}-${index}`,
        fecha: item.fecha ? fieldDate(item.fecha) : "",
        concepto: normalizeText(item.concepto || "PAGO_CUOTA").toUpperCase(),
        parte: normalizeText(item.parte || "GENERAL").toUpperCase(),
        aplicacionComision: normalizeText(item.aplicacionComision || "NO_APLICA").toUpperCase(),
        comisionTipo: ["FACTURADO", "EFECTIVO"].includes(normalizeText(item.comisionTipo).toUpperCase()) ? normalizeText(item.comisionTipo).toUpperCase() : "GENERAL",
        estado: normalizeText(item.estado || "PENDIENTE").toUpperCase(),
        medio: normalizeText(item.medio || "Transferencia"),
        referencia: normalizeText(item.referencia),
        importe: Math.abs(parseMoney(item.importe))
      })).filter((item) => item.importe > 0),
      ajustes: asArray(input.ajustes).map((item, index) => ({
        id: normalizeText(item.id) || `AJUSTE-CAMPO-${Date.now()}-${index}`,
        fecha: item.fecha ? fieldDate(item.fecha) : "",
        parte: ["EFECTIVO", "TOTAL"].includes(normalizeText(item.parte).toUpperCase()) ? normalizeText(item.parte).toUpperCase() : "FACTURADO",
        motivo: normalizeText(item.motivo || "Reajuste posterior de cuota"),
        referencia: normalizeText(item.referencia),
        promedioOriginal: parseMoney(item.promedioOriginal),
        promedioNuevo: parseMoney(item.promedioNuevo),
        importeOriginal: parseMoney(item.importeOriginal),
        importeReajustado: parseMoney(item.importeReajustado),
        diferencia: parseMoney(item.diferencia),
        comisionOriginal: parseMoney(item.comisionOriginal),
        comisionReajustada: parseMoney(item.comisionReajustada),
        diferenciaComision: parseMoney(item.diferenciaComision),
        estado: ["PAGADO", "COMPENSADO", "INFORMATIVO"].includes(normalizeText(item.estado).toUpperCase()) ? normalizeText(item.estado).toUpperCase() : "PENDIENTE",
        observaciones: normalizeText(item.observaciones)
      })).filter((item) => item.motivo || item.diferencia || item.importeOriginal || item.importeReajustado || item.comisionOriginal || item.comisionReajustada || item.diferenciaComision),
      partes: asArray(input.partes).map((item, index) => ({
        id: normalizeText(item.id) || `PARTE-CAMPO-${Date.now()}-${index}`,
        tipo: normalizeText(item.tipo || "ARRENDADOR").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR",
        nombre: normalizeText(item.nombre),
        cuit: normalizeText(item.cuit),
        porcentaje: parseMoney(item.porcentaje),
        porcentajeNormalizado: parseMoney(item.porcentajeNormalizado),
        observaciones: normalizeText(item.observaciones),
        facturado: parseMoney(item.facturado),
        efectivo: parseMoney(item.efectivo),
        totalCuota: parseMoney(item.totalCuota),
        comision: parseMoney(item.comision),
        totalConComision: parseMoney(item.totalConComision)
      })).filter((item) => item.nombre || item.porcentaje),
      distribucionPartes: asArray(input.distribucionPartes).map((item, index) => ({
        id: normalizeText(item.id) || `DIST-CAMPO-${Date.now()}-${index}`,
        tipo: normalizeText(item.tipo || "ARRENDADOR").toUpperCase() === "ARRENDATARIO" ? "ARRENDATARIO" : "ARRENDADOR",
        nombre: normalizeText(item.nombre),
        cuit: normalizeText(item.cuit),
        porcentaje: parseMoney(item.porcentaje),
        porcentajeNormalizado: parseMoney(item.porcentajeNormalizado),
        observaciones: normalizeText(item.observaciones),
        facturado: parseMoney(item.facturado),
        efectivo: parseMoney(item.efectivo),
        totalCuota: parseMoney(item.totalCuota),
        comision: parseMoney(item.comision),
        totalConComision: parseMoney(item.totalConComision)
      })).filter((item) => item.nombre || item.porcentaje || item.totalCuota),
      facturadoDetalle: input.facturadoDetalle || {},
      efectivoDetalle: input.efectivoDetalle || {},
      facturadoAnualDetalle: input.facturadoAnualDetalle || {},
      efectivoAnualDetalle: input.efectivoAnualDetalle || {},
      facturadoTotal: parseMoney(input.facturadoTotal),
      efectivoTotal: parseMoney(input.efectivoTotal),
      facturadoAnualTotal,
      efectivoAnualTotal,
      totalAnual,
      frecuenciaDivisor: parseMoney(input.frecuenciaDivisor) || 1,
      comisionBase,
      comisionPorcentaje,
      comisionBaseImporte,
      comisionGeneralImporte,
      comisionFacturadoPorcentaje,
      comisionFacturadoImporte,
      comisionEfectivoPorcentaje,
      comisionEfectivoImporte,
      comisionImporte,
      totalConComision,
      totalKg,
      totalTn,
      cotizacionPesos,
      totalPesos,
      importeCuota,
      actualizadoEn: new Date().toISOString()
    };
  }

  async getFieldLeases() {
    const data = this.readData();
    return asArray(data.fieldLeases)
      .map((item) => this.normalizeFieldLease(item))
      .sort((a, b) => {
        const dateA = parseDateLoose(a.fecha)?.getTime() || 0;
        const dateB = parseDateLoose(b.fecha)?.getTime() || 0;
        return dateB - dateA;
      });
  }

  async saveFieldLease(input) {
    const data = this.readData();
    const items = asArray(data.fieldLeases);
    const saved = {
      ...this.normalizeFieldLease(input),
      creadoEn: input.creadoEn || new Date().toISOString()
    };
    const index = items.findIndex((item) => String(item.id) === String(saved.id));
    const previous = items[index];
    if (previous?.vencimientoAgenda) {
      saved.contratoId = previous.contratoId;
      saved.vencimientoAgenda = previous.vencimientoAgenda;
      saved.cuotaManualIdAgenda = normalizeText(previous.cuotaManualIdAgenda || previous.cuotaManualId);
    }
    if (!previous?.vencimientoAgenda && saved.contratoId && saved.vencimientoAgenda && items.some((item, position) => position !== index
      && String(item.contratoId) === saved.contratoId
      && formatDateForDisplay(item.vencimientoAgenda) === formatDateForDisplay(saved.vencimientoAgenda)
      && normalizeText(item.cuotaManualIdAgenda || item.cuotaManualId) === saved.cuotaManualIdAgenda)) {
      throw Object.assign(new Error("La cuota ya tiene un calculo guardado. Abra el existente desde Vencimientos."), { statusCode: 409 });
    }
    if (index >= 0) items[index] = { ...items[index], ...saved, creadoEn: items[index].creadoEn || saved.creadoEn };
    else items.unshift(saved);
    data.fieldLeases = items;
    this.saveData(data);
    return saved;
  }

  async deleteFieldLease(itemId) {
    const data = this.readData();
    const id = normalizeText(itemId);
    data.fieldLeases = asArray(data.fieldLeases).filter((item) => String(item.id) !== id);
    this.saveData(data);
    return { id };
  }

  async getFieldCretalBills() {
    return asArray(this.readData().fieldCretalBills);
  }

  async saveFieldCretalBill(input) {
    const data = this.readData();
    const bills = asArray(data.fieldCretalBills);
    const campo = normalizeText(input.campo);
    const pagador = normalizeText(input.pagador);
    const tenants = [normalizeText(input.arrendatario1), normalizeText(input.arrendatario2)];
    const validNames = (contract, role, fallback) => [
      contract[fallback], ...asArray(contract.partes).filter((part) => normalizeKey(part.tipo) === role).map((part) => part.nombre)
    ].map(normalizeKey).filter(Boolean);
    const contracts = asArray(data.fieldContracts).filter((contract) => normalizeKey(contract.campo) === normalizeKey(campo));
    const matchesTenant = (tenant) => contracts.some((contract) =>
      validNames(contract, "ARRENDADOR", "arrendador").includes(normalizeKey(pagador))
      && validNames(contract, "ARRENDATARIO", "arrendatario").includes(normalizeKey(tenant)));
    const mes = normalizeText(input.mes);
    const fecha = formatDateForDisplay(input.fecha);
    const referencia = normalizeText(input.referencia);
    const cents = Math.round(parseMoney(input.importe) * 100);
    if (!campo || !pagador || !tenants.every(Boolean) || normalizeKey(tenants[0]) === normalizeKey(tenants[1])
      || !tenants.every(matchesTenant) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)
      || !fecha || formatDateLocal(parseDateLoose(fecha)) !== fecha || !referencia || !Number.isSafeInteger(cents) || cents <= 0) {
      throw Object.assign(new Error("Complete campo, partes de los contratos, mes facturado, fecha, comprobante e importe valido."), { statusCode: 400 });
    }
    const refKey = normalizeKey(referencia).replace(/[^A-Z0-9]/g, "");
    if (!refKey || bills.some((bill) => !bill.anulado && normalizeKey(bill.campo) === normalizeKey(campo)
      && normalizeKey(bill.referencia).replace(/[^A-Z0-9]/g, "") === refKey)) {
      throw Object.assign(new Error("Ese comprobante ya esta cargado para el campo o no es valido."), { statusCode: 409 });
    }
    const [year, month] = mes.split("-").map(Number);
    const quarterEnd = Math.ceil(month / 3) * 3;
    const quarterDue = formatDateLocal(new Date(year, quarterEnd, 0));
    const share = Math.floor(cents / 4);
    const bill = {
      id: `CRETAL-${crypto.randomUUID()}`, campo, mes, fecha, referencia, pagador,
      importe: cents / 100, importePropio: (cents - 2 * share) / 100, vencimiento: quarterDue,
      reintegros: tenants.map((arrendatario, index) => ({
        id: String(index + 1), arrendatario, importe: share / 100, pagos: []
      }))
    };
    data.fieldCretalBills = [...bills, bill];
    this.saveData(data);
    return data.fieldCretalBills;
  }

  async saveFieldCretalPayment(billId, shareId, input) {
    const data = this.readData();
    const bill = asArray(data.fieldCretalBills).find((item) => item.id === billId && !item.anulado);
    const share = asArray(bill?.reintegros).find((item) => item.id === shareId);
    if (!share) throw Object.assign(new Error("No se encontro el reintegro."), { statusCode: 404 });
    const cents = Math.round(parseMoney(input.importe) * 100);
    const fecha = formatDateForDisplay(input.fecha);
    const referencia = normalizeText(input.referencia);
    if (!fecha || formatDateLocal(parseDateLoose(fecha)) !== fecha || !Number.isSafeInteger(cents) || cents <= 0) {
      throw Object.assign(new Error("Ingrese fecha e importe de reintegro validos."), { statusCode: 400 });
    }
    const paid = asArray(share.pagos).reduce((sum, payment) => sum + Math.round(payment.importe * 100), 0);
    if (cents > Math.round(share.importe * 100) - paid) {
      throw Object.assign(new Error("El pago supera el saldo del reintegro."), { statusCode: 409 });
    }
    share.pagos = [...asArray(share.pagos), { id: crypto.randomUUID(), fecha, referencia, importe: cents / 100 }];
    this.saveData(data);
    return data.fieldCretalBills;
  }

  async getCuentaGahan() {
    return gahanAccountSummary(this.readData().cuentaGahan);
  }

  async saveSaldoInicialGahan(input, usuario) {
    const data = this.readData();
    const account = data.cuentaGahan ||= {};
    const saldos = {};
    for (const key of GAHAN_ACCOUNTS) {
      saldos[key] = input[key] === null ? null : gahanCents(input[key], { signed: true });
    }
    account.saldosIniciales = saldos;
    account.historialSaldosIniciales = [...asArray(account.historialSaldosIniciales), { ...saldos, usuario, creadoEn: new Date().toISOString() }];
    this.saveData(data);
    return gahanAccountSummary(account);
  }

  async saveMovimientoGahan(input, usuario) {
    const { tipo, cuenta, fecha } = input;
    const referencia = normalizeText(input.referencia);
    const detalle = normalizeText(input.detalle);
    const tercero = normalizeText(input.tercero);
    const ivaCentavos = input.iva == null || input.iva === 0 ? 0 : gahanCents(input.iva);
    const centavos = gahanCents(input.importe);
    const isIva = tipo === "IVA_FACTURA" || tipo === "IVA_DEVUELTO";
    if (!GAHAN_ENTRY_TYPES.includes(tipo) || !(isIva ? cuenta === "IVA" : ["A", "B"].includes(cuenta))
      || typeof fecha !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)
      || fecha < "2027-01-01" || formatDateLocal(parseDateLoose(fecha)) !== formatDateForDisplay(fecha)
      || !referencia || referencia.length > 120 || !detalle || detalle.length > 240 || tercero.length > 120
      || ((ivaCentavos || tipo === "IVA_FACTURA") && !tercero) || (ivaCentavos && tipo !== "GASTO")) {
      throw Object.assign(new Error("Revise fecha, cuenta, detalle, comprobante y proveedor de la factura con IVA."), { statusCode: 400 });
    }
    const data = this.readData();
    const account = data.cuentaGahan ||= {};
    const rows = asArray(account.movimientos);
    if ((ivaCentavos || tipo === "IVA_FACTURA") && rows.some((row) => !row.anuladoEn
      && (row.ivaCentavos || row.tipo === "IVA_FACTURA")
      && normalizeKey(row.referencia) === normalizeKey(referencia) && normalizeKey(row.tercero) === normalizeKey(tercero))) {
      throw Object.assign(new Error("El IVA de ese comprobante ya esta registrado para el proveedor."), { statusCode: 409 });
    }
    account.movimientos = [...rows, { id: crypto.randomUUID(), tipo, cuenta, fecha, referencia, detalle, tercero,
      centavos, ivaCentavos, usuario, creadoEn: new Date().toISOString() }];
    this.saveData(data);
    return gahanAccountSummary(account);
  }

  async anularMovimientoGahan(id, usuario) {
    const data = this.readData();
    const account = data.cuentaGahan;
    const row = asArray(account?.movimientos).find((item) => item.id === id);
    if (!row) throw Object.assign(new Error("No se encontro el movimiento de Gahan."), { statusCode: 404 });
    if (!row.anuladoEn) {
      row.anuladoEn = new Date().toISOString();
      row.anuladoPor = usuario;
      this.saveData(data);
    }
    return gahanAccountSummary(account);
  }

  async getRecibosInternos() {
    return { items: asArray(this.readData().recibosInternos) };
  }

  async saveReciboInterno(input) {
    const data = this.readData();
    const rows = asArray(data.recibosInternos);
    const fechaIso = formatDateForDb(input.fecha);
    const fecha = formatDateLocal(parseDateLoose(fechaIso));
    const destinatario = normalizeText(input.destinatario);
    const porOrdenDe = normalizeText(input.porOrdenDe);
    const concepto = normalizeText(input.concepto);
    const notaInterna = normalizeText(input.notaInterna);
    const medio = normalizeText(input.medio);
    const cents = Math.round(parseMoney(input.importe) * 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaIso) || fecha !== formatDateForDisplay(fechaIso)
      || !destinatario || destinatario.length > 160 || porOrdenDe.length > 160 || !concepto || concepto.length > 500
      || notaInterna.length > 1000 || !Number.isSafeInteger(cents) || cents <= 0
      || !["Efectivo", "Transferencia", "E-cheq", "Cheque", "Otro"].includes(medio)) {
      throw Object.assign(new Error("Revise la fecha, el importe, la persona que recibe y el concepto."), { statusCode: 400 });
    }
    const max = rows.reduce((highest, item) => Math.max(highest, Number(/^RI-20\d{2}-(\d+)$/.exec(item.id)?.[1] || 0)), 0);
    const item = { id: `RI-${formatOperationCode(max + 1)}`, fecha, destinatario, porOrdenDe, concepto, notaInterna,
      importe: cents / 100, medio, creadoEn: new Date().toISOString() };
    data.recibosInternos = [item, ...rows];
    this.saveData(data);
    return item;
  }

  async anularReciboInterno(id) {
    const data = this.readData();
    const item = asArray(data.recibosInternos).find((row) => row.id === id);
    if (!item) throw Object.assign(new Error("No se encontro el recibo interno."), { statusCode: 404 });
    if (!item.anuladoEn) {
      item.anuladoEn = new Date().toISOString();
      this.saveData(data);
    }
    return item;
  }

  async getCajaDiaria() {
    const data = this.readData();
    const items = asArray(data.cajaDiaria)
      .map((item) => ({
        id: item.id,
        fecha: item.fecha,
        concepto: item.concepto,
        proveedor: item.proveedor || "",
        categoria: item.categoria || "Gasto oficina",
        importe: parseMoney(item.importe),
        medio: item.medio || "Efectivo",
        origenEfectivo: item.origenEfectivo || "",
        pagadoPor: item.pagadoPor || "",
        comprobante: item.comprobante || "",
        recuperado: Boolean(item.recuperado),
        observacion: item.observacion || "",
        creadoEn: item.creadoEn || "",
        actualizadoEn: item.actualizadoEn || ""
      }))
      .filter((item) => item.id)
      .sort((a, b) => {
        const dateA = parseDateLoose(a.fecha)?.getTime() || 0;
        const dateB = parseDateLoose(b.fecha)?.getTime() || 0;
        return dateB - dateA;
      });
    const today = formatDateLocal(new Date());
    const monthKey = today.slice(3);
    const total = items.reduce((sum, item) => sum + parseMoney(item.importe), 0);
    const totalHoy = items
      .filter((item) => item.fecha === today)
      .reduce((sum, item) => sum + parseMoney(item.importe), 0);
    const totalMes = items
      .filter((item) => String(item.fecha || "").slice(3) === monthKey)
      .reduce((sum, item) => sum + parseMoney(item.importe), 0);
    const pendienteRecuperar = items
      .filter((item) => !item.recuperado)
      .reduce((sum, item) => sum + parseMoney(item.importe), 0);
    return { items, total, totalHoy, totalMes, pendienteRecuperar };
  }

  async saveCajaDiaria(input) {
    const data = this.readData();
    const items = asArray(data.cajaDiaria);
    const id = normalizeText(input.id) || `CAJA-${Date.now()}`;
    const concepto = normalizeText(input.concepto);
    const importe = Math.abs(parseMoney(input.importe));
    if (!concepto || !importe) {
      const error = new Error("Falta cargar concepto e importe de caja.");
      error.statusCode = 400;
      throw error;
    }
    const now = new Date().toISOString();
    const index = items.findIndex((item) => String(item.id) === String(id));
    const saved = {
      id,
      fecha: input.fecha ? formatDateForDisplay(input.fecha) : formatDateLocal(new Date()),
      concepto,
      proveedor: normalizeText(input.proveedor),
      categoria: normalizeText(input.categoria) || "Gasto oficina",
      importe,
      medio: normalizeText(input.medio) || "Efectivo",
      origenEfectivo: normalizeText(input.origenEfectivo),
      pagadoPor: normalizeText(input.pagadoPor),
      comprobante: normalizeText(input.comprobante),
      recuperado: Boolean(input.recuperado),
      observacion: normalizeText(input.observacion),
      creadoEn: index >= 0 ? items[index].creadoEn || now : now,
      actualizadoEn: now
    };
    if (index >= 0) {
      items[index] = { ...items[index], ...saved };
    } else {
      items.push(saved);
    }
    data.cajaDiaria = items;
    this.saveData(data);
    return saved;
  }

  async deleteCajaDiaria(itemId) {
    const data = this.readData();
    const items = asArray(data.cajaDiaria);
    const id = normalizeText(itemId);
    const next = items.filter((item) => String(item.id) !== id);
    if (next.length === items.length) {
      const error = new Error("No se encontro el movimiento de caja.");
      error.statusCode = 404;
      throw error;
    }
    data.cajaDiaria = next;
    this.saveData(data);
    return { id };
  }

  async getCajaConciliaciones() {
    const data = this.readData();
    const items = asArray(data.cajaConciliaciones)
      .map((item) => {
        const detalleRecibido = asArray(item.detalleRecibido)
          .map((detail, index) => ({
            id: detail.id || `DET-${index}`,
            concepto: detail.concepto || "",
            detalle: detail.detalle || "",
            importe: parseMoney(detail.importe)
          }))
          .filter((detail) => detail.concepto && detail.importe);
        const aplicaciones = asArray(item.aplicaciones)
          .map((app) => ({
            id: app.id || `APP-${Date.now()}`,
            fecha: app.fecha || "",
            concepto: app.concepto || "",
            destino: app.destino || "",
            importe: parseMoney(app.importe)
          }))
          .filter((app) => app.concepto && app.importe);
        const importeRecibido = parseMoney(item.importeRecibido);
        const totalAplicado = aplicaciones.reduce((sum, app) => sum + parseMoney(app.importe), 0);
        return {
          id: item.id,
          fecha: item.fecha,
          recibidoDe: item.recibidoDe || "",
          referencia: item.referencia || "",
          importeRecibido,
          detalleRecibido,
          aplicaciones,
          totalAplicado,
          saldo: Math.round((importeRecibido - totalAplicado) * 100) / 100,
          observacion: item.observacion || "",
          creadoEn: item.creadoEn || "",
          actualizadoEn: item.actualizadoEn || ""
        };
      })
      .filter((item) => item.id)
      .sort((a, b) => (parseDateLoose(b.fecha)?.getTime() || 0) - (parseDateLoose(a.fecha)?.getTime() || 0));
    const totalRecibido = items.reduce((sum, item) => sum + parseMoney(item.importeRecibido), 0);
    const totalAplicado = items.reduce((sum, item) => sum + parseMoney(item.totalAplicado), 0);
    const saldo = Math.round((totalRecibido - totalAplicado) * 100) / 100;
    const abiertas = items.filter((item) => Math.abs(parseMoney(item.saldo)) > 0.01).length;
    return { items, totalRecibido, totalAplicado, saldo, abiertas };
  }

  async saveCajaConciliacion(input) {
    const data = this.readData();
    const items = asArray(data.cajaConciliaciones);
    const id = normalizeText(input.id) || `CONC-${Date.now()}`;
    const recibidoDe = normalizeText(input.recibidoDe);
    const importeRecibido = Math.abs(parseMoney(input.importeRecibido));
    if (!recibidoDe || !importeRecibido) {
      const error = new Error("Falta cargar quien dejo el efectivo y el importe recibido.");
      error.statusCode = 400;
      throw error;
    }
    const aplicaciones = asArray(input.aplicaciones)
      .map((app, index) => ({
        id: normalizeText(app.id) || `APP-${Date.now()}-${index}`,
        fecha: app.fecha ? formatDateForDisplay(app.fecha) : formatDateForDisplay(input.fecha),
        concepto: normalizeText(app.concepto),
        destino: normalizeText(app.destino),
        importe: Math.abs(parseMoney(app.importe))
      }))
      .filter((app) => app.concepto && app.importe);
    const detalleRecibido = asArray(input.detalleRecibido)
      .map((detail, index) => ({
        id: normalizeText(detail.id) || `DET-${Date.now()}-${index}`,
        concepto: normalizeText(detail.concepto),
        detalle: normalizeText(detail.detalle),
        importe: Math.abs(parseMoney(detail.importe))
      }))
      .filter((detail) => detail.concepto && detail.importe);
    const totalAplicado = aplicaciones.reduce((sum, app) => sum + parseMoney(app.importe), 0);
    const totalDetalle = detalleRecibido.reduce((sum, detail) => sum + parseMoney(detail.importe), 0);
    if (totalDetalle - importeRecibido > 0.02) {
      const error = new Error("La discriminacion del efectivo no puede superar el importe recibido.");
      error.statusCode = 400;
      throw error;
    }
    if (totalAplicado - importeRecibido > 0.02) {
      const error = new Error("Las aplicaciones no pueden superar el efectivo recibido.");
      error.statusCode = 400;
      throw error;
    }
    const now = new Date().toISOString();
    const index = items.findIndex((item) => String(item.id) === String(id));
    const saved = {
      id,
      fecha: input.fecha ? formatDateForDisplay(input.fecha) : formatDateLocal(new Date()),
      recibidoDe,
      referencia: normalizeText(input.referencia),
      importeRecibido,
      detalleRecibido,
      aplicaciones,
      observacion: normalizeText(input.observacion),
      creadoEn: index >= 0 ? items[index].creadoEn || now : now,
      actualizadoEn: now
    };
    if (index >= 0) items[index] = { ...items[index], ...saved };
    else items.push(saved);
    data.cajaConciliaciones = items;
    this.saveData(data);
    return saved;
  }

  async deleteCajaConciliacion(itemId) {
    const data = this.readData();
    const items = asArray(data.cajaConciliaciones);
    const id = normalizeText(itemId);
    const next = items.filter((item) => String(item.id) !== id);
    if (next.length === items.length) {
      const error = new Error("No se encontro la conciliacion de efectivo.");
      error.statusCode = 404;
      throw error;
    }
    data.cajaConciliaciones = next;
    this.saveData(data);
    return { id };
  }

  async applyCajaConciliacionPago(input) {
    const data = this.readData();
    const items = asArray(data.cajaConciliaciones);
    const selectedIds = asArray(input.conciliacionIds).map((id) => normalizeText(id)).filter(Boolean);
    const importeTotal = Math.abs(parseMoney(input.importe));
    const concepto = normalizeText(input.concepto);
    if (!selectedIds.length || !importeTotal || !concepto) {
      const error = new Error("Seleccione ingresos de efectivo y cargue concepto e importe del pago.");
      error.statusCode = 400;
      throw error;
    }
    let remaining = importeTotal;
    const applied = [];
    const now = new Date().toISOString();
    for (const id of selectedIds) {
      if (remaining <= 0.01) break;
      const item = items.find((row) => String(row.id) === id);
      if (!item) continue;
      const aplicaciones = asArray(item.aplicaciones);
      const usado = aplicaciones.reduce((sum, app) => sum + parseMoney(app.importe), 0);
      const saldo = Math.max(parseMoney(item.importeRecibido) - usado, 0);
      if (saldo <= 0.01) continue;
      const importe = Math.min(saldo, remaining);
      aplicaciones.push({
        id: `APP-${Date.now()}-${applied.length}`,
        fecha: input.fecha ? formatDateForDisplay(input.fecha) : formatDateLocal(new Date()),
        concepto,
        destino: normalizeText(input.destino),
        importe
      });
      item.aplicaciones = aplicaciones;
      item.actualizadoEn = now;
      remaining = Math.round((remaining - importe) * 100) / 100;
      applied.push({ id, importe });
    }
    if (remaining > 0.01) {
      const error = new Error("El importe supera el saldo disponible en los ingresos seleccionados.");
      error.statusCode = 400;
      throw error;
    }
    data.cajaConciliaciones = items;
    this.saveData(data);
    return { aplicado: applied, total: importeTotal };
  }

  async getDocumentos(filters = {}) {
    const data = this.readData();
    const entidadTipo = normalizeText(filters.entidadTipo);
    const entidadId = normalizeText(filters.entidadId);
    const cliente = normalizeKey(filters.cliente);
    const operacion = normalizeText(filters.operacion);
    const movimientoId = normalizeText(filters.movimientoId);
    return asArray(data.documentos)
      .filter((item) => !entidadTipo || item.entidadTipo === entidadTipo)
      .filter((item) => !entidadId || item.entidadId === entidadId)
      .filter((item) => !cliente || normalizeKey(item.cliente) === cliente)
      .filter((item) => !operacion || item.operacion === operacion)
      .filter((item) => !movimientoId || item.movimientoId === movimientoId)
      .sort((a, b) => String(b.creadoEn || "").localeCompare(String(a.creadoEn || "")));
  }

  async getDocumento(documentId) {
    const data = this.readData();
    return asArray(data.documentos).find((item) => String(item.id) === String(documentId)) || null;
  }

  async saveDocumento(input) {
    const data = this.readData();
    const documentos = asArray(data.documentos);
    const id = normalizeText(input.id) || `DOC-${Date.now()}`;
    const now = new Date().toISOString();
    const saved = {
      id,
      entidadTipo: normalizeText(input.entidadTipo || "GENERAL"),
      entidadId: normalizeText(input.entidadId || ""),
      cliente: normalizeText(input.cliente),
      operacion: normalizeText(input.operacion),
      movimientoId: normalizeText(input.movimientoId),
      pagoId: normalizeText(input.pagoId),
      parte: normalizeText(input.parte),
      tipo: normalizeText(input.tipo || "Comprobante"),
      titulo: normalizeText(input.titulo || input.nombreOriginal || "Comprobante PDF"),
      observacion: normalizeText(input.observacion),
      nombreOriginal: normalizeText(input.nombreOriginal),
      mimeType: normalizeText(input.mimeType || "application/pdf"),
      bytes: Number(input.bytes || 0),
      storageProvider: normalizeText(input.storageProvider),
      storageBucket: normalizeText(input.storageBucket),
      storagePath: normalizeText(input.storagePath),
      creadoEn: now,
      actualizadoEn: now
    };
    const index = documentos.findIndex((item) => String(item.id) === String(id));
    if (index >= 0) documentos[index] = { ...documentos[index], ...saved, creadoEn: documentos[index].creadoEn || now };
    else documentos.push(saved);
    data.documentos = documentos;
    this.saveData(data);
    return saved;
  }

  async deleteDocumento(documentId) {
    const data = this.readData();
    const documentos = asArray(data.documentos);
    const id = normalizeText(documentId);
    const next = documentos.filter((item) => String(item.id) !== id);
    if (next.length === documentos.length) {
      const error = new Error("No se encontro el documento.");
      error.statusCode = 404;
      throw error;
    }
    data.documentos = next;
    this.saveData(data);
    return { id };
  }

  async saveMovimientoExterno(input) {
    const data = this.readData();
    const baseId = `EXT-${Date.now()}`;
    const savedItems = buildExternalMovementItems(input, baseId);
    data.currentAccountManualMovements = asArray(data.currentAccountManualMovements);
    data.currentAccountManualMovements.push(...savedItems);
    this.saveData(data);
    return savedItems.length === 1 ? savedItems[0] : { items: savedItems };
  }

  async updateMovimientoExterno(movementId, input) {
    const data = this.readData();
    const movements = asArray(data.currentAccountManualMovements);
    const requestedId = normalizeText(movementId);
    const baseId = externalMovementBaseId(requestedId);
    const groupIds = movements
      .filter((item) => externalMovementBaseId(item.id) === baseId)
      .map((item) => String(item.id));
    if (!groupIds.length) {
      const error = new Error("No se encontro el movimiento externo.");
      error.statusCode = 404;
      throw error;
    }
    const hasActiveImputation = asArray(data.currentAccountPayments)
      .filter((payment) => !payment.anulado)
      .some((payment) => asArray(payment.imputaciones)
        .some((item) => groupIds.includes(String(item.movementId || item.rowId || ""))));
    const currentItems = movements.filter((item) => externalMovementBaseId(item.id) === baseId);
    const savedItems = hasActiveImputation
      ? externalMovementItemsForImputedUpdate(input, baseId, currentItems)
      : buildExternalMovementItems(input, baseId);
    if (hasActiveImputation) {
      if (!sameExternalMovementAccounting(currentItems, savedItems)) {
        const error = new Error("Este movimiento ya tiene imputaciones activas. Solo se puede corregir comisionista, base, porcentaje o importe de comision. Para cambiar importes, cliente o vencimientos, anula primero el pago/cobro asociado.");
        error.statusCode = 409;
        throw error;
      }
      const updatedItems = mergeExternalMovementCommissionFields(currentItems, savedItems);
      const updatedById = new Map(updatedItems.map((item) => [String(item.id), item]));
      data.currentAccountManualMovements = movements.map((item) => updatedById.get(String(item.id)) || item);
      this.saveData(data);
      return updatedItems.length === 1 ? updatedItems[0] : { items: updatedItems };
    }
    data.currentAccountManualMovements = movements
      .filter((item) => externalMovementBaseId(item.id) !== baseId)
      .concat(savedItems);
    this.saveData(data);
    return savedItems.length === 1 ? savedItems[0] : { items: savedItems };
  }

  async deleteMovimientoExterno(movementId) {
    const data = this.readData();
    const movements = asArray(data.currentAccountManualMovements);
    const requestedId = normalizeText(movementId);
    const baseId = externalMovementBaseId(requestedId);
    const groupIds = movements
      .filter((item) => externalMovementBaseId(item.id) === baseId)
      .map((item) => String(item.id));
    if (!groupIds.length) {
      const error = new Error("No se encontro el movimiento externo.");
      error.statusCode = 404;
      throw error;
    }
    const hasActiveImputation = asArray(data.currentAccountPayments)
      .filter((payment) => !payment.anulado)
      .some((payment) => asArray(payment.imputaciones)
        .some((item) => groupIds.includes(String(item.movementId || item.rowId || ""))));
    if (hasActiveImputation) {
      const error = new Error("Este movimiento ya tiene imputaciones activas. Anula primero el pago/cobro asociado y luego eliminalo.");
      error.statusCode = 409;
      throw error;
    }
    data.currentAccountManualMovements = movements
      .filter((item) => externalMovementBaseId(item.id) !== baseId);
    this.saveData(data);
    return { id: baseId, eliminados: groupIds };
  }

  async savePagoCobro(input) {
    const data = this.readData();
    const cliente = normalizeText(input.cliente);
    const importe = Math.abs(parseMoney(input.importe));
    const tipoInput = normalizeKey(input.tipo);
    const tipo = tipoInput === "PAGO" ? "PAGO" : tipoInput === "COMPENSACION" ? "COMPENSACION" : tipoInput === "FONDO" ? "FONDO" : "COBRO";
    const payments = asArray(data.currentAccountPayments);
    const sourcePaymentId = normalizeText(input.sourcePaymentId);
    const sourceInstrumentId = normalizeText(input.sourceInstrumentId);
    const aplicacionesSaldoFavor = asArray(input.aplicacionesSaldoFavor).map((item) => ({
      reciboOrigen: normalizeText(item.reciboOrigen), importe: Math.round(parseMoney(item.importe) * 100) / 100
    }));
    let imputacionesInput = asArray(input.imputaciones)
      .map((item) => ({ movementId: normalizeText(item.movementId || item.rowId), importe: Math.abs(parseMoney(item.importe)) }))
      .filter((item) => item.movementId);
    if (!cliente || (!importe && !(tipo === "COMPENSACION" && imputacionesInput.length))) {
      const error = new Error("Falta seleccionar cliente o cargar un importe mayor a cero.");
      error.statusCode = 400;
      throw error;
    }
    if (aplicacionesSaldoFavor.length) {
      const cents = (value) => Math.round(parseMoney(value) * 100);
      const conflict = (message) => { throw Object.assign(new Error(message), { statusCode: 409 }); };
      const collectionDate = parseDateLoose(input.fecha);
      if (tipo !== "COBRO" || input.contrapartida || cents(input.saldoFavor) || input.importeFirmado != null || !collectionDate || cents(importe) <= 0) {
        conflict("Aplique el saldo en un cobro con dinero nuevo, fecha y sin imputacion doble.");
      }
      const instruments = asArray(input.instrumentos);
      if (instruments.length && instruments.reduce((sum, row) => sum + cents(row.importe), 0) !== cents(importe)) {
        conflict("Los instrumentos deben sumar solo el dinero nuevo recibido.");
      }
      const usage = advanceUsageByReceipt(payments);
      const origins = new Set();
      let credit = 0;
      for (const item of aplicacionesSaldoFavor) {
        const source = payments.find((row) => row.id === item.reciboOrigen && row.tipo === "COBRO" && !row.anulado);
        const sourceDate = parseDateLoose(source?.fecha);
        if (!source || normalizeKey(source.cliente) !== normalizeKey(cliente) || !sourceDate || sourceDate > collectionDate
          || origins.has(source.id) || cents(item.importe) <= 0 || cents(item.importe) > receiptAdvanceInCents(source, usage)
          || payments.some((row) => !row.anulado && row.tipo === "FONDO" && row.sourcePaymentId === source.id)) {
          conflict("El saldo a favor seleccionado no esta disponible para este cobro. Actualice la cuenta corriente.");
        }
        if ((source.cuentaAsociada && normalizeKey(source.cuentaAsociada) !== normalizeKey(input.cuentaAsociada))
          || (source.tipoOrigen && normalizeKey(source.tipoOrigen) !== normalizeKey(input.tipoOrigen))) {
          conflict("El saldo a favor pertenece a una cuenta asociada u origen distinto.");
        }
        origins.add(source.id);
        credit += cents(item.importe);
      }
      const rows = new Map(buildAccountData(data).movimientos.map((row) => [String(row.id), row]));
      const targets = new Set();
      let applied = 0;
      for (const item of imputacionesInput) {
        const row = rows.get(item.movementId);
        const value = cents(item.importe);
        if (!row || row.paymentId || row.estado === "ANULADO" || row.estado === "IMPUTADO" || row.importe <= 0
          || normalizeKey(row.cliente) !== normalizeKey(cliente) || targets.has(item.movementId)
          || value <= 0 || value > cents(row.importePendiente)) {
          conflict("El importe a imputar supera el pendiente o el vencimiento no corresponde al cliente.");
        }
        targets.add(item.movementId);
        applied += value;
      }
      if (applied !== cents(importe) + credit) conflict("Lo imputado debe coincidir con el cobro nuevo mas el saldo a favor aplicado.");
    }
    if (tipo === "FONDO") {
      const sourcePayment = payments.find((payment) => payment.id === sourcePaymentId && !payment.anulado && normalizeKey(payment.cliente) === normalizeKey(cliente));
      const sourceInstruments = asArray(sourcePayment?.instrumentos);
      const sourceInstrument = sourceInstrumentId === "PAYMENT"
        ? (sourcePayment ? { id: "PAYMENT", importe: sourcePayment.importe, medio: sourcePayment.medio, referencia: sourcePayment.referencia } : null)
        : sourceInstruments.find((item) => String(item.id || "") === sourceInstrumentId);
      if (!sourcePayment || !sourceInstrument) {
        const error = new Error("Seleccione una transferencia o instrumento existente del cliente para abrir el saldo disponible.");
        error.statusCode = 400;
        throw error;
      }
      if (Math.abs(importe - Math.abs(parseMoney(sourceInstrument.importe))) > 0.01) {
        const error = new Error("El saldo disponible debe coincidir con el importe del instrumento seleccionado.");
        error.statusCode = 400;
        throw error;
      }
      const duplicate = payments.some((payment) => !payment.anulado
        && normalizeKey(payment.tipo) === "FONDO"
        && normalizeText(payment.sourcePaymentId) === sourcePaymentId
        && normalizeText(payment.sourceInstrumentId) === sourceInstrumentId);
      if (duplicate) {
        const error = new Error("Ese instrumento ya fue registrado como saldo disponible del cliente.");
        error.statusCode = 409;
        throw error;
      }
    }
    let importeFinal = importe;
    let importeFirmadoFinal = input.importeFirmado !== undefined && input.importeFirmado !== "" ? parseMoney(input.importeFirmado) : undefined;
    const creditedInvoices = asArray(data.commissionInvoices).filter((invoice) => !invoice.anulado && asArray(invoice.notasCredito).length);
    if (creditedInvoices.length && imputacionesInput.length) {
      const affectedIds = new Set(creditedInvoices.flatMap((invoice) => [
        ...asArray(invoice.movimientos).map((item) => String(item.movementId || item.id)),
        ...invoice.notasCredito.map((note) => String(note.id))
      ]));
      const requested = new Map();
      for (const item of imputacionesInput) {
        if (!affectedIds.has(item.movementId)) continue;
        requested.set(item.movementId, (requested.get(item.movementId) || 0) + Math.round(item.importe * 100));
      }
      if (requested.size) {
        const current = new Map(buildAccountData(data).movimientos.map((item) => [String(item.id), item]));
        for (const [id, cents] of requested) {
          const movement = current.get(id);
          if (!movement || cents <= 0 || cents > Math.round(movement.importePendiente * 100)) {
            throw Object.assign(new Error("La imputacion supera el saldo disponible luego de la nota de credito. Actualice la cuenta corriente."), { statusCode: 409 });
          }
        }
      }
    }
    const fundOriginId = normalizeText(input.compensationOriginId);
    if (tipo === "COMPENSACION" && fundOriginId.startsWith("FONDO:")) {
      const ledger = payments.filter((payment) => !payment.anulado
        && normalizeKey(payment.cliente) === normalizeKey(cliente)
        && normalizeText(payment.compensationOriginId) === fundOriginId);
      const funds = ledger.filter((payment) => normalizeKey(payment.tipo) === "FONDO");
      const available = ledger.reduce((sum, payment) => {
        const type = normalizeKey(payment.tipo);
        if (type === "FONDO") return sum + Math.round(parseMoney(payment.importe) * 100);
        if (type === "COMPENSACION") return sum + Math.round(signedPayment(payment) * 100);
        return sum;
      }, 0);
      const requested = new Map();
      for (const item of imputacionesInput) {
        requested.set(item.movementId, (requested.get(item.movementId) || 0) + Math.round(item.importe * 100));
      }
      const total = [...requested.values()].reduce((sum, cents) => sum + cents, 0);
      if (funds.length !== 1 || total <= 0 || total > available || total !== Math.round(importe * 100)) {
        throw Object.assign(new Error("La aplicacion no coincide con el saldo disponible del instrumento. Actualice la cuenta corriente."), { statusCode: 409 });
      }
      const movements = new Map(buildAccountData(data).movimientos.map((item) => [String(item.id), item]));
      for (const [id, cents] of requested) {
        const item = movements.get(id);
        if (!item || item.paymentId || item.importe <= 0 || normalizeKey(item.cliente) !== normalizeKey(cliente)
          || cents <= 0 || cents > Math.round(item.importePendiente * 100)) {
          throw Object.assign(new Error("La aplicacion supera el saldo del vencimiento o el movimiento no corresponde al cliente."), { statusCode: 409 });
        }
      }
      imputacionesInput = [...requested].map(([movementId, cents]) => ({ movementId, importe: cents / 100 }));
      importeFinal = total / 100;
      importeFirmadoFinal = -importeFinal;
    } else if (tipo === "COMPENSACION" && imputacionesInput.length) {
      const cuentaActual = buildAccountData(data);
      const movements = asArray(cuentaActual.movimientos);
      imputacionesInput = normalizeCompensationImputations({ tipo, imputaciones: imputacionesInput }, movements);
      const offset = compensationImputationOffset(imputacionesInput, movements);
      if (offset > 0.01) importeFinal = offset;
      if (importeFirmadoFinal !== undefined) {
        importeFirmadoFinal = Math.sign(importeFirmadoFinal || 1) * Math.abs(importeFinal);
      }
    }
    const year = new Date().getFullYear();
    const prefix = tipo === "PAGO" ? "PAG" : tipo === "COMPENSACION" ? "COMP" : tipo === "FONDO" ? "FDO" : "COB";
    const number = payments.reduce((max, item) => {
      const match = String(item.id || "").match(new RegExp(`^(?:PAG|COB|COMP|FDO)-${year}-(\\d+)$`));
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0) + 1;
    const saved = {
      id: `${prefix}-${year}-${String(number).padStart(4, "0")}`,
      tipo,
      cliente,
      fecha: formatDateForDisplay(input.fecha),
      importe: importeFinal,
      importeFirmado: importeFirmadoFinal,
      saldoFavor: Math.abs(parseMoney(input.saldoFavor)),
      ...(aplicacionesSaldoFavor.length ? { aplicacionesSaldoFavor } : {}),
      cuentaAsociada: normalizeText(input.cuentaAsociada),
      tipoOrigen: normalizeText(input.tipoOrigen),
      medio: normalizeText(input.medio || "Transferencia"),
      referencia: normalizeText(input.referencia),
      observacion: normalizeText(input.observacion),
      compensationOriginId: normalizeText(input.compensationOriginId),
      compensationOriginLabel: normalizeText(input.compensationOriginLabel),
      sourcePaymentId,
      sourceInstrumentId,
      instrumentos: asArray(input.instrumentos).map((item) => ({
        id: normalizeText(item.id) || `INST-${Date.now()}`,
        medio: normalizeText(item.medio),
        aplicacion: normalizeKey(item.aplicacion) === "GASTO" ? "GASTO" : "CLIENTE",
        fecha: formatDateForDisplay(item.fecha),
        referencia: normalizeText(item.referencia),
        importe: Math.abs(parseMoney(item.importe)),
        dolarCantidad: Math.abs(parseMoney(item.dolarCantidad)),
        dolarCotizacion: Math.abs(parseMoney(item.dolarCotizacion))
      })),
      imputaciones: imputacionesInput
    };
    const accountMovementsForPairing = asArray(data.operations).flatMap((operation) => buildOperationAccountMovements(operation));
    payments.push(saved);
    const counterpartyInput = input.contrapartida || null;
    let counterparty = null;
    if (counterpartyInput && normalizeText(counterpartyInput.cliente)) {
      counterparty = {
        ...saved,
        id: `${saved.id}-CP`,
        tipo: normalizeKey(counterpartyInput.tipo) === "COBRO" ? "COBRO" : "PAGO",
        cliente: normalizeText(counterpartyInput.cliente),
        saldoFavor: Math.abs(parseMoney(counterpartyInput.saldoFavor)),
        referencia: saved.referencia ? `${saved.referencia} / contrapartida` : `Contrapartida ${saved.id}`,
        instrumentos: saved.instrumentos.map((item) => ({ ...item })),
        imputaciones: asArray(counterpartyInput.imputaciones)
          .map((item) => ({ movementId: normalizeText(item.movementId || item.rowId), importe: Math.abs(parseMoney(item.importe)) }))
          .filter((item) => item.movementId)
      };
      mirrorPaymentPairImputations(saved, counterparty, accountMovementsForPairing);
      payments.push(counterparty);
    }
    data.currentAccountPayments = payments;
    this.saveData(data);
    return counterparty ? { ...saved, contrapartida: counterparty } : saved;
  }

  async replacePaymentCheques(paymentId, input) {
    const data = structuredClone(this.readData());
    const payments = asArray(data.currentAccountPayments);
    const before = buildAccountData(data);
    const byId = new Map(before.movimientos.map((row) => [row.id, row]));
    const actuals = new Map(before.pagos.map((row) => [row.id, row]));
    const cents = (value) => Math.round(parseMoney(value) * 100);
    const fail = (message) => { throw Object.assign(new Error(message), { statusCode: 409 }); };
    const clientPayment = payments.find((payment) => payment.id === paymentId);
    const client = normalizeKey(clientPayment?.cliente);
    const activeCounterpart = payments.find((row) => !row.anulado && row.id === `${paymentId}-CP`);
    const preserveId = normalizeText(input.preservarContrapartida);
    if (preserveId && activeCounterpart?.id !== preserveId) {
      fail("La contrapartida a conservar cambio. Actualice la cuenta corriente.");
    }
    const checkPayment = (payment, requestedId) => {
      if (!payment) fail(`No se encontro el recibo ${requestedId}. Actualice la cuenta corriente.`);
      if (payment.anulado) fail(`El recibo ${payment.id} esta anulado.`);
      if (payment.tipo !== "PAGO") fail(`El recibo ${payment.id} no es un pago realizado.`);
      if (!client || normalizeKey(payment.cliente) !== client) fail(`El recibo ${payment.id} no corresponde al mismo cliente.`);
      if (payment.rectificacion) fail(`El recibo ${payment.id} ya fue rectificado (${payment.rectificacion.id}). Consulte Ver rectificado.`);
      if (/-CP$/.test(payment.id)) fail(`El recibo ${payment.id} es una contrapartida y no puede rectificarse por separado.`);
      const counterpart = payments.find((row) => !row.anulado && row.id === `${payment.id}-CP`);
      if (counterpart) {
        if (payment.id !== paymentId || preserveId !== counterpart.id) {
          fail(`El recibo ${payment.id} tiene la contrapartida activa ${counterpart.id}. No se rectifico ningun recibo.`);
        }
        const counterpartClient = normalizeKey(counterpart.cliente);
        if (counterpart.tipo !== "COBRO" || !counterpartClient || counterpartClient === client || counterpart.rectificacion) {
          fail(`La contrapartida ${counterpart.id} no es un cobro independiente de otro cliente. No se hizo ningun cambio.`);
        }
      }
      const linked = payments.find((row) => !row.anulado && row.sourcePaymentId === payment.id);
      if (linked) fail(`El recibo ${payment.id} tiene el movimiento vinculado ${linked.id}. No se rectifico ningun recibo.`);
      const raw = asArray(payment.imputaciones);
      const active = actuals.get(payment.id)?.imputaciones || [];
      if (!raw.length || raw.length !== active.length || raw.some((item, i) =>
        String(item.movementId || item.rowId) !== String(active[i].movementId) || cents(item.importe) !== cents(active[i].importe)
        || !byId.has(active[i].movementId) || normalizeKey(byId.get(active[i].movementId).cliente) !== client)) {
        fail(`En el recibo ${payment.id}, las imputaciones originales no coinciden con las activas. No se hizo ningun cambio.`);
      }
      const net = active.reduce((sum, item) => sum - Math.sign(byId.get(item.movementId).importe) * cents(item.importe), 0);
      if (net !== cents(signedPayment(payment)) || net !== cents(payment.importe) || cents(payment.saldoFavor)) {
        fail(`El recibo ${payment.id} tiene un saldo adicional o no concilia con sus imputaciones.`);
      }
      return raw;
    };
    checkPayment(clientPayment, paymentId);
    const instruments = asArray(clientPayment.instrumentos);
    const requested = asArray(input.instrumentos);
    const chosen = new Set(requested.map((item) => item.index));
    if (!requested.length || chosen.size !== requested.length || instruments.reduce((sum, item) => sum + cents(item.importe), 0) !== cents(clientPayment.importe)) {
      fail("Seleccione los e-cheqs devueltos de un pago con instrumentos conciliados.");
    }
    const returned = requested.map((item) => {
      const original = instruments[item.index];
      if (!Number.isInteger(item.index) || !original || normalizeKey(original.medio) !== "E-CHEQ"
        || normalizeKey(original.aplicacion) === "GASTO" || !/^E\d+/i.test(original.referencia || "")
        || original.referencia !== item.referencia || cents(original.importe) <= 0 || cents(original.importe) !== cents(item.importe)) {
        fail("Los instrumentos seleccionados no son e-cheqs de entrega vigentes o cambiaron. Actualice la cuenta.");
      }
      return original;
    });
    const number = normalizeText(input.numero);
    const date = parseDateLoose(input.fecha);
    const invoiceDate = parseDateLoose(input.fechaFactura);
    const medium = normalizeText(input.medio);
    const reference = normalizeText(input.referencia);
    if (!number || !date || !invoiceDate || !reference || !["Efectivo", "Transferencia", "Deposito"].includes(medium)
      || asArray(data.commissionInvoices).some((invoice) => !invoice.anulado
        && normalizeKey(invoice.numero) === normalizeKey(number) && normalizeKey(invoice.cliente) === client)) {
      fail("Complete las fechas, el medio, la referencia y un numero de factura no registrado para este cliente.");
    }
    const discountGroups = new Map();
    const selectedIds = new Set();
    for (const item of asArray(input.comisiones)) {
      const row = byId.get(item.movementId);
      if (selectedIds.has(item.movementId) || item.pagoId === paymentId || !row || row.origen !== "COMISION"
        || !normalizeKey(row.concepto).includes("COMISION SOBRE FACTURADO") || cents(row.importe) <= 1
        || row.facturaComisionId || cents(row.importePendiente) || cents(row.importe) !== cents(item.importe)) {
        fail("Seleccione solo comisiones sobre facturado, enteramente descontadas y todavia sin factura vinculada.");
      }
      selectedIds.add(item.movementId);
      if (!discountGroups.has(item.pagoId)) discountGroups.set(item.pagoId, new Set());
      discountGroups.get(item.pagoId).add(item.movementId);
    }
    if (!selectedIds.size) fail("Seleccione las comisiones originales a liberar.");
    const commissionTotal = [...selectedIds].reduce((sum, id) => sum + cents(byId.get(id).importe), 0);
    const chequeTotal = returned.reduce((sum, item) => sum + cents(item.importe), 0);
    const replacement = chequeTotal - commissionTotal;
    const delivered = cents(input.importe);
    const refund = delivered - replacement;
    if (replacement <= 0 || refund < 0 || refund > commissionTotal) {
      fail("El importe entregado debe estar entre el neto del reemplazo y el total de e-cheqs devueltos. La diferencia solo puede cubrir la devolucion de estas comisiones.");
    }
    const id = `RECT-${paymentId}`;
    const now = new Date().toISOString();
    const record = (payment, detail = {}) => {
      payment.rectificacion = {
        id, fecha: formatDateLocal(date), creadaEn: now, reciboReemplazo: paymentId, factura: number,
        original: { importe: payment.importe, importeFirmado: payment.importeFirmado, instrumentos: payment.instrumentos,
          imputaciones: actuals.get(payment.id).imputaciones },
        ...detail
      };
    };
    const restoredBalances = new Map();
    const refunds = [];
    const moved = [];
    const sources = [...discountGroups.entries()].sort(([a], [b]) => {
      const dateA = parseDateLoose(actuals.get(a)?.fecha)?.getTime() || 0;
      const dateB = parseDateLoose(actuals.get(b)?.fecha)?.getTime() || 0;
      return dateA - dateB || a.localeCompare(b);
    });
    let refundRemaining = refund;
    for (const [sourceId, ids] of sources) {
      const source = payments.find((payment) => payment.id === sourceId);
      const raw = checkPayment(source, sourceId);
      const selected = raw.filter((item) => ids.has(String(item.movementId || item.rowId)));
      const releases = selected.reduce((sum, item) => sum + cents(item.importe), 0);
      const dues = raw.filter((item) => byId.get(item.movementId || item.rowId).importe < 0);
      const due = dues[0];
      const dueId = due?.movementId || due?.rowId;
      if (selected.length !== ids.size || selected.some((item) => cents(item.importe) !== cents(byId.get(item.movementId || item.rowId).importe))
        || dues.length !== 1 || cents(due.importe) - releases <= 1 || restoredBalances.has(dueId)) {
        fail("No se puede identificar un unico vencimiento original para devolver estos descuentos.");
      }
      const refundApplied = Math.min(releases, refundRemaining);
      refundRemaining -= refundApplied;
      if (refundApplied) refunds.push({ movementId: dueId, importe: refundApplied / 100 });
      record(source, { importeLiberado: releases / 100, importeDevuelto: refundApplied / 100 });
      source.imputaciones = raw.filter((item) => !selected.includes(item))
        .map((item) => item === due ? { ...item, importe: (cents(item.importe) - releases) / 100 } : item);
      restoredBalances.set(dueId, releases - refundApplied);
      moved.push(...selected);
    }
    const invoice = this.addCommissionInvoice(data, {
      id: `FCOM-${id}`, cliente: clientPayment.cliente, numero: number, fecha: input.fechaFactura,
      observacion: `Comisiones aplicadas en ${id}`, movimientos: [...selectedIds]
    });
    if (cents(invoice.total) !== commissionTotal) fail("La factura no coincide con las comisiones liberadas.");
    record(clientPayment, { recibosOrigen: [...discountGroups.keys()], instrumentosDevueltos: returned,
      ...(activeCounterpart ? { contrapartidaConservada: activeCounterpart.id } : {}),
      importeComisiones: commissionTotal / 100, importeDevuelto: refund / 100, saldoDevolucion: (commissionTotal - refund) / 100 });
    clientPayment.instrumentos = instruments.filter((_, i) => !chosen.has(i)).concat({
      id: `INST-${id}`, aplicacion: "CLIENTE", medio: medium, fecha: formatDateLocal(date),
      referencia: reference, importe: delivered / 100
    });
    clientPayment.importe = (cents(clientPayment.importe) - chequeTotal + delivered) / 100;
    if (clientPayment.importeFirmado !== undefined && clientPayment.importeFirmado !== "") clientPayment.importeFirmado = clientPayment.importe;
    clientPayment.imputaciones = clientPayment.imputaciones.concat(moved, refunds);

    const after = buildAccountData(data);
    if (activeCounterpart && !isDeepStrictEqual(after.pagos.find((row) => row.id === activeCounterpart.id), actuals.get(activeCounterpart.id))) {
      fail(`La rectificacion cambiaria el cobro ${activeCounterpart.id}. No se hizo ningun cambio.`);
    }
    const pendingById = new Map(after.movimientos.map((row) => [row.id, cents(row.importePendiente)]));
    if (after.commissionInvoices.find((row) => row.id === invoice.id)?.saldoPendiente !== 0
      || before.movimientos.some((row) => !row.paymentId && pendingById.get(row.id) !== cents(row.importePendiente) + (restoredBalances.get(row.id) || 0))) {
      fail("La rectificacion afectaria otros saldos o no dejaria la factura pagada. No se hizo ningun cambio.");
    }
    this.saveData(data);
    return { id, factura: invoice.numero, importeDevuelto: refund / 100, saldoAFavor: (commissionTotal - refund) / 100 };
  }

  async anularPagoCobro(paymentId) {
    const data = this.readData();
    const payments = asArray(data.currentAccountPayments);
    const requestedId = normalizeText(paymentId);
    const rootId = requestedId.endsWith("-CP") ? requestedId.slice(0, -3) : requestedId;
    const affected = payments.filter((payment) => payment.id === rootId || payment.id === `${rootId}-CP`);
    if (!affected.length) {
      const error = new Error("No se encontro el comprobante de pago / cobro.");
      error.statusCode = 404;
      throw error;
    }
    if (affected.some((payment) => payment.rectificacion)) {
      throw Object.assign(new Error("Este pago forma parte de una rectificacion vinculada y no se puede anular por separado."), { statusCode: 409 });
    }
    const advanceUsage = advanceUsageByReceipt(payments);
    if (affected.some((payment) => advanceUsage.has(payment.id))) {
      throw Object.assign(new Error("El cobro tiene aplicaciones de saldo a favor vigentes. Anule primero el cobro que aplico ese saldo."), { statusCode: 409 });
    }
    const fundOrigin = affected.find((payment) => normalizeKey(payment.tipo) === "FONDO");
    if (fundOrigin) {
      const hasApplications = payments.some((payment) => !payment.anulado
        && normalizeKey(payment.tipo) === "COMPENSACION"
        && normalizeText(payment.compensationOriginId) === normalizeText(fundOrigin.compensationOriginId || fundOrigin.id)
        && signedPayment(payment) < -0.01);
      if (hasApplications) {
        const error = new Error("Este fondo tiene aplicaciones activas. Anule primero esas aplicaciones y luego el origen.");
        error.statusCode = 409;
        throw error;
      }
    }
    const anuladoEn = new Date().toISOString();
    affected.forEach((payment) => {
      payment.anulado = true;
      payment.anuladoEn = anuladoEn;
    });
    data.currentAccountPayments = payments;
    this.saveData(data);
    return { id: rootId, comprobantes: affected.map((payment) => payment.id), anuladoEn };
  }
}

class PostgresJsonDataSource extends BackupDataSource {
  constructor(databaseUrl) {
    super(DEFAULT_BACKUP_PATH, path.join(__dirname, "data", "postgres-runtime-cache.json"));
    this.databaseUrl = databaseUrl;
    this.pool = null;
    this.queue = Promise.resolve();
    this.insideRemote = false;
    this.remoteReadCacheExpiresAt = 0;
    this.remoteReadCacheTtlMs = Math.max(0, Number(process.env.POSTGRES_READ_CACHE_MS || 5000));
  }

  mode() {
    return "postgres";
  }

  async getPool() {
    if (this.pool) return this.pool;
    let Pool;
    try {
      Pool = require("pg").Pool;
    } catch (error) {
      throw new Error("La app tiene DATABASE_URL, pero falta instalar pg con: npm install");
    }
    this.pool = new Pool({
      connectionString: this.databaseUrl,
      ssl: { rejectUnauthorized: false },
      max: 5
    });
    return this.pool;
  }

  async withRemoteData(callback, persist = false) {
    if (this.insideRemote) return callback();
    const task = async () => {
      if (!persist && Date.now() < this.remoteReadCacheExpiresAt) {
        this.insideRemote = true;
        try {
          return await callback();
        } finally {
          this.insideRemote = false;
        }
      }

      const pool = await this.getPool();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(20260602)");
        const result = await client.query("SELECT data FROM app_state WHERE id = 1");
        if (!result.rows.length) throw new Error("Falta cargar app_state en PostgreSQL.");
        writeJson(this.appDataPath, result.rows[0].data);
        this.insideRemote = true;
        const value = await callback();
        if (persist) {
          await client.query(
            "UPDATE app_state SET data = $1::jsonb, actualizado_en = now() WHERE id = 1",
            [JSON.stringify(readJson(this.appDataPath))]
          );
        }
        await client.query("COMMIT");
        this.remoteReadCacheExpiresAt = Date.now() + this.remoteReadCacheTtlMs;
        return value;
      } catch (error) {
        this.remoteReadCacheExpiresAt = 0;
        await client.query("ROLLBACK");
        throw error;
      } finally {
        this.insideRemote = false;
        client.release();
      }
    };
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  async health() {
    const pool = await this.getPool();
    const result = await pool.query("SELECT now() AS fecha");
    return { ok: true, modo: this.mode(), fuente: "PostgreSQL - app_state", fecha: result.rows[0].fecha };
  }

  async createSession(email, password) {
    const pool = await this.getPool();
    await pool.query("DELETE FROM sesiones WHERE expira_en <= now()");
    const result = await pool.query(
      "SELECT id, nombre, email, password_hash, rol FROM usuarios WHERE lower(email) = lower($1) AND activo = TRUE LIMIT 1",
      [normalizeText(email)]
    );
    const user = result.rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) return null;
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await pool.query(
      "INSERT INTO sesiones (usuario_id, token_hash, expira_en) VALUES ($1, $2, now() + interval '12 hours')",
      [user.id, tokenHash]
    );
    return { token, usuario: { id: user.id, nombre: user.nombre, email: user.email, rol: user.rol } };
  }

  async getSession(token) {
    if (!token) return null;
    const pool = await this.getPool();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const result = await pool.query(
      `SELECT u.id, u.nombre, u.email, u.rol
       FROM sesiones s
       JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.token_hash = $1 AND s.expira_en > now() AND u.activo = TRUE
       LIMIT 1`,
      [tokenHash]
    );
    return result.rows[0] || null;
  }

  async deleteSession(token) {
    if (!token) return;
    const pool = await this.getPool();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await pool.query("DELETE FROM sesiones WHERE token_hash = $1", [tokenHash]);
  }

  async auditSecurityEvent(input = {}) {
    const pool = await this.getPool();
    await pool.query(
      `INSERT INTO auditoria_eventos (usuario_id, entidad, entidad_id, accion, antes, despues)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
      [
        input.usuarioId || null,
        normalizeText(input.entidad || "SEGURIDAD").slice(0, 80),
        input.entidadId || null,
        normalizeText(input.accion || "EVENTO").slice(0, 80),
        JSON.stringify(input.antes || null),
        JSON.stringify(input.despues || null)
      ]
    );
  }

  async getClientes() { return this.withRemoteData(() => super.getClientes()); }
  async saveCliente(input) { return this.withRemoteData(() => super.saveCliente(input), true); }
  async mergeCliente(sourceId, input) { return this.withRemoteData(() => super.mergeCliente(sourceId, input), true); }
  async deleteCliente(clientId) { return this.withRemoteData(() => super.deleteCliente(clientId), true); }
  async getEstablecimientos(clienteId) { return this.withRemoteData(() => super.getEstablecimientos(clienteId)); }
  async saveEstablecimiento(clienteId, input) { return this.withRemoteData(() => super.saveEstablecimiento(clienteId, input), true); }
  async updateEstablecimiento(clienteId, renspaActual, input) { return this.withRemoteData(() => super.updateEstablecimiento(clienteId, renspaActual, input), true); }
  async deleteEstablecimiento(clienteId, renspaActual) { return this.withRemoteData(() => super.deleteEstablecimiento(clienteId, renspaActual), true); }
  async ensureEstablecimiento(clienteId, renspa, nombre) { return this.withRemoteData(() => super.ensureEstablecimiento(clienteId, renspa, nombre), true); }
  async saveOperacion(input) { return this.withRemoteData(() => super.saveOperacion(input), true); }
  async anularOperacion(operationId, input) { return this.withRemoteData(() => super.anularOperacion(operationId, input), true); }
  async derivarOperacionExterna(operationId, input) { return this.withRemoteData(() => super.derivarOperacionExterna(operationId, input), true); }
  async reactivarOperacion(operationId) { return this.withRemoteData(() => super.reactivarOperacion(operationId), true); }
  async getCategorias() { return this.withRemoteData(() => super.getCategorias()); }
  async saveCategoria(currentName, input) { return this.withRemoteData(() => super.saveCategoria(currentName, input), true); }
  async deleteCategoria(currentName) { return this.withRemoteData(() => super.deleteCategoria(currentName), true); }
  async getTabRules() { return this.withRemoteData(() => super.getTabRules()); }
  async saveTabRule(input) { return this.withRemoteData(() => super.saveTabRule(input), true); }
  async getOperacionDetalle(operationId) { return this.withRemoteData(() => super.getOperacionDetalle(operationId)); }
  async saveVentaLinea(operationId, input) { return this.withRemoteData(() => super.saveVentaLinea(operationId, input), true); }
  async updateVentaLinea(operationId, lineId, input) { return this.withRemoteData(() => super.updateVentaLinea(operationId, lineId, input), true); }
  async deleteVentaLinea(operationId, lineId) { return this.withRemoteData(() => super.deleteVentaLinea(operationId, lineId), true); }
  async saveFacturacionParcial(operationId, input) { return this.withRemoteData(() => super.saveFacturacionParcial(operationId, input), true); }
  async updateFacturacionParcial(operationId, lineId, input) { return this.withRemoteData(() => super.updateFacturacionParcial(operationId, lineId, input), true); }
  async deleteFacturacionParcial(operationId, lineId) { return this.withRemoteData(() => super.deleteFacturacionParcial(operationId, lineId), true); }
  async saveLiquidacion(operationId, input) { return this.withRemoteData(() => super.saveLiquidacion(operationId, input), true); }
  async getOperaciones() { return this.withRemoteData(() => super.getOperaciones()); }
  async getComisionistaOperaciones(filters) { return this.withRemoteData(() => super.getComisionistaOperaciones(filters)); }
  async getCuentaCorrienteResumen() { return this.withRemoteData(() => super.getCuentaCorrienteResumen()); }
  async saveCommissionInvoice(input) { return this.withRemoteData(() => super.saveCommissionInvoice(input), true); }
  async saveCommissionCreditNote(invoiceId, input) { return this.withRemoteData(() => super.saveCommissionCreditNote(invoiceId, input), true); }
  async getFieldContracts() { return this.withRemoteData(() => super.getFieldContracts()); }
  async saveFieldContract(input) { return this.withRemoteData(() => super.saveFieldContract(input), true); }
  async deleteFieldContract(itemId) { return this.withRemoteData(() => super.deleteFieldContract(itemId), true); }
  async getFieldLeases() { return this.withRemoteData(() => super.getFieldLeases()); }
  async getFieldCretalBills() { return this.withRemoteData(() => super.getFieldCretalBills()); }
  async saveFieldCretalBill(input) { return this.withRemoteData(() => super.saveFieldCretalBill(input), true); }
  async saveFieldCretalPayment(billId, shareId, input) { return this.withRemoteData(() => super.saveFieldCretalPayment(billId, shareId, input), true); }
  async saveFieldLease(input) { return this.withRemoteData(() => super.saveFieldLease(input), true); }
  async deleteFieldLease(itemId) { return this.withRemoteData(() => super.deleteFieldLease(itemId), true); }
  async getCajaDiaria() { return this.withRemoteData(() => super.getCajaDiaria()); }
  async getCuentaGahan() { return this.withRemoteData(() => super.getCuentaGahan()); }
  async saveSaldoInicialGahan(input, usuario) { return this.withRemoteData(() => super.saveSaldoInicialGahan(input, usuario), true); }
  async saveMovimientoGahan(input, usuario) { return this.withRemoteData(() => super.saveMovimientoGahan(input, usuario), true); }
  async anularMovimientoGahan(id, usuario) { return this.withRemoteData(() => super.anularMovimientoGahan(id, usuario), true); }
  async getRecibosInternos() { return this.withRemoteData(() => super.getRecibosInternos()); }
  async saveReciboInterno(input) { return this.withRemoteData(() => super.saveReciboInterno(input), true); }
  async anularReciboInterno(id) { return this.withRemoteData(() => super.anularReciboInterno(id), true); }
  async saveCajaDiaria(input) { return this.withRemoteData(() => super.saveCajaDiaria(input), true); }
  async deleteCajaDiaria(itemId) { return this.withRemoteData(() => super.deleteCajaDiaria(itemId), true); }
  async getCajaConciliaciones() { return this.withRemoteData(() => super.getCajaConciliaciones()); }
  async saveCajaConciliacion(input) { return this.withRemoteData(() => super.saveCajaConciliacion(input), true); }
  async deleteCajaConciliacion(itemId) { return this.withRemoteData(() => super.deleteCajaConciliacion(itemId), true); }
  async applyCajaConciliacionPago(input) { return this.withRemoteData(() => super.applyCajaConciliacionPago(input), true); }
  async getDocumentos(filters) { return this.withRemoteData(() => super.getDocumentos(filters)); }
  async getDocumento(documentId) { return this.withRemoteData(() => super.getDocumento(documentId)); }
  async saveDocumento(input) { return this.withRemoteData(() => super.saveDocumento(input), true); }
  async deleteDocumento(documentId) { return this.withRemoteData(() => super.deleteDocumento(documentId), true); }
  async saveMovimientoExterno(input) { return this.withRemoteData(() => super.saveMovimientoExterno(input), true); }
  async updateMovimientoExterno(movementId, input) { return this.withRemoteData(() => super.updateMovimientoExterno(movementId, input), true); }
  async deleteMovimientoExterno(movementId) { return this.withRemoteData(() => super.deleteMovimientoExterno(movementId), true); }
  async savePagoCobro(input) { return this.withRemoteData(() => super.savePagoCobro(input), true); }
  async replacePaymentCheques(id, input) { return this.withRemoteData(() => super.replacePaymentCheques(id, input), true); }
  async anularPagoCobro(paymentId) { return this.withRemoteData(() => super.anularPagoCobro(paymentId), true); }
  async exportBackup() { return this.withRemoteData(() => super.exportBackup()); }
}

function verifyPassword(password, storedHash) {
  const [algorithm, salt, expected] = String(storedHash || "").split("$");
  if (algorithm !== "scrypt" || !salt || !expected) return false;
  const actual = crypto.scryptSync(String(password || ""), salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

class PostgresDataSource {
  constructor(databaseUrl) {
    this.databaseUrl = databaseUrl;
    this.client = null;
  }

  mode() {
    return "postgres";
  }

  async getClient() {
    if (this.client) return this.client;
    let PgClient;
    try {
      PgClient = require("pg").Client;
    } catch (error) {
      throw new Error("La app tiene DATABASE_URL, pero falta instalar pg con: npm install");
    }
    this.client = new PgClient({ connectionString: this.databaseUrl });
    await this.client.connect();
    return this.client;
  }

  async query(sql, params) {
    const client = await this.getClient();
    return client.query(sql, params);
  }

  async health() {
    const result = await this.query("SELECT now() AS fecha");
    return {
      ok: true,
      modo: this.mode(),
      fuente: "PostgreSQL",
      fecha: result.rows[0].fecha
    };
  }

  async getClientes() {
    const result = await this.query(
      `SELECT id, razon_social, cuit, tipo, observaciones
       FROM clientes
       WHERE activo = TRUE
       ORDER BY razon_social`
    );
    return result.rows.map((client) => ({
      id: client.id,
      nombre: client.razon_social,
      cuit: client.cuit || "",
      tipo: client.tipo || "Cliente",
      observaciones: client.observaciones || ""
    }));
  }

  async saveCliente(input) {
    const id = input.id || null;
    const name = normalizeText(input.nombre);
    const cuit = normalizeText(input.cuit);
    const tipo = normalizeText(input.tipo) || "Cliente";
    const observaciones = normalizeText(input.observaciones);

    if (!name) {
      const error = new Error("Falta cargar la razon social.");
      error.statusCode = 400;
      throw error;
    }

    const duplicateParams = [name, normalizeCuit(cuit), id];
    const duplicate = await this.query(
      `SELECT razon_social, cuit
       FROM clientes
       WHERE activo = TRUE
         AND ($3::uuid IS NULL OR id <> $3::uuid)
         AND (
           upper(trim(razon_social)) = upper(trim($1))
           OR ($2 <> '' AND regexp_replace(COALESCE(cuit, ''), '\\D', '', 'g') = $2)
         )
       LIMIT 1`,
      duplicateParams
    );
    if (duplicate.rows.length) {
      const error = new Error(`Ya existe un cliente similar: ${duplicate.rows[0].razon_social}`);
      error.statusCode = 409;
      error.code = "DUPLICATE_CLIENT";
      throw error;
    }

    if (id) {
      const result = await this.query(
        `UPDATE clientes
         SET razon_social = $1, cuit = $2, tipo = $3, observaciones = $4, actualizado_en = now()
         WHERE id = $5
         RETURNING id, razon_social, cuit, tipo, observaciones`,
        [name, cuit || null, tipo, observaciones || null, id]
      );
      return {
        id: result.rows[0].id,
        nombre: result.rows[0].razon_social,
        cuit: result.rows[0].cuit || "",
        tipo: result.rows[0].tipo || "Cliente",
        observaciones: result.rows[0].observaciones || ""
      };
    }

    const result = await this.query(
      `INSERT INTO clientes (razon_social, cuit, tipo, observaciones)
       VALUES ($1, $2, $3, $4)
       RETURNING id, razon_social, cuit, tipo, observaciones`,
      [name, cuit || null, tipo, observaciones || null]
    );
    return {
      id: result.rows[0].id,
      nombre: result.rows[0].razon_social,
      cuit: result.rows[0].cuit || "",
      tipo: result.rows[0].tipo || "Cliente",
      observaciones: result.rows[0].observaciones || ""
    };
  }

  async getEstablecimientos(clienteId) {
    const result = await this.query(
      `SELECT e.nombre, e.renspa, e.observaciones, c.razon_social AS cliente
       FROM establecimientos e
       JOIN clientes c ON c.id = e.cliente_id
       WHERE e.cliente_id = $1 AND e.activo = TRUE
       ORDER BY e.nombre`,
      [clienteId]
    );
    return result.rows.map((item) => ({
      cliente: item.cliente,
      nombre: item.nombre,
      renspa: item.renspa || "",
      observaciones: item.observaciones || ""
    }));
  }

  async saveEstablecimiento(clienteId, input) {
    const nombre = normalizeText(input.nombre) || "Establecimiento";
    const renspa = normalizeText(input.renspa);
    const observaciones = normalizeText(input.observaciones);
    if (!renspa) {
      const error = new Error("Falta cargar el RENSPA.");
      error.statusCode = 400;
      throw error;
    }

    const result = await this.query(
      `INSERT INTO establecimientos (cliente_id, nombre, renspa, observaciones)
       VALUES ($1, $2, $3, $4)
       RETURNING nombre, renspa, observaciones`,
      [clienteId, nombre, renspa, observaciones || null]
    );
    return {
      nombre: result.rows[0].nombre,
      renspa: result.rows[0].renspa || "",
      observaciones: result.rows[0].observaciones || ""
    };
  }

  async updateEstablecimiento(clienteId, renspaActual, input) {
    const nombre = normalizeText(input.nombre) || "Establecimiento";
    const renspa = normalizeText(input.renspa) || normalizeText(renspaActual);
    const observaciones = normalizeText(input.observaciones);
    const duplicate = await this.query(
      `SELECT id FROM establecimientos
       WHERE cliente_id = $1 AND renspa = $2 AND renspa <> $3 AND activo = TRUE
       LIMIT 1`,
      [clienteId, renspa, normalizeText(renspaActual)]
    );
    if (duplicate.rows.length) {
      const error = new Error("Ese RENSPA ya esta asociado al cliente.");
      error.statusCode = 409;
      throw error;
    }
    const result = await this.query(
      `UPDATE establecimientos
       SET nombre = $3, renspa = $4, observaciones = $5
       WHERE cliente_id = $1 AND renspa = $2 AND activo = TRUE
       RETURNING nombre, renspa, observaciones`,
      [clienteId, normalizeText(renspaActual), nombre, renspa, observaciones || null]
    );
    if (!result.rows.length) {
      const error = new Error("No se encontro el RENSPA para modificar.");
      error.statusCode = 404;
      throw error;
    }
    return {
      nombre: result.rows[0].nombre,
      renspa: result.rows[0].renspa || "",
      observaciones: result.rows[0].observaciones || ""
    };
  }

  async deleteEstablecimiento(clienteId, renspaActual) {
    const result = await this.query(
      `UPDATE establecimientos
       SET activo = FALSE
       WHERE cliente_id = $1 AND renspa = $2 AND activo = TRUE
       RETURNING nombre, renspa, observaciones`,
      [clienteId, normalizeText(renspaActual)]
    );
    if (!result.rows.length) {
      const error = new Error("No se encontro el RENSPA para dar de baja.");
      error.statusCode = 404;
      throw error;
    }
    return {
      nombre: result.rows[0].nombre,
      renspa: result.rows[0].renspa || "",
      observaciones: result.rows[0].observaciones || ""
    };
  }

  async saveOperacion(input) {
    const vendedorId = input.vendedorId || null;
    const compradorId = input.compradorId || null;
    const consignatariaId = input.consignatariaId || null;
    if (!vendedorId || !compradorId) {
      const error = new Error("Falta seleccionar vendedor y comprador.");
      error.statusCode = 400;
      throw error;
    }
    let codigo = input.id;
    if (!codigo) {
      const next = await this.query(
        `SELECT COALESCE(MAX((regexp_match(codigo, '^20[0-9]{2}-([0-9]+)$'))[1]::bigint), 0) + 1 AS numero
         FROM operaciones
         WHERE codigo ~ '^20[0-9]{2}-[0-9]+$'`
      );
      codigo = formatOperationCode(Number(next.rows[0].numero || 1));
    }
    const result = await this.query(
      `INSERT INTO operaciones
        (codigo, fecha_operacion, tipo, destino, estado, vendedor_id, comprador_id, consignataria_id,
         dte, renspa_origen, renspa_destino, condiciones, datos_json)
       VALUES ($1, $2, $3, $4, 'BORRADOR', $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING codigo`,
      [
        codigo,
        formatDateForDb(input.fecha),
        input.tipo || "DIRECTA",
        input.destino || "INVERNADA",
        vendedorId,
        compradorId,
        consignatariaId,
        normalizeText(input.dte),
        normalizeText(input.renspaOrigen),
        normalizeText(input.renspaDestino),
        normalizeText(input.condiciones),
        input
      ]
    );
    return { id: result.rows[0].codigo };
  }

  async getCategorias() {
    const result = await this.query("SELECT nombre FROM categorias WHERE activa = TRUE ORDER BY nombre");
    return result.rows.map((row) => row.nombre);
  }

  async saveCategoria(currentName, input) {
    const current = normalizeText(currentName);
    const nombre = normalizeText(input.nombre).toUpperCase();
    if (!current || !nombre) {
      const error = new Error("La categoria no puede quedar vacia.");
      error.statusCode = 400;
      throw error;
    }
    const result = await this.query(
      "UPDATE categorias SET nombre = $1 WHERE nombre = $2 RETURNING nombre",
      [nombre, current]
    );
    if (!result.rows.length) {
      const error = new Error("No se encontro la categoria.");
      error.statusCode = 404;
      throw error;
    }
    return result.rows[0].nombre;
  }

  async deleteCategoria(currentName) {
    const current = normalizeText(currentName);
    await this.query("UPDATE categorias SET activa = FALSE WHERE nombre = $1", [current]);
    return { nombre: current };
  }

  async getOperacionDetalle(operationId) {
    const operaciones = await this.getOperaciones();
    const operation = operaciones.find((item) => String(item.id) === String(operationId));
    if (!operation) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    const result = await this.query(
      `SELECT categoria_texto AS categoria, cabezas, kg_bruto AS "kgBruto",
              desbaste_vend AS "desbasteVend", kg_neto_vend AS "kgNetoVend",
              precio_base_vend AS "precioVend", tipo_precio_vend AS "tipoPrecioVend",
              importe_vend AS "importeVend"
       FROM venta_lineas vl
       JOIN operaciones o ON o.id = vl.operacion_id
       WHERE o.codigo = $1
       ORDER BY vl.id`,
      [operationId]
    );
    return { ...operation, saleLines: result.rows, liquidacion: null, condiciones: "" };
  }

  async saveVentaLinea(operationId, input) {
    const line = calculateSaleLine(input);
    const op = await this.query("SELECT id FROM operaciones WHERE codigo = $1", [operationId]);
    if (!op.rows.length) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    await this.query(
      `INSERT INTO categorias (nombre)
       VALUES ($1)
       ON CONFLICT (nombre) DO NOTHING`,
      [line.categoria]
    );
    const category = await this.query("SELECT id FROM categorias WHERE nombre = $1", [line.categoria]);
    await this.query(
      `INSERT INTO venta_lineas
        (operacion_id, categoria_id, categoria_texto, cabezas, kg_bruto, desbaste_vend,
         kg_neto_vend, tipo_precio_vend, precio_base_vend, precio_final_vend, importe_vend,
         comprador_diferente, desbaste_comp, kg_comp, tipo_precio_comp, precio_base_comp,
         precio_final_comp, importe_comp, datos_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17)`,
      [
        op.rows[0].id,
        category.rows[0].id,
        line.categoria,
        line.cabezas,
        line.kgBruto,
        line.desbasteVend,
        line.kgNetoVend,
        line.tipoPrecioVend,
        line.precioVend,
        line.importeVend,
        line.compradorDiferente,
        line.desbasteComp,
        line.kgComp,
        line.tipoPrecioComp,
        line.precioComp,
        line.importeComp,
        line
      ]
    );
    return { line };
  }

  async saveLiquidacion(operationId, input) {
    const detail = await this.getOperacionDetalle(operationId);
    const operation = {
      draftData: { saleLines: detail.saleLines }
    };
    const liquidacion = calculateLiquidacion(operation, input);
    const op = await this.query("SELECT id FROM operaciones WHERE codigo = $1", [operationId]);
    if (!op.rows.length) {
      const error = new Error("No se encontro la operacion.");
      error.statusCode = 404;
      throw error;
    }
    await this.query(
      `INSERT INTO liquidaciones
        (operacion_id, parte, tipo_liquidacion, comprobante, fecha, importe_bruto, importe_facturado,
         iva, efectivo, comision_facturado, comision_efectivo, neto_liquidacion, neto_total, estado, observaciones, datos_json)
       VALUES
        ($1, 'PRODUCTOR', 'NORMAL', $2, CURRENT_DATE, $3, $4, $5, $6, $7, $8, $9, $10, 'CONFIRMADA', $11, $12),
        ($1, 'COMPRADOR', 'NORMAL', $13, CURRENT_DATE, $14, $4, $15, $16, $17, $18, $19, $20, 'CONFIRMADA', $11, $12)`,
      [
        op.rows[0].id,
        liquidacion.comprobanteProd,
        liquidacion.brutoVend,
        liquidacion.importeFacturado,
        liquidacion.ivaProd,
        liquidacion.efectivoProd,
        liquidacion.comisionFacturadoProd,
        liquidacion.comisionEfectivoProd,
        liquidacion.netoLiquidacionProd,
        liquidacion.netoTotalProd,
        liquidacion.observaciones,
        liquidacion,
        liquidacion.comprobanteComp,
        liquidacion.brutoComp,
        liquidacion.ivaComp,
        liquidacion.efectivoComp,
        liquidacion.comisionFacturadoComp,
        liquidacion.comisionEfectivoComp,
        liquidacion.netoLiquidacionComp,
        liquidacion.netoTotalComp
      ]
    );
    return liquidacion;
  }

  async getOperaciones() {
    const result = await this.query(
      `SELECT
         o.codigo,
         o.fecha_operacion,
         o.tipo,
         o.destino,
         o.estado,
         v.razon_social AS vendedor,
         c.razon_social AS comprador,
         co.razon_social AS consignataria,
         COALESCE(SUM(vl.importe_vend), 0) AS total,
         o.dte,
         o.renspa_origen,
         o.renspa_destino
       FROM operaciones o
       LEFT JOIN clientes v ON v.id = o.vendedor_id
       LEFT JOIN clientes c ON c.id = o.comprador_id
       LEFT JOIN clientes co ON co.id = o.consignataria_id
       LEFT JOIN venta_lineas vl ON vl.operacion_id = o.id
       GROUP BY o.id, v.razon_social, c.razon_social, co.razon_social
       ORDER BY o.fecha_operacion DESC, o.codigo DESC`
    );
    return result.rows.map((operation) => ({
      id: operation.codigo,
      fecha: formatDateFromDb(operation.fecha_operacion),
      tipo: operation.tipo,
      destino: operation.destino,
      estado: operation.estado,
      vendedor: operation.vendedor,
      comprador: operation.comprador,
      consignataria: operation.consignataria,
      total: formatMoney(operation.total),
      lineas: 0,
      dte: operation.dte,
      renspaOrigen: operation.renspa_origen,
      renspaDestino: operation.renspa_destino
    }));
  }

  async getCuentaCorrienteResumen() {
    const result = await this.query(
      `SELECT
         COUNT(*) FILTER (WHERE origen = 'EXTERNO') AS movimientos_externos,
         (SELECT COUNT(*) FROM pagos_cobros
           WHERE COALESCE(UPPER(tipo), '') NOT IN ('FONDO', 'COMPENSACION')) AS pagos_cobros,
         COALESCE(SUM(CASE WHEN origen = 'EXTERNO' THEN ABS(importe) ELSE 0 END), 0) AS total_movimientos,
         (SELECT COALESCE(SUM(importe), 0) FROM pagos_cobros
           WHERE COALESCE(UPPER(tipo), '') NOT IN ('FONDO', 'COMPENSACION')) AS total_pagos
       FROM cuenta_corriente_movimientos`
    );
    const row = result.rows[0] || {};
    return {
      movimientosExternos: Number(row.movimientos_externos || 0),
      pagosCobros: Number(row.pagos_cobros || 0),
      totalMovimientos: Number(row.total_movimientos || 0),
      totalPagos: Number(row.total_pagos || 0)
    };
  }
}

function createDataSource() {
  if (process.env.DATABASE_URL) {
    return new PostgresJsonDataSource(process.env.DATABASE_URL);
  }
  return new BackupDataSource(process.env.BACKUP_PATH || DEFAULT_BACKUP_PATH, process.env.APP_DATA_PATH || DEFAULT_APP_DATA_PATH);
}

module.exports = {
  buildAccountData,
  createDataSource
};
