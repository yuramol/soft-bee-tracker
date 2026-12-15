'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { createBrowserClient } from '@/lib/supabase/client';
import type { ApiError } from '@/types/api-error';

import { isInvoicePreviewOutdatedError, mapInvoiceErrorToApiError } from './mappers';
import { invoiceKeys } from './queries';
import type { CreateInvoiceInput } from './types';

/**
 * Saves the reviewed invoice and returns its id. Load it with `useInvoice`: loading it here
 * would report a saved invoice as failed whenever only the loading failed.
 * Throws `ApiError` with the database message and, for billing problems, a stable `code`.
 */
export async function createInvoice(input: CreateInvoiceInput): Promise<string> {
  const supabase = createBrowserClient();

  const {
    data: invoiceId,
    error,
    status
  } = await supabase.rpc('create_invoice', {
    target_project_id: input.projectId,
    period_start: input.periodStart,
    period_end: input.periodEnd,
    preview_version: input.previewVersion
  });

  if (error) {
    throw mapInvoiceErrorToApiError(error, status);
  }

  if (!invoiceId) {
    throw { message: 'Invoice creation returned no ID.', statusCode: 500 } satisfies ApiError;
  }

  return invoiceId;
}

export function useCreateInvoice(options?: { onSuccess?: (invoiceId: string) => void }) {
  const queryClient = useQueryClient();

  return useMutation<string, ApiError, CreateInvoiceInput>({
    mutationFn: createInvoice,
    onSuccess: (invoiceId) => {
      options?.onSuccess?.(invoiceId);
    },
    onError: (error) => {
      // nothing is wrong with the request: the numbers changed and need another look
      if (isInvoicePreviewOutdatedError(error)) {
        toast.warning(error.message);
        return;
      }

      toast.error(error.message);
    },
    // refetch either way. a refusal means the open preview shows old numbers, and after a lost
    // connection only the server knows whether the invoice was saved. creation is never retried
    // here: the user has to confirm the new preview
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: invoiceKeys.all });
    }
  });
}
