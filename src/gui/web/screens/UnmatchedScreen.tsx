import { CircleAlert, FolderOpen, Inbox, LoaderCircle, RefreshCw, Settings } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { UnmatchedNode } from '../../../core/library/libraryTypes.ts'
import { isVideoItem } from '../../../core/planSummary.ts'
import {
  assignReducer,
  assignResult,
  initialAssign,
  parentFolder,
  type AssignAction,
  type AssignBlocker,
  type AssignState,
} from '../assignView.ts'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { ScanWarnings } from '../components/ScanWarnings.tsx'
import { TAB_LABELS } from '../labels.ts'
import { useRuns } from '../RunsProvider.tsx'
import { fileName, videoCountLabel, videoName } from '../runText.ts'
import { useGridKeys } from '../useGridKeys.ts'
import type { AssignStart } from '../useRun.ts'
import type { ScanState } from '../useWorkspace.ts'
import { AssignPanel } from './AssignPanel.tsx'
import { RunPanel } from './RunPanel.tsx'
import { AssignResultPanel, sizeLabel, UnmatchedDetail } from './UnmatchedDetail.tsx'
import { useConfigDraft } from '../useConfigDraft.ts'

export interface UnmatchedScreenProps {
  scan: ScanState<UnmatchedNode[]>
  /** The run on the screen, kept until its result is closed. */
  run: AssignStart | null
  /** Counts the ends of runs; the server drops the preview at each. */
  runEnds: number
  /** The operation a move has to wait for. */
  blocker: AssignBlocker | null
  onRescan: () => void
  onMove: (tab: AssignStart['tab'], previewId: string) => void
  onRunClosed: () => void
  onOpen: (page: 'settings' | 'processes') => void
}

/** The page of unrecognized videos: their list, why each is here, and its assignment. It stays mounted, so what was chosen on it is kept. */
export function UnmatchedScreen({ scan, run, runEnds, blocker, onRescan, onMove, onRunClosed, onOpen }: UnmatchedScreenProps) {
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
  useEffect(() => changeAssign({ type: 'refreshed' }), [runEnds])

  const result = run === null ? null : assignResult(controls)
  const isRunGoing = run !== null && result === null
  // after a reload only the run knows which video it moves
  const runVideo = run === null ? undefined : controls.state.items.find(isVideoItem)
  const activeId = runVideo?.key ?? opened?.id ?? null

  const openVideo = useCallback(
    (id: string) => {
      if (isRunGoing) return
      if (run !== null) onRunClosed()
      setOpened(view?.find((node) => node.id === id) ?? null)
      setAssign(null)
    },
    [isRunGoing, run, onRunClosed, view],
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
        )
      case 'ready':
        return (
          <>
            <div className="library-notices">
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
              <UnmatchedTable nodes={scan.view} activeId={activeId} isLocked={isRunGoing} onOpen={openVideo} />
            )}
          </>
        )
    }
  }

  function sidePanel(): ReactNode {
    if (run !== null) {
      if (result === null) {
        const name = runVideo === undefined ? fileName(opened?.path ?? '') : videoName(runVideo)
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
    if (assign === null) {
      return <UnmatchedDetail node={opened} config={config} onAssign={() => setAssign(initialAssign(opened.titleGuess))} onClose={closePanel} />
    }
    return (
      <AssignPanel
        key={opened.id}
        node={opened}
        state={assign}
        config={config}
        blocker={blocker}
        onChange={changeAssign}
        onMove={onMove}
        onOpenSettings={() => onOpen('settings')}
        onCancel={() => setAssign(null)}
        onClose={closePanel}
      />
    )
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
    if (run !== null) onRunClosed()
    setOpened(null)
    setAssign(null)
  }
}

interface UnmatchedTableProps {
  nodes: readonly UnmatchedNode[]
  activeId: string | null
  /** While the run goes on its panel stays, so no row opens. */
  isLocked: boolean
  onOpen: (id: string) => void
}

// the page redraws with every event of a run, the list does not
const UnmatchedTable = memo(function UnmatchedTable({ nodes, activeId, isLocked, onOpen }: UnmatchedTableProps) {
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
            className={`plan-row${isLocked ? '' : ' plan-row-clickable'}`}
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
