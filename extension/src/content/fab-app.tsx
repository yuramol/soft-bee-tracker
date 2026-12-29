import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';

import { LOGO_MARK_PATH } from '../../../src/assets/icons/logo-mark';
import type { PanelLayout } from '../messaging/panel';
import content from '../ui/content.json';
import {
  applyFabPosition,
  clampFabPosition,
  defaultFabAnchor,
  defaultFabPosition,
  fromFabAnchor,
  loadFabAnchor,
  placePanel,
  saveFabPosition,
  subscribeFabAnchor,
  toFabAnchor,
  type FabPosition,
  type FabPositionAnchor
} from './fab-position';
import { PanelFrame } from './panel-frame';
import { useButtonState } from './use-button-state';

const PANEL_ID = 'soft-bee-tracker-panel';
const DRAG_THRESHOLD_PX = 6;

interface FabAppProps {
  host: HTMLElement;
}

export function FabApp({ host }: FabAppProps) {
  const { isSignedOut, isTracking } = useButtonState();
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<FabPosition>(defaultFabPosition);
  const [isDragging, setIsDragging] = useState(false);
  const [panelKind, setPanelKind] = useState<PanelLayout['kind']>('strip');
  const dragRef = useRef<DragSession | null>(null);
  const positionRef = useRef(position);
  const anchorRef = useRef<FabPositionAnchor>(defaultFabAnchor());
  const dockSide = position.left < window.innerWidth / 2 ? 'start' : 'end';

  const handlePanelClose = useCallback(() => {
    setIsOpen(false);
    setPanelKind('strip');
  }, []);

  useEffect(() => {
    positionRef.current = position;
  }, [position]);

  useEffect(() => {
    let isCurrent = true;

    function applyGlobalAnchor(anchor: FabPositionAnchor) {
      const width = host.offsetWidth || 52;
      const height = host.offsetHeight || 52;
      anchorRef.current = anchor;
      const placed = fromFabAnchor(anchor, width, height);
      positionRef.current = placed;
      setPosition(placed);
      applyFabPosition(host, placed);
    }

    void loadFabAnchor().then((anchor) => {
      if (!isCurrent) {
        return;
      }

      applyGlobalAnchor(anchor);
    });

    const unsubscribe = subscribeFabAnchor((anchor) => {
      if (!isCurrent || dragRef.current) {
        return;
      }

      applyGlobalAnchor(anchor);
    });

    return () => {
      isCurrent = false;
      unsubscribe();
    };
  }, [host]);

  useEffect(() => {
    applyFabPosition(host, position);
  }, [host, position]);

  useEffect(() => {
    function handleResize() {
      const width = host.offsetWidth || 52;
      const height = host.offsetHeight || 52;
      // Same global edge anchor on every viewport — never rewrite storage here.
      const next = fromFabAnchor(anchorRef.current, width, height);
      positionRef.current = next;
      setPosition(next);
    }

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [host]);

  useEffect(() => {
    if (!isOpen || panelKind === 'dialog') {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (event.target instanceof Node && host.contains(event.target)) {
        return;
      }

      handlePanelClose();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        handlePanelClose();
      }
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [handlePanelClose, host, isOpen, panelKind]);

  function togglePanel() {
    if (isOpen) {
      handlePanelClose();
    } else {
      setIsOpen(true);
    }
  }

  function handleFabClick(event: ReactMouseEvent<HTMLButtonElement>) {
    // Enter, Space and screen readers click with detail 0. A mouse or touch click was already handled on pointerup.
    if (event.detail === 0) {
      togglePanel();
    }
  }

  function handleFabPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) {
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: positionRef.current.left,
      originTop: positionRef.current.top,
      moved: false
    };
  }

  function handleFabPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;

    if (!drag.moved && Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) {
      return;
    }

    drag.moved = true;
    setIsDragging(true);

    const width = host.offsetWidth || 52;
    const height = host.offsetHeight || 52;
    const next = clampFabPosition(
      {
        left: drag.originLeft + deltaX,
        top: drag.originTop + deltaY
      },
      width,
      height
    );

    positionRef.current = next;
    setPosition(next);
  }

  function handleFabPointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    dragRef.current = null;
    setIsDragging(false);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (!drag.moved) {
      togglePanel();
      return;
    }

    const width = host.offsetWidth || 52;
    const height = host.offsetHeight || 52;
    anchorRef.current = toFabAnchor(positionRef.current, width, height);
    void saveFabPosition(positionRef.current);
  }

  function handleFabPointerCancel(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    dragRef.current = null;
    setIsDragging(false);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return (
    <div className='dock' data-side={dockSide} data-dragging={isDragging ? 'true' : 'false'}>
      {isOpen ? (
        <PanelFrame
          id={PANEL_ID}
          placement={placePanel(position, { width: window.innerWidth, height: window.innerHeight })}
          onClose={handlePanelClose}
          onLayoutKindChange={setPanelKind}
        />
      ) : null}
      <button
        className='fab'
        type='button'
        aria-expanded={isOpen}
        aria-controls={isOpen ? PANEL_ID : undefined}
        aria-label={isOpen ? content.fab.close : content.fab.open}
        data-signed-out={isSignedOut ? 'true' : 'false'}
        data-dragging={isDragging ? 'true' : 'false'}
        data-tracking={isTracking ? 'true' : 'false'}
        data-open={isOpen ? 'true' : 'false'}
        onClick={handleFabClick}
        onPointerDown={handleFabPointerDown}
        onPointerMove={handleFabPointerMove}
        onPointerUp={handleFabPointerUp}
        onPointerCancel={handleFabPointerCancel}
      >
        <span className='fab-mark' aria-hidden='true'>
          <BrandMark />
        </span>
        <FabArrow />
      </button>
    </div>
  );
}

function BrandMark() {
  return (
    <svg className='fab-logo' width='18' height='21' viewBox='0 0 25 29' fill='none' xmlns='http://www.w3.org/2000/svg' aria-hidden='true'>
      <path d={LOGO_MARK_PATH} fill='currentColor' />
    </svg>
  );
}

function FabArrow() {
  return (
    <svg className='fab-arrow' width='24' height='24' viewBox='0 0 24 24' fill='none' xmlns='http://www.w3.org/2000/svg' aria-hidden='true'>
      <circle cx='12' cy='12' r='10' fill='#c3ff00' />
      <circle className='fab-arrow-ring' cx='12' cy='12' r='11' fill='none' stroke='currentColor' strokeWidth='2' />
      {/* 80° spark: 24° white head + long white→black tail */}
      <g className='fab-arrow-spark'>
        <circle
          cx='12'
          cy='12'
          r='11'
          fill='none'
          stroke='#1b1c23'
          strokeWidth='2'
          strokeLinecap='butt'
          pathLength='360'
          strokeDasharray='80 280'
        />
        <circle
          cx='12'
          cy='12'
          r='11'
          fill='none'
          stroke='#4a4b52'
          strokeWidth='2'
          strokeLinecap='butt'
          pathLength='360'
          strokeDasharray='64 296'
          strokeDashoffset='-8'
        />
        <circle
          cx='12'
          cy='12'
          r='11'
          fill='none'
          stroke='#6e6f76'
          strokeWidth='2'
          strokeLinecap='butt'
          pathLength='360'
          strokeDasharray='52 308'
          strokeDashoffset='-16'
        />
        <circle
          cx='12'
          cy='12'
          r='11'
          fill='none'
          stroke='#9a9ba1'
          strokeWidth='2'
          strokeLinecap='butt'
          pathLength='360'
          strokeDasharray='40 320'
          strokeDashoffset='-28'
        />
        <circle
          cx='12'
          cy='12'
          r='11'
          fill='none'
          stroke='#d0d1d5'
          strokeWidth='2'
          strokeLinecap='butt'
          pathLength='360'
          strokeDasharray='32 328'
          strokeDashoffset='-40'
        />
        <circle
          cx='12'
          cy='12'
          r='11'
          fill='none'
          stroke='#ffffff'
          strokeWidth='2'
          strokeLinecap='round'
          pathLength='360'
          strokeDasharray='24 336'
          strokeDashoffset='-56'
        />
      </g>
      <path d='M9.4 7.4c0-.65.72-1.05 1.24-.7l5.7 3.85c.5.33.5 1.06 0 1.4l-5.7 3.85c-.52.35-1.24-.05-1.24-.7V7.4Z' fill='#1b1c23' />
    </svg>
  );
}

interface DragSession {
  pointerId: number;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
  moved: boolean;
}
