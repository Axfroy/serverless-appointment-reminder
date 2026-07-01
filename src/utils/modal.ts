type FocusTarget = HTMLElement | null | (() => HTMLElement | null);

type ModalControllerOptions = {
  root: HTMLElement;
  dialog?: HTMLElement | null;
  initialFocus?: FocusTarget;
  restoreFocus?: FocusTarget;
  signal?: AbortSignal;
  onOpen?: () => void;
  onClose?: () => void;
  closeOnOverlay?: boolean;
  closeOnEscape?: boolean;
  lockBodyScroll?: boolean;
};

export type ModalController = {
  open: (trigger?: HTMLElement | null) => void;
  close: () => void;
  isOpen: () => boolean;
};

const FOCUSABLE_SELECTORS =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const resolveFocusTarget = (target: FocusTarget | undefined): HTMLElement | null => {
  if (typeof target === 'function') {
    return target();
  }

  return target ?? null;
};

const getFocusableElements = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS)).filter(
    (element) => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true',
  );

export const createModalController = ({
  root,
  dialog = root.querySelector<HTMLElement>('[data-modal-dialog]'),
  initialFocus,
  restoreFocus,
  signal,
  onOpen,
  onClose,
  closeOnOverlay = true,
  closeOnEscape = true,
  lockBodyScroll = true,
}: ModalControllerOptions): ModalController => {
  if (!(dialog instanceof HTMLElement)) {
    throw new Error(`Expected modal dialog inside #${root.id || 'modal-root'}.`);
  }

  let open = false;
  let previousBodyOverflow = '';
  let triggerElement: HTMLElement | null = null;

  const close = () => {
    if (!open) return;

    open = false;
    root.classList.remove('flex');
    root.classList.add('hidden');
    root.setAttribute('aria-hidden', 'true');

    if (lockBodyScroll) {
      document.body.style.overflow = previousBodyOverflow;
    }

    onClose?.();

    const focusTarget = resolveFocusTarget(restoreFocus) ?? triggerElement;
    if (focusTarget) {
      requestAnimationFrame(() => {
        focusTarget.focus();
      });
    }
  };

  const openModal = (trigger?: HTMLElement | null) => {
    if (open) return;

    triggerElement = trigger ?? null;
    open = true;
    root.classList.remove('hidden');
    root.classList.add('flex');
    root.setAttribute('aria-hidden', 'false');

    if (lockBodyScroll) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    onOpen?.();

    requestAnimationFrame(() => {
      const focusTarget = resolveFocusTarget(initialFocus) ?? getFocusableElements(dialog)[0] ?? dialog;
      focusTarget?.focus();
    });
  };

  root.addEventListener(
    'click',
    (event) => {
      if (!closeOnOverlay) return;
      if (event.target === root) {
        close();
      }
    },
    { signal },
  );

  root.querySelectorAll<HTMLElement>('[data-modal-close]').forEach((element) => {
    element.addEventListener('click', () => close(), { signal });
  });

  document.addEventListener(
    'keydown',
    (event) => {
      if (!open) return;

      if (event.key === 'Escape' && closeOnEscape) {
        event.preventDefault();
        close();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusableElements = getFocusableElements(dialog);
      if (focusableElements.length === 0) return;

      const firstElement = focusableElements[0];
      const lastElement = focusableElements.at(-1);
      if (!lastElement) return;

      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    },
    { signal },
  );

  return {
    open: openModal,
    close,
    isOpen: () => open,
  };
};
