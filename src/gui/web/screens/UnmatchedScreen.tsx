import { CircleAlert, FolderOpen, Inbox, LoaderCircle, RefreshCw, Settings } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { UnmatchedNode } from '../../../core/library/libraryTypes.ts'
import { isVideoItem } from '../../../core/planSummary.ts'
import {
  assignNotice,
  assignReducer,
  assignResult,
  assignRunView,
  initialAssign,
  parentFolder,
  type AssignAction,
  type AssignState,
} from '../assignView.ts'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import type { PlaceQueue } from '../components/QueueNotices.tsx'
import { ScanWarnings } from '../components/ScanWarnings.tsx'
import { isPending, waitingWith } from '../flow.ts'
import { TAB_LABELS } from '../labels.ts'
import { useRuns } from '../RunsProvider.tsx'
import { fileName, videoCountLabel, videoName } from '../runText.ts'
import { useGridKeys } from '../useGridKeys.ts'
import type { ScanState, ShownAssign } from '../useWorkspace.ts'
import { AssignPanel } from './AssignPanel.tsx'
import { RunPanel } from './RunPanel.tsx'
import { AssignResultPanel, sizeLabel, UnmatchedDetail } from './UnmatchedDetail.tsx'
import { useConfigDraft } from '../useConfigDraft.ts'

export interface UnmatchedScreenProps {
  scan: ScanState<UnmatchedNode[]>
  /** The run on the screen, kept until its result is closed. */
  run: ShownAssign | null
  /** The server drops the preview whenever a run begins or ends: this counts the ends, `activeRunId` changes with both. */
  runEnds: number
  activeRunId: string | null
  /** The assign runs of the queue, of every video. */
  queue: PlaceQueue
  onRescan: () => void
  /** Resolves once the run is in the queue or was refused. */
  onMove: (tab: ShownAssign['tab'], source: string, previewId: string) => Promise<boolean>
  onRunClosed: () => void
  onOpen: (page: 'settings' | 'processes') => void
}

/** The page of unrecognized videos: their list, why each is here, and its assignment. It stays mounted, so what was chosen on it is kept. */
export function UnmatchedScreen({ scan, run, runEnds, activeRunId, queue, onRescan, onMove, onRunClosed, onOpen }: UnmatchedScreenProps) {
  const config = useConfigDraft(scan.kind)
  const controls = useRuns().unmatched
  const [opened, setOpened] = useState<UnmatchedNode | null>(null)
  const [assign, setAssign] = useState<AssignState | null>(null)
  const page = useRef<HTMLDivElement>(null)
  const changeAssign = useCallback((action: AssignAction) => {
    setAssign((state) => (state === null ? null : assignReducer(state, action)))
  }, [])

  const view = scan.kind === 'ready' ? scan.view : null
  const [seenView, setSeenView] = useState<UnmatchedNode[] | null>(null)
  if (view !== null && view !== seenView) {
    setSeenView(view)
    const node = view.find((candidate) => candidate.id === opened?.id) ?? null
    setOpened(node)
    // a scan also follows saved settings, and those can change where the video goes
    if (node === null) setAssign(null)
    else changeAssign({ type: 'refreshed' })
  }
  useEffect(() => changeAssign({ type: 'refreshed' }), [runEnds, activeRunId])

  const result = run === null ? null : assignResult(controls)
  const isRunGoing = run !== null && result === null
  const runVideo = run === null ? undefined : controls.state.items.find(isVideoItem)
  // after a reload only the run knows which video it moves
  const runSource = runVideo?.key ?? run?.source ?? null
  const runView = run === null ? 'hidden' : assignRunView(runSource, opened?.id ?? null, result)
  const isRunShown = runView === 'panel'
  const isResultShown = isRunShown && result !== null
  const activeId = (isRunShown ? runSource : null) ?? opened?.id ?? null

  const openVideo = useCallback(
    (id: string) => {
      if (isResultShown) onRunClosed()
      setOpened(view?.find((node) => node.id === id) ?? null)
      setAssign(null)
    },
    [isResultShown, onRunClosed, view],
  )

  const folder = config?.unmatchedPath || null
  const side = sidePanel()
  return (
    <div className="inbox" ref={page}>
      <PageHeader
        title={TAB_LABELS.unmatched}
        subtitle={subtitle()}
        actions={
          view !== null && view.length > 0 && !isRunGoing ? (
            <Button icon={RefreshCw} onClick={onRescan}>
              Prehľadať znova
            </Button>
          ) : undefined
        }
      />
      <div className="inbox-body">
        <div className="inbox-main">
          <div className={`inbox-table${scan.kind === 'scanning' ? ' unmatched-scanning' : ''}`}>{list()}</div>
          {side !== null && <div className="inbox-side">{side}</div>}
        </div>
      </div>
    </div>
  )

  function subtitle(): string | undefined {
    switch (scan.kind) {
      case 'scanning':
        return 'Prechádzam priečinok'
      case 'error':
        return undefined
      case 'ready':
        return `${videoCountLabel(scan.count)} v ${folder ?? 'priečinku nerozpoznaných'}`
    }
  }

  function list(): ReactNode {
    switch (scan.kind) {
      case 'scanning':
        return <EmptyState icon={LoaderCircle} title="Prechádzam priečinok" text={folder ?? undefined} />
      case 'error':
        if (config?.unmatchedPath === '') {
          return (
            <EmptyState
              icon={FolderOpen}
              title="Priečinok nerozpoznaných nie je nastavený"
              text="Nastav ho a uvidíš tu videá, ktoré sa nepodarilo zaradiť."
              action={
                <Button kind="primary" icon={Settings} onClick={() => onOpen('settings')}>
                  Otvoriť Nastavenia
                </Button>
              }
            />
          )
        }
        return (
          <>
            <div className="library-notices">{resultNotice()}</div>
            <EmptyState
              icon={CircleAlert}
              title="Priečinok sa nedá prejsť"
              text={scan.reason}
              action={
                <Button icon={RefreshCw} onClick={onRescan}>
                  Skúsiť znova
                </Button>
              }
            />
          </>
        )
      case 'ready':
        return (
          <>
            <div className="library-notices">
              {resultNotice()}
              <ScanWarnings warnings={scan.warnings} />
            </div>
            {scan.view.length === 0 ? (
              <EmptyState
                icon={Inbox}
                title="Všetko je zaradené"
                text="V priečinku nerozpoznaných nie sú žiadne videá."
                action={
                  <Button icon={RefreshCw} onClick={onRescan}>
                    Prehľadať znova
                  </Button>
                }
              />
            ) : (
              <UnmatchedTable nodes={scan.view} activeId={activeId} onOpen={openVideo} />
            )}
          </>
        )
    }
  }

  /** The result that has no panel because another video is open. */
  function resultNotice(): ReactNode {
    if (run === null || result === null || runView !== 'notice') return null
    const { tone, text } = assignNotice(result, run.tab, runSource)
    return (
      <Notice
        tone={tone}
        role={tone === 'danger' ? 'alert' : 'status'}
        action={
          <>
            <Button onClick={showResult}>Zobraziť výsledok</Button>
            <Button kind="quiet" onClick={onRunClosed}>
              Zavrieť
            </Button>
          </>
        }
      >
        {text}
      </Notice>
    )
  }

  /** A moved video has left the list; the panel then belongs to no video but the run's. */
  function showResult() {
    setOpened(view?.find((node) => node.id === runSource) ?? null)
    setAssign(null)
  }

  function sidePanel(): ReactNode {
    if (run !== null && isRunShown) {
      if (result === null) {
        const name = runVideo === undefined ? fileName(runSource ?? '') : videoName(runVideo)
        return <RunPanel slot="unmatched" run={controls} now={new Date()} video={name} />
      }
      const stayed = result.kind === 'stayed' ? view?.find((node) => node.id === result.source) : undefined
      return (
        <AssignResultPanel
          result={result}
          tab={run.tab}
          onAssignAgain={stayed === undefined ? null : () => assignAgain(stayed)}
          onOpenProcesses={() => onOpen('processes')}
          onClose={closePanel}
        />
      )
    }
    if (opened === null) return null
    const ownQueue = { ...queue, entries: waitingWith(queue.entries, [opened.path]) }
    if (assign === null || ownQueue.entries.some(isPending)) {
      return <UnmatchedDetail node={opened} config={config} queue={ownQueue} onAssign={() => setAssign(initialAssign(opened.titleGuess))} onClose={closePanel} />
    }
    return (
      <AssignPanel
        key={opened.id}
        node={opened}
        state={assign}
        config={config}
        queue={ownQueue}
        onChange={changeAssign}
        onMove={(tab, previewId) => void move(tab, opened.path, previewId)}
        onOpenSettings={() => onOpen('settings')}
        onCancel={() => setAssign(null)}
        onClose={closePanel}
      />
    )
  }

  /** The server holds the preview no more, whether the run was taken or refused. */
  async function move(tab: ShownAssign['tab'], source: string, previewId: string) {
    await onMove(tab, source, previewId)
    changeAssign({ type: 'refreshed' })
  }

  /** Goes from a result back to the choice; after a reload there is none and it starts anew. */
  function assignAgain(node: UnmatchedNode) {
    onRunClosed()
    setOpened(node)
    setAssign((state) => (state !== null && opened?.id === node.id ? state : initialAssign(node.titleGuess)))
  }

  function closePanel() {
    const rows = page.current
    const row = rows?.querySelector<HTMLElement>('[data-row][aria-current]') ?? rows?.querySelector<HTMLElement>('[data-row]')
    row?.focus()
    if (isResultShown) onRunClosed()
    setOpened(null)
    setAssign(null)
  }
}

interface UnmatchedTableProps {
  nodes: readonly UnmatchedNode[]
  activeId: string | null
  onOpen: (id: string) => void
}

// the page redraws with every event of a run, the list does not
const UnmatchedTable = memo(function UnmatchedTable({ nodes, activeId, onOpen }: UnmatchedTableProps) {
  const items = useMemo(() => nodes.map(({ id }) => ({ id, depth: 0, isExpandable: false })), [nodes])
  const keys = useGridKeys({ items, columns: 1, onToggleExpanded: onOpen, onToggleSelected: onOpen, onOpen })
  return (
    <div ref={keys.ref} className="plan-grid unmatched-table" role="grid" aria-label={TAB_LABELS.unmatched} onBlur={keys.onBlur}>
      <div className="plan-row plan-head" role="row">
        <span role="columnheader">Súbor</span>
        <span role="columnheader">Priečinok</span>
        <span role="columnheader">Veľkosť</span>
      </div>
      {nodes.map((node) => {
        const name = fileName(node.path)
        const folder = parentFolder(node.path)
        return (
          <div
            key={node.id}
            className="plan-row plan-row-clickable"
            role="row"
            data-row
            tabIndex={node.id === keys.tabbableId ? 0 : -1}
            aria-current={node.id === activeId || undefined}
            onFocus={() => keys.onFocus(node.id)}
            onKeyDown={(event) => keys.onKeyDown(node.id, event)}
            onClick={() => onOpen(node.id)}
          >
            <span role="gridcell" className="plan-label" title={name}>
              {name}
            </span>
            <span role="gridcell" className="plan-source" title={folder}>
              {folder}
            </span>
            <span role="gridcell" className="plan-source">
              {sizeLabel(node)}
            </span>
          </div>
        )
      })}
    </div>
  )
})
