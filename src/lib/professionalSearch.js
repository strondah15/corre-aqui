const ignored = new Set(['a', 'as', 'o', 'os', 'de', 'da', 'das', 'do', 'dos', 'em', 'no', 'na', 'com', 'para', 'e', 'um', 'uma'])
const related = [
  ['faxina', 'limpeza', 'diarista'],
  ['eletricista', 'eletrica', 'eletrico'],
  ['conserto', 'reparo', 'manutencao'],
  ['hidraulica', 'encanador', 'encanamento'],
  ['pintura', 'pintor'],
  ['informatica', 'computador', 'tecnologia'],
  ['frete', 'carreto', 'mudanca'],
  ['climatizacao', 'condicionado'],
]
const synonyms = new Map(related.flatMap((group) => group.map((word) => [word, group])))
const pluralEndings = new Map([['oes', 'ao'], ['aes', 'ao'], ['ais', 'al'], ['eis', 'el'], ['ois', 'ol'], ['uis', 'ul']])

export function professionalSearchWords(value) {
  return String(value || '').slice(0, 900).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter((word) => word && !ignored.has(word))
}

export function normalizeProfessionalSearch(value) {
  return [...new Set(professionalSearchWords(value))].slice(0, 8)
}

function singular(word) {
  if (word.length < 5) return word
  if (pluralEndings.has(word.slice(-3))) return word.slice(0, -3) + pluralEndings.get(word.slice(-3))
  return word.endsWith('s') ? word.slice(0, -1) : word
}

export function professionalSearchCandidateKeys(word, includeSynonyms = false) {
  const stem = singular(word)
  const keys = ['w/' + stem]
  if (word.length >= 3) keys.push('p/' + word.slice(0, 3))
  if (includeSynonyms) for (const synonym of synonyms.get(stem) || []) keys.push('w/' + synonym)
  if (stem.length >= 4 && stem.length <= 81) {
    keys.push('d/' + stem)
    for (let i = 0; i < stem.length; i++) keys.push('d/' + stem.slice(0, i) + stem.slice(i + 1))
  }
  return [...new Set(keys)]
}

function oneEditAway(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false
  let first = 0
  while (first < a.length && a[first] === b[first]) first++
  if (a.length === b.length) {
    return a.slice(first + 1) === b.slice(first + 1)
      || (a[first] === b[first + 1] && a[first + 1] === b[first] && a.slice(first + 2) === b.slice(first + 2))
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a]
  return long.slice(first + 1) === short.slice(first)
}

export function professionalSearchWordScore(needle, word) {
  if (needle === word) return 5
  const root = singular(needle)
  const candidate = singular(word)
  if (root === candidate) return 4
  if (synonyms.get(root)?.includes(candidate)) return 3
  if (needle.length >= 3 && word.startsWith(needle)) return 2
  return root.length >= 4 && candidate.length >= 4 && oneEditAway(root, candidate) ? 1 : 0
}

export function scoreProfessionalSearch(terms, fields) {
  if (!terms.length) return 0
  const indexed = fields.flatMap(([value, weight]) => professionalSearchWords(value).map((word) => [word, weight]))
  let score = 0
  for (const term of terms) {
    const best = indexed.reduce((result, [word, weight]) => {
      const match = professionalSearchWordScore(term, word)
      return match ? Math.max(result, match * 10 + weight) : result
    }, 0)
    if (!best) return null
    score += best
  }
  return score
}

export const PROFESSIONAL_SEARCH_GROUPS = [
  ['in_area', 'Atendem sua região'],
  ['remote', 'Atendimento remoto'],
  ['outside', 'Fora da área de atendimento'],
  ['unconfirmed', 'Área ainda não confirmada'],
]

export function sortProfessionalSearchResults(a, b) {
  if (Number.isSafeInteger(a.rank) && Number.isSafeInteger(b.rank)) return a.rank - b.rank
  const group = (row) => PROFESSIONAL_SEARCH_GROUPS.findIndex(([key]) => key === row.group)
  return group(a) - group(b) || b.score - a.score || Number(b.online) - Number(a.online) || a.uid.localeCompare(b.uid)
}
