export interface RefOption {
  value: string
  label: string
}

/** Причины отказа (справочник для отчёта). */
export const REJECT_REASONS: RefOption[] = [
  { value: 'price', label: 'Цена' },
  { value: 'terms', label: 'Сроки' },
  { value: 'moq', label: 'MOQ' },
  { value: 'quality', label: 'Качество' },
  { value: 'no_reply', label: 'Нет ответа' },
  { value: 'other', label: 'Другое' },
]

export const SALES_STATUSES: RefOption[] = [
  { value: 'in_work', label: 'В работе' },
  { value: 'order', label: 'Заказ' },
  { value: 'refused', label: 'Отказ' },
]

export const SALES_CURRENCIES: RefOption[] = [
  { value: 'USD', label: 'USD' },
  { value: 'UZS', label: 'UZS (сум)' },
  { value: 'EUR', label: 'EUR' },
  { value: 'RUB', label: 'RUB' },
]

export const EXPECTED_UNITS: RefOption[] = [
  { value: 'm', label: 'м' },
  { value: 'kg', label: 'кг' },
  { value: 'pcs', label: 'шт' },
  { value: 'set', label: 'комплект' },
  { value: 'ton', label: 'т' },
]

/**
 * Приблизительный курс к USD. Нужен только чтобы отсортировать топ-10 по ожидаемой сумме;
 * в самих листах суммы остаются в своей валюте. UZS — как в KPI (12 500).
 */
export const USD_RATES: Record<string, number> = {
  USD: 1,
  EUR: 1.1,
  UZS: 1 / 12_500,
  RUB: 1 / 90,
}

/** Коды стран СНГ для раздела «География». */
export const CIS_COUNTRY_CODES = ['KZ', 'KG', 'TJ', 'TM', 'AZ', 'AM', 'BY', 'MD']

export const REGION_ORDER = ['Россия', 'СНГ', 'Европа', 'Узбекистан', 'Другое'] as const

export function optionLabel(list: RefOption[], value: string | null | undefined): string {
  if (!value) return ''
  return list.find((o) => o.value === value)?.label || value
}
