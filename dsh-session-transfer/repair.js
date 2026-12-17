/**
 * Read-only-until-needed repair of the Session title metadata rule enforced by
 * the v4 Session format:
 *
 *   session/title messageSeqs must be empty exactly for a user title
 *
 * The repair only handles the known fixable case: a title event whose source
 * kind is `user` but whose `messageSeqs` is missing or non-empty. Any other
 * title-shape problem is reported and the Session is left untouched.
 *
 * Repairs are written atomically, backed up first, and validated through the
 * running Session query service before the caller is told they succeeded.
 * @module dsh-session-transfer/repair
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import zlib from 'node:zlib'

const CHECKSUM_OPTIONS = { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } }
const APPEND_BATCH_SIZE = 100
const TITLE_RULE = /session\/title messageSeqs must be empty exactly for a user title/

/**
 * Whether a thrown Session read is the title rule this module can repair.
 * @param error - thrown read or validation error.
 * @returns true for the known fixable title rule.
 */
export function isSessionTitleMismatch(error) {
  return error instanceof Error && TITLE_RULE.test(error.message)
}

/**
 * Fold a stored Session's registered projection states and persist them in
 * the projection cache. Cold list reads serve titles and other summary fields
 * only from that cache, so an externally created or repaired Session needs
 * this record before it can show its title without being opened first.
 * @param ctx - Host plugin context with `sessionData` and `sessionProjectionCache`.
 * @param sessionId - stored Session identity.
 * @returns how many rows were written.
 */
export async function ensureProjectionCache(ctx, sessionId) {
  const cache = ctx.get('sessionProjectionCache') ?? ctx.sessionProjectionCache
  const sessionData = ctx.get('sessionData') ?? ctx.sessionData
  if (cache === undefined || sessionData === undefined) {
    throw new Error('projection cache or sessionData service is unavailable')
  }
  if (typeof cache.put !== 'function') throw new Error('sessionProjectionCache.put is unavailable')
  if (typeof sessionData.open !== 'function') throw new Error('sessionData.open is unavailable')

  const data = await sessionData.open(sessionId, { mode: 'read' })
  const snapshot = data.getStates()
  const rows = {}
  for (const [key, meta] of Object.entries(snapshot.meta)) {
    if (meta.stateVersion === undefined) continue
    rows[key] = {
      ver: meta.stateVersion,
      seq: meta.seq,
      val: structuredClone(snapshot.states[key]),
    }
  }
  const header = data.header
  const identity = {
    formatVersion: header.version,
    createdAt: header.createdAt,
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
    isSeeded: header.isSeeded,
    inheritedEventCount: data.inheritedEventCount,
  }
  await cache.put(sessionId, identity, rows)
  return { rebuilt: true, rows: Object.keys(rows).length }
}

/**
 * Repair every stored Session with a known fixable format issue and validate
 * the remaining cold Sessions. Live Sessions are skipped because their
 * in-memory log is authoritative.
 * @param ctx - Host plugin context.
 * @returns a summary of scanned, fixed, clean, skipped, and failed Sessions.
 */
export async function repairAllSessionTitles(ctx) {
  const snapshots = await ctx.sessionPersistence.list()
  const results = []
  for (const snapshot of snapshots) {
    const sessionId = snapshot?.header?.id
    if (typeof sessionId !== 'string') continue
    results.push(await repairSessionTitles(ctx, sessionId))
  }
  const summary = {
    scanned: results.length,
    fixed: 0,
    clean: 0,
    skippedLive: 0,
    skippedFormat: 0,
    failed: 0,
    fixedInheritedMarkers: 0,
    fixedIdentityReferences: 0,
    fixedSessions: [],
    failures: [],
  }
  for (const result of results) {
    if (result.status === 'fixed') {
      summary.fixed += 1
      summary.fixedInheritedMarkers += result.fixedInheritedMarkers ?? 0
      summary.fixedIdentityReferences += result.fixedIdentityReferences ?? 0
      summary.fixedSessions.push({
        sessionId: result.sessionId,
        title: result.title ?? null,
        fixedTitleEvents: result.fixedTitleEvents,
        fixedInheritedMarkers: result.fixedInheritedMarkers ?? 0,
        fixedIdentityReferences: result.fixedIdentityReferences ?? 0,
        backupDir: result.backupDir,
      })
    } else if (result.status === 'clean') {
      summary.clean += 1
    } else if (result.status === 'skipped-live') {
      summary.skippedLive += 1
    } else if (result.status === 'skipped-format') {
      summary.skippedFormat += 1
    } else {
      summary.failed += 1
      summary.failures.push({
        sessionId: result.sessionId,
        status: result.status,
        message: result.error ?? '',
      })
    }
  }
  return summary
}

/**
 * Inspect and, when needed, repair one Session's stored title metadata.
 * @param ctx - Host plugin context.
 * @param sessionId - Session identity.
 * @returns one result record with status `fixed`, `clean`, or a skip/error status.
 */
export async function repairSessionTitles(ctx, sessionId) {
  if (isLive(ctx, sessionId)) return { sessionId, status: 'skipped-live' }

  let stat
  try {
    stat = await ctx.sessionPersistence.stat(sessionId)
  } catch (error) {
    return { sessionId, status: 'error', error: messageOf(error) }
  }
  if (stat === undefined) return { sessionId, status: 'not-found' }
  if (stat.formatStatus !== undefined && stat.formatStatus !== 'current') {
    return { sessionId, status: 'skipped-format', formatStatus: String(stat.formatStatus) }
  }

  const file = stat.location?.path
    ?? (typeof ctx.sessionPersistence.locate === 'function' ? ctx.sessionPersistence.locate(stat.header)?.path : undefined)
  if (typeof file !== 'string') {
    return { sessionId, status: 'error', error: 'The Session log location is unavailable.' }
  }

  let decoded
  try {
    decoded = decodeLog(file)
  } catch (error) {
    return { sessionId, status: 'error', error: `The Session log could not be read: ${messageOf(error)}` }
  }

  const lines = decoded.text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 0) return { sessionId, status: 'error', error: 'The Session log is empty.' }

  let header
  try {
    header = JSON.parse(lines[0])
  } catch (error) {
    return { sessionId, status: 'error', error: `The Session header is invalid: ${messageOf(error)}` }
  }
  if (header?.id !== sessionId) {
    return { sessionId, status: 'error', error: 'The Session log header does not match the requested Session.' }
  }

  const fixable = []
  const fixableInherited = []
  const fixableIdentities = []
  const unsupported = []
  const headerIsSeeded = header?.isSeeded === true
  let title = null
  let events = 0

  for (let index = 1; index < lines.length; index += 1) {
    let event
    try {
      event = JSON.parse(lines[index])
    } catch (error) {
      return { sessionId, status: 'error', error: `Event ${index - 1} is not valid JSON: ${messageOf(error)}` }
    }
    events += 1
    const eventData = event?.data
    if (!headerIsSeeded && eventData !== null && typeof eventData === 'object' && !Array.isArray(eventData)) {
      if (event.type === 'session-log-deepseek/delivery-accepted' && eventData.sessionId !== sessionId) {
        fixableIdentities.push({ index, seq: event.seq ?? index - 1, field: 'sessionId' })
      } else if ((event.type === 'job/registered' || event.type === 'job/settled') && eventData.owner !== sessionId) {
        fixableIdentities.push({ index, seq: event.seq ?? index - 1, field: 'owner' })
      } else if (event.type === 'feedback/message-put' && Object.hasOwn(eventData, 'sessionId') && eventData.sessionId !== sessionId) {
        fixableIdentities.push({ index, seq: event.seq ?? index - 1, field: 'sessionId' })
      }
    }
    if (event?.type === 'session/end-seed') {
      const data = event.data
      if (data !== null && typeof data === 'object' && !Array.isArray(data) && data.inherited === true && !headerIsSeeded) {
        fixableInherited.push({ index, seq: event.seq ?? index - 1 })
      }
      continue
    }
    if (event?.type !== 'session/title') continue
    const data = event.data
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      unsupported.push(event.seq ?? index - 1)
      continue
    }
    const refs = data.messageSeqs
    const source = data.source
    const kind = source !== null && typeof source === 'object' && !Array.isArray(source) ? source.kind : undefined
    if (typeof data.title === 'string') title = data.title
    if (typeof kind !== 'string') {
      unsupported.push(event.seq ?? index - 1)
      continue
    }
    if (kind === 'user') {
      if (!Array.isArray(refs) || refs.length !== 0) fixable.push({ index, seq: event.seq ?? index - 1 })
    } else if (!Array.isArray(refs) || refs.length === 0) {
      unsupported.push(event.seq ?? index - 1)
    }
  }

  if (unsupported.length > 0) {
    return {
      sessionId,
      status: 'unsupported',
      title,
      fixableTitleSeqs: fixable.map(item => item.seq),
      fixableInheritedSeqs: fixableInherited.map(item => item.seq),
      fixableIdentitySeqs: fixableIdentities.map(item => item.seq),
      unsupportedTitleSeqs: unsupported,
    }
  }
  if (fixable.length === 0 && fixableInherited.length === 0 && fixableIdentities.length === 0) {
    try {
      await ctx.sessionQuery.readSession(sessionId)
    } catch (error) {
      return {
        sessionId,
        status: 'error',
        title,
        events,
        error: `The Session log does not validate: ${messageOf(error)}`,
      }
    }

    let cacheError
    try {
      const cache = ctx.get('sessionProjectionCache') ?? ctx.sessionProjectionCache
      const rows = cache?.checkpointRowsForHeader?.(header)
      const needsCache = title !== null
        && (rows === undefined || rows.title === undefined || rows.title.val !== title)
      if (needsCache) {
        await ensureProjectionCache(ctx, sessionId)
        return {
          sessionId,
          status: 'fixed',
          title,
          events,
          fixedTitleSeqs: [],
          fixedTitleEvents: 0,
          fixedInheritedMarkerSeqs: [],
          fixedInheritedMarkers: 0,
          fixedIdentitySeqs: [],
          fixedIdentityReferences: 0,
          cacheRebuilt: true,
          cacheOnly: true,
        }
      }
    } catch (error) {
      cacheError = messageOf(error)
    }
    return {
      sessionId,
      status: 'clean',
      title,
      events,
      ...(cacheError === undefined ? {} : { cacheError }),
    }
  }

  for (const item of fixable) {
    const event = JSON.parse(lines[item.index])
    event.data.messageSeqs = []
    lines[item.index] = JSON.stringify(event)
  }
  for (const item of fixableInherited) {
    const event = JSON.parse(lines[item.index])
    delete event.data.inherited
    lines[item.index] = JSON.stringify(event)
  }
  for (const item of fixableIdentities) {
    const event = JSON.parse(lines[item.index])
    event.data[item.field] = sessionId
    lines[item.index] = JSON.stringify(event)
  }

  let backupDir
  try {
    backupDir = createBackupDirectory()
    fs.copyFileSync(file, path.join(backupDir, `${sessionId}.session.v4.jsonl.zstd`))
  } catch (error) {
    return { sessionId, status: 'error', error: `The backup could not be created: ${messageOf(error)}` }
  }

  const output = encodeLog(lines)
  try {
    writeAtomic(file, output)
  } catch (error) {
    return { sessionId, status: 'error', error: `The repaired log could not be written: ${messageOf(error)}`, backupDir }
  }

  try {
    await ctx.sessionQuery.readSession(sessionId)
  } catch (error) {
    try {
      writeAtomic(file, decoded.compressed)
    } catch {
      // Best effort: the backup below remains the recovery source.
    }
    return {
      sessionId,
      status: 'error',
      error: `The repaired log still fails validation and the original was restored: ${messageOf(error)}`,
      backupDir,
    }
  }

  let cacheRebuilt = false
  let cacheError
  try {
    await ensureProjectionCache(ctx, sessionId)
    cacheRebuilt = true
  } catch (error) {
    cacheError = messageOf(error)
  }

  return {
    sessionId,
    status: 'fixed',
    title,
    events,
    fixedTitleSeqs: fixable.map(item => item.seq),
    fixedTitleEvents: fixable.length,
    fixedInheritedMarkerSeqs: fixableInherited.map(item => item.seq),
    fixedInheritedMarkers: fixableInherited.length,
    fixedIdentitySeqs: fixableIdentities.map(item => item.seq),
    fixedIdentityReferences: fixableIdentities.length,
    backupDir,
    cacheRebuilt,
    ...(cacheError === undefined ? {} : { cacheError }),
  }
}

function isLive(ctx, sessionId) {
  const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  return sessions?.get?.(sessionId) !== undefined
}

function createBackupDirectory() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const directory = path.join(
    os.homedir(),
    '.dsh',
    'backups',
    `session-title-repair-${stamp}-${randomUUID().slice(0, 8)}`,
  )
  fs.mkdirSync(directory, { recursive: true })
  return directory
}

function decodeLog(file) {
  const compressed = fs.readFileSync(file)
  const text = execFileSync('zstd', ['-dc', '--', file], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
  return { compressed, text }
}

function encodeLog(lines) {
  const frames = []
  frames.push(zlib.zstdCompressSync(Buffer.from(`${lines[0]}\n`, 'utf8'), CHECKSUM_OPTIONS))
  for (let start = 1; start < lines.length; start += APPEND_BATCH_SIZE) {
    const batch = lines.slice(start, start + APPEND_BATCH_SIZE).join('\n')
    frames.push(zlib.zstdCompressSync(Buffer.from(`${batch}\n`, 'utf8'), CHECKSUM_OPTIONS))
  }
  return Buffer.concat(frames)
}

function writeAtomic(file, data) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.repair-${randomUUID()}.tmp`)
  try {
    const fd = fs.openSync(temp, 'w', 0o600)
    try {
      fs.writeSync(fd, data, 0, data.length)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temp, file)
    try {
      const dirFd = fs.openSync(path.dirname(file), 'r')
      try { fs.fsyncSync(dirFd) } finally { fs.closeSync(dirFd) }
    } catch {
      // Directory fsync is best effort on filesystems that do not support it.
    }
  } catch (error) {
    try { fs.rmSync(temp, { force: true }) } catch {}
    throw error
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
