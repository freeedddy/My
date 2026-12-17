/**
 * Post-transfer template verification.
 *
 * A correct transfer preserves the source's inheritance shape:
 * - a seeded source produces a seeded copy with the same inherited cut;
 * - the inherited prefix is unchanged, including its identity references;
 * - the own suffix (or every event of an unseeded source) only rewrites the
 *   known Session-identity metadata fields to the new Session id;
 * - the title text and the projection-cache title match the source.
 *
 * The comparison deliberately does not reuse the copy's rewrite function, so
 * a defect in that function cannot hide itself from the template.
 * @module dsh-session-transfer/verify
 */

import { isDeepStrictEqual } from 'node:util'

/** Keep the notifier concise while still showing the first concrete defects. */
const MAX_EVENT_ISSUES = 5

/**
 * Read the final title text from a Session event list.
 * @param events - Session events in seq order.
 * @returns the final title or null.
 */
export function lastTitle(events) {
  let title = null
  for (const event of events) {
    if (event?.type === 'session/title'
      && event.data !== null
      && typeof event.data === 'object'
      && typeof event.data.title === 'string') {
      title = event.data.title
    }
  }
  return title
}

/** Find the index of the final inherited end-seed marker, if any. */
function lastInheritedMarker(events) {
  let marker
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event?.type === 'session/end-seed'
      && event.data !== null
      && typeof event.data === 'object'
      && event.data.inherited === true) {
      marker = index
    }
  }
  return marker
}

/** Render one template value for a notification without sending large payloads. */
function formatValue(value) {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    const text = JSON.stringify(value)
    if (typeof text !== 'string') return String(value)
    return text.length > 160 ? `${text.slice(0, 160)}…` : text
  } catch {
    return String(value)
  }
}

/** Locate the first concrete difference inside an event-shaped value. */
function firstDifference(expected, actual, path = '') {
  if (isDeepStrictEqual(expected, actual)) return undefined
  if (expected === null || actual === null
    || typeof expected !== 'object' || typeof actual !== 'object') {
    return { path: path || 'value', expected, actual }
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      return { path: path || 'value', expected, actual }
    }
    if (expected.length !== actual.length) {
      return {
        path: path ? `${path}.length` : 'length',
        expected: expected.length,
        actual: actual.length,
      }
    }
    for (let index = 0; index < expected.length; index += 1) {
      const difference = firstDifference(
        expected[index],
        actual[index],
        path ? `${path}[${index}]` : `[${index}]`,
      )
      if (difference !== undefined) return difference
    }
    return { path: path || 'value', expected, actual }
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
  for (const key of [...keys].sort()) {
    const difference = firstDifference(
      expected[key],
      actual[key],
      path ? `${path}.${key}` : key,
    )
    if (difference !== undefined) return difference
  }
  return { path: path || 'value', expected, actual }
}

/**
 * Determine which known Session-identity fields the transfer is allowed to
 * rewrite for an own-suffix event.
 */
function identityFields(event, sourceId) {
  const data = event?.data
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ownerReference: false, sessionReference: false }
  }
  const job = event.type === 'job/registered' || event.type === 'job/settled'
  const delivery = event.type === 'session-log-deepseek/delivery-accepted'
  const feedback = event.type === 'feedback/message-put'
  return {
    ownerReference: job || data.owner === sourceId,
    sessionReference: delivery
      || data.sessionId === sourceId
      || (feedback && Object.hasOwn(data, 'sessionId')),
  }
}

/** Build the event a correct transfer must produce at one position. */
function expectedEvent(event, sourceId, newId, inherited) {
  if (inherited) return event
  const { ownerReference, sessionReference } = identityFields(event, sourceId)
  if (!ownerReference && !sessionReference) return event
  const data = { ...event.data }
  if (ownerReference) data.owner = newId
  if (sessionReference) data.sessionId = newId
  return { ...event, data }
}

/** Keep only the actionable part of a title-repair result. */
function compactTitleCheck(result) {
  if (result === undefined) return null
  return {
    status: result.status,
    title: result.title ?? null,
    fixedTitleEvents: result.fixedTitleEvents ?? 0,
    fixedInheritedMarkers: result.fixedInheritedMarkers ?? 0,
    fixedIdentityReferences: result.fixedIdentityReferences ?? 0,
    cacheRebuilt: result.cacheRebuilt === true,
    cacheOnly: result.cacheOnly === true,
    ...(result.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * Compare a completed transfer with the transfer template.
 * @param options - Source and new read-open results, title check, and cache
 *   evidence gathered after the title check.
 * @returns a JSON-serializable verification report.
 */
export function verifyTransferTemplate(options) {
  const {
    sourceInfo,
    sourceId,
    newInfo,
    newId,
    targetPath,
    titleCheck,
    cacheRecord,
    cacheRows,
    cacheExpectedIdentity,
    cacheError,
    newInfoError,
  } = options

  const issues = []
  const sourceHeader = sourceInfo.session
  const sourceSeeded = sourceHeader.isSeeded === true
  const sourceCut = Number(sourceInfo.inheritedEventCount)
  const sourceTitle = lastTitle(sourceInfo.events)

  const push = (issue) => {
    issues.push(issue)
  }

  if (titleCheck === undefined
    || (titleCheck.status !== 'clean' && titleCheck.status !== 'fixed')) {
    push({
      code: 'title-check-failed',
      status: titleCheck?.status ?? 'missing',
      message: titleCheck?.error ?? `The title check did not complete (status: ${titleCheck?.status ?? 'missing'}).`,
    })
  }

  if (newInfo === undefined) {
    push({
      code: 'session-unreadable',
      message: newInfoError ?? 'The transferred Session could not be read.',
    })
    return {
      ok: false,
      issues,
      sourceTitle,
      newTitle: null,
      sourceSeeded,
      sourceCut,
      newSeeded: null,
      newCut: null,
      titleCheck: compactTitleCheck(titleCheck),
    }
  }

  const newHeader = newInfo.session
  const newCut = Number(newInfo.inheritedEventCount)

  const checkHeader = (field, expected, actual) => {
    if (isDeepStrictEqual(expected, actual)) return
    push({
      code: 'header-mismatch',
      field,
      expectedText: formatValue(expected),
      actualText: formatValue(actual),
      message: `header.${field}: expected ${formatValue(expected)}, got ${formatValue(actual)}`,
    })
  }

  checkHeader('version', sourceHeader.version, newHeader.version)
  checkHeader('id', newId, newHeader.id)
  checkHeader('cwd', targetPath, newHeader.cwd)
  checkHeader('isSeeded', sourceSeeded, newHeader.isSeeded)
  checkHeader('delegationDepth', 0, newHeader.delegationDepth)
  checkHeader('agentPreset', sourceHeader.agentPreset, newHeader.agentPreset)

  if (sourceCut !== newCut) {
    push({
      code: 'inherited-cut-mismatch',
      expectedText: formatValue(sourceCut),
      actualText: formatValue(newCut),
      message: `inheritedEventCount: expected ${formatValue(sourceCut)}, got ${formatValue(newCut)}`,
    })
  }

  const sourceMarker = lastInheritedMarker(sourceInfo.events)
  const newMarker = lastInheritedMarker(newInfo.events)
  if (sourceSeeded && newMarker !== sourceMarker) {
    push({
      code: 'inherited-marker-mismatch',
      expectedText: formatValue(sourceMarker),
      actualText: formatValue(newMarker),
      message: `last inherited end-seed marker: expected event ${formatValue(sourceMarker)}, got ${formatValue(newMarker)}`,
    })
  } else if (!sourceSeeded && newMarker !== undefined) {
    push({
      code: 'unexpected-inherited-marker',
      seq: newMarker,
      expectedText: 'no inherited marker',
      actualText: formatValue(newMarker),
      message: `unseeded transfer contains an inherited end-seed marker at event ${formatValue(newMarker)}`,
    })
  }

  if (sourceInfo.events.length !== newInfo.events.length) {
    push({
      code: 'event-count-mismatch',
      expectedText: formatValue(sourceInfo.events.length),
      actualText: formatValue(newInfo.events.length),
      message: `event count: expected ${formatValue(sourceInfo.events.length)}, got ${formatValue(newInfo.events.length)}`,
    })
  }

  const limit = Math.min(sourceInfo.events.length, newInfo.events.length)
  let eventIssues = 0
  let eventMismatches = 0
  for (let index = 0; index < limit; index += 1) {
    const sourceEvent = sourceInfo.events[index]
    const newEvent = newInfo.events[index]
    const inherited = sourceSeeded && index < sourceCut
    const expected = expectedEvent(sourceEvent, sourceId, newId, inherited)
    if (isDeepStrictEqual(expected, newEvent)) continue
    eventMismatches += 1
    if (eventIssues >= MAX_EVENT_ISSUES) continue
    eventIssues += 1
    const difference = firstDifference(expected, newEvent)
    const path = difference?.path ?? ''
    push({
      code: inherited ? 'inherited-event-mismatch' : 'event-mismatch',
      seq: sourceEvent.seq,
      type: sourceEvent.type,
      path,
      expectedText: formatValue(difference?.expected),
      actualText: formatValue(difference?.actual),
      message: `${inherited ? 'Inherited event' : 'Event'} ${sourceEvent.seq} (${sourceEvent.type}) differs${path === '' ? '' : ` at ${path}`}: expected ${formatValue(difference?.expected)}, got ${formatValue(difference?.actual)}`,
    })
  }
  if (eventMismatches > eventIssues) {
    push({
      code: 'event-mismatch-count',
      count: eventMismatches - eventIssues,
      message: `${eventMismatches - eventIssues} additional event(s) differ from the transfer template.`,
    })
  }

  const newTitle = lastTitle(newInfo.events)
  if (!isDeepStrictEqual(sourceTitle, newTitle)) {
    push({
      code: 'title-mismatch',
      expectedText: formatValue(sourceTitle),
      actualText: formatValue(newTitle),
      message: `title: expected ${formatValue(sourceTitle)}, got ${formatValue(newTitle)}`,
    })
  }

  if (cacheError !== undefined) {
    push({
      code: 'cache-error',
      message: cacheError,
    })
  } else if (cacheRecord === undefined) {
    if (cacheRows !== undefined) {
      push({
        code: 'cache-identity-other',
        message: 'The projection cache contains a record for another inheritance identity.',
      })
    } else {
      push({
        code: 'cache-missing',
        message: 'The projection cache record for the transferred Session is missing.',
      })
    }
  } else {
    if (cacheExpectedIdentity !== undefined
      && !isDeepStrictEqual(cacheRecord.identity, cacheExpectedIdentity)) {
      const difference = firstDifference(cacheExpectedIdentity, cacheRecord.identity)
      const path = difference?.path ?? ''
      push({
        code: 'cache-identity-mismatch',
        field: path,
        expectedText: formatValue(difference?.expected),
        actualText: formatValue(difference?.actual),
        message: `cache identity${path === '' ? '' : ` at ${path}`}: expected ${formatValue(difference?.expected)}, got ${formatValue(difference?.actual)}`,
      })
    }
    const cachedTitle = cacheRecord.rows?.title?.val ?? null
    if (!isDeepStrictEqual(cachedTitle, newTitle)) {
      push({
        code: 'cache-title-mismatch',
        expectedText: formatValue(newTitle),
        actualText: formatValue(cachedTitle),
        message: `cached title: expected ${formatValue(newTitle)}, got ${formatValue(cachedTitle)}`,
      })
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    sourceTitle,
    newTitle,
    sourceSeeded,
    sourceCut,
    newSeeded: newHeader.isSeeded === true,
    newCut,
    titleCheck: compactTitleCheck(titleCheck),
  }
}
