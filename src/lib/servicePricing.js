export const SERVICE_PRICE_MODES = Object.freeze({
  fixo: 'Valor fixo',
  a_partir_de: 'A partir de',
  estimado: 'Valor estimado',
  sob_orcamento: 'A definir / Sob orçamento',
})

export const MAX_SERVICE_PRICE_CENTS = 99_999_999

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function isServicePriceMode(value) {
  return typeof value === 'string' && Object.hasOwn(SERVICE_PRICE_MODES, value)
}

export function isServicePriceCents(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_SERVICE_PRICE_CENTS
}

export function parseServicePriceCents(value, { maxCents = MAX_SERVICE_PRICE_CENTS } = {}) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const input = String(value).trim().replace(/^R\$\s*/i, '')
  if (!input || input.length > 20) return null

  const standard = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(input)
  const grouped = typeof value === 'string'
    ? /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(input)
    : null
  const match = standard || grouped
  if (!match) return null

  const cents = Number(match[1].replaceAll('.', '') + (match[2] || '').padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 && cents <= maxCents ? cents : null
}

export function formatServicePriceCents(cents) {
  return brl.format(cents / 100)
}

export function servicePriceLabel(mode, cents) {
  if (!isServicePriceMode(mode)) return ''
  if (mode === 'sob_orcamento') return 'Sob orçamento'
  if (!isServicePriceCents(cents)) return ''
  const price = formatServicePriceCents(cents)
  if (mode === 'a_partir_de') return `A partir de ${price}`
  if (mode === 'estimado') return `Estimado em ${price}`
  return price
}
