import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpcMock, fromMock } = vi.hoisted(() => ({ rpcMock: vi.fn(), fromMock: vi.fn() }));

vi.mock('@/lib/supabase/client', () => ({ createBrowserClient: () => ({ rpc: rpcMock, from: fromMock }) }));

import { fetchInvoice, fetchInvoicePreview } from './queries';

const PROJECT_ID = 'proj-1';
const INVOICE_ID = 'inv-uuid-1';

const previewInput = { projectId: PROJECT_ID, periodStart: '2026-11-01', periodEnd: '2026-11-30' };

const readyPreviewRow = {
  status: 'ready',
  version: 'preview-1',
  project_name: 'Atlas',
  client_name: 'Acme',
  currency: 'USD',
  total_cents: 15000,
  lines: [{ user_id: 'user-2', developer_name: 'Alex Dev', minutes: 90, billing_rate_cents: 10000, amount_cents: 15000 }]
};

const fakeInvoiceRow = {
  id: INVOICE_ID,
  number: 'INV-2026-0001',
  issue_date: '2026-11-18',
  project_id: PROJECT_ID,
  project_name: 'Atlas',
  client_name: 'Acme',
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  issuer_id: 'user-1',
  issuer_name: 'Mila Manager',
  issuer_email: 'mila@softbee.dev',
  currency: 'USD',
  total_cents: 15000,
  created_at: '2026-11-18T14:00:00Z',
  invoice_lines: [
    {
      id: 'line-1',
      invoice_id: INVOICE_ID,
      user_id: 'user-2',
      developer_name: 'Alex Dev',
      minutes: 90,
      hours: '1.5000',
      billing_rate_cents: 10000,
      amount_cents: 15000
    }
  ]
};

function mockPreviewResult(result: { data: object | null; error: object | null; status: number }) {
  const single = vi.fn().mockResolvedValue(result);
  rpcMock.mockReturnValue({ single });
}

describe('fetchInvoicePreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requests the project and period, and returns the version to create the invoice with', async () => {
    mockPreviewResult({ data: readyPreviewRow, error: null, status: 200 });

    const preview = await fetchInvoicePreview(previewInput);

    expect(rpcMock).toHaveBeenCalledWith('preview_invoice', {
      target_project_id: PROJECT_ID,
      period_start: '2026-11-01',
      period_end: '2026-11-30'
    });
    expect(preview).toEqual({
      status: 'ready',
      version: 'preview-1',
      projectName: 'Atlas',
      clientName: 'Acme',
      currency: 'USD',
      totalCents: 15000,
      lines: [{ userId: 'user-2', developerName: 'Alex Dev', minutes: 90, billingRateCents: 10000, amountCents: 15000 }]
    });
  });

  it('returns a missing rate as a result that names the developer, not as an error', async () => {
    mockPreviewResult({
      data: {
        ...readyPreviewRow,
        status: 'missing_rate',
        version: null,
        total_cents: null,
        lines: [{ ...readyPreviewRow.lines[0], billing_rate_cents: null, amount_cents: null }]
      },
      error: null,
      status: 200
    });

    await expect(fetchInvoicePreview(previewInput)).resolves.toMatchObject({
      status: 'missing_rate',
      version: null,
      totalCents: null,
      lines: [{ developerName: 'Alex Dev', billingRateCents: null, amountCents: null }]
    });
  });

  it('throws ApiError when the preview is refused', async () => {
    mockPreviewResult({ data: null, error: { message: 'permission denied', hint: null }, status: 403 });

    await expect(fetchInvoicePreview(previewInput)).rejects.toEqual({ message: 'permission denied', statusCode: 403, code: undefined });
  });
});

describe('fetchInvoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the saved invoice with its lines, in cents', async () => {
    const single = vi.fn().mockResolvedValue({ data: fakeInvoiceRow, error: null, status: 200 });
    const eq = vi.fn(() => ({ single }));
    fromMock.mockReturnValue({ select: vi.fn(() => ({ eq })) });

    const invoice = await fetchInvoice(INVOICE_ID);

    expect(fromMock).toHaveBeenCalledWith('invoices');
    expect(eq).toHaveBeenCalledWith('id', INVOICE_ID);
    expect(invoice).toMatchObject({ id: INVOICE_ID, number: 'INV-2026-0001', totalCents: 15000 });
    expect(invoice.lines).toEqual([
      {
        id: 'line-1',
        invoiceId: INVOICE_ID,
        userId: 'user-2',
        developerName: 'Alex Dev',
        minutes: 90,
        hours: 1.5,
        billingRateCents: 10000,
        amountCents: 15000
      }
    ]);
  });
});
