import {
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  type DocumentData,
  type DocumentSnapshot,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';

export type ReportingGranularity = 'daily' | 'weekly' | 'monthly';

type FirebaseDateLike = Date | string | number | { toDate: () => Date } | null | undefined;

export interface CompletedOrderItemInput {
  id?: string;
  name?: string;
  price?: number;
  quantity?: number;
  category?: string;
}

export interface CompletedOrderInput {
  id: string;
  userId?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  contact?: string;
  deliveryAddress?: string;
  address?: string;
  orderType?: 'delivery' | 'pickup';
  deliveryType?: 'delivery' | 'pickup';
  items?: CompletedOrderItemInput[];
  totalAmount?: number;
  currency?: string;
  paymentMethod?: string;
  transactionId?: string;
  status?: string;
  createdAt?: FirebaseDateLike;
  updatedAt?: FirebaseDateLike;
  completedAt?: FirebaseDateLike;
  branch?: string;
  notes?: string;
}

export interface HistoricalSaleItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  category?: string;
  salesTotal: number;
}

export interface HistoricalSaleRecord {
  schemaVersion: number;
  orderId: string;
  sourceCollection: 'pedidos';
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  deliveryAddress?: string;
  deliveryType?: 'delivery' | 'pickup';
  branch?: string;
  notes?: string;
  paymentMethod?: string;
  transactionId?: string;
  status: 'completed';
  currency: string;
  saleTotal: number;
  items: HistoricalSaleItem[];
  orderedAt: Date;
  completedAt: Date;
  completedDateKey: string;
  reportingKeys: {
    day: string;
    week: string;
    month: string;
  };
}

export interface ProductSalesAggregate {
  id: string;
  name: string;
  quantity: number;
  salesTotal: number;
}

export interface BranchSalesAggregate {
  branch: string;
  ordersTotal: number;
  salesTotal: number;
}

export interface PeriodBreakdownAggregate {
  periodKey: string;
  ordersTotal: number;
  salesTotal: number;
}

export interface ReportingAggregate {
  schemaVersion: number;
  granularity: ReportingGranularity;
  periodKey: string;
  periodStart: Date;
  periodEnd: Date;
  currency: string;
  salesTotal: number;
  ordersTotal: number;
  averageTicket: number;
  productSales: Record<string, ProductSalesAggregate>;
  branchSales: Record<string, BranchSalesAggregate>;
  dailyBreakdown: Record<string, PeriodBreakdownAggregate>;
  weeklyBreakdown: Record<string, PeriodBreakdownAggregate>;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ReportingStats {
  today: ReportingAggregate;
  thisWeek: ReportingAggregate;
  thisMonth: ReportingAggregate;
  previousWeek: ReportingAggregate;
  previousMonth: ReportingAggregate;
  weeklyGrowth: number;
  monthlyGrowth: number;
}

interface PeriodDefinition {
  granularity: ReportingGranularity;
  key: string;
  start: Date;
  end: Date;
}

interface ReportingPeriodSet {
  today: PeriodDefinition;
  thisWeek: PeriodDefinition;
  previousWeek: PeriodDefinition;
  thisMonth: PeriodDefinition;
  previousMonth: PeriodDefinition;
}

const SALES_HISTORY_COLLECTION = 'ventas_historicas';
const REPORTING_AGGREGATES_COLLECTION = 'estadisticas_agregadas';
const DEFAULT_CURRENCY = 'COP';
const SCHEMA_VERSION = 1;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const toDateKey = (date: Date): string => {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
};

const toMonthKey = (date: Date): string => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;

const startOfDay = (date: Date): Date => new Date(date.getFullYear(), date.getMonth(), date.getDate());

const endOfDay = (date: Date): Date => {
  const end = startOfDay(date);
  end.setDate(end.getDate() + 1);
  end.setMilliseconds(end.getMilliseconds() - 1);
  return end;
};

const addDays = (date: Date, days: number): Date => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const startOfWeek = (date: Date): Date => {
  const start = startOfDay(date);
  const day = start.getDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  start.setDate(start.getDate() + mondayOffset);
  return start;
};

const endOfWeek = (date: Date): Date => endOfDay(addDays(startOfWeek(date), 6));

const startOfMonth = (date: Date): Date => new Date(date.getFullYear(), date.getMonth(), 1);

const endOfMonth = (date: Date): Date => endOfDay(new Date(date.getFullYear(), date.getMonth() + 1, 0));

const getISOWeekKey = (date: Date): string => {
  const target = startOfDay(date);
  const dayNumber = (target.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNumber + 3);
  const weekYear = target.getFullYear();
  const firstThursday = new Date(weekYear, 0, 4);
  const firstThursdayDayNumber = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstThursdayDayNumber + 3);
  const weekNumber = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000));
  return `${weekYear}-W${pad2(weekNumber)}`;
};

const getReportingPeriods = (referenceDate: Date = new Date()): ReportingPeriodSet => {
  const weekStart = startOfWeek(referenceDate);
  const previousWeekStart = addDays(weekStart, -7);
  const monthStart = startOfMonth(referenceDate);
  const previousMonthDate = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);

  return {
    today: {
      granularity: 'daily',
      key: toDateKey(referenceDate),
      start: startOfDay(referenceDate),
      end: endOfDay(referenceDate),
    },
    thisWeek: {
      granularity: 'weekly',
      key: getISOWeekKey(referenceDate),
      start: weekStart,
      end: endOfWeek(referenceDate),
    },
    previousWeek: {
      granularity: 'weekly',
      key: getISOWeekKey(previousWeekStart),
      start: previousWeekStart,
      end: endOfDay(addDays(previousWeekStart, 6)),
    },
    thisMonth: {
      granularity: 'monthly',
      key: toMonthKey(referenceDate),
      start: monthStart,
      end: endOfMonth(referenceDate),
    },
    previousMonth: {
      granularity: 'monthly',
      key: toMonthKey(previousMonthDate),
      start: startOfMonth(previousMonthDate),
      end: endOfMonth(previousMonthDate),
    },
  };
};

const getAggregateDocId = (granularity: ReportingGranularity, key: string): string => `${granularity}_${key}`;

const toSafeNumber = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

const normalizeDate = (value: FirebaseDateLike, fallback: Date = new Date()): Date => {
  if (!value) return fallback;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? fallback : value;
  if (typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    const parsed = value.toDate();
    return Number.isNaN(parsed.getTime()) ? fallback : parsed;
  }
  const parsed = new Date(value as string | number);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
};

const sanitizeMapKey = (value: string): string => {
  const sanitized = value.trim().replace(/[.#$\/[\]]/g, '_');
  return sanitized.length > 0 ? sanitized : 'unknown';
};

const isCompletedStatus = (status: string | undefined): boolean => status === 'delivered';

const getSaleReportingKeys = (completedAt: Date): HistoricalSaleRecord['reportingKeys'] => ({
  day: toDateKey(completedAt),
  week: getISOWeekKey(completedAt),
  month: toMonthKey(completedAt),
});

const createHistoricalSaleRecord = (order: CompletedOrderInput): HistoricalSaleRecord => {
  const now = new Date();
  const completedAt = normalizeDate(order.completedAt ?? order.updatedAt ?? order.createdAt, now);
  const orderedAt = normalizeDate(order.createdAt, completedAt);
  const items = (order.items ?? []).map((item, index): HistoricalSaleItem => {
    const quantity = Math.max(0, toSafeNumber(item.quantity));
    const price = Math.max(0, toSafeNumber(item.price));
    const name = item.name?.trim() || 'Producto';
    return {
      id: item.id?.trim() || `item_${index}`,
      name,
      price,
      quantity,
      category: item.category,
      salesTotal: price * quantity,
    };
  });
  const saleTotal = Math.max(0, toSafeNumber(order.totalAmount));
  const reportingKeys = getSaleReportingKeys(completedAt);

  return {
    schemaVersion: SCHEMA_VERSION,
    orderId: order.id,
    sourceCollection: 'pedidos',
    customerName: order.customerName?.trim() || 'Cliente',
    customerPhone: order.contact ?? order.customerPhone,
    customerEmail: order.customerEmail,
    deliveryAddress: order.address ?? order.deliveryAddress,
    deliveryType: order.deliveryType ?? order.orderType,
    branch: order.branch,
    notes: order.notes,
    paymentMethod: order.paymentMethod,
    transactionId: order.transactionId,
    status: 'completed',
    currency: order.currency ?? DEFAULT_CURRENCY,
    saleTotal,
    items,
    orderedAt,
    completedAt,
    completedDateKey: reportingKeys.day,
    reportingKeys,
  };
};

const createEmptyAggregate = (definition: PeriodDefinition, currency: string = DEFAULT_CURRENCY): ReportingAggregate => ({
  schemaVersion: SCHEMA_VERSION,
  granularity: definition.granularity,
  periodKey: definition.key,
  periodStart: definition.start,
  periodEnd: definition.end,
  currency,
  salesTotal: 0,
  ordersTotal: 0,
  averageTicket: 0,
  productSales: {},
  branchSales: {},
  dailyBreakdown: {},
  weeklyBreakdown: {},
});

const normalizeProductSales = (value: unknown): Record<string, ProductSalesAggregate> => {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, ProductSalesAggregate> = {};
  Object.entries(value as Record<string, unknown>).forEach(([key, raw]) => {
    if (!raw || typeof raw !== 'object') return;
    const data = raw as Record<string, unknown>;
    result[key] = {
      id: typeof data.id === 'string' ? data.id : key,
      name: typeof data.name === 'string' ? data.name : 'Producto',
      quantity: toSafeNumber(data.quantity),
      salesTotal: toSafeNumber(data.salesTotal),
    };
  });
  return result;
};

const normalizeBranchSales = (value: unknown): Record<string, BranchSalesAggregate> => {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, BranchSalesAggregate> = {};
  Object.entries(value as Record<string, unknown>).forEach(([key, raw]) => {
    if (!raw || typeof raw !== 'object') return;
    const data = raw as Record<string, unknown>;
    result[key] = {
      branch: typeof data.branch === 'string' ? data.branch : key,
      ordersTotal: toSafeNumber(data.ordersTotal),
      salesTotal: toSafeNumber(data.salesTotal),
    };
  });
  return result;
};

const normalizeBreakdown = (value: unknown): Record<string, PeriodBreakdownAggregate> => {
  if (!value || typeof value !== 'object') return {};
  const result: Record<string, PeriodBreakdownAggregate> = {};
  Object.entries(value as Record<string, unknown>).forEach(([key, raw]) => {
    if (!raw || typeof raw !== 'object') return;
    const data = raw as Record<string, unknown>;
    result[key] = {
      periodKey: typeof data.periodKey === 'string' ? data.periodKey : key,
      ordersTotal: toSafeNumber(data.ordersTotal),
      salesTotal: toSafeNumber(data.salesTotal),
    };
  });
  return result;
};

const normalizeAggregateData = (data: DocumentData | undefined, fallback: ReportingAggregate): ReportingAggregate => {
  if (!data) return fallback;
  return {
    ...fallback,
    schemaVersion: toSafeNumber(data.schemaVersion) || SCHEMA_VERSION,
    granularity: data.granularity === 'daily' || data.granularity === 'weekly' || data.granularity === 'monthly'
      ? data.granularity
      : fallback.granularity,
    periodKey: typeof data.periodKey === 'string' ? data.periodKey : fallback.periodKey,
    periodStart: normalizeDate(data.periodStart, fallback.periodStart),
    periodEnd: normalizeDate(data.periodEnd, fallback.periodEnd),
    currency: typeof data.currency === 'string' ? data.currency : fallback.currency,
    salesTotal: toSafeNumber(data.salesTotal),
    ordersTotal: toSafeNumber(data.ordersTotal),
    averageTicket: toSafeNumber(data.averageTicket),
    productSales: normalizeProductSales(data.productSales),
    branchSales: normalizeBranchSales(data.branchSales),
    dailyBreakdown: normalizeBreakdown(data.dailyBreakdown),
    weeklyBreakdown: normalizeBreakdown(data.weeklyBreakdown),
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
};

const mergeProductSales = (
  current: Record<string, ProductSalesAggregate>,
  items: HistoricalSaleItem[],
): Record<string, ProductSalesAggregate> => {
  const next = { ...current };
  items.forEach((item) => {
    const key = sanitizeMapKey(item.id || item.name);
    const existing = next[key] ?? { id: item.id, name: item.name, quantity: 0, salesTotal: 0 };
    next[key] = {
      id: existing.id || item.id,
      name: existing.name || item.name,
      quantity: existing.quantity + item.quantity,
      salesTotal: existing.salesTotal + item.salesTotal,
    };
  });
  return next;
};

const mergeBranchSales = (
  current: Record<string, BranchSalesAggregate>,
  sale: HistoricalSaleRecord,
): Record<string, BranchSalesAggregate> => {
  const branch = sale.branch?.trim() || 'sin_sucursal';
  const key = sanitizeMapKey(branch);
  const existing = current[key] ?? { branch, ordersTotal: 0, salesTotal: 0 };
  return {
    ...current,
    [key]: {
      branch: existing.branch,
      ordersTotal: existing.ordersTotal + 1,
      salesTotal: existing.salesTotal + sale.saleTotal,
    },
  };
};

const mergeBreakdown = (
  current: Record<string, PeriodBreakdownAggregate>,
  periodKey: string,
  saleTotal: number,
): Record<string, PeriodBreakdownAggregate> => {
  const existing = current[periodKey] ?? { periodKey, ordersTotal: 0, salesTotal: 0 };
  return {
    ...current,
    [periodKey]: {
      periodKey,
      ordersTotal: existing.ordersTotal + 1,
      salesTotal: existing.salesTotal + saleTotal,
    },
  };
};

const applySaleToAggregate = (
  current: ReportingAggregate,
  sale: HistoricalSaleRecord,
): ReportingAggregate => {
  const salesTotal = current.salesTotal + sale.saleTotal;
  const ordersTotal = current.ordersTotal + 1;
  return {
    ...current,
    currency: sale.currency || current.currency,
    salesTotal,
    ordersTotal,
    averageTicket: ordersTotal > 0 ? salesTotal / ordersTotal : 0,
    productSales: mergeProductSales(current.productSales, sale.items),
    branchSales: mergeBranchSales(current.branchSales, sale),
    dailyBreakdown: current.granularity === 'weekly' || current.granularity === 'monthly'
      ? mergeBreakdown(current.dailyBreakdown, sale.reportingKeys.day, sale.saleTotal)
      : current.dailyBreakdown,
    weeklyBreakdown: current.granularity === 'monthly'
      ? mergeBreakdown(current.weeklyBreakdown, sale.reportingKeys.week, sale.saleTotal)
      : current.weeklyBreakdown,
  };
};

const buildAggregateWriteData = (aggregate: ReportingAggregate, exists: boolean): Record<string, unknown> => ({
  schemaVersion: SCHEMA_VERSION,
  granularity: aggregate.granularity,
  periodKey: aggregate.periodKey,
  periodStart: aggregate.periodStart,
  periodEnd: aggregate.periodEnd,
  currency: aggregate.currency,
  salesTotal: aggregate.salesTotal,
  ordersTotal: aggregate.ordersTotal,
  averageTicket: aggregate.averageTicket,
  productSales: aggregate.productSales,
  branchSales: aggregate.branchSales,
  dailyBreakdown: aggregate.dailyBreakdown,
  weeklyBreakdown: aggregate.weeklyBreakdown,
  createdAt: exists ? aggregate.createdAt ?? serverTimestamp() : serverTimestamp(),
  updatedAt: serverTimestamp(),
});

const buildStatsFromAggregates = (
  today: ReportingAggregate,
  thisWeek: ReportingAggregate,
  thisMonth: ReportingAggregate,
  previousWeek: ReportingAggregate,
  previousMonth: ReportingAggregate,
): ReportingStats => ({
  today,
  thisWeek,
  thisMonth,
  previousWeek,
  previousMonth,
  weeklyGrowth: previousWeek.salesTotal > 0 ? ((thisWeek.salesTotal - previousWeek.salesTotal) / previousWeek.salesTotal) * 100 : 0,
  monthlyGrowth: previousMonth.salesTotal > 0 ? ((thisMonth.salesTotal - previousMonth.salesTotal) / previousMonth.salesTotal) * 100 : 0,
});

/**
 * Permanently stores a completed order as a historical sale and updates period aggregates atomically.
 */
export const saveCompletedOrderHistoricalSale = async (
  database: Firestore | null,
  order: CompletedOrderInput,
): Promise<void> => {
  if (!database || !order.id || !isCompletedStatus(order.status)) return;

  const sale = createHistoricalSaleRecord(order);
  const periods: PeriodDefinition[] = [
    {
      granularity: 'daily',
      key: sale.reportingKeys.day,
      start: startOfDay(sale.completedAt),
      end: endOfDay(sale.completedAt),
    },
    {
      granularity: 'weekly',
      key: sale.reportingKeys.week,
      start: startOfWeek(sale.completedAt),
      end: endOfWeek(sale.completedAt),
    },
    {
      granularity: 'monthly',
      key: sale.reportingKeys.month,
      start: startOfMonth(sale.completedAt),
      end: endOfMonth(sale.completedAt),
    },
  ];

  const saleRef = doc(database, SALES_HISTORY_COLLECTION, sanitizeMapKey(sale.orderId));
  const aggregateRefs = periods.map((period) => ({
    definition: period,
    ref: doc(database, REPORTING_AGGREGATES_COLLECTION, getAggregateDocId(period.granularity, period.key)),
  }));

  await runTransaction(database, async (transaction) => {
    const saleSnapshot = await transaction.get(saleRef);
    const aggregateSnapshots: DocumentSnapshot<DocumentData>[] = [];

    for (const aggregateRef of aggregateRefs) {
      aggregateSnapshots.push(await transaction.get(aggregateRef.ref));
    }

    if (saleSnapshot.exists()) return;

    transaction.set(saleRef, {
      ...sale,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    aggregateRefs.forEach((aggregateRef, index) => {
      const snapshot = aggregateSnapshots[index];
      const current = normalizeAggregateData(snapshot.data(), createEmptyAggregate(aggregateRef.definition, sale.currency));
      const next = applySaleToAggregate(current, sale);
      transaction.set(aggregateRef.ref, buildAggregateWriteData(next, snapshot.exists()), { merge: true });
    });
  });
};

/**
 * Subscribes to current reporting aggregate documents so statistics update in real time.
 */
export const subscribeToReportingStats = (
  database: Firestore,
  onChange: (stats: ReportingStats) => void,
  onError?: (error: Error) => void,
  referenceDate: Date = new Date(),
): Unsubscribe => {
  const periods = getReportingPeriods(referenceDate);
  type Slot = keyof ReportingPeriodSet;

  let slots: Record<Slot, ReportingAggregate> = {
    today: createEmptyAggregate(periods.today),
    thisWeek: createEmptyAggregate(periods.thisWeek),
    previousWeek: createEmptyAggregate(periods.previousWeek),
    thisMonth: createEmptyAggregate(periods.thisMonth),
    previousMonth: createEmptyAggregate(periods.previousMonth),
  };

  const publish = (): void => {
    onChange(buildStatsFromAggregates(
      slots.today,
      slots.thisWeek,
      slots.thisMonth,
      slots.previousWeek,
      slots.previousMonth,
    ));
  };

  publish();

  const definitions: { slot: Slot; definition: PeriodDefinition }[] = [
    { slot: 'today', definition: periods.today },
    { slot: 'thisWeek', definition: periods.thisWeek },
    { slot: 'previousWeek', definition: periods.previousWeek },
    { slot: 'thisMonth', definition: periods.thisMonth },
    { slot: 'previousMonth', definition: periods.previousMonth },
  ];

  const unsubscribers = definitions.map(({ slot, definition }) => {
    const ref = doc(database, REPORTING_AGGREGATES_COLLECTION, getAggregateDocId(definition.granularity, definition.key));
    return onSnapshot(
      ref,
      (snapshot) => {
        slots = {
          ...slots,
          [slot]: normalizeAggregateData(snapshot.data(), createEmptyAggregate(definition)),
        };
        publish();
      },
      (error) => {
        if (onError) onError(error);
      },
    );
  });

  return () => {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
  };
};

/**
 * Calculates the same reporting shape locally for Firebase-offline fallback and tests.
 */
export const calculateReportingStatsFromOrders = (
  orders: CompletedOrderInput[],
  referenceDate: Date = new Date(),
): ReportingStats => {
  const periods = getReportingPeriods(referenceDate);
  const initial = {
    today: createEmptyAggregate(periods.today),
    thisWeek: createEmptyAggregate(periods.thisWeek),
    previousWeek: createEmptyAggregate(periods.previousWeek),
    thisMonth: createEmptyAggregate(periods.thisMonth),
    previousMonth: createEmptyAggregate(periods.previousMonth),
  };

  const next = orders.reduce((acc, order) => {
    if (!isCompletedStatus(order.status)) return acc;
    const sale = createHistoricalSaleRecord(order);
    const completedAt = sale.completedAt.getTime();

    if (completedAt >= periods.today.start.getTime() && completedAt <= periods.today.end.getTime()) {
      acc.today = applySaleToAggregate(acc.today, sale);
    }
    if (completedAt >= periods.thisWeek.start.getTime() && completedAt <= periods.thisWeek.end.getTime()) {
      acc.thisWeek = applySaleToAggregate(acc.thisWeek, sale);
    }
    if (completedAt >= periods.previousWeek.start.getTime() && completedAt <= periods.previousWeek.end.getTime()) {
      acc.previousWeek = applySaleToAggregate(acc.previousWeek, sale);
    }
    if (completedAt >= periods.thisMonth.start.getTime() && completedAt <= periods.thisMonth.end.getTime()) {
      acc.thisMonth = applySaleToAggregate(acc.thisMonth, sale);
    }
    if (completedAt >= periods.previousMonth.start.getTime() && completedAt <= periods.previousMonth.end.getTime()) {
      acc.previousMonth = applySaleToAggregate(acc.previousMonth, sale);
    }

    return acc;
  }, initial);

  return buildStatsFromAggregates(next.today, next.thisWeek, next.thisMonth, next.previousWeek, next.previousMonth);
};

export const getTopProductsFromAggregate = (aggregate: ReportingAggregate, limit: number = 5): { name: string; quantity: number; revenue: number }[] => {
  return Object.values(aggregate.productSales)
    .map((product) => ({ name: product.name, quantity: product.quantity, revenue: product.salesTotal }))
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, limit);
};

export const getBestDayNameFromAggregate = (aggregate: ReportingAggregate): string => {
  const bestDay = Object.values(aggregate.dailyBreakdown).sort((a, b) => b.salesTotal - a.salesTotal)[0];
  if (!bestDay) return 'N/A';
  const [year, month, day] = bestDay.periodKey.split('-').map(Number);
  if (!year || !month || !day) return 'N/A';
  return new Date(year, month - 1, day).toLocaleDateString('es-ES', { weekday: 'long' });
};
