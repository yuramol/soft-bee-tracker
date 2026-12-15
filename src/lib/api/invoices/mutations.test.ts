import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement } from 'react';
// @ts-expect-error -- the project does not have @types/react-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const rpcMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/supabase/client', () => ({ createBrowserClient: () => ({ rpc: rpcMock }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

import { isInvoicePreviewOutdatedError } from './mappers';
import { createInvoice, useCreateInvoice } from './mutations';
import { invoiceKeys } from './queries';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PROJECT_ID = 'proj-1';
const INVOICE_ID = 'inv-uuid-1';

const createInput = {
  projectId: PROJECT_ID,
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  previewVersion: 'preview-1'
};

interface CreateResult {
  data: string | null;
  error: { message: string; hint?: string } | null;
  status: number;
}

function mockCreateResult(result: CreateResult) {
  rpcMock.mockResolvedValue(result);
}

interface HookProbeProps {
  onSuccess: (invoiceId: string) => void;
  onRender: (mutation: ReturnType<typeof useCreateInvoice>) => void;
}

function HookProbe({ onSuccess, onRender }: HookProbeProps) {
  onRender(useCreateInvoice({ onSuccess }));
  return null;
}

// the hook next to a preview and a history list that are open on screen, each loaded once
async function renderCreateInvoice() {
  const client = new QueryClient();
  const loadPreview = vi.fn(() => Promise.resolve('preview'));
  const loadHistory = vi.fn(() => Promise.resolve('history'));
  const onSuccess = vi.fn();
  const onRender = vi.fn<HookProbeProps['onRender']>();

  new QueryObserver(client, { queryKey: invoiceKeys.preview(createInput), queryFn: loadPreview }).subscribe(() => {});
  new QueryObserver(client, { queryKey: invoiceKeys.byProject(PROJECT_ID), queryFn: loadHistory }).subscribe(() => {});
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));

  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(HookProbe, { onSuccess, onRender })));

  return { client, mutation: onRender.mock.calls[0][0], loadPreview, loadHistory, onSuccess };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createInvoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls rpc with the correct arguments', async () => {
    mockCreateResult({ data: INVOICE_ID, error: null, status: 200 });

    await createInvoice(createInput);

    expect(rpcMock).toHaveBeenCalledWith('create_invoice', {
      target_project_id: PROJECT_ID,
      period_start: '2026-11-01',
      period_end: '2026-11-30',
      preview_version: 'preview-1'
    });
  });

  it('returns the id without loading the invoice, so a failed load cannot look like a failed creation', async () => {
    mockCreateResult({ data: INVOICE_ID, error: null, status: 200 });

    await expect(createInvoice(createInput)).resolves.toBe(INVOICE_ID);
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });

  it('throws ApiError when rpc returns a database error', async () => {
    mockCreateResult({ data: null, error: { message: 'no approved time entries to invoice for this period' }, status: 400 });

    await expect(createInvoice(createInput)).rejects.toMatchObject({
      message: 'no approved time entries to invoice for this period',
      statusCode: 400
    });
  });

  it('throws ApiError when rpc returns a missing-rate error', async () => {
    mockCreateResult({ data: null, error: { message: 'a client billing rate is missing for: Alex Dev' }, status: 400 });

    await expect(createInvoice(createInput)).rejects.toMatchObject({
      message: 'a client billing rate is missing for: Alex Dev'
    });
  });

  it('throws ApiError when rpc returns a permission error', async () => {
    mockCreateResult({
      data: null,
      error: { message: "permission denied: only admins and the project's responsible manager may create invoices" },
      status: 403
    });

    await expect(createInvoice(createInput)).rejects.toMatchObject({
      message: "permission denied: only admins and the project's responsible manager may create invoices"
    });
  });

  it('throws ApiError when rpc returns null invoice id', async () => {
    mockCreateResult({ data: null, error: null, status: 200 });

    await expect(createInvoice(createInput)).rejects.toMatchObject({
      message: 'Invoice creation returned no ID.',
      statusCode: 500
    });
  });

  it.each(['invoice.preview_outdated', 'invoice.no_entries', 'invoice.missing_rate', 'invoice.missing_client'])(
    'keeps the %s hint as the error code',
    async (hint) => {
      mockCreateResult({ data: null, error: { message: 'reworded in the database', hint }, status: 400 });

      await expect(createInvoice(createInput)).rejects.toEqual({ message: 'reworded in the database', statusCode: 400, code: hint });
    }
  );

  it('does not turn other hints into an error code', async () => {
    mockCreateResult({ data: null, error: { message: 'not found', hint: 'Perhaps you meant another function' }, status: 404 });

    await expect(createInvoice(createInput)).rejects.toMatchObject({ statusCode: 404, code: undefined });
  });
});

describe('useCreateInvoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reloads the open preview and the history when the preview is outdated, and never retries', async () => {
    mockCreateResult({
      data: null,
      error: { message: 'the invoice preview is out of date, review it again', hint: 'invoice.preview_outdated' },
      status: 400
    });
    const { client, mutation, loadPreview, loadHistory, onSuccess } = await renderCreateInvoice();

    await expect(mutation.mutateAsync(createInput)).rejects.toSatisfy(isInvoicePreviewOutdatedError);

    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    expect(loadPreview).toHaveBeenCalledTimes(2);
    expect(loadHistory).toHaveBeenCalledTimes(2);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith('the invoice preview is out of date, review it again');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reloads the history after a lost connection, because the invoice may have been saved', async () => {
    rpcMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { client, mutation, loadHistory } = await renderCreateInvoice();

    await expect(mutation.mutateAsync(createInput)).rejects.toThrow('Failed to fetch');

    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    expect(loadHistory).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith('Failed to fetch');
  });

  it('hands over the new id and reloads the history after saving', async () => {
    mockCreateResult({ data: INVOICE_ID, error: null, status: 200 });
    const { client, mutation, loadHistory, onSuccess } = await renderCreateInvoice();

    await mutation.mutateAsync(createInput);

    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    expect(onSuccess).toHaveBeenCalledWith(INVOICE_ID);
    expect(loadHistory).toHaveBeenCalledTimes(2);
  });
});
