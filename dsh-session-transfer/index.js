/**
 * Host half of dsh-session-transfer.
 *
 * A Session belongs to the workspace matching the cwd recorded in its durable
 * header. This plugin copies a Session's validated event log into a fresh
 * Session whose header points at another workspace, preserves seeded
 * inheritance when present, then attaches that Session to the target
 * workspace. "Move" additionally archives the source Session; DSH has no
 * delete API, so the source's history remains in storage.
 *
 * The Host fails closed: the route requires the normal browser-session
 * authentication, refuses sessions with running work, and never overwrites an
 * existing Session.
 * @module dsh-session-transfer
 */

import { randomUUID } from 'node:crypto'
import { ensureProjectionCache, isSessionTitleMismatch, repairAllSessionTitles, repairSessionTitles } from './repair.js'
import { verifyTransferTemplate } from './verify.js'

/** Exact POST route under /api owned by this plugin. */
const ROUTE = '/api/session-transfer/run'
const ACTION_WORKSPACES = 'workspaces'
const ACTION_TRANSFER = 'transfer'
const ACTION_REPAIR = 'repair-titles'
const MODE_COPY = 'copy'
const MODE_MOVE = 'move'
const APPEND_BATCH_SIZE = 200

/** Services the Host half needs. */
export const inject = [
  'connection',
  'sessionPersistence',
  'sessionQuery',
  'workspaceRegistry',
  'sessions',
  'sessionData',
  'sessionProjectionCache',
]

/**
 * Mount the host route.
 * @param ctx - Host plugin context.
 * @returns nothing; registration is an effect owned by the plugin fiber.
 */
export function apply(ctx) {
  /** One transfer at a time; read-only workspace listing is not blocked. */
  let busy = false

  const handler = async (request) => {
    if (request.method !== 'POST') return json(errorEnvelope('method', 'POST only'), 405)
    let body
    try {
      body = await request.json()
    } catch {
      return json(errorEnvelope('invalid-request', 'The request body is not JSON.'), 400)
    }
    if (body?.action === ACTION_WORKSPACES) {
      return json(await listWorkspaces(ctx, body))
    }
    if (body?.action === ACTION_TRANSFER) {
      if (busy) return json(errorEnvelope('busy', 'Another transfer or repair is already running.'), 409)
      busy = true
      try {
        return json(await transfer(ctx, body))
      } catch (error) {
        ctx.logger.warn(`session-transfer: ${messageOf(error)}`)
        return json(errorEnvelope('unknown', messageOf(error)))
      } finally {
        busy = false
      }
    }
    if (body?.action === ACTION_REPAIR) {
      if (busy) return json(errorEnvelope('busy', 'Another transfer or repair is already running.'), 409)
      busy = true
      try {
        const summary = await repairAllSessionTitles(ctx)
        await announceSessions(ctx, summary.fixedSessions.map(session => session.sessionId))
        ctx.logger.info(`session-transfer: repaired ${summary.fixed} session title set(s)`)
        return json({ ok: true, value: summary })
      } catch (error) {
        ctx.logger.warn(`session-transfer: repair failed: ${messageOf(error)}`)
        return json(errorEnvelope('repair-failed', messageOf(error)))
      } finally {
        busy = false
      }
    }
    return json(errorEnvelope('invalid-request', 'Unknown action.'), 400)
  }

  ctx.effect(
    () => ctx.connection.fetch.register({
      path: ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: handler,
    }),
    'session-transfer: run route',
  )
}

/**
 * List workspaces and, when a source Session is named, the workspace that
 * currently accounts for it.
 * @param ctx - Host plugin context.
 * @param body - parsed request body.
 * @returns the JSON envelope.
 */
async function listWorkspaces(ctx, body) {
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
  const workspaces = ctx.workspaceRegistry.list()
  let sourceWorkspaceId
  if (sessionId.length > 0) {
    let headerCwd
    try {
      headerCwd = (await ctx.sessionPersistence.stat(sessionId))?.header?.cwd
    } catch {
      // A missing or unreadable source simply leaves no suggested source workspace.
    }
    const byMembership = workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    const byPath = headerCwd === undefined ? undefined : workspaces.find(workspace => workspace.path === headerCwd)
    sourceWorkspaceId = (byMembership ?? byPath)?.id
  }
  return {
    ok: true,
    value: {
      workspaces: workspaces.map(workspace => ({
        workspaceId: workspace.id,
        title: workspace.title,
        path: workspace.path,
      })),
      ...(sourceWorkspaceId === undefined ? {} : { sourceWorkspaceId }),
    },
  }
}

/**
 * Copy one Session into a target workspace, or copy and archive the source.
 * @param ctx - Host plugin context.
 * @param body - `{ action: 'transfer', sessionId, workspaceId, mode }`.
 * @returns the JSON envelope.
 */
async function transfer(ctx, body) {
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
  const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : ''
  const mode = body?.mode === MODE_MOVE ? MODE_MOVE : body?.mode === MODE_COPY ? MODE_COPY : undefined
  if (sessionId.length === 0 || workspaceId.length === 0 || mode === undefined) {
    return errorEnvelope('invalid-request', 'sessionId, workspaceId, and mode (copy|move) are required.')
  }

  const workspaces = ctx.workspaceRegistry.list()
  const target = workspaces.find(workspace => workspace.id === workspaceId)
  if (target === undefined) return errorEnvelope('target-not-found', `Workspace ${workspaceId} does not exist.`)
  try {
    if (await target.status() !== 'ok') return errorEnvelope('target-missing', `Workspace folder does not exist: ${target.path}`)
  } catch (error) {
    return errorEnvelope('target-missing', `Workspace folder could not be checked: ${messageOf(error)}`)
  }

  let sourceStat
  try {
    sourceStat = await ctx.sessionPersistence.stat(sessionId)
  } catch (error) {
    const message = messageOf(error)
    if (/not found|does not exist|missing/i.test(message)) return errorEnvelope('source-not-found', message)
    return errorEnvelope('copy-failed', message)
  }
  if (sourceStat === undefined) return errorEnvelope('source-not-found', `Session ${sessionId} was not found.`)
  const statHeader = sourceStat.header
  if (statHeader.parentSession !== undefined || statHeader.origin === 'subagent' || (statHeader.delegationDepth ?? 0) > 0) {
    return errorEnvelope('session-unsupported', 'Subagent sessions cannot be transferred independently.')
  }

  const sourceWorkspace = workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    ?? (statHeader.cwd === undefined ? undefined : workspaces.find(workspace => workspace.path === statHeader.cwd))
  if (mode === MODE_MOVE && sourceWorkspace?.id === target.id) {
    return errorEnvelope('same-workspace', 'A session cannot be moved to the workspace that already owns it.')
  }

  if (typeof ctx.waterfall === 'function') {
    const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
    if (Array.isArray(activity) && activity.length > 0) {
      return errorEnvelope('session-busy', 'The session has running work (turn, subagent, job, or schedule).')
    }
  }

  let info
  let repairedSource = false
  try {
    info = await ctx.sessionQuery.readSession(sessionId)
  } catch (error) {
    if (!isSessionTitleMismatch(error)) {
      const message = messageOf(error)
      if (/not found|does not exist|missing/i.test(message)) return errorEnvelope('source-not-found', message)
      return errorEnvelope('copy-failed', message)
    }
    const repaired = await repairSessionTitles(ctx, sessionId)
    if (repaired.status !== 'fixed') {
      const detail = repaired.error
        ?? (repaired.status === 'skipped-live' ? 'The live session cannot be repaired in place.' : `repair status: ${repaired.status}`)
      return errorEnvelope('copy-failed', `The session title metadata is inconsistent and could not be repaired: ${detail}`)
    }
    repairedSource = true
    await announceSession(ctx, sessionId)
    try {
      info = await ctx.sessionQuery.readSession(sessionId)
    } catch (secondError) {
      return errorEnvelope('copy-failed', `The session title metadata was repaired but the log still cannot be read: ${messageOf(secondError)}`)
    }
  }

  const validatedHeader = info.session
  const title = lastTitle(info.events)
  const sourceSeeded = validatedHeader.isSeeded === true
  const sourceCut = Number(info.inheritedEventCount)
  if (!Number.isSafeInteger(sourceCut) || sourceCut < 0 || (sourceSeeded ? sourceCut === 0 : sourceCut !== 0)) {
    return errorEnvelope('copy-failed', 'The source Session has an invalid inherited event count.')
  }
  const newId = `session-${randomUUID()}`
  const newHeader = {
    version: validatedHeader.version,
    id: newId,
    createdAt: Number.isSafeInteger(validatedHeader.createdAt) ? validatedHeader.createdAt : Date.now(),
    cwd: target.path,
    isSeeded: sourceSeeded,
    delegationDepth: 0,
    ...(validatedHeader.agentPreset === undefined ? {} : { agentPreset: validatedHeader.agentPreset }),
  }
  const events = rewriteSessionEvents(info.events, sessionId, newId, sourceSeeded ? sourceCut : 0)

  try {
    const handle = sourceSeeded
      ? await ctx.sessionPersistence.create(newHeader, {
        inheritedEventCount: sourceCut,
        parentSource: {
          sessionId,
          endSeq: sourceCut,
          events,
        },
      })
      : await ctx.sessionPersistence.create(newHeader)
    try {
      if (!sourceSeeded) {
        for (let index = 0; index < events.length; index += APPEND_BATCH_SIZE) {
          await handle.append(events.slice(index, index + APPEND_BATCH_SIZE))
        }
      }
      await handle.flush()
    } finally {
      await handle.close()
    }
  } catch (error) {
    return errorEnvelope('copy-failed', messageOf(error))
  }

  try {
    await ensureProjectionCache(ctx, newId)
  } catch (error) {
    ctx.logger.warn(`session-transfer: projection cache failed for ${newId}: ${messageOf(error)}`)
  }

  try {
    await target.attachSession(newId)
  } catch (error) {
    await announceSession(ctx, newId)
    return errorEnvelope('attach-failed', `The session was copied as ${newId}, but the target workspace rejected it: ${messageOf(error)}`)
  }

  let verification
  try {
    verification = await checkTransferredSession(ctx, info, sessionId, newId, target.path)
  } catch (error) {
    verification = {
      ok: false,
      issues: [{ code: 'verification-error', message: messageOf(error) }],
      sourceTitle: title,
      newTitle: null,
      titleCheck: null,
    }
  }
  if (!verification.ok) {
    await announceSession(ctx, newId)
    const detail = verification.issues.slice(0, 5).map(issue => issue.message).join('; ')
    const message = mode === MODE_MOVE
      ? `The session was copied as ${newId}, but the transfer verification failed and the source was not archived: ${detail}`
      : `The session was copied as ${newId}, but the transfer verification failed: ${detail}`
    return errorEnvelope('verification-failed', message, {
      verification,
      sessionId: newId,
      title: verification.newTitle ?? verification.sourceTitle ?? title,
      mode,
      targetWorkspaceId: target.id,
      targetWorkspaceTitle: target.title,
      ...(mode === MODE_MOVE ? { sourceArchived: false } : {}),
      ...(repairedSource ? { repairedSource: true } : {}),
    })
  }

  if (mode === MODE_MOVE) {
    try {
      await ctx.workspaceRegistry.archiveSession(sessionId, {})
    } catch (error) {
      await announceSession(ctx, newId)
      return errorEnvelope('archive-failed', `The session was copied as ${newId}, but the original could not be archived: ${messageOf(error)}`)
    }
  }

  await announceSession(ctx, newId)
  return {
    ok: true,
    value: {
      sessionId: newId,
      title: verification.newTitle ?? title,
      mode,
      targetWorkspaceId: target.id,
      targetWorkspaceTitle: target.title,
      verification,
      ...(repairedSource ? { repairedSource: true } : {}),
    },
  }
}

/**
 * Run the post-transfer title check and compare the stored copy with the
 * source-derived transfer template.
 * @param ctx - Host plugin context.
 * @param sourceInfo - source read-open result captured before the copy.
 * @param sourceId - source Session identity.
 * @param newId - copied Session identity.
 * @param targetPath - target workspace directory.
 * @returns the template-verification report.
 */
async function checkTransferredSession(ctx, sourceInfo, sourceId, newId, targetPath) {
  let titleCheck
  try {
    titleCheck = await repairSessionTitles(ctx, newId)
  } catch (error) {
    titleCheck = { sessionId: newId, status: 'error', error: messageOf(error) }
  }

  let newInfo
  let newInfoError
  try {
    newInfo = await ctx.sessionQuery.readSession(newId)
  } catch (error) {
    newInfoError = messageOf(error)
  }

  const cache = newInfo === undefined
    ? {}
    : readProjectionCacheEvidence(ctx, newId, newInfo)
  return verifyTransferTemplate({
    sourceInfo,
    sourceId,
    newInfo,
    newId,
    targetPath,
    titleCheck,
    newInfoError,
    ...cache,
  })
}

/**
 * Read the exact projection-cache record and the lifecycle-matching rows for
 * the copied Session. The exact record proves that the inherited cut was
 * stored in the cache identity as well as in the log header.
 * @param ctx - Host plugin context.
 * @param newId - copied Session identity.
 * @param newInfo - copied Session read-open result.
 * @returns cache evidence for the template verifier.
 */
function readProjectionCacheEvidence(ctx, newId, newInfo) {
  let cacheError
  let cacheRecord
  let cacheRows
  let cacheExpectedIdentity
  try {
    const cache = ctx.get('sessionProjectionCache') ?? ctx.sessionProjectionCache
    if (cache === undefined) {
      cacheError = 'The projection cache service is unavailable.'
    } else {
      cacheExpectedIdentity = {
        formatVersion: newInfo.session.version,
        createdAt: newInfo.session.createdAt,
        ...(newInfo.session.cwd === undefined ? {} : { cwd: newInfo.session.cwd }),
        isSeeded: newInfo.session.isSeeded,
        inheritedEventCount: newInfo.inheritedEventCount,
      }
      if (typeof cache.recordFor === 'function') {
        cacheRecord = cache.recordFor(newId, cacheExpectedIdentity)
      }
      if (typeof cache.checkpointRowsForHeader === 'function') {
        cacheRows = cache.checkpointRowsForHeader(newInfo.session)
      }
    }
  } catch (error) {
    cacheError = messageOf(error)
  }
  return { cacheRecord, cacheRows, cacheExpectedIdentity, cacheError }
}

/**
 * Tell connected clients about the new cold Session. The same list read also
 * gives a valid summary for the client's Session list.
 * @param ctx - Host plugin context.
 * @param sessionId - new Session identity.
 * @returns nothing.
 */
async function announceSession(ctx, sessionId) {
  await announceSessions(ctx, [sessionId])
}

/**
 * Tell connected clients about several stored Sessions in one list read.
 * @param ctx - Host plugin context.
 * @param sessionIds - Session identities to announce.
 * @returns nothing.
 */
async function announceSessions(ctx, sessionIds) {
  if (sessionIds.length === 0) return
  try {
    const controller = ctx.get('sessionController')
    const listState = controller?.listState
    if (listState === undefined) return
    const wanted = new Set(sessionIds)
    const items = await listState.list()
    for (const item of items) {
      if (wanted.has(item.sessionId)) ctx.emit('api-session/added', item)
    }
  } catch (error) {
    ctx.logger.warn(`session-transfer: could not announce sessions: ${messageOf(error)}`)
  }
}

/**
 * Rewrite Session identity in known metadata fields for the copy's own events.
 * For a seeded source, events before `inheritedEventCount` are inherited
 * history and stay unchanged; events at or after the cut (or every event of
 * an unseeded source) belong to the copy and their Session-identity references
 * move to the new id. Message content is never rewritten.
 * @param events - validated source events.
 * @param sourceId - source Session identity.
 * @param newId - new Session identity.
 * @param inheritedEventCount - length of the inherited prefix; zero for an unseeded source.
 * @returns events for the new Session.
 */
function rewriteSessionEvents(events, sourceId, newId, inheritedEventCount) {
  return events.map((event, index) => {
    if (index < inheritedEventCount) return event
    const data = event.data
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return event
    const delivery = event.type === 'session-log-deepseek/delivery-accepted'
    const job = event.type === 'job/registered' || event.type === 'job/settled'
    const feedback = event.type === 'feedback/message-put'
    const ownerReference = job || data.owner === sourceId
    const sessionReference = delivery
      || data.sessionId === sourceId
      || (feedback && Object.hasOwn(data, 'sessionId'))
    if (!ownerReference && !sessionReference) return event
    const nextData = { ...data }
    if (ownerReference) nextData.owner = newId
    if (sessionReference) nextData.sessionId = newId
    return { ...event, data: nextData }
  })
}

/**
 * Read the last title event from a Session log.
 * @param events - Session events.
 * @returns the last title, or null when the log has none.
 */
function lastTitle(events) {
  let title = null
  for (const event of events) {
    if (event.type === 'session/title' && event.data !== null && typeof event.data === 'object' && typeof event.data.title === 'string') {
      title = event.data.title
    }
  }
  return title
}

/** Build a JSON error envelope. */
function errorEnvelope(reason, message, extra = {}) {
  return { ok: false, error: { reason, message, ...extra } }
}

/** Build a JSON response. */
function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/** Describe one thrown value. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
