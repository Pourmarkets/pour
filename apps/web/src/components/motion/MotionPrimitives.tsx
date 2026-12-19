'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { type CSSProperties, Fragment, type ReactNode, useEffect, useRef, useState } from 'react';

export const POUR_EASE: readonly [number, number, number, number] = [0.65, 0, 0.35, 1];
export const DROP_EASE: readonly [number, number, number, number] = [0.34, 1.56, 0.64, 1];
export const OUT_EASE: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];
export const SEGMENT_SPRING = { type: 'spring' as const, stiffness: 420, damping: 34 };

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface WordRevealProps {
  readonly text: string;
  readonly as?: 'h1' | 'h2' | 'h3' | 'p' | 'span';
  readonly className?: string;
  readonly immediate?: boolean;
}

/** Staggered word reveal matching the reference heading motion (0.6em rise, fade, wdth 55 -> 100 at 30% visibility). */
export function WordReveal({
  text,
  as = 'h2',
  className = '',
  immediate = false,
}: WordRevealProps) {
  const ref = useRef<HTMLElement | null>(null);
  const [revealed, setRevealed] = useState(immediate);

  useEffect(() => {
    if (immediate || prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      setRevealed(true);
      return;
    }
    const node = ref.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRevealed(true);
          observer.disconnect();
        }
      },
      { threshold: 0.3 },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [immediate]);

  const words = text.trim().split(/\s+/);
  const Tag = as;

  return (
    <Tag
      ref={ref as never}
      className={`pour-rv ${revealed ? 'pour-rv-in' : ''} ${className}`.trim()}
    >
      {words.map((word, index) => (
        <Fragment key={`${word}-${index}`}>
          {index > 0 ? ' ' : null}
          <span
            className="pour-rv-w"
            style={{ '--i': index } as CSSProperties}
          >
            {word}
          </span>
        </Fragment>
      ))}
    </Tag>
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

/** Accessible modal with focus trap, focus restoration, Escape close, and backdrop dismissal. */
export function EditorialModal({
  open,
  onClose,
  ariaLabelledBy,
  active = true,
  maxWidthClass = 'max-w-md',
  backdropClassName = 'z-[90]',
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
      ).filter(
        (el) =>
          el.tabIndex !== -1 &&
          !el.hasAttribute('hidden') &&
          el.getAttribute('aria-hidden') !== 'true',
      );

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

  const reduced = prefersReducedMotion();

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="pour-modal-backdrop"
          initial={{ opacity: reduced ? 1 : 0 }}
          animate={{ opacity: 1, transition: { duration: reduced ? 0 : 0.2, ease: OUT_EASE } }}
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.14, ease: OUT_EASE } }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
          className={`fixed inset-0 flex items-center justify-center bg-[rgba(18,16,14,0.55)] p-5 backdrop-blur-xs ${backdropClassName}`.trim()}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={ariaLabelledBy}
            tabIndex={-1}
            initial={reduced ? { opacity: 1 } : { opacity: 0, y: 14, scale: 0.98 }}
            animate={{
              opacity: 1,
              y: 0,
              scale: 1,
              transition: { duration: reduced ? 0 : 0.35, ease: OUT_EASE },
            }}
            exit={
              reduced
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, y: 6, scale: 0.98, transition: { duration: 0.15, ease: OUT_EASE } }
            }
            className={`relative max-h-[90vh] w-full overflow-y-auto rounded-[24px] bg-[var(--raise)] p-6 text-[var(--ink)] shadow-[0_40px_90px_-30px_rgba(0,0,0,0.6)] focus:outline-none ${maxWidthClass} ${className}`.trim()}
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
          transition={{ duration: 0.24, ease: OUT_EASE }}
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
  pillClassName = 'rounded-lg bg-[var(--raise)] shadow-2xs',
  buttonClassName = 'rounded-lg px-3 py-1.5 text-xs font-bold',
  activeTextClassName = 'text-ink',
  inactiveTextClassName = 'text-ink-secondary hover:text-ink',
}: SegmentedPillProps<T>) {
  const isTabList = role === 'tablist';

  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={`inline-flex max-w-full items-center overflow-x-auto rounded-xl border border-hairline bg-[var(--sand)] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`.trim()}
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
            className={`relative z-0 inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${resolvedBtn} ${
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
