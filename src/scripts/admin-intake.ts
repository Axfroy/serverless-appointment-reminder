import { ADMIN_MUTATION_HEADER_NAME, ADMIN_MUTATION_HEADER_VALUE } from '../utils/admin';
import { validateAdminCreateInput, type IntakeLinkPublic } from '../utils/intake';

type AdminListResponse = {
  links: IntakeLinkPublic[];
};

type AdminCreateResponse = {
  link: IntakeLinkPublic;
  intake_url: string;
};

type ErrorResponse = {
  error?: string;
  fieldErrors?: Record<string, string>;
};

const dateFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function getRequiredElement<T extends HTMLElement>(id: string, constructor: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof constructor)) {
    throw new Error(`Missing admin element: ${id}`);
  }

  return element;
}

function setMessage(element: HTMLElement, message = '') {
  element.textContent = message;
  element.classList.toggle('hidden', !message);
}

function clearFieldErrors(form: HTMLFormElement) {
  form.querySelectorAll<HTMLElement>('[data-error-for]').forEach((element) => {
    setMessage(element);
  });
}

function setFieldErrors(form: HTMLFormElement, fieldErrors: Record<string, string> = {}) {
  for (const [fieldName, message] of Object.entries(fieldErrors)) {
    const errorElement = form.querySelector<HTMLElement>(`[data-error-for="${fieldName}"]`);
    if (errorElement) {
      setMessage(errorElement, message);
    }
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Sin fecha';
  return dateFormatter.format(date);
}

function getStatusLabel(link: IntakeLinkPublic): string {
  if (link.is_expired) return 'Vencido';
  if (link.status === 'pending') return 'Pendiente';
  if (link.status === 'locked') return link.locked_until ? 'Procesando' : 'Revisar envío';
  if (link.status === 'submitted') return 'Enviado';
  return 'Revocado';
}

function getStatusClass(link: IntakeLinkPublic): string {
  if (link.is_expired) return 'border-amber-200 bg-amber-50 text-amber-700';
  if (link.status === 'pending') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (link.status === 'locked') {
    return link.locked_until ? 'border-sky-200 bg-sky-50 text-sky-700' : 'border-amber-200 bg-amber-50 text-amber-700';
  }
  if (link.status === 'submitted') return 'border-slate-200 bg-slate-100 text-slate-700';
  return 'border-red-200 bg-red-50 text-red-700';
}

function canRevoke(link: IntakeLinkPublic): boolean {
  if (link.is_expired || link.status === 'submitted' || link.status === 'revoked') return false;
  if (link.status === 'pending') return true;
  return Boolean(link.locked_until && new Date(link.locked_until) <= new Date());
}

function renderLinks(
  links: IntakeLinkPublic[],
  tableBody: HTMLTableSectionElement,
  emptyMessage: HTMLElement,
  onRevoke: (id: string) => void,
) {
  tableBody.replaceChildren();
  emptyMessage.classList.toggle('hidden', links.length > 0);

  for (const link of links) {
    const row = document.createElement('tr');
    row.className = 'border-b border-slate-100';

    const referenceCell = document.createElement('td');
    referenceCell.className = 'border-b border-slate-100 py-4 pr-4 font-semibold text-slate-900';
    referenceCell.textContent = link.reference_label;

    const statusCell = document.createElement('td');
    statusCell.className = 'border-b border-slate-100 px-4 py-4';
    const statusBadge = document.createElement('span');
    statusBadge.className = `inline-flex whitespace-nowrap rounded-full border px-3 py-1 text-xs font-bold ${getStatusClass(link)}`;
    statusBadge.textContent = getStatusLabel(link);
    statusCell.appendChild(statusBadge);

    const expiryCell = document.createElement('td');
    expiryCell.className = 'whitespace-nowrap border-b border-slate-100 px-4 py-4 text-slate-600';
    expiryCell.textContent = formatDate(link.expires_at);

    const creatorCell = document.createElement('td');
    creatorCell.className = 'whitespace-nowrap border-b border-slate-100 px-4 py-4 text-slate-600';
    creatorCell.textContent = link.created_by_email;

    const actionCell = document.createElement('td');
    actionCell.className = 'border-b border-slate-100 py-4 pl-4 text-right';
    const revokeButton = document.createElement('button');
    revokeButton.type = 'button';
    revokeButton.className =
      'rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 transition hover:border-red-300 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40';
    revokeButton.textContent = 'Revocar';
    revokeButton.disabled = !canRevoke(link);
    revokeButton.addEventListener('click', () => {
      onRevoke(link.id);
    });
    actionCell.appendChild(revokeButton);

    row.appendChild(referenceCell);
    row.appendChild(statusCell);
    row.appendChild(expiryCell);
    row.appendChild(creatorCell);
    row.appendChild(actionCell);
    tableBody.appendChild(row);
  }
}

async function readError(response: Response): Promise<ErrorResponse> {
  try {
    return (await response.json()) as ErrorResponse;
  } catch {
    return { error: 'No fue posible procesar la respuesta.' };
  }
}

export function initAdminIntakeLinks() {
  const form = getRequiredElement('adminCreateIntakeLinkForm', HTMLFormElement);
  const createButton = getRequiredElement('createIntakeLinkButton', HTMLButtonElement);
  const refreshButton = getRequiredElement('refreshIntakeLinksButton', HTMLButtonElement);
  const tableBody = getRequiredElement('intakeLinksTableBody', HTMLTableSectionElement);
  const emptyMessage = getRequiredElement('emptyIntakeLinksMessage', HTMLParagraphElement);
  const createError = getRequiredElement('adminCreateError', HTMLParagraphElement);
  const listError = getRequiredElement('adminListError', HTMLParagraphElement);
  const createdPanel = getRequiredElement('createdIntakeLinkPanel', HTMLDivElement);
  const createdInput = getRequiredElement('createdIntakeLinkInput', HTMLInputElement);
  const copyButton = getRequiredElement('copyCreatedIntakeLinkButton', HTMLButtonElement);

  let links: IntakeLinkPublic[] = [];

  const loadLinks = async () => {
    setMessage(listError);
    refreshButton.disabled = true;

    try {
      const response = await fetch('/api/admin/intake-links', {
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        const errorPayload = await readError(response);
        setMessage(listError, errorPayload.error ?? 'No fue posible cargar los enlaces.');
        return;
      }

      const payload = (await response.json()) as AdminListResponse;
      links = payload.links;
      renderLinks(links, tableBody, emptyMessage, revokeLink);
    } finally {
      refreshButton.disabled = false;
    }
  };

  const revokeLink = async (id: string) => {
    setMessage(listError);

    const response = await fetch(`/api/admin/intake-links/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        [ADMIN_MUTATION_HEADER_NAME]: ADMIN_MUTATION_HEADER_VALUE,
      },
    });

    if (!response.ok) {
      const errorPayload = await readError(response);
      setMessage(listError, errorPayload.error ?? 'No fue posible revocar el enlace.');
      return;
    }

    const payload = (await response.json()) as { link: IntakeLinkPublic };
    links = links.map((link) => (link.id === payload.link.id ? payload.link : link));
    renderLinks(links, tableBody, emptyMessage, revokeLink);
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    setMessage(createError);

    const formData = new FormData(form);
    const validation = validateAdminCreateInput({
      reference_label: formData.get('reference_label'),
      expires_in_days: formData.get('expires_in_days'),
    });

    if (!validation.isValid) {
      setFieldErrors(form, validation.fieldErrors);
      return;
    }

    createButton.disabled = true;

    void fetch('/api/admin/intake-links', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        [ADMIN_MUTATION_HEADER_NAME]: ADMIN_MUTATION_HEADER_VALUE,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(validation.values),
    })
      .then(async (response) => {
        if (!response.ok) {
          const errorPayload = await readError(response);
          setFieldErrors(form, errorPayload.fieldErrors);
          setMessage(createError, errorPayload.error ?? 'No fue posible crear el enlace.');
          return;
        }

        const payload = (await response.json()) as AdminCreateResponse;
        createdInput.value = payload.intake_url;
        createdPanel.classList.remove('hidden');
        links = [payload.link, ...links.filter((link) => link.id !== payload.link.id)];
        renderLinks(links, tableBody, emptyMessage, revokeLink);
        form.reset();
      })
      .finally(() => {
        createButton.disabled = false;
      });
  });

  copyButton.addEventListener('click', () => {
    createdInput.select();
    void navigator.clipboard?.writeText(createdInput.value);
  });

  refreshButton.addEventListener('click', () => {
    void loadLinks();
  });

  void loadLinks();
}
