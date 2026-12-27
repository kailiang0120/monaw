import { useEffect, useState } from 'react'
import { fetchSettings } from '../lib/api/settings'

export interface SkillCommand {
  command: string
  label: string
  description: string
  /** The name the agent knows this skill by. */
  skill: string
}

/** The built-in skills a user would ask for by name. Monaw uses the others (files, shell, memory…) by itself. */
const LISTED_BUILT_IN = ['browser-use', 'computer-use', 'skill-creator']

/** The enabled skills worth choosing, read again on each opening so a new or disabled one shows at once. */
export function useSkillCommands(open: boolean) {
  const [commands, setCommands] = useState<SkillCommand[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    fetchSettings(controller.signal).then(({ available_skills }) => {
      if (controller.signal.aborted) return
      const enabled = available_skills.filter((skill) => skill.enabled)
      // The user's own skills first. `hidden` marks the built-in ones.
      setCommands([...enabled.filter((skill) => !skill.hidden), ...enabled.filter((skill) => skill.hidden && LISTED_BUILT_IN.includes(skill.name))].map((skill) => ({
        command: `/${skill.name}`, label: skill.display_name || skill.name, description: skill.summary, skill: skill.name,
      })))
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not load skills. Try again.')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [open, refresh])

  return { commands, loading, error, retry: () => setRefresh((current) => current + 1) }
}
