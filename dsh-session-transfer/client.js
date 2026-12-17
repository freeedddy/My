/**
 * Browser half of dsh-session-transfer: a Session-row action that opens one
 * overlay dialog for choosing a target workspace and copy/move mode.
 *
 * The dialog talks only to the plugin's authenticated same-origin Host route;
 * after a transfer it refreshes the Session list so the new row appears.
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-transfer',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useSyncExternalStore } = React

    const NS = 'dshSessionTransfer'
    const COPY_MODE = 'copy'
    const MOVE_MODE = 'move'

    const en = {
      'action.label': 'Copy or move session to another workspace',
      'dialog.title': 'Copy or move session',
      'dialog.description': 'Copy this session into another workspace, or move it by archiving the original.',
      'dialog.loading': 'Loading workspaces…',
      'dialog.session': 'Session',
      'dialog.target': 'Target workspace',
      'dialog.mode': 'Operation',
      'dialog.mode.copy': 'Copy',
      'dialog.mode.move': 'Move (archive original)',
      'dialog.note.move': 'The original session stays in storage and is archived.',
      'dialog.sameWorkspace': 'Choose a workspace other than the source.',
      'dialog.cancel': 'Cancel',
      'dialog.close': 'Close',
      'dialog.copy': 'Copy',
      'dialog.move': 'Move',
      'dialog.working': 'Working…',
      'repair.action': 'Check and repair session titles',
      'repair.working': 'Checking sessions…',
      'repair.summary': 'Checked {scanned} sessions: repaired {fixed}, clean {clean}, skipped live: {live}, skipped format: {format}, failed {failed}.',
      'repair.fixedList': 'Repaired: {titles}',
      'repair.failures': 'Could not repair: {titles}',
      'repair.none': 'No inconsistencies were found among the sessions that were checked.',
      'repair.note': 'Scans all idle stored sessions, validates their logs, fixes title metadata and inherited end-seed markers, and rebuilds projection caches.',
      'result.repairedSource': 'The source session title metadata was checked and repaired automatically.',
      'result.copy': 'Session “{title}” copied to “{workspace}”.',
      'result.move': 'Session “{title}” moved to “{workspace}”. The original is archived.',
      'result.verified': 'Transfer, inheritance, title, and cache checks passed.',
      'verification.toastTitle': 'Transfer verification failed',
      'verification.noteCopy': 'The copy “{title}” was created in “{workspace}”, but the transfer verification failed:',
      'verification.noteMove': 'The copy “{title}” was created in “{workspace}”, but the source was not archived because the transfer verification failed:',
      'verification.more': 'More defects: {count}.',
      'verify.issue.header-mismatch': 'Header field {field}: expected {expected}, got {actual}.',
      'verify.issue.inherited-cut-mismatch': 'Inherited prefix length: expected {expected}, got {actual}.',
      'verify.issue.event-count-mismatch': 'Event count: expected {expected}, got {actual}.',
      'verify.issue.inherited-marker-mismatch': 'Inherited end-seed marker: expected event {expected}, got {actual}.',
      'verify.issue.unexpected-inherited-marker': 'Unexpected inherited end-seed marker at event {actual} in an unseeded copy.',
      'verify.issue.inherited-event-mismatch': 'Inherited event {seq} ({type}) changed at {path}: expected {expected}, got {actual}.',
      'verify.issue.event-mismatch': 'Event {seq} ({type}) differs from the transfer template at {path}: expected {expected}, got {actual}.',
      'verify.issue.event-mismatch-count': 'More differing events: {count}.',
      'verify.issue.title-mismatch': 'Title mismatch: expected {expected}, got {actual}.',
      'verify.issue.cache-missing': 'The title projection cache for the new session is missing.',
      'verify.issue.cache-title-mismatch': 'The cached title is {actual}, expected {expected}.',
      'verify.issue.cache-identity-mismatch': 'The projection cache has the wrong inheritance identity: expected {expected}, got {actual}.',
      'verify.issue.cache-identity-other': 'The projection cache exists, but its inheritance identity does not match the new session.',
      'verify.issue.cache-error': 'Projection cache check failed: {message}.',
      'verify.issue.title-check-failed': 'The title check did not complete: {message}.',
      'verify.issue.session-unreadable': 'The new session log could not be read: {message}.',
      'verify.issue.verification-error': 'The transfer verification failed: {message}.',
      'session.untitled': 'Untitled session',
      'error.no-workspaces': 'No workspaces are available.',
      'error.session-busy': 'The session has running work. Stop it and try again.',
      'error.source-not-found': 'The source session was not found.',
      'error.target-not-found': 'The target workspace was not found.',
      'error.target-missing': 'The target workspace folder does not exist.',
      'error.same-workspace': 'The session cannot be moved to the same workspace.',
      'error.session-unsupported': 'This session cannot be transferred (for example, it is a subagent).',
      'error.invalid-request': 'Invalid request.',
      'error.busy': 'Another transfer is already running.',
      'error.network': 'Could not reach the DSH host.',
      'error.copy-failed': 'The session could not be copied.',
      'error.archive-failed': 'The copy was created, but the original could not be archived.',
      'error.attach-failed': 'The copy was created, but could not be attached to the target workspace.',
      'error.repair-failed': 'Could not complete the title check.',
      'error.verification-failed': 'The transfer verification failed.',
      'error.unknown': 'The operation failed.',
    }

    const ru = {
      'action.label': 'Копировать или перенести сессию в другую рабочую область',
      'dialog.title': 'Копировать или перенести сессию',
      'dialog.description': 'Скопируйте сессию в другую рабочую область или перенесите её, заархивировав исходную.',
      'dialog.loading': 'Загрузка рабочих областей…',
      'dialog.session': 'Сессия',
      'dialog.target': 'Целевая рабочая область',
      'dialog.mode': 'Операция',
      'dialog.mode.copy': 'Копировать',
      'dialog.mode.move': 'Переместить (заархивировать исходную)',
      'dialog.note.move': 'Исходная сессия останется в хранилище и будет заархивирована.',
      'dialog.sameWorkspace': 'Выберите рабочую область, отличную от исходной.',
      'dialog.cancel': 'Отмена',
      'dialog.close': 'Закрыть',
      'dialog.copy': 'Копировать',
      'dialog.move': 'Переместить',
      'dialog.working': 'Выполняется…',
      'repair.action': 'Проверить и исправить заголовки сессий',
      'repair.working': 'Проверка сессий…',
      'repair.summary': 'Проверено сессий: {scanned}; исправлено: {fixed}; без нарушений: {clean}; пропущено активных: {live}; пропущено из-за формата: {format}; ошибок: {failed}.',
      'repair.fixedList': 'Исправлены: {titles}',
      'repair.failures': 'Не удалось исправить: {titles}',
      'repair.none': 'Среди проверенных сессий несоответствий не найдено.',
      'repair.note': 'Проверяет все неактивные сохранённые сессии, валидирует журналы, исправляет заголовки и inherited-маркеры end-seed, а также пересобирает кэш проекций.',
      'result.repairedSource': 'Заголовок исходной сессии был проверен и исправлен автоматически.',
      'result.copy': 'Сессия «{title}» скопирована в «{workspace}».',
      'result.move': 'Сессия «{title}» перенесена в «{workspace}». Исходная сессия заархивирована.',
      'result.verified': 'Проверка переноса, наследования, заголовка и кэша пройдена.',
      'verification.toastTitle': 'Проверка переноса не пройдена',
      'verification.noteCopy': 'Копия «{title}» создана в «{workspace}», но проверка переноса не пройдена:',
      'verification.noteMove': 'Копия «{title}» создана в «{workspace}», но исходная сессия не заархивирована, потому что проверка переноса не пройдена:',
      'verification.more': 'Ещё ошибок: {count}.',
      'verify.issue.header-mismatch': 'Поле заголовка {field}: ожидалось {expected}, получено {actual}.',
      'verify.issue.inherited-cut-mismatch': 'Длина унаследованной части: ожидалось {expected}, получено {actual}.',
      'verify.issue.event-count-mismatch': 'Число событий: ожидалось {expected}, получено {actual}.',
      'verify.issue.inherited-marker-mismatch': 'Маркер наследования end-seed: ожидалось событие {expected}, получено {actual}.',
      'verify.issue.unexpected-inherited-marker': 'В копии без наследования обнаружен inherited-маркер end-seed в событии {actual}.',
      'verify.issue.inherited-event-mismatch': 'Унаследованное событие {seq} ({type}) изменено в поле {path}: ожидалось {expected}, получено {actual}.',
      'verify.issue.event-mismatch': 'Событие {seq} ({type}) не совпадает с шаблоном переноса в поле {path}: ожидалось {expected}, получено {actual}.',
      'verify.issue.event-mismatch-count': 'Ещё отличающихся событий: {count}.',
      'verify.issue.title-mismatch': 'Заголовок не совпадает: ожидалось {expected}, получено {actual}.',
      'verify.issue.cache-missing': 'Кэш проекций с заголовком для новой сессии отсутствует.',
      'verify.issue.cache-title-mismatch': 'В кэше заголовок {actual}, ожидалось {expected}.',
      'verify.issue.cache-identity-mismatch': 'Кэш проекций записан с другой идентичностью наследования: ожидалось {expected}, получено {actual}.',
      'verify.issue.cache-identity-other': 'Кэш проекций существует, но его идентичность наследования не совпадает с новой сессией.',
      'verify.issue.cache-error': 'Ошибка проверки кэша проекций: {message}.',
      'verify.issue.title-check-failed': 'Проверка заголовка не завершилась: {message}.',
      'verify.issue.session-unreadable': 'Не удалось прочитать журнал новой сессии: {message}.',
      'verify.issue.verification-error': 'Проверка переноса завершилась ошибкой: {message}.',
      'session.untitled': 'Сессия без названия',
      'error.no-workspaces': 'Нет доступных рабочих областей.',
      'error.session-busy': 'У сессии есть активная работа. Остановите её и повторите.',
      'error.source-not-found': 'Исходная сессия не найдена.',
      'error.target-not-found': 'Целевая рабочая область не найдена.',
      'error.target-missing': 'Папка целевой рабочей области не существует.',
      'error.same-workspace': 'Нельзя переместить сессию в ту же рабочую область.',
      'error.session-unsupported': 'Эту сессию нельзя перенести (например, это субагент).',
      'error.invalid-request': 'Некорректный запрос.',
      'error.busy': 'Другая операция переноса уже выполняется.',
      'error.network': 'Не удалось связаться с хостом DSH.',
      'error.copy-failed': 'Не удалось скопировать сессию.',
      'error.archive-failed': 'Копия создана, но исходную сессию не удалось заархивировать.',
      'error.attach-failed': 'Копия создана, но её не удалось привязать к целевой рабочей области.',
      'error.repair-failed': 'Не удалось выполнить проверку заголовков.',
      'error.verification-failed': 'Проверка переноса не пройдена.',
      'error.unknown': 'Операция не выполнена.',
    }

    const TRIGGER_CSS = `
.dsh-session-transfer-action {
  border-radius: var(--dsw-radius-xs, 4px);
  cursor: pointer;
  width: 24px;
  height: 24px;
  color: var(--dsw-alias-label-tertiary, currentColor);
  background: 0 0;
  border: none;
  flex: none;
  justify-content: center;
  align-items: center;
  margin: -4px;
  padding: 0;
  display: inline-flex;
}
.dsh-session-transfer-action:focus-visible { outline-offset: -2px; }
@media (hover: hover) {
  .dsh-session-transfer-action:hover { color: var(--dsw-alias-label-primary, currentColor); }
}
`

    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '6px 8px',
      borderRadius: 'var(--dsw-radius-md, 6px)',
      border: '1px solid var(--dsw-alias-border-l4, rgba(128,128,128,.45))',
      background: 'var(--dsw-alias-bg-layer-3, Canvas)',
      color: 'var(--dsw-alias-label-primary, CanvasText)',
      font: 'inherit',
      outline: 'none',
      colorScheme: 'inherit',
    }

    const optionStyle = {
      background: 'var(--dsw-alias-bg-layer-3, Canvas)',
      color: 'var(--dsw-alias-label-primary, CanvasText)',
    }

    const buttonStyle = {
      padding: '6px 12px',
      borderRadius: 6,
      border: '1px solid rgba(128,128,128,.45)',
      background: 'transparent',
      color: 'inherit',
      font: 'inherit',
      cursor: 'pointer',
    }

    const primaryStyle = {
      ...buttonStyle,
      border: '1px solid transparent',
      background: '#3A82F7',
      color: '#fff',
      fontWeight: 600,
    }

    const labelWrapStyle = { display: 'grid', gap: 4 }
    const labelTextStyle = { fontSize: 12, opacity: 0.75 }

    const overlayStyle = {
      position: 'fixed',
      inset: 0,
      zIndex: 2000,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'rgba(0,0,0,.35)',
    }

    const dialogStyle = {
      width: 470,
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: 'calc(100vh - 32px)',
      overflowY: 'auto',
      padding: 20,
      borderRadius: 12,
      display: 'grid',
      gap: 14,
      background: 'Canvas',
      color: 'CanvasText',
      border: '1px solid rgba(128,128,128,.35)',
      boxShadow: '0 16px 48px rgba(0,0,0,.35)',
    }

    const toastOverlayStyle = {
      position: 'fixed',
      inset: 0,
      zIndex: 3000,
      pointerEvents: 'none',
      display: 'flex',
      alignItems: 'flex-end',
      justifyContent: 'flex-end',
      padding: 16,
    }

    const toastStyle = {
      pointerEvents: 'auto',
      display: 'flex',
      alignItems: 'flex-start',
      gap: 10,
      width: 'min(520px, calc(100vw - 32px))',
      padding: '12px 12px 12px 14px',
      borderRadius: 10,
      background: 'var(--dsw-alias-toast-bg, Canvas)',
      color: 'var(--dsw-alias-toast-label, CanvasText)',
      border: '1px solid var(--dsw-alias-label-error, #d9534f)',
      boxShadow: '0 12px 32px rgba(0,0,0,.28)',
    }

    const toastCloseStyle = {
      flex: 'none',
      border: 'none',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
      fontSize: 18,
      lineHeight: 1,
      padding: '0 2px',
    }

    /* ---- Request store shared by the row action and the shell overlay ---- */

    let currentRequest = null
    let nextNonce = 0
    const requestListeners = new Set()

    function getRequest() {
      return currentRequest
    }

    function setRequest(next) {
      currentRequest = next
      for (const listener of requestListeners) listener()
    }

    function subscribeRequest(listener) {
      requestListeners.add(listener)
      return () => { requestListeners.delete(listener) }
    }

    function useRequest() {
      return useSyncExternalStore(subscribeRequest, getRequest, getRequest)
    }

    function openTransfer(sessionId, displayTitle) {
      nextNonce += 1
      setRequest({ sessionId, displayTitle, nonce: nextNonce })
    }

    function closeTransfer() {
      setRequest(null)
    }

    /* ---- Global in-app notification store for failed transfer checks ---- */

    let currentToast = null
    let nextToast = 0
    const toastListeners = new Set()

    function getToast() {
      return currentToast
    }

    function setToastNotice(next) {
      currentToast = next
      for (const listener of toastListeners) listener()
    }

    function subscribeToast(listener) {
      toastListeners.add(listener)
      return () => { toastListeners.delete(listener) }
    }

    function useToast() {
      return useSyncExternalStore(subscribeToast, getToast, getToast)
    }

    function pushVerificationToast(error) {
      nextToast += 1
      setToastNotice({ nonce: nextToast, error })
    }

    function dismissToast(nonce) {
      if (currentToast?.nonce === nonce) setToastNotice(null)
    }

    /* ---- Host route client ---- */

    async function postRoute(body, signal) {
      try {
        const endpoint = new URL('api/session-transfer/run', document.baseURI)
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          credentials: 'same-origin',
          signal,
        })
        const payload = await response.json()
        if (payload !== null && typeof payload === 'object' && typeof payload.ok === 'boolean') return payload
        return { ok: false, error: { reason: 'network', message: 'Invalid response from the DSH host.' } }
      } catch (error) {
        if (signal?.aborted) return { ok: false, error: { reason: 'cancelled', message: 'cancelled' } }
        return { ok: false, error: { reason: 'network', message: error instanceof Error ? error.message : String(error) } }
      }
    }

    /* ---- Presentation helpers ---- */

    function TransferIcon(props) {
      const size = props?.size ?? 14
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
      },
      h('path', { d: 'M4 7h13' }),
      h('path', { d: 'M14 4l3 3-3 3' }),
      h('path', { d: 'M20 17H7' }),
      h('path', { d: 'M10 14l-3 3 3 3' }))
    }

    function describeIssue(issue, t) {
      if (issue === null || typeof issue !== 'object') return String(issue)
      const code = typeof issue.code === 'string' ? issue.code : ''
      const key = code.length > 0 ? `verify.issue.${code}` : ''
      const params = {
        field: issue.field ?? '',
        seq: issue.seq ?? '',
        type: issue.type ?? '',
        path: issue.path ?? '',
        expected: issue.expectedText ?? 'undefined',
        actual: issue.actualText ?? 'undefined',
        count: String(issue.count ?? ''),
        message: issue.message ?? '',
        status: issue.status ?? '',
      }
      if (key.length > 0) {
        const localized = t(key, params)
        if (typeof localized === 'string' && localized !== key) return localized
      }
      if (typeof issue.message === 'string' && issue.message.length > 0) return issue.message
      return t('error.unknown')
    }

    function verificationText(error, t) {
      const issues = Array.isArray(error?.verification?.issues) ? error.verification.issues : []
      const title = error?.title || t('session.untitled')
      const workspace = error?.targetWorkspaceTitle || ''
      const noteKey = error?.mode === MOVE_MODE ? 'verification.noteMove' : 'verification.noteCopy'
      const lines = [t(noteKey, { title, workspace })]
      if (issues.length === 0) {
        lines.push(
          typeof error?.message === 'string' && error.message.length > 0
            ? error.message
            : t('error.verification-failed'),
        )
      } else {
        for (const issue of issues) lines.push(`• ${describeIssue(issue, t)}`)
      }
      return lines.join('\n')
    }

    function errorText(error, t) {
      if (error === null || error === undefined) return ''
      const reason = typeof error.reason === 'string' ? error.reason : 'unknown'
      if (reason === 'verification-failed' && error.verification !== undefined) {
        return verificationText(error, t)
      }
      const key = `error.${reason}`
      const localized = t(key)
      if (typeof localized === 'string' && localized !== key) return localized
      return typeof error.message === 'string' && error.message.length > 0 ? error.message : t('error.unknown')
    }

    /* ---- Row action ---- */

    function SessionTransferAction({ sessionId, displayTitle, openTransfer, t }) {
      return h('button', {
        type: 'button',
        className: 'dsh-session-transfer-action',
        title: t('action.label'),
        'aria-label': t('action.label'),
        onClick: (event) => {
          event.stopPropagation()
          openTransfer(sessionId, displayTitle)
        },
      }, h(TransferIcon, { size: 14 }))
    }

    /* ---- Overlay dialog ---- */

    function TransferDialog({ request, t, loadWorkspaces, runTransfer, repairTitles, onClose }) {
      const [phase, setPhase] = useState('loading')
      const [workspaces, setWorkspaces] = useState([])
      const [sourceWorkspaceId, setSourceWorkspaceId] = useState(undefined)
      const [targetId, setTargetId] = useState('')
      const [mode, setMode] = useState(MOVE_MODE)
      const [error, setError] = useState(null)
      const [result, setResult] = useState(null)
      const [repairing, setRepairing] = useState(false)
      const [repairResult, setRepairResult] = useState(null)
      const [repairError, setRepairError] = useState(null)
      const requestRef = useRef(null)
      const repairRef = useRef(null)
      const running = phase === 'running'
      const busy = running || repairing

      useEffect(() => {
        const controller = new AbortController()
        requestRef.current = controller
        let cancelled = false
        setPhase('loading')
        loadWorkspaces(request.sessionId, controller.signal).then((outcome) => {
          if (cancelled || controller.signal.aborted) return
          if (outcome?.ok !== true) {
            setWorkspaces([])
            setSourceWorkspaceId(undefined)
            setTargetId('')
            setError(outcome?.error ?? { reason: 'unknown', message: 'Unknown error.' })
            setPhase('editing')
            return
          }
          const list = Array.isArray(outcome.value?.workspaces) ? outcome.value.workspaces : []
          const source = outcome.value?.sourceWorkspaceId
          setWorkspaces(list)
          setSourceWorkspaceId(source)
          const preferred = list.find(workspace => workspace.workspaceId !== source) ?? list[0]
          setTargetId(preferred?.workspaceId ?? '')
          setError(list.length === 0 ? { reason: 'no-workspaces', message: 'No workspaces are available.' } : null)
          setPhase('editing')
        }, (reason) => {
          if (cancelled) return
          setWorkspaces([])
          setSourceWorkspaceId(undefined)
          setTargetId('')
          setError({ reason: 'network', message: reason instanceof Error ? reason.message : String(reason) })
          setPhase('editing')
        })
        return () => {
          cancelled = true
          controller.abort()
        }
      }, [request.sessionId, loadWorkspaces])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault()
            requestRef.current?.abort()
            repairRef.current?.abort()
            onClose()
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [busy, onClose])

      useEffect(() => () => {
        requestRef.current?.abort()
        repairRef.current?.abort()
      }, [])

      const target = workspaces.find(workspace => workspace.workspaceId === targetId)
      const sameWorkspace = sourceWorkspaceId !== undefined && targetId === sourceWorkspaceId
      const blocked = phase === 'loading' || busy || target === undefined || (mode === MOVE_MODE && sameWorkspace)

      const close = () => {
        requestRef.current?.abort()
        repairRef.current?.abort()
        onClose()
      }

      const changeTarget = (nextTarget) => {
        setTargetId(nextTarget)
        setError(null)
      }

      const changeMode = (nextMode) => {
        setMode(nextMode)
        setError(null)
        if (nextMode === MOVE_MODE && targetId === sourceWorkspaceId) {
          const preferred = workspaces.find(workspace => workspace.workspaceId !== sourceWorkspaceId)
          if (preferred !== undefined) setTargetId(preferred.workspaceId)
        }
      }

      const submit = () => {
        if (blocked) return
        const controller = new AbortController()
        requestRef.current = controller
        setPhase('running')
        setError(null)
        runTransfer({
          sessionId: request.sessionId,
          workspaceId: targetId,
          mode,
        }, controller.signal).then((outcome) => {
          if (controller.signal.aborted) return
          if (outcome?.ok === true) {
            setResult(outcome.value)
            setPhase('done')
          } else {
            setError(outcome?.error ?? { reason: 'unknown', message: 'Unknown error.' })
            setPhase('editing')
          }
        }, (reason) => {
          if (controller.signal.aborted) return
          setError({ reason: 'network', message: reason instanceof Error ? reason.message : String(reason) })
          setPhase('editing')
        })
      }

      const repair = () => {
        if (busy) return
        const controller = new AbortController()
        repairRef.current = controller
        setRepairing(true)
        setRepairError(null)
        setRepairResult(null)
        repairTitles(controller.signal).then((outcome) => {
          if (controller.signal.aborted) return
          if (outcome?.ok === true) {
            setRepairResult(outcome.value)
          } else {
            setRepairError(outcome?.error ?? { reason: 'unknown', message: 'Unknown error.' })
          }
          setRepairing(false)
        }, (reason) => {
          if (controller.signal.aborted) return
          setRepairError({ reason: 'network', message: reason instanceof Error ? reason.message : String(reason) })
          setRepairing(false)
        })
      }

      const titleCounts = new Map()
      for (const workspace of workspaces) {
        const key = workspace.title || workspace.path
        titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1)
      }

      const optionLabel = (workspace) => {
        const title = workspace.title || workspace.path
        return (titleCounts.get(title) ?? 0) > 1 ? `${title} — ${workspace.path}` : title
      }

      const sessionTitle = request.displayTitle || t('session.untitled')
      const sourceBlock = h('div', { style: { display: 'grid', gap: 2 } },
        h('span', { style: labelTextStyle }, t('dialog.session')),
        h('span', { style: { fontWeight: 600, wordBreak: 'break-word' } }, sessionTitle))

      let body
      if (phase === 'done') {
        const resultWorkspace = result?.targetWorkspaceTitle
          ?? workspaces.find(workspace => workspace.workspaceId === targetId)?.title
          ?? ''
        const resultTitle = result?.title || request.displayTitle || t('session.untitled')
        const resultKey = result?.mode === MOVE_MODE ? 'result.move' : 'result.copy'
        body = h('div', { role: 'status', style: { display: 'grid', gap: 6 } },
          h('p', { style: { margin: 0 } }, t(resultKey, { title: resultTitle, workspace: resultWorkspace })),
          result?.repairedSource === true
            ? h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75 } }, t('result.repairedSource'))
            : null,
          result?.verification?.ok === true
            ? h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75 } }, t('result.verified'))
            : null)
      } else if (phase === 'loading') {
        body = h('div', { style: { display: 'grid', gap: 12 } },
          sourceBlock,
          h('div', { style: { fontSize: 13, opacity: 0.75 } }, t('dialog.loading')))
      } else {
        const repairFixedTitles = (repairResult?.fixedSessions ?? [])
          .map(session => session.title || session.sessionId)
          .filter(Boolean)
        const repairFailedIds = (repairResult?.failures ?? [])
          .map(failure => failure.sessionId)
          .filter(Boolean)
        const repairSummary = repairResult === null
          ? null
          : h('div', { role: 'status', style: { display: 'grid', gap: 4, fontSize: 12, opacity: 0.85 } },
            h('span', {}, t('repair.summary', {
              scanned: String(repairResult.scanned ?? 0),
              fixed: String(repairResult.fixed ?? 0),
              clean: String(repairResult.clean ?? 0),
              live: String(repairResult.skippedLive ?? 0),
              format: String(repairResult.skippedFormat ?? 0),
              failed: String(repairResult.failed ?? 0),
            })),
            repairFixedTitles.length > 0
              ? h('span', {}, t('repair.fixedList', { titles: repairFixedTitles.join(', ') }))
              : null,
            repairFailedIds.length > 0
              ? h('span', { style: { color: '#d9534f' } }, t('repair.failures', { titles: repairFailedIds.join(', ') }))
              : null,
            (repairResult.fixed ?? 0) === 0 && (repairResult.failed ?? 0) === 0
              ? h('span', {}, t('repair.none'))
              : null)
        body = h('div', { style: { display: 'grid', gap: 12 } },
          sourceBlock,
          h('label', { style: labelWrapStyle },
            h('span', { style: labelTextStyle }, t('dialog.target')),
            h('select', {
              value: targetId,
              disabled: busy,
              autoFocus: true,
              style: inputStyle,
              onChange: event => changeTarget(event.target.value),
            }, workspaces.map(workspace => h('option', {
              key: workspace.workspaceId,
              value: workspace.workspaceId,
              disabled: mode === MOVE_MODE && workspace.workspaceId === sourceWorkspaceId,
              style: optionStyle,
            }, optionLabel(workspace))))),
          h('label', { style: labelWrapStyle },
            h('span', { style: labelTextStyle }, t('dialog.mode')),
            h('select', {
              value: mode,
              disabled: busy,
              style: inputStyle,
              onChange: event => changeMode(event.target.value),
            },
            h('option', { value: MOVE_MODE, style: optionStyle }, t('dialog.mode.move')),
            h('option', { value: COPY_MODE, style: optionStyle }, t('dialog.mode.copy')))),
          mode === MOVE_MODE
            ? h('div', { style: { fontSize: 12, opacity: 0.75, lineHeight: 1.5 } }, t('dialog.note.move'))
            : null,
          sameWorkspace
            ? h('div', { style: { fontSize: 12, color: '#d9534f' } }, t('dialog.sameWorkspace'))
            : null,
          error !== null
            ? h('div', { role: 'alert', style: { fontSize: 13, color: '#d9534f', whiteSpace: 'pre-wrap' } }, errorText(error, t))
            : null,
          h('div', { style: { display: 'grid', gap: 8, borderTop: '1px solid rgba(128,128,128,.25)', paddingTop: 10 } },
            h('span', { style: { fontSize: 12, opacity: 0.75, lineHeight: 1.5 } }, t('repair.note')),
            h('button', {
              type: 'button',
              style: { ...buttonStyle, opacity: busy ? 0.55 : 1 },
              disabled: busy,
              onClick: repair,
            }, repairing ? t('repair.working') : t('repair.action')),
            repairSummary,
            repairError !== null
              ? h('div', { role: 'alert', style: { fontSize: 13, color: '#d9534f', whiteSpace: 'pre-wrap' } }, errorText(repairError, t))
              : null))
      }

      let footer
      if (phase === 'done') {
        footer = h('button', { type: 'button', style: primaryStyle, onClick: close }, t('dialog.close'))
      } else {
        footer = h(React.Fragment, null,
          h('button', {
            type: 'button',
            style: { ...buttonStyle, opacity: busy ? 0.55 : 1 },
            disabled: busy,
            onClick: close,
          }, t('dialog.cancel')),
          phase === 'loading'
            ? null
            : h('button', {
              type: 'button',
              style: { ...primaryStyle, opacity: blocked ? 0.55 : 1 },
              disabled: blocked,
              onClick: submit,
            }, running ? t('dialog.working') : mode === MOVE_MODE ? t('dialog.move') : t('dialog.copy')))
      }

      return h('div', {
        style: overlayStyle,
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && !busy) close()
        },
      }, h('div', {
        role: 'dialog',
        'aria-modal': true,
        'aria-label': t('dialog.title'),
        style: dialogStyle,
      },
      h('div', { style: { display: 'grid', gap: 4 } },
        h('strong', { style: { fontSize: 15 } }, t('dialog.title')),
        h('span', { style: { fontSize: 12, opacity: 0.75, lineHeight: 1.5 } }, t('dialog.description'))),
      body,
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 } }, footer)))
    }

    function SessionTransferOverlay({ t, loadWorkspaces, runTransfer, repairTitles }) {
      const request = useRequest()
      if (request === null) return null
      return h(TransferDialog, {
        key: request.nonce,
        request,
        t,
        loadWorkspaces,
        runTransfer,
        repairTitles,
        onClose: closeTransfer,
      })
    }

    function SessionTransferToast({ t }) {
      const toast = useToast()
      useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => dismissToast(toast.nonce), 15000)
        return () => clearTimeout(timer)
      }, [toast])
      if (toast === null) return null
      const error = toast.error
      const issues = Array.isArray(error?.verification?.issues) ? error.verification.issues : []
      const title = error?.title || t('session.untitled')
      const workspace = error?.targetWorkspaceTitle || ''
      const noteKey = error?.mode === MOVE_MODE ? 'verification.noteMove' : 'verification.noteCopy'
      const lines = issues.slice(0, 2).map(issue => describeIssue(issue, t))
      if (lines.length === 0) {
        lines.push(
          typeof error?.message === 'string' && error.message.length > 0
            ? error.message
            : t('error.verification-failed'),
        )
      }
      const remaining = Math.max(0, issues.length - lines.length)
      return h('div', { style: toastOverlayStyle },
        h('div', { role: 'alert', 'aria-live': 'assertive', style: toastStyle },
          h('div', { style: { flex: '1 1 auto', minWidth: 0, display: 'grid', gap: 4 } },
            h('strong', { style: { fontSize: 13, color: 'var(--dsw-alias-label-error, #d9534f)' } }, t('verification.toastTitle')),
            h('span', { style: { fontSize: 12, opacity: 0.85, lineHeight: 1.45 } }, t(noteKey, { title, workspace })),
            ...lines.map((line, index) => h('span', {
              key: index,
              style: { fontSize: 12, lineHeight: 1.45, whiteSpace: 'pre-wrap' },
            }, line)),
            remaining > 0
              ? h('span', { style: { fontSize: 12, opacity: 0.75 } }, t('verification.more', { count: String(remaining) }))
              : null),
          h('button', {
            type: 'button',
            style: toastCloseStyle,
            'aria-label': t('dialog.close'),
            title: t('dialog.close'),
            onClick: () => dismissToast(toast.nonce),
          }, '×')))
    }

    /* ---- Plugin entry ---- */

    const inject = ['slots', 'sessions', 'locale']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { en, ru }), 'session-transfer: dictionaries')

      ctx.effect(() => {
        const id = 'dsh-session-transfer-style'
        if (document.getElementById(id) !== null) return () => {}
        const style = document.createElement('style')
        style.id = id
        style.textContent = TRIGGER_CSS
        document.head.appendChild(style)
        return () => { style.remove() }
      }, 'session-transfer: styles')

      const injected = {
        openTransfer,
        loadWorkspaces: (sessionId, signal) => postRoute({ action: 'workspaces', sessionId }, signal),
        runTransfer: async (payload, signal) => {
          try {
            const outcome = await postRoute({ action: 'transfer', ...payload }, signal)
            if (outcome?.ok === false && outcome.error?.reason === 'verification-failed') {
              pushVerificationToast(outcome.error)
            }
            return outcome
          } finally {
            await ctx.sessions.refresh().catch((error) => {
              ctx.logger.warn('session-transfer: session list refresh failed', error)
            })
          }
        },
        repairTitles: async (signal) => {
          try {
            return await postRoute({ action: 'repair-titles' }, signal)
          } finally {
            await ctx.sessions.refresh().catch((error) => {
              ctx.logger.warn('session-transfer: session list refresh failed', error)
            })
          }
        },
      }

      ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.row.action',
        id: 'session-transfer',
        order: 300,
        locale: NS,
        inject: () => injected,
      }, SessionTransferAction))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'session-transfer-dialog',
        locale: NS,
        inject: () => injected,
      }, SessionTransferOverlay))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'session-transfer-toast',
        locale: NS,
        inject: () => ({}),
      }, SessionTransferToast))
    }

    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
