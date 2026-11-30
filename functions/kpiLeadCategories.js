/** Европейские коды как в src/constants/leadProducts.ts. */
const EUROPE_CODES = new Set([
  'DE',
  'FR',
  'IT',
  'ES',
  'PL',
  'NL',
  'BE',
  'AT',
  'CH',
  'GB',
  'CZ',
  'SE',
  'NO',
  'FI',
  'DK',
  'PT',
  'GR',
  'RO',
  'HU',
  'BG',
  'HR',
  'SK',
  'SI',
  'LT',
  'LV',
  'EE',
  'IE',
  'OTHER_EU',
])

function isEuropeanCountry(countryCode) {
  return EUROPE_CODES.has(String(countryCode || ''))
}

function resolveKpiCategories(countryCode, products) {
  if (isEuropeanCountry(countryCode)) return ['europe']
  const list = Array.isArray(products) ? products : []
  const cats = []
  if (list.includes('fabric')) cats.push('fabric')
  if (list.includes('finished')) cats.push('finished')
  return cats
}

function leadCategories(client) {
  const country = client?.country || ''
  if (isEuropeanCountry(country)) return ['europe']
  const fromProducts = resolveKpiCategories(country, client?.products)
  if (fromProducts.length) return fromProducts
  const fromCats = (Array.isArray(client?.categories) ? client.categories : []).filter(
    (c) => c === 'fabric' || c === 'finished',
  )
  if (fromCats.length) return fromCats
  if (client?.category === 'fabric' || client?.category === 'finished') return [client.category]
  return ['fabric']
}

module.exports = {
  EUROPE_CODES,
  isEuropeanCountry,
  leadCategories,
  resolveKpiCategories,
}
