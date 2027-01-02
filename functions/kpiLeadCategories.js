'use strict'

const { EUROPE_CODES, isEuropeanCountry, leadCategories } = require('../shared/kpiRules.cjs')

function resolveKpiCategories(countryCode, products) {
  return leadCategories({ country: countryCode, products })
}

module.exports = {
  EUROPE_CODES,
  isEuropeanCountry,
  leadCategories,
  resolveKpiCategories,
}
