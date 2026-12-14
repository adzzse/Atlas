'use strict'

const { normalizeTagText } = require('./tagTokens')

const EXCLUSION_FILTERS = {
  tag: 'excludedTags',
  engine: 'excludedEngines',
  category: 'excludedCategories',
  status: 'excludedStatuses',
}

// Match the tag token normalization and SQLite's ASCII-only NOCASE comparison.
const ruleKey = ({ type, value }) => type === 'tag'
  ? normalizeTagText(value).trim()
  : value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

// Rules may be edited on disk as well as sent from Settings.
const normalizeBrowseBlacklistRule = (rule) => {
  const type = rule?.type
  const value = typeof rule?.value === 'string' ? rule.value.trim() : ''
  if (typeof type !== 'string' || !Object.hasOwn(EXCLUSION_FILTERS, type) || !ruleKey({ type, value })) return null
  return { type, value }
}

// A JSON string in the INI keeps each value intact, including punctuation.
const readBrowseBlacklistRules = (config) => {
  try {
    const rules = JSON.parse(config?.BrowseBlacklist?.rules ?? '[]')
    return Array.isArray(rules) ? rules.map(normalizeBrowseBlacklistRule).filter(Boolean) : []
  } catch {
    return []
  }
}

// Apply a single edit against the latest config so separate writes compose.
const editBrowseBlacklistRules = (rules, rule, action) => {
  const sameRule = (entry) => entry.type === rule.type && ruleKey(entry) === ruleKey(rule)
  if (action === 'remove') {
    const remaining = rules.filter((entry) => !sameRule(entry))
    return remaining.length === rules.length ? rules : remaining
  }
  return rules.some(sameRule) ? rules : [...rules, rule]
}

// Layer the rules onto the Browse request after the renderer has normalized its
// temporary filters, so selecting a blocked value cannot cancel its exclusion.
const withBrowseBlacklistRules = (filters, rules) => {
  const combined = { ...filters }
  for (const rule of rules) {
    const key = EXCLUSION_FILTERS[rule.type]
    const values = combined[key]
    combined[key] = [...(Array.isArray(values) ? values : [values]), rule.value]
  }
  return combined
}

module.exports = {
  normalizeBrowseBlacklistRule,
  readBrowseBlacklistRules,
  editBrowseBlacklistRules,
  withBrowseBlacklistRules,
}
