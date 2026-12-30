import { useState, type ChangeEvent, type ReactNode } from 'react';

import { LOGO_MARK_PATH } from '../../../src/assets/icons/logo-mark';
import { formatDuration, formatStopwatch, formatText, formatTimerLabel, getLiveElapsedSeconds } from '../lib/live-tracker';
import { signedInLabel } from '../shared/display-name';
import { extensionMessages } from '../shared/messages';
import type { CreateTrackerInput, StartLiveTrackerInput, Tracker, TrackerProject } from '../shared/tracker';
import type { AuthState } from '../shared/types';
import content from '../ui/content.json';
import { useAuthController } from '../ui/use-auth-controller';
import { useFabVisible } from '../ui/use-fab-visibility';
import { useFontLoaded } from '../ui/use-font-loaded';
import { useNow } from '../ui/use-now';
import { usePauseResumeButton } from '../ui/use-pause-resume-button';
import { useProjectName } from '../ui/use-project-name';
import { useTrackerController } from '../ui/use-tracker-controller';
import { ConfirmDialog } from '../content/confirm-dialog';
import { FinishTrackerDialog } from '../content/finish-tracker-dialog';
import { StartTrackerDialog } from '../content/start-tracker-dialog';

// finish and reset stay tied to the timer they were opened for
type PopupDialog = { kind: 'start' } | { kind: 'finish' | 'reset'; trackerId: string };

export function Popup() {
  const { state, error: authError, login, logout } = useAuthController({ verify: true });
  const isSignedIn = state?.status === 'signed-in';
  const tracker = useTrackerController(Boolean(isSignedIn));
  const fab = useFabVisible();
  const [dialog, setDialog] = useState<PopupDialog | null>(null);
  const error = authError ?? tracker.error;
  const activeTracker = tracker.tracker;
  const project = useProjectName(activeTracker?.projectId ?? null, isSignedIn, tracker.loadProjects);
  const isFontLoaded = useFontLoaded();
  // Both come from this computer within a few frames, and showing the popup sooner would make it blink.
  const isFrameReady = isFontLoaded && fab.visible !== null;
  const isContentReady = authError !== null || (state !== null && !tracker.isLoading && project.isLoaded);
  // Stays true after the first load, so later changes never bring the spinner back.
  const [isSettled, setIsSettled] = useState(isContentReady);

  if (isContentReady && !isSettled) {
    setIsSettled(true);
  }

  if (dialog && !canKeepDialog(dialog, Boolean(isSignedIn), activeTracker)) {
    setDialog(null);
  }

  function handleLoginClick() {
    void login();
  }

  function handleLogoutClick() {
    void logout();
  }

  function handleDialogClose() {
    if (!tracker.isBusy) {
      setDialog(null);
    }
  }

  async function handleStartOpen() {
    tracker.clearError();
    const active = await tracker.refresh({ silent: true });

    if (active) {
      return;
    }

    setDialog({ kind: 'start' });
  }

  function handleRetryClick() {
    void tracker.refresh();
  }

  function handleStartClick() {
    void handleStartOpen();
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

      setDialog({ kind: 'finish', trackerId: active.id });
    })();
  }

  function handleResetClick() {
    void (async () => {
      tracker.clearError();
      const active = await tracker.refresh({ silent: true });

      if (!active) {
        return;
      }

      setDialog({ kind: 'reset', trackerId: active.id });
    })();
  }

  async function handleFinish(entry: CreateTrackerInput) {
    if (dialog?.kind !== 'finish') {
      return false;
    }

    return tracker.finish({ trackerId: dialog.trackerId, entry });
  }

  function handleResetConfirm() {
    if (dialog?.kind !== 'reset') {
      return;
    }

    void tracker.discard(dialog.trackerId).then((didDiscard) => {
      if (didDiscard) {
        setDialog(null);
      }
    });
  }

  if (!isFrameReady) {
    return <main className='popup' data-empty='true' />;
  }

  return (
    <main className='popup'>
      <header className='brand'>
        <span className='mark' aria-hidden='true'>
          <svg viewBox='0 0 25 29' fill='none' xmlns='http://www.w3.org/2000/svg'>
            <path d={LOGO_MARK_PATH} fill='currentColor' />
          </svg>
        </span>
        <h1>{content.popup.title}</h1>
      </header>
      {/* Shown piece by piece, this part would jump with every answer from the server. */}
      {isSettled ? (
        <div className='popup-content'>
          <PopupBody
            state={state}
            dialog={dialog}
            tracker={activeTracker}
            projectName={project.name}
            isTrackerKnown={tracker.isKnown}
            isLoadingTracker={tracker.isLoading}
            isBusy={tracker.isBusy}
            loadProjects={tracker.loadProjects}
            onLogin={handleLoginClick}
            onLogout={handleLogoutClick}
            onRetry={handleRetryClick}
            onStart={handleStartClick}
            onPauseResume={handlePauseResume}
            onStop={handleStopClick}
            onReset={handleResetClick}
            onDialogClose={handleDialogClose}
            onStartSubmit={tracker.start}
            onFinish={handleFinish}
            onResetConfirm={handleResetConfirm}
          />
        </div>
      ) : (
        <div className='popup-loading'>
          <span className='spinner' role='status' aria-label={content.popup.loadingTracker} />
        </div>
      )}
      {error ? <p className='error'>{error}</p> : null}
      <FabVisibilityToggle visible={fab.visible} onChange={fab.setFabVisible} />
    </main>
  );
}

function LinkButton({ children, onClick }: LinkButtonProps) {
  return (
    <button className='link-button' type='button' onClick={onClick}>
      {children}
    </button>
  );
}

function FabVisibilityToggle({ visible, onChange }: FabVisibilityToggleProps) {
  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    onChange(event.currentTarget.checked);
  }

  return (
    <label className='toggle'>
      <span>{content.popup.showButton}</span>
      <input className='checkbox' type='checkbox' checked={visible === true} disabled={visible === null} onChange={handleChange} />
    </label>
  );
}

function PopupBody({
  state,
  dialog,
  tracker,
  projectName,
  isTrackerKnown,
  isLoadingTracker,
  isBusy,
  loadProjects,
  onLogin,
  onLogout,
  onRetry,
  onStart,
  onPauseResume,
  onStop,
  onReset,
  onDialogClose,
  onStartSubmit,
  onFinish,
  onResetConfirm
}: PopupBodyProps) {
  if (state === null) {
    return <p className='body'>{content.popup.checking}</p>;
  }

  if (state.status === 'misconfigured') {
    return <p className='body'>{extensionMessages.misconfigured}</p>;
  }

  if (state.status === 'signed-out') {
    return (
      <>
        <p className='body'>{content.popup.signedOut}</p>
        <LinkButton onClick={onLogin}>{content.popup.login}</LinkButton>
      </>
    );
  }

  return (
    <>
      <div className='session'>
        <div className='session-copy'>
          <p className='eyebrow'>{content.popup.signedInAs}</p>
          <p className='email'>{signedInLabel(state, content.popup.unknownEmail)}</p>
        </div>
        <LinkButton onClick={onLogout}>{content.popup.logout}</LinkButton>
      </div>
      {dialog ? (
        <PopupDialogs
          dialog={dialog}
          tracker={tracker}
          projectName={projectName}
          isBusy={isBusy}
          loadProjects={loadProjects}
          onClose={onDialogClose}
          onStart={onStartSubmit}
          onFinish={onFinish}
          onResetConfirm={onResetConfirm}
        />
      ) : (
        <TrackerActions
          tracker={tracker}
          projectName={projectName}
          isKnown={isTrackerKnown}
          isLoading={isLoadingTracker}
          isBusy={isBusy}
          onRetry={onRetry}
          onStart={onStart}
          onPauseResume={onPauseResume}
          onStop={onStop}
          onReset={onReset}
        />
      )}
    </>
  );
}

function TrackerActions({
  tracker,
  projectName,
  isKnown,
  isLoading,
  isBusy,
  onRetry,
  onStart,
  onPauseResume,
  onStop,
  onReset
}: TrackerActionsProps) {
  if (isLoading && !tracker) {
    return (
      <section className='tracker-card' data-mode='idle' aria-label={content.fab.region}>
        <p className='status'>{content.popup.loadingTracker}</p>
      </section>
    );
  }

  if (!isKnown) {
    return (
      <section className='tracker-card' data-mode='idle' aria-label={content.fab.region}>
        <p className='status'>{content.popup.loadFailed}</p>
        <button className='primary-action' type='button' onClick={onRetry}>
          {content.popup.retry}
        </button>
      </section>
    );
  }

  if (!tracker) {
    return (
      <section className='tracker-card' data-mode='idle' aria-label={content.fab.region}>
        <p className='status'>{content.popup.notTracking}</p>
        <button className='primary-action' type='button' disabled={isBusy} onClick={onStart}>
          {content.popup.start}
        </button>
      </section>
    );
  }

  return (
    <LiveCard tracker={tracker} projectName={projectName} isBusy={isBusy} onPauseResume={onPauseResume} onStop={onStop} onReset={onReset} />
  );
}

function LiveCard({ tracker, projectName, isBusy, onPauseResume, onStop, onReset }: LiveCardProps) {
  const pauseResumeButton = usePauseResumeButton(tracker, onPauseResume);
  const isRunning = tracker.liveStatus === 'start';
  const now = useNow(isRunning);
  const elapsedSeconds = getLiveElapsedSeconds(tracker, now);
  const title = tracker.description?.trim() || projectName;

  return (
    <section className='tracker-card' data-mode='live' aria-label={content.liveWidget.label}>
      <button
        className='icon-button accent'
        type='button'
        aria-label={isRunning ? content.liveWidget.pause : content.liveWidget.resume}
        title={isRunning ? content.liveWidget.pause : content.liveWidget.resume}
        disabled={isBusy}
        {...pauseResumeButton}
      >
        {isRunning ? <PauseIcon /> : <PlayIcon />}
      </button>
      <div className='live-meta'>
        <span className='live-name'>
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
          className='icon-button accent'
          type='button'
          aria-label={content.liveWidget.stopAndSave}
          title={content.liveWidget.stopAndSave}
          disabled={isBusy}
          onClick={onStop}
        >
          <CheckIcon />
        </button>
        <button
          className='icon-button danger'
          type='button'
          aria-label={content.liveWidget.discardLabel}
          title={content.popup.reset}
          disabled={isBusy}
          onClick={onReset}
        >
          <CloseIcon />
        </button>
      </div>
    </section>
  );
}

function PopupDialogs({
  dialog,
  tracker,
  projectName,
  isBusy,
  loadProjects,
  onClose,
  onStart,
  onFinish,
  onResetConfirm
}: PopupDialogsProps) {
  if (dialog.kind === 'start') {
    return <StartTrackerDialog isBusy={isBusy} loadProjects={loadProjects} onClose={onClose} onStart={onStart} />;
  }

  if (dialog.kind === 'finish' && tracker) {
    return (
      <FinishTrackerDialog
        key={dialog.trackerId}
        tracker={tracker}
        isBusy={isBusy}
        loadProjects={loadProjects}
        onClose={onClose}
        onFinish={onFinish}
      />
    );
  }

  if (dialog.kind === 'reset' && tracker) {
    return <ResetConfirm tracker={tracker} projectName={projectName} isBusy={isBusy} onConfirm={onResetConfirm} onClose={onClose} />;
  }

  return null;
}

function ResetConfirm({ tracker, projectName, isBusy, onConfirm, onClose }: ResetConfirmProps) {
  const isRunning = tracker.liveStatus === 'start';
  const now = useNow(isRunning);
  const elapsedSeconds = getLiveElapsedSeconds(tracker, now);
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
      confirmLabel={content.popup.reset}
      cancelLabel={content.liveWidget.discardDialog.cancelButton}
      isBusy={isBusy}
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

function canKeepDialog(dialog: PopupDialog, isSignedIn: boolean, activeTracker: Tracker | null): boolean {
  if (!isSignedIn) {
    return false;
  }

  if (dialog.kind === 'start') {
    return !activeTracker;
  }

  return activeTracker?.id === dialog.trackerId;
}

interface LinkButtonProps {
  children: ReactNode;
  onClick: () => void;
}

interface FabVisibilityToggleProps {
  visible: boolean | null;
  onChange: (visible: boolean) => void;
}

interface PopupBodyProps {
  state: AuthState | null;
  dialog: PopupDialog | null;
  tracker: Tracker | null;
  projectName: string;
  isTrackerKnown: boolean;
  isLoadingTracker: boolean;
  isBusy: boolean;
  loadProjects: () => Promise<TrackerProject[]>;
  onLogin: () => void;
  onLogout: () => void;
  onRetry: () => void;
  onStart: () => void;
  onPauseResume: (shown: Tracker) => void;
  onStop: () => void;
  onReset: () => void;
  onDialogClose: () => void;
  onStartSubmit: (input: StartLiveTrackerInput) => Promise<boolean>;
  onFinish: (entry: CreateTrackerInput) => Promise<boolean>;
  onResetConfirm: () => void;
}

interface TrackerActionsProps {
  tracker: Tracker | null;
  projectName: string;
  isKnown: boolean;
  isLoading: boolean;
  isBusy: boolean;
  onRetry: () => void;
  onStart: () => void;
  onPauseResume: (shown: Tracker) => void;
  onStop: () => void;
  onReset: () => void;
}

interface LiveCardProps {
  tracker: Tracker;
  projectName: string;
  isBusy: boolean;
  onPauseResume: (shown: Tracker) => void;
  onStop: () => void;
  onReset: () => void;
}

interface PopupDialogsProps {
  dialog: PopupDialog;
  tracker: Tracker | null;
  projectName: string;
  isBusy: boolean;
  loadProjects: () => Promise<TrackerProject[]>;
  onClose: () => void;
  onStart: (input: StartLiveTrackerInput) => Promise<boolean>;
  onFinish: (entry: CreateTrackerInput) => Promise<boolean>;
  onResetConfirm: () => void;
}

interface ResetConfirmProps {
  tracker: Tracker;
  projectName: string;
  isBusy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}
