import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';

import { ConfirmDialog } from '../content/confirm-dialog';
import { FinishTrackerDialog } from '../content/finish-tracker-dialog';
import { StartTrackerDialog } from '../content/start-tracker-dialog';
import { formatDuration, formatStopwatch, formatText, formatTimerLabel, getLiveElapsedSeconds } from '../lib/live-tracker';
import { readFrameMessage, type PanelFrameState, type PanelLayout } from '../messaging/panel';
import { signedInLabel } from '../shared/display-name';
import { saveFabVisible } from '../shared/fab-visibility';
import type { CreateTrackerInput, Tracker, TrackerProject } from '../shared/tracker';
import type { AuthState } from '../shared/types';
import content from '../ui/content.json';
import { useAuthController } from '../ui/use-auth-controller';
import { useNow } from '../ui/use-now';
import { usePauseResumeButton } from '../ui/use-pause-resume-button';
import { useTrackerController } from '../ui/use-tracker-controller';
import { sendPanelMessage } from './host-connection';
import { useCoverGuard } from './use-cover-guard';

const HIDE_NOTE_ID = 'soft-bee-tracker-hide-note';
// How long the panel may stay hidden while it loads. After that it shows a loading text, so a click never seems ignored.
const LOADING_REVEAL_MS = 600;
const REFUSAL_MESSAGES = { covered: content.fab.covered, early: content.fab.early };

interface PanelProps {
  port: chrome.runtime.Port;
  initialFrame: PanelFrameState;
}

export function Panel({ port, initialFrame }: PanelProps) {
  const { state, error: authError, login } = useAuthController({ verify: true });
  const isSignedIn = state?.status === 'signed-in';
  const tracker = useTrackerController(Boolean(isSignedIn));
  const frame = useFrameState(port, initialFrame);
  const [isStartOpen, setIsStartOpen] = useState(false);
  // the timer each dialog was opened for; null while that dialog is closed
  const [finishTrackerId, setFinishTrackerId] = useState<string | null>(null);
  const [discardTrackerId, setDiscardTrackerId] = useState<string | null>(null);
  const stripRef = useRef<HTMLElement | null>(null);
  const activeTrackerId = tracker.tracker?.id ?? null;
  const project = useProjectName(tracker.tracker?.projectId ?? null, tracker.loadProjects);
  const isContentReady = authError !== null || (state !== null && !tracker.isLoading && (tracker.tracker === null || project.isLoaded));
  // Stays true after the first load, so later changes never bring the loading text back.
  const [isSettled, setIsSettled] = useState(isContentReady);
  const isRevealDue = useDelayPassed(LOADING_REVEAL_MS);
  const isFinishOpen = finishTrackerId !== null;
  const isDiscardOpen = discardTrackerId !== null;

  if (isContentReady && !isSettled) {
    setIsSettled(true);
  }

  // a new timer needs a signed-in user and no active timer
  if (isStartOpen && (!isSignedIn || activeTrackerId !== null)) {
    setIsStartOpen(false);
  }

  // close the dialog once its timer is gone. only hiding it would bring it back for a later timer
  if (finishTrackerId !== null && finishTrackerId !== activeTrackerId) {
    setFinishTrackerId(null);
  }

  if (discardTrackerId !== null && discardTrackerId !== activeTrackerId) {
    setDiscardTrackerId(null);
  }

  const isDialogOpen = isStartOpen || ((isFinishOpen || isDiscardOpen) && tracker.tracker !== null);
  // The iframe changes shape a moment after the panel asks for it. Nothing shows in the wrong shape.
  const isDialogShown = isDialogOpen && frame.kind === 'dialog';
  const isStripHidden = isDialogOpen || frame.kind === 'dialog';

  // Each loading step has its own width. Shown one by one, they make the panel blink and jump sideways.
  useReportedLayout(port, stripRef, isDialogOpen, isSettled || isRevealDue);

  const refusal = useCoverGuard(getShownSurface(isDialogShown, isStripHidden));
  const notice = refusal ? REFUSAL_MESSAGES[refusal] : (authError ?? tracker.error);

  useEffect(() => {
    if (isDialogOpen) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        sendPanelMessage(port, { type: 'CLOSE' });
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isDialogOpen, port]);

  function handleLoginClick() {
    void login();
  }

  async function handleStartOpen() {
    tracker.clearError();
    const active = await tracker.refresh({ silent: true });

    if (active) {
      return;
    }

    setIsStartOpen(true);
  }

  function handleStartClose() {
    setIsStartOpen(false);
  }

  // No refresh first: it could turn a click on Pause into a resume. The server refuses an outdated action.
  function handlePauseResume(shown: Tracker) {
    if (shown.liveStatus === 'start') {
      void tracker.pause(shown.id);
      return;
    }

    if (shown.liveStatus === 'pause') {
      void tracker.resume(shown.id);
    }
  }

  function handleStopClick() {
    void (async () => {
      tracker.clearError();
      const active = await tracker.refresh({ silent: true });

      if (!active) {
        return;
      }

      setFinishTrackerId(active.id);
    })();
  }

  function handleFinishClose() {
    setFinishTrackerId(null);
  }

  async function handleFinish(entry: CreateTrackerInput) {
    if (finishTrackerId === null) {
      return false;
    }

    return tracker.finish({ trackerId: finishTrackerId, entry });
  }

  function handleDiscardClick() {
    void (async () => {
      tracker.clearError();
      const active = await tracker.refresh({ silent: true });

      if (!active) {
        return;
      }

      setDiscardTrackerId(active.id);
    })();
  }

  function handleDiscardClose() {
    setDiscardTrackerId(null);
  }

  function handleDiscardConfirm() {
    if (discardTrackerId === null) {
      return;
    }

    void tracker.discard(discardTrackerId).then((didDiscard) => {
      if (didDiscard) {
        setDiscardTrackerId(null);
      }
    });
  }

  function handleRetryClick() {
    void tracker.refresh();
  }

  function handleStartOpenClick() {
    void handleStartOpen();
  }

  function handleHideClick() {
    void saveFabVisible(false).catch(() => {
      // The button stays visible when extension storage rejects the write.
    });
  }

  return (
    <>
      <TrackerStrip
        state={state}
        error={notice}
        tracker={tracker.tracker}
        projectName={project.name}
        isTrackerKnown={tracker.isKnown}
        isLoadingTracker={!isSettled || tracker.isLoading}
        isBusy={tracker.isBusy}
        onLogin={handleLoginClick}
        onRetry={handleRetryClick}
        onStart={handleStartOpenClick}
        onPauseResume={handlePauseResume}
        onStop={handleStopClick}
        onDiscard={handleDiscardClick}
        onHide={handleHideClick}
        stripRef={stripRef}
        availableWidth={frame.availableWidth}
        isHidden={isStripHidden}
      />

      {isDialogShown && isStartOpen ? (
        <StartTrackerDialog
          isBusy={tracker.isBusy}
          notice={notice}
          loadProjects={tracker.loadProjects}
          onClose={handleStartClose}
          onStart={tracker.start}
        />
      ) : null}

      {isDialogShown && isFinishOpen && tracker.tracker ? (
        <FinishTrackerDialog
          key={finishTrackerId}
          tracker={tracker.tracker}
          isBusy={tracker.isBusy}
          notice={notice}
          loadProjects={tracker.loadProjects}
          onClose={handleFinishClose}
          onFinish={handleFinish}
        />
      ) : null}

      {isDialogShown && isDiscardOpen && tracker.tracker ? (
        <DiscardConfirm
          tracker={tracker.tracker}
          loadProjects={tracker.loadProjects}
          isBusy={tracker.isBusy}
          notice={notice}
          onConfirm={handleDiscardConfirm}
          onClose={handleDiscardClose}
        />
      ) : null}
    </>
  );
}

function TrackerStrip({
  state,
  error,
  tracker,
  projectName,
  isTrackerKnown,
  isLoadingTracker,
  isBusy,
  onLogin,
  onRetry,
  onStart,
  onPauseResume,
  onStop,
  onDiscard,
  onHide,
  stripRef,
  availableWidth,
  isHidden
}: TrackerStripProps) {
  const isLive = Boolean(tracker) && state?.status === 'signed-in' && !isLoadingTracker;

  return (
    <section
      ref={stripRef}
      className='strip'
      data-mode={isLive ? 'live' : 'idle'}
      data-size={getStripSize(availableWidth)}
      data-hidden={isHidden ? 'true' : 'false'}
      style={{ '--available-width': `${availableWidth}px` } as CSSProperties}
      aria-label={content.fab.region}
    >
      <div className='strip-main'>
        <StripBody
          state={state}
          tracker={tracker}
          projectName={projectName}
          isTrackerKnown={isTrackerKnown}
          isLoadingTracker={isLoadingTracker}
          isBusy={isBusy}
          onLogin={onLogin}
          onRetry={onRetry}
          onStart={onStart}
          onPauseResume={onPauseResume}
          onStop={onStop}
          onDiscard={onDiscard}
        />
        <button
          className='hide-fab'
          type='button'
          title={isLive ? undefined : content.fab.hideHint}
          aria-describedby={isLive ? HIDE_NOTE_ID : undefined}
          onClick={onHide}
        >
          {content.fab.hide}
        </button>
      </div>
      {error ? <p className='error'>{error}</p> : null}
    </section>
  );
}

function StripBody({
  state,
  tracker,
  projectName,
  isTrackerKnown,
  isLoadingTracker,
  isBusy,
  onLogin,
  onRetry,
  onStart,
  onPauseResume,
  onStop,
  onDiscard
}: StripBodyProps) {
  if (isLoadingTracker) {
    return <p className='status'>{content.fab.loadingTracker}</p>;
  }

  if (state === null) {
    return <p className='status'>{content.fab.checking}</p>;
  }

  if (state.status === 'misconfigured') {
    return <p className='status'>{content.fab.misconfigured}</p>;
  }

  if (state.status === 'signed-out') {
    return (
      <>
        <p className='status'>{content.fab.loginHint}</p>
        <button className='login' type='button' data-harmless onClick={onLogin}>
          {content.fab.login}
        </button>
      </>
    );
  }

  if (tracker) {
    return (
      <ActiveTrackerStrip
        tracker={tracker}
        projectName={projectName}
        isBusy={isBusy}
        onPauseResume={onPauseResume}
        onStop={onStop}
        onDiscard={onDiscard}
      />
    );
  }

  if (!isTrackerKnown) {
    return (
      <>
        <p className='status'>{content.fab.loadFailed}</p>
        <div className='controls'>
          <button type='button' className='primary-action' data-harmless onClick={onRetry}>
            {content.fab.retry}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className='copy'>
        <p className='eyebrow'>{signedInLabel(state, content.popup.signedInAs)}</p>
        <p className='status'>{content.fab.notTracking}</p>
      </div>
      <div className='controls'>
        <button type='button' className='primary-action' disabled={isBusy} onClick={onStart}>
          {content.fab.start}
        </button>
      </div>
    </>
  );
}

function ActiveTrackerStrip({ tracker, projectName, isBusy, onPauseResume, onStop, onDiscard }: ActiveTrackerStripProps) {
  const pauseResumeButton = usePauseResumeButton(tracker, onPauseResume);
  const isRunning = tracker.liveStatus === 'start';
  const now = useNow(isRunning);
  const elapsedSeconds = getLiveElapsedSeconds(tracker, now);
  const title = tracker.description?.trim() || projectName;

  return (
    <div className='live-card' aria-label={content.liveWidget.label}>
      <button
        type='button'
        className='icon-button accent'
        aria-label={isRunning ? content.liveWidget.pause : content.liveWidget.resume}
        title={isRunning ? content.liveWidget.pause : content.liveWidget.resume}
        disabled={isBusy}
        {...pauseResumeButton}
      >
        {isRunning ? <PauseIcon /> : <PlayIcon />}
      </button>

      <div className='live-meta'>
        <span className='live-project'>
          <span className='pulse' data-running={isRunning ? 'true' : 'false'} aria-hidden='true' />
          <span className='project' title={title}>
            {projectName}
          </span>
        </span>
        <span
          className='timer'
          role='timer'
          aria-label={isRunning ? content.liveWidget.elapsed : content.liveWidget.pausedAt}
          title={formatStopwatch(elapsedSeconds)}
          data-running={isRunning ? 'true' : 'false'}
        >
          {formatTimerLabel(elapsedSeconds)}
        </span>
      </div>

      <div className='live-actions'>
        <button
          type='button'
          className='icon-button accent'
          aria-label={content.liveWidget.stopAndSave}
          title={content.liveWidget.stopAndSave}
          disabled={isBusy}
          onClick={onStop}
        >
          <CheckIcon />
        </button>
        <button
          type='button'
          className='icon-button danger'
          aria-label={content.liveWidget.discardLabel}
          title={content.fab.discard}
          disabled={isBusy}
          onClick={onDiscard}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}

function DiscardConfirm({ tracker, loadProjects, isBusy, notice, onConfirm, onClose }: DiscardConfirmProps) {
  const isRunning = tracker.liveStatus === 'start';
  const now = useNow(isRunning);
  const elapsedSeconds = getLiveElapsedSeconds(tracker, now);
  const { name: projectName } = useProjectName(tracker.projectId, loadProjects);

  const description =
    tracker.durationMinutes > 0
      ? formatText(content.liveWidget.discardDialog.resumedDescription, { duration: formatDuration(tracker.durationMinutes) })
      : formatText(content.liveWidget.discardDialog.newDescription, {
          duration: formatTimerLabel(elapsedSeconds),
          project: projectName
        });

  return (
    <ConfirmDialog
      title={content.liveWidget.discardDialog.title}
      description={description}
      confirmLabel={content.liveWidget.discardDialog.confirmButton}
      cancelLabel={content.liveWidget.discardDialog.cancelButton}
      isBusy={isBusy}
      notice={notice}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

function PauseIcon() {
  return (
    <svg width='20' height='20' viewBox='0 0 24 24' fill='currentColor' aria-hidden='true'>
      <rect x='6' y='5' width='4' height='14' rx='1' />
      <rect x='14' y='5' width='4' height='14' rx='1' />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width='20' height='20' viewBox='0 0 24 24' fill='currentColor' aria-hidden='true'>
      <path d='M8.5 5.8c0-.9 1-1.4 1.7-.9l9 5.7c.7.4.7 1.4 0 1.8l-9 5.7c-.7.5-1.7 0-1.7-.9V5.8Z' />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width='20'
      height='20'
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth='2'
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden='true'
    >
      <path d='M20 6 9 17l-5-5' />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      width='20'
      height='20'
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth='2'
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden='true'
    >
      <path d='M18 6 6 18' />
      <path d='m6 6 12 12' />
    </svg>
  );
}

function useProjectName(projectId: string | null, loadProjects: () => Promise<TrackerProject[]>): ProjectName {
  const [loaded, setLoaded] = useState<LoadedProjectName | null>(null);

  useEffect(() => {
    if (projectId === null) {
      return;
    }

    let isCurrent = true;

    function applyName(id: string, name: string) {
      if (isCurrent) {
        setLoaded({ projectId: id, name });
      }
    }

    void loadProjects()
      .then((projects) => {
        applyName(projectId, projects.find((item) => item.id === projectId)?.name ?? content.fallbackProjectName);
      })
      .catch(() => {
        applyName(projectId, content.fallbackProjectName);
      });

    return () => {
      isCurrent = false;
    };
  }, [loadProjects, projectId]);

  // A name loaded for another project does not count.
  if (loaded === null || loaded.projectId !== projectId) {
    return { name: content.fallbackProjectName, isLoaded: false };
  }

  return { name: loaded.name, isLoaded: true };
}

function useFrameState(port: chrome.runtime.Port, initialFrame: PanelFrameState): PanelFrameState {
  const [frame, setFrame] = useState(initialFrame);

  useEffect(() => {
    function handleMessage(value: unknown) {
      const next = readFrameMessage(value);

      if (next) {
        setFrame(next);
      }
    }

    port.onMessage.addListener(handleMessage);
    return () => port.onMessage.removeListener(handleMessage);
  }, [port]);

  return frame;
}

function useDelayPassed(delayMs: number): boolean {
  const [hasPassed, setHasPassed] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setHasPassed(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);

  return hasPassed;
}

/** Tells the content script how large the iframe must be. The iframe stays hidden until the first report. */
function useReportedLayout(
  port: chrome.runtime.Port,
  stripRef: { current: HTMLElement | null },
  isDialogOpen: boolean,
  isRevealed: boolean
) {
  const reportedRef = useRef('');

  function report() {
    const strip = stripRef.current;

    if (!strip || !isRevealed) {
      return;
    }

    const { width, height } = strip.getBoundingClientRect();
    const layout: PanelLayout = isDialogOpen
      ? { kind: 'dialog' }
      : { kind: 'strip', mode: strip.dataset.mode === 'live' ? 'live' : 'idle', width: Math.ceil(width), height: Math.ceil(height) };
    const key = JSON.stringify(layout);

    if (key === reportedRef.current) {
      return;
    }

    reportedRef.current = key;
    sendPanelMessage(port, { type: 'LAYOUT', layout });
  }

  // Chrome may pause observers while the iframe is not shown yet, so measure after every render too.
  useLayoutEffect(report);

  useEffect(() => {
    const strip = stripRef.current;

    if (!strip) {
      return;
    }

    const observer = new ResizeObserver(report);
    observer.observe(strip);
    return () => observer.disconnect();
  });
}

function getShownSurface(isDialogShown: boolean, isStripHidden: boolean): 'strip' | 'dialog' | null {
  if (isDialogShown) {
    return 'dialog';
  }

  return isStripHidden ? null : 'strip';
}

// Inside the iframe, media queries see the strip and not the page, so the free width on the page decides.
function getStripSize(availableWidth: number): 'compact' | 'narrow' | 'medium' | 'wide' {
  if (availableWidth <= 300) {
    return 'compact';
  }

  if (availableWidth <= 428) {
    return 'narrow';
  }

  return availableWidth < 548 ? 'medium' : 'wide';
}

interface TrackerStripProps {
  state: AuthState | null;
  error: string | null;
  tracker: Tracker | null;
  projectName: string;
  isTrackerKnown: boolean;
  isLoadingTracker: boolean;
  isBusy: boolean;
  onLogin: () => void;
  onRetry: () => void;
  onStart: () => void;
  onPauseResume: (shown: Tracker) => void;
  onStop: () => void;
  onDiscard: () => void;
  onHide: () => void;
  stripRef: Ref<HTMLElement>;
  availableWidth: number;
  isHidden: boolean;
}

interface StripBodyProps {
  state: AuthState | null;
  tracker: Tracker | null;
  projectName: string;
  isTrackerKnown: boolean;
  isLoadingTracker: boolean;
  isBusy: boolean;
  onLogin: () => void;
  onRetry: () => void;
  onStart: () => void;
  onPauseResume: (shown: Tracker) => void;
  onStop: () => void;
  onDiscard: () => void;
}

interface ActiveTrackerStripProps {
  tracker: Tracker;
  projectName: string;
  isBusy: boolean;
  onPauseResume: (shown: Tracker) => void;
  onStop: () => void;
  onDiscard: () => void;
}

interface DiscardConfirmProps {
  tracker: Tracker;
  loadProjects: () => Promise<TrackerProject[]>;
  isBusy: boolean;
  notice: string | null;
  onConfirm: () => void;
  onClose: () => void;
}

interface ProjectName {
  name: string;
  // true after a failed load too, and then the name is the fallback
  isLoaded: boolean;
}

interface LoadedProjectName {
  projectId: string;
  name: string;
}
