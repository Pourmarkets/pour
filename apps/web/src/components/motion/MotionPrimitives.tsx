'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { type ReactNode, useEffect, useRef } from 'react';

export const EDITORIAL_EASE: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];
export const SEGMENT_SPRING = { type: 'spring' as const, stiffness: 420, damping: 34 };

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface EditorialRevealProps {
  readonly children: ReactNode;
  readonly delay?: number;
  readonly y?: number;
  readonly className?: string;
}

/** Smooth editorial entrance animation with restrained vertical travel and zero layout shift. */
export function EditorialReveal({
  children,
  delay = 0,
  y = 12,
  className = '',
}: EditorialRevealProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay, ease: EDITORIAL_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export interface EditorialModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly ariaLabelledBy: string;
  readonly active?: boolean;
  readonly maxWidthClass?: string;
  readonly backdropClassName?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** Accessible animated modal with keyboard focus trap, focus restoration, Escape close, and backdrop dismissal. */
export function EditorialModal({
  open,
  onClose,
  ariaLabelledBy,
  active = true,
  maxWidthClass = 'max-w-md',
  backdropClassName = 'z-50',
  className = '',
  children,
}: EditorialModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const dialogNode = dialogRef.current;
    if (dialogNode && !dialogNode.contains(document.activeElement)) {
      dialogNode.focus({ preventScroll: true });
    }

    return () => {
      document.body.style.overflow = previousOverflow;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || !active || typeof window === 'undefined') return;

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const dialogNode = dialogRef.current;
      if (!dialogNode) return;

      const focusables = Array.from(
        dialogNode.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.tabIndex !== -1 && !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');

      if (focusables.length === 0) {
        event.preventDefault();
        dialogNode.focus();
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const current = document.activeElement;

      if (event.shiftKey) {
        if (current === first || current === dialogNode || !dialogNode.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !dialogNode.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [active, open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="editorial-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
          className={`fixed inset-0 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs ${backdropClassName}`.trim()}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={ariaLabelledBy}
            tabIndex={-1}
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.22, ease: EDITORIAL_EASE }}
            className={`card-porcelain relative max-h-[90vh] w-full overflow-y-auto rounded-2xl p-6 shadow-2xl focus:outline-none ${maxWidthClass} ${className}`.trim()}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export interface EditorialCollapseProps {
  readonly open: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** Smooth height and opacity accordion/drawer transition. */
export function EditorialCollapse({
  open,
  id,
  className = '',
  children,
}: EditorialCollapseProps) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          id={id}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: EDITORIAL_EASE }}
          className={`overflow-hidden ${className}`.trim()}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export interface SegmentedPillOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly activePillClassName?: string;
  readonly activeTextClassName?: string;
  readonly inactiveTextClassName?: string;
  readonly buttonClassName?: string;
}

export interface SegmentedPillProps<T extends string> {
  readonly layoutId: string;
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly options: readonly SegmentedPillOption<T>[];
  readonly ariaLabel: string;
  readonly role?: 'tablist' | 'group';
  readonly className?: string;
  readonly pillClassName?: string;
  readonly buttonClassName?: string;
  readonly activeTextClassName?: string;
  readonly inactiveTextClassName?: string;
}

/** GPU-composited Framer Motion segmented control with spring-driven sliding pill indicator. */
export function SegmentedPill<T extends string>({
  layoutId,
  value,
  onChange,
  options,
  ariaLabel,
  role = 'group',
  className = '',
  pillClassName = 'rounded-lg bg-[var(--pour-surface)] shadow-2xs',
  buttonClassName = 'rounded-lg px-3 py-1.5 text-xs font-bold',
  activeTextClassName = 'text-ink',
  inactiveTextClassName = 'text-ink-secondary hover:text-ink',
}: SegmentedPillProps<T>) {
  const isTabList = role === 'tablist';

  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={`inline-flex items-center rounded-xl border border-hairline bg-[var(--pour-surface-secondary)] p-1 ${className}`.trim()}
    >
      {options.map((option) => {
        const active = option.value === value;
        const resolvedActiveText = option.activeTextClassName ?? activeTextClassName;
        const resolvedInactiveText = option.inactiveTextClassName ?? inactiveTextClassName;
        const resolvedPill = option.activePillClassName ?? pillClassName;
        const resolvedBtn = option.buttonClassName ?? buttonClassName;

        return (
          <button
            key={option.value}
            type="button"
            role={isTabList ? 'tab' : undefined}
            aria-selected={isTabList ? active : undefined}
            aria-pressed={isTabList ? undefined : active}
            onClick={() => onChange(option.value)}
            className={`relative z-0 inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${resolvedBtn} ${
              active ? resolvedActiveText : resolvedInactiveText
            }`.trim()}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={SEGMENT_SPRING}
                aria-hidden="true"
                className={`absolute inset-0 -z-10 ${resolvedPill}`.trim()}
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
