import { useState, useEffect } from 'react'

const SOURCE_LABELS = {
  f95: 'F95Zone',
  lewdcorner: 'LewdCorner',
  steam: 'Steam',
  gog: 'GOG',
  atlas: 'Atlas',
}

const RULE_TYPES = {
  tag: { label: 'Tag', options: 'tags' },
  engine: { label: 'Engine', options: 'engines' },
  category: { label: 'Category', options: 'categories' },
  status: { label: 'Status', options: 'statuses' },
}

// Rules have no game identity and can be removed even after all matches disappear.
const BrowseBlacklistRules = () => {
  const [rules, setRules] = useState(null)
  const [options, setOptions] = useState({})
  const [type, setType] = useState('tag')
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    window.electronAPI.getBrowseBlacklistRules()
      .then(setRules)
      .catch(() => setError('Could not load Browse blacklist rules.'))
    window.electronAPI.getUniqueFilterOptions()
      .then(setOptions)
      .catch((err) => console.error('Could not load Browse filter suggestions:', err))
  }, [])

  // Use the returned rules so the list reflects what was saved to disk.
  const editRule = async (action, rule) => {
    setSaving(true)
    setError('')
    try {
      setRules(await window.electronAPI.editBrowseBlacklistRule({ action, ...rule }))
      if (action === 'add') setValue('')
    } catch (err) {
      console.error('Could not update Browse blacklist rules:', err)
      setError(action === 'add' ? 'Could not add the rule.' : 'Could not remove the rule.')
    } finally {
      setSaving(false)
    }
  }

  const suggestions = (options[RULE_TYPES[type].options] || []).filter(Boolean)
  return (
    <section className="mb-6 pb-5 border-b border-border">
      <h3 className="font-semibold mb-2">Browse rules</h3>
      <p className="text-sm mb-3">Hide games that match any of these rules in Browse. They still appear in Wishlist and Library.</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!saving && rules && value.trim()) editRule('add', { type, value: value.trim() })
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Rule type
          <select
            value={type}
            onChange={(event) => { setType(event.target.value); setValue('') }}
            disabled={saving}
            className="bg-secondary border border-border p-2 rounded"
          >
            {Object.entries(RULE_TYPES).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm">
          {RULE_TYPES[type].label}
          <input
            type="text"
            list="browse-blacklist-suggestions"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={saving}
            className="bg-secondary border border-border p-2 rounded"
          />
        </label>
        <datalist id="browse-blacklist-suggestions">
          {suggestions.map((suggestion) => <option key={suggestion} value={suggestion} />)}
        </datalist>
        <button
          type="submit"
          disabled={saving || !rules || !value.trim()}
          className="bg-secondary border border-border px-3 py-2 text-sm rounded hover:bg-primary disabled:opacity-60"
        >
          Add rule
        </button>
      </form>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {rules?.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {rules.map((rule) => (
            <li key={JSON.stringify(rule)} className="flex items-center justify-between gap-2 p-2 bg-primary border border-border rounded">
              <div className="min-w-0 break-words">
                <span className="mr-2 text-xs opacity-70">{RULE_TYPES[rule.type].label}</span>
                <span>{rule.value}</span>
              </div>
              <button
                type="button"
                aria-label={`Remove ${RULE_TYPES[rule.type].label} rule for ${rule.value}`}
                onClick={() => editRule('remove', rule)}
                disabled={saving}
                className="p-1 bg-danger text-text rounded hover:bg-dangerHover shrink-0 disabled:opacity-60"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : rules && <p className="mt-3 text-sm">No Browse rules.</p>}
    </section>
  )
}

// blacklisted_at is stored in seconds, like the wishlist's flagged_at.
const formatBlacklistedAt = (seconds) => {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  return new Date(value * 1000).toLocaleDateString()
}

// The only place a blacklisted title can be seen again, so it is also the only
// way to undo one: Browse no longer shows the title to un-blacklist it from.
const BlacklistSettings = () => {
  const [entries, setEntries] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [removingKey, setRemovingKey] = useState('')

  // Re-read rather than patch local state: blacklisting from the main window
  // while this window is open adds rows this list never saw being written.
  const reload = async () => {
    try {
      setEntries((await window.electronAPI.getBlacklistEntries?.()) || [])
    } catch (err) {
      console.error('Error loading blacklist:', err)
    } finally {
      setLoaded(true)
    }
  }

  useEffect(() => {
    reload()
    const off = window.electronAPI.onBlacklistUpdated?.(() => { reload() })
    return () => { if (typeof off === 'function') off() }
  }, [])

  // The row goes straight back to the main process: removeBlacklistEntry keys
  // on the stored identity_key, which the row already carries.
  const handleRemove = async (entry) => {
    setRemovingKey(entry.identity_key)
    try {
      await window.electronAPI.removeBlacklistEntry(entry)
      await reload()
    } catch (err) {
      console.error('Error removing blacklist entry:', err)
      alert('Failed to remove this game from the blacklist.')
    } finally {
      setRemovingKey('')
    }
  }

  return (
    <div className="p-5 text-text">
      <h2 className="text-xl font-bold mb-2 text-aliceblue">Blacklist</h2>
      <BrowseBlacklistRules />
      <h3 className="font-semibold mb-2">Blacklisted games</h3>
      <p className="text-sm text-text mb-4">
        Games you blacklisted are hidden from Browse. Remove one to show it in Browse again.
      </p>
      {loaded && entries.length === 0 ? (
        <p className="text-text">No blacklisted games.</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => {
            const details = [
              entry.creator,
              SOURCE_LABELS[entry.source] || entry.source,
              formatBlacklistedAt(entry.blacklisted_at),
            ].filter(Boolean).join(' · ')
            const removing = removingKey === entry.identity_key
            return (
              <li
                key={entry.identity_key}
                className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 p-2 bg-primary border border-border rounded"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {entry.banner_url && (
                    <img
                      src={entry.banner_url}
                      alt=""
                      className="w-16 h-9 object-cover rounded shrink-0"
                      // A dead remote banner is common for old threads; an
                      // empty slot reads better than the broken-image glyph.
                      onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                    />
                  )}
                  <div className="min-w-0 break-words">
                    <div className="font-medium">{entry.title}</div>
                    {details && <div className="text-[11px] opacity-70">{details}</div>}
                  </div>
                </div>
                <button
                  onClick={() => handleRemove(entry)}
                  disabled={removing}
                  className="p-1 bg-danger text-text rounded hover:bg-dangerHover shrink-0 self-start sm:self-auto disabled:opacity-60"
                >
                  {removing ? 'Removing…' : 'Remove'}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default BlacklistSettings
