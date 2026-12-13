import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createProjectionReader, NeonRequestError } from './neon'
import {
  adminBoardReplica,
  parseRoleProjection,
  readRoleReplica,
  replicaScope,
  type RoleReplica,
  writeRoleReplica,
} from './roleReplica'
import { subscribeWorkspaceChanges } from './syncStream'

function roleProjectionReader<T>(definition: RoleReplica<T>) {
  return createProjectionReader((value, id: string | undefined) => {
    if (definition.matches && !id) throw new NeonRequestError(403)
    return parseRoleProjection(definition, value, id ?? '')
  })
}

export function useRoleReplica<T>(
  definition: RoleReplica<T>,
  userId: string,
  accountId?: string,
  enabled = true,
) {
  const generation = replicaScope(definition, userId)?.generation
  const [snapshot, setSnapshot] = useState<{
    userId: string
    generation: string | undefined
    data: T
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const activeRefresh = useRef<(() => Promise<void>) | null>(null)
  const refresh = useCallback(() => activeRefresh.current?.(), [])

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let confirmed = false
    let current: { data: T } | undefined
    let copyingOrSaved: { data: T } | undefined
    let flight: Promise<void> | null = null
    let trailing = false
    const stillCurrent = () =>
      !disposed && generation === replicaScope(definition, userId)?.generation
    const initializeReader = () => roleProjectionReader(definition)
    const read = definition.projectionReader?.(initializeReader) ?? initializeReader()
    if (generation)
      void readRoleReplica(definition, userId, generation)
        .then((data) => {
          if (data && !confirmed && stillCurrent()) setSnapshot({ userId, generation, data })
        })
        .catch(() => {})
    async function pull() {
      do {
        trailing = false
        try {
          const id = replicaScope(definition, userId)?.account.id ?? accountId
          const data = await read(definition.path, userId, id)
          if (!stillCurrent()) return
          confirmed = true
          if (!current || !Object.is(current.data, data)) {
            current = { data }
            setSnapshot({ userId, generation, data })
          }
          setError('')
          if (generation && copyingOrSaved !== current) {
            const copy = current
            // An unchanged response must retry an interrupted offline copy.
            copyingOrSaved = copy
            void writeRoleReplica(definition, userId, generation, data).catch(() => {
              if (copyingOrSaved === copy) copyingOrSaved = undefined
            })
          }
        } catch (cause) {
          if (!stillCurrent()) return
          if (cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)) {
            confirmed = true
            current = undefined
            copyingOrSaved = undefined
            setSnapshot(null)
          }
          setError(cause instanceof Error ? cause.message : new NeonRequestError(500).message)
        } finally {
          if (stillCurrent()) setLoading(false)
        }
      } while (trailing && stillCurrent())
    }
    function schedule() {
      if (flight) {
        trailing = true
        return flight
      }
      flight = pull().finally(() => {
        flight = null
      })
      return flight
    }
    activeRefresh.current = schedule
    const unsubscribe = subscribeWorkspaceChanges(userId, schedule, {
      skipLedger: definition.path === adminBoardReplica.path,
    })
    return () => {
      disposed = true
      activeRefresh.current = null
      unsubscribe()
    }
  }, [accountId, definition, enabled, generation, userId])

  const data =
    snapshot?.userId === userId && snapshot.generation === generation ? snapshot.data : null
  return { data, error, loading, refresh }
}

type AdminBoardReplica = ReturnType<
  typeof useRoleReplica<ReturnType<typeof adminBoardReplica.schema.parse>>
>
const AdminReplicaContext = createContext<AdminBoardReplica | null>(null)

export function AdminReplicaProvider({
  userId,
  enabled = true,
  children,
}: {
  userId: string
  enabled?: boolean
  children: ReactNode
}) {
  const board = useRoleReplica(adminBoardReplica, userId, undefined, enabled)
  return createElement(AdminReplicaContext.Provider, { value: board }, children)
}

export function useAdminBoardReplica() {
  const board = useContext(AdminReplicaContext)
  if (!board) throw new Error('AdminReplicaProvider is required for the admin board.')
  return board
}
