'use client';

import { CheckIcon, PauseIcon, PlayIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@components/common/confirm-dialog/confirm-dialog';
import { FinishLiveTrackerDialog } from '@components/tracker/live-tracker/finish-live-tracker-dialog';
import { LiveTrackerFabButton } from '@components/tracker/live-tracker/live-tracker-fab-button';
import { StartLiveTrackerDialog } from '@components/tracker/live-tracker/start-live-tracker-dialog';
import { Button } from '@ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui/tooltip';
import { useNow } from '@/hooks/use-now';
import { useProjects } from '@/lib/api/projects';
import { useActiveLiveTracker, useDiscardLiveTracker, usePauseLiveTracker, useResumeLiveTracker } from '@/lib/api/trackers';
import type { Tracker } from '@/lib/api/trackers';
import { formatDuration } from '@/lib/format/format-duration';
import { formatStopwatch, formatTimerLabel, getLiveElapsedSeconds } from '@/lib/tracker/live-tracker';
import { formatText } from '@/lib/format/format-text';
import content from '../content.json';

export function LiveTrackerWidget() {
  const { data: tracker } = useActiveLiveTracker();

  // not loaded yet. a failed refetch keeps the last timer, and any finish form open for it
  if (tracker === undefined) {
    return null;
  }

  return (
    <div className='animate-in fade-in slide-in-from-bottom-2 fixed right-4 bottom-4 z-40 flex max-w-[calc(100vw-2rem)] items-end gap-2 duration-300'>
      {/* keyed so an open finish or discard dialog never carries over to another timer */}
      {tracker ? <ActiveTimer key={tracker.id} tracker={tracker} /> : null}
      {/* decorative while tracking; on phones its room goes to the project name */}
      {tracker ? (
        <LiveTrackerFabButton isTracking aria-hidden tabIndex={-1} className='pointer-events-none hidden shrink-0 sm:grid' />
      ) : (
        <StartLiveTrackerDialog />
      )}
    </div>
  );
}

function ActiveTimer({ tracker }: { tracker: Tracker }) {
  const isRunning = tracker.liveStatus === 'start';
  const now = useNow(isRunning);
  const [isDiscardOpen, setIsDiscardOpen] = useState(false);
  const [isFinishOpen, setIsFinishOpen] = useState(false);
  const [finishForm, setFinishForm] = useState<FinishForm | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const { refetch: refetchTracker } = useActiveLiveTracker();
  const { data: projects = [] } = useProjects();
  const pauseTracker = usePauseLiveTracker();
  const resumeTracker = useResumeLiveTracker();
  const discardTracker = useDiscardLiveTracker();
  const isBusy = isChecking || pauseTracker.isPending || resumeTracker.isPending || discardTracker.isPending;
  const projectName = projects.find((project) => project.id === tracker.projectId)?.name ?? content.fallbackProjectName;
  const elapsedSeconds = getLiveElapsedSeconds(tracker, now);

  function handlePauseResumeClick() {
    if (isRunning) {
      pauseTracker.mutate(tracker);
    } else {
      resumeTracker.mutate(tracker);
    }
  }

  // the extension may have paused, resumed or stopped this timer since it was last read. returns null, after
  // telling the user why, when the timer is gone or can't be read
  async function checkTracker(): Promise<Tracker | null> {
    setIsChecking(true);
    const { data: current, isError } = await refetchTracker();
    setIsChecking(false);

    if (isError) {
      toast.error(content.liveWidget.checkFailed);
      return null;
    }

    if (current?.id !== tracker.id) {
      toast.warning(content.liveWidget.stoppedElsewhere);
      return null;
    }

    return current;
  }

  async function openFinishDialog() {
    const current = await checkTracker();

    if (current) {
      // the tracker prop can still be the old one here, and the form reads its values only once
      setFinishForm({ tracker: current, openedAt: Date.now() });
      setIsFinishOpen(true);
    }
  }

  async function openDiscardDialog() {
    if (await checkTracker()) {
      setIsDiscardOpen(true);
    }
  }

  function handleStopClick() {
    void openFinishDialog();
  }

  function handleDiscardClick() {
    void openDiscardDialog();
  }

  function handleDiscardConfirm() {
    discardTracker.mutate(tracker, { onSuccess: handleDiscarded });
  }

  function handleDiscarded() {
    setIsDiscardOpen(false);
  }

  return (
    // the extension hides its own button while a data-live-fab element is visible; the logo button is not on phones
    <section
      data-live-fab=''
      aria-label={content.liveWidget.label}
      className='bg-popover text-popover-foreground ring-foreground/10 flex min-w-0 items-center gap-2 rounded-2xl px-2 py-1 shadow-lg ring-1'
    >
      <Button
        variant='ghost'
        size='icon-lg'
        aria-label={isRunning ? content.liveWidget.pause : content.liveWidget.resume}
        disabled={isBusy}
        className='text-deep-teal dark:text-electric-green rounded-xl'
        onClick={handlePauseResumeClick}
      >
        {isRunning ? <PauseIcon className='size-5 fill-current' /> : <PlayIcon className='size-5 fill-current' />}
      </Button>

      <div className='flex min-w-0 items-center gap-3 px-1'>
        <span className='flex min-w-0 items-center gap-2'>
          <span
            aria-hidden
            data-running={isRunning}
            className='bg-muted-foreground/40 data-[running=true]:bg-success size-2 shrink-0 rounded-full data-[running=true]:animate-pulse'
          />
          <span className='max-w-56 truncate font-semibold sm:max-w-72' title={tracker.description ?? projectName}>
            {projectName}
          </span>
        </span>
        <span
          role='timer'
          aria-label={isRunning ? content.liveWidget.elapsed : content.liveWidget.pausedAt}
          title={formatStopwatch(elapsedSeconds)}
          data-running={isRunning}
          className='text-muted-foreground data-[running=true]:text-foreground shrink-0 tabular-nums'
        >
          {formatTimerLabel(elapsedSeconds)}
        </span>
      </div>

      <div className='flex shrink-0 items-center'>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant='ghost'
                size='icon-lg'
                aria-label={content.liveWidget.stopAndSave}
                disabled={isBusy}
                // keeps focus here during the check, so the dialog can return it on close
                focusableWhenDisabled={isChecking}
                className='text-deep-teal dark:text-electric-green rounded-xl'
                onClick={handleStopClick}
              />
            }
          >
            <CheckIcon className='size-5' />
          </TooltipTrigger>
          <TooltipContent>{content.liveWidget.stopAndSave}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant='ghost'
                size='icon-lg'
                aria-label={content.liveWidget.discardLabel}
                disabled={isBusy}
                focusableWhenDisabled={isChecking}
                className='text-destructive hover:text-destructive rounded-xl'
                onClick={handleDiscardClick}
              />
            }
          >
            <XIcon className='size-5' />
          </TooltipTrigger>
          <TooltipContent>{content.liveWidget.discardTooltip}</TooltipContent>
        </Tooltip>
      </div>

      {finishForm ? (
        <FinishLiveTrackerDialog
          key={finishForm.openedAt}
          tracker={finishForm.tracker}
          open={isFinishOpen}
          onOpenChange={setIsFinishOpen}
        />
      ) : null}

      <ConfirmDialog
        open={isDiscardOpen}
        onOpenChange={setIsDiscardOpen}
        title={content.liveWidget.discardDialog.title}
        description={
          tracker.durationMinutes > 0
            ? formatText(content.liveWidget.discardDialog.resumedDescription, { duration: formatDuration(tracker.durationMinutes) })
            : formatText(content.liveWidget.discardDialog.newDescription, {
                duration: formatTimerLabel(elapsedSeconds),
                project: projectName
              })
        }
        confirmLabel={content.liveWidget.discardDialog.confirmButton}
        isDestructive
        isBusy={discardTracker.isPending}
        onConfirm={handleDiscardConfirm}
      />
    </section>
  );
}

interface FinishForm {
  tracker: Tracker;
  openedAt: number;
}
