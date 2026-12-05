import { useMemo } from 'react'
import { Globe } from 'lucide-react'
import { Dropdown, type DropdownOption } from '../Dropdown'

const ALL_TZ = (() => {
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const intl = Intl as typeof Intl & { supportedValuesOf?: (k: string) => string[] }
  const list =
    typeof intl.supportedValuesOf === 'function'
      ? intl.supportedValuesOf('timeZone')
      : [fallback]
  return list.includes(fallback) ? list : [fallback, ...list]
})()

const _offsetCache = new Map<string, string>()

function getOffset(tz: string): string {
  if (_offsetCache.has(tz)) return _offsetCache.get(tz)!
  try {
    const str = new Intl.DateTimeFormat('en', {
      timeZone: tz,
      timeZoneName: 'shortOffset',
    }).format(new Date())
    const m = str.match(/GMT([+-]\d+(?::\d+)?|0)/i)
    const v = m ? `UTC${m[1] === '0' ? '+0' : m[1]}` : 'UTC'
    _offsetCache.set(tz, v)
    return v
  } catch {
    _offsetCache.set(tz, 'UTC')
    return 'UTC'
  }
}

interface Props {
  value: string
  onChange: (v: string) => void
  ariaLabel?: string
}

/** Searchable IANA timezone selector backed by the shared Dropdown component. */
export function TimezoneSelect({ value, onChange, ariaLabel = 'Timezone' }: Props) {
  const options = useMemo<DropdownOption<string>[]>(() => {
    const tzList = value && !ALL_TZ.includes(value) ? [value, ...ALL_TZ] : ALL_TZ
    return tzList.map((tz) => {
      const offset = getOffset(tz)
      const label = tz.replace(/_/g, ' ')
      return {
        value: tz,
        label,
        meta: offset,
        searchText: `${tz} ${label} ${offset}`,
      }
    })
  }, [value])

  return (
    <Dropdown<string>
      value={value}
      options={options}
      onChange={onChange}
      ariaLabel={ariaLabel}
      searchable
      searchLabel="Search timezone"
      icon={<Globe size={13} className="st-nav-icon" aria-hidden="true" />}
    />
  )
}
