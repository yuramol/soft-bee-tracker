import Big from 'big.js';

import type { ApiError } from '@/types/api-error';

import type {
  Invoice,
  InvoiceLine,
  InvoiceLineRow,
  InvoicePreview,
  InvoicePreviewLine,
  InvoicePreviewLineRow,
  InvoicePreviewRow,
  InvoiceRow,
  InvoiceSummary
} from './types';

const PREVIEW_OUTDATED_CODE = 'invoice.preview_outdated';

/**
 * Round-trip a Postgres numeric value through Big to avoid any IEEE 754 drift
 * that may occur when PostgREST serialises numeric → JSON number → JS number.
 */
function toNumber(value: number | null): number {
  return value === null ? 0 : new Big(value).toNumber();
}

export const INVOICE_COLUMNS =
  'id, number, issue_date, project_id, project_name, client_name, period_start, period_end, issuer_id, issuer_name, issuer_email, currency, total_cents, created_at';

export const INVOICE_LINE_COLUMNS = 'id, invoice_id, user_id, developer_name, minutes, hours, billing_rate_cents, amount_cents';

/** Columns used when fetching a full invoice with its lines embedded. */
export const INVOICE_WITH_LINES_COLUMNS = `${INVOICE_COLUMNS}, invoice_lines(${INVOICE_LINE_COLUMNS})`;

export function mapInvoiceLineRow(row: InvoiceLineRow): InvoiceLine {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    userId: row.user_id,
    developerName: row.developer_name,
    minutes: row.minutes,
    hours: toNumber(row.hours),
    billingRateCents: row.billing_rate_cents,
    amountCents: row.amount_cents
  };
}

export function mapInvoiceRow(row: InvoiceRow): InvoiceSummary {
  return {
    id: row.id,
    number: row.number,
    issueDate: row.issue_date,
    projectId: row.project_id,
    projectName: row.project_name,
    clientName: row.client_name,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    issuerId: row.issuer_id,
    issuerName: row.issuer_name,
    issuerEmail: row.issuer_email,
    currency: row.currency,
    totalCents: row.total_cents,
    createdAt: row.created_at
  };
}

/**
 * Folds a header row together with its embedded line rows into a full Invoice.
 * This conversion (many rows → one nested object) is why a mapper file exists.
 */
export function mapInvoiceWithLines(row: InvoiceRow & { invoice_lines: InvoiceLineRow[] }): Invoice {
  return {
    ...mapInvoiceRow(row),
    lines: row.invoice_lines.map(mapInvoiceLineRow)
  };
}

/** Version and total exist only on a ready preview; the generated types do not say so. */
export function mapInvoicePreviewRow(row: InvoicePreviewRow): InvoicePreview {
  const details = {
    projectName: row.project_name,
    clientName: row.client_name,
    currency: row.currency,
    lines: row.lines.map(mapInvoicePreviewLineRow)
  };

  if (row.status === 'ready') {
    return { ...details, status: row.status, version: row.version, totalCents: row.total_cents };
  }

  return { ...details, status: row.status, version: null, totalCents: null };
}

function mapInvoicePreviewLineRow(row: InvoicePreviewLineRow): InvoicePreviewLine {
  return {
    userId: row.user_id,
    developerName: row.developer_name ?? '',
    minutes: row.minutes ?? 0,
    billingRateCents: row.billing_rate_cents,
    amountCents: row.amount_cents
  };
}

/**
 * Keeps the stable key create_invoice puts in the error hint (`invoice.preview_outdated`,
 * `invoice.no_entries`, …) as `code`, so callers never match message text. Other hints are
 * advice from Postgres or PostgREST, not keys.
 */
export function mapInvoiceErrorToApiError(error: InvoiceDatabaseError, statusCode: number): ApiError {
  return {
    message: error.message,
    statusCode,
    code: error.hint?.startsWith('invoice.') ? error.hint : undefined
  };
}

export function isInvoicePreviewOutdatedError(error: ApiError): boolean {
  return error.code === PREVIEW_OUTDATED_CODE;
}

interface InvoiceDatabaseError {
  message: string;
  hint?: string | null;
}
