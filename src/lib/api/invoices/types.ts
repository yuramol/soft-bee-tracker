import type { Database } from '@/types';

type InvoiceRow = Database['public']['Tables']['invoices']['Row'];
type InvoiceLineRow = Database['public']['Tables']['invoice_lines']['Row'];
type InvoicePreviewRow = Database['public']['Functions']['preview_invoice']['Returns'][number];
type InvoicePreviewLineRow = Database['public']['CompositeTypes']['invoice_preview_line'];

export type InvoiceStatus = 'draft' | 'sent' | 'paid';

export interface InvoiceLine {
  id: string;
  invoiceId: string;
  userId: string | null;
  developerName: string;
  minutes: number;
  hours: number;
  billingRateCents: number;
  amountCents: number;
}

export interface Invoice {
  id: string;
  number: string;
  issueDate: string;
  projectId: string;
  projectName: string;
  clientName: string;
  periodStart: string;
  periodEnd: string;
  issuerId: string | null;
  issuerName: string;
  issuerEmail: string;
  currency: string;
  totalCents: number;
  createdAt: string;
  lines: InvoiceLine[];
}

/** Lightweight summary for list views — no lines. */
export type InvoiceSummary = Omit<Invoice, 'lines'>;

export interface InvoicePreviewInput {
  projectId: string;
  periodStart: string;
  periodEnd: string;
}

export interface InvoicePreviewLine {
  userId: string | null;
  developerName: string;
  minutes: number;
  /** Null when the client rate is missing, and the amount with it. */
  billingRateCents: number | null;
  amountCents: number | null;
}

interface InvoicePreviewDetails {
  projectName: string;
  clientName: string;
  currency: string;
  lines: InvoicePreviewLine[];
}

export interface ReadyInvoicePreview extends InvoicePreviewDetails {
  status: 'ready';
  /** Pass to `createInvoice` as `previewVersion`. */
  version: string;
  totalCents: number;
}

/** The project cannot be invoiced for this period; `status` says why. */
export interface BlockedInvoicePreview extends InvoicePreviewDetails {
  status: Exclude<InvoicePreviewRow['status'], 'ready'>;
  version: null;
  totalCents: null;
}

export type InvoicePreview = ReadyInvoicePreview | BlockedInvoicePreview;

export interface CreateInvoiceInput extends InvoicePreviewInput {
  /** `version` of the preview the user reviewed; creation fails when it is out of date. */
  previewVersion: string;
}

// Keep the generated row types available for mappers and tests.
export type { InvoiceRow, InvoiceLineRow, InvoicePreviewRow, InvoicePreviewLineRow };
