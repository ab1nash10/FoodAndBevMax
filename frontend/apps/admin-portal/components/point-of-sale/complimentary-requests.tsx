'use client';

import type { ComplimentaryRequest } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, X } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { StatusChip } from '@/components/design-system';
import { useLocationContext } from '@/components/location-context';
import { useToast } from '@/components/toast-provider';
import { Input, Panel } from '@/components/ui';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { formatDateTime } from './shared';

/**
 * Complimentary meals sent for approval (2026-12-07) by operators who may add one but not
 * approve it: nothing is billed or cooked until an approver approves it here. An approver sees
 * everyone's at their locations; a sender sees their own, and what became of them that day.
 */
export function ComplimentaryRequests() {
  const { hasPermission } = useAuth();
  const canApprove = hasPermission('POS_COMPLIMENTARY_APPROVE');
  const canSee = canApprove || hasPermission('POS_COMPLIMENTARY_ADD');
  const { scopedHospitalId } = useLocationContext();
  const query = useQuery({
    enabled: canSee,
    queryFn: async () => (await organizationApi.listComplimentaryRequests(scopedHospitalId)).data,
    queryKey: queryKeys.complimentaryRequests(scopedHospitalId ?? 'all'),
  });
  const requests = query.data ?? [];

  if (!canSee || requests.length === 0) return null;

  return (
    <Panel className="p-4">
      <h2 className="mb-3 text-sm font-semibold text-ds-text">Sent for approval</h2>
      <ul className="divide-y divide-ds-divider">
        {requests.map((request) => (
          <RequestRow canApprove={canApprove} key={request.id} request={request} />
        ))}
      </ul>
    </Panel>
  );
}

function RequestRow({
  canApprove,
  request,
}: Readonly<{ canApprove: boolean; request: ComplimentaryRequest }>) {
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const done = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.complimentaryRequests() });
  const fail = (title: string) => (error: unknown) =>
    showToast({ description: getApiErrorMessage(error), title, variant: 'error' });
  const approve = useMutation({
    mutationFn: async () => (await organizationApi.approveComplimentary(request.id)).data,
    onError: fail('Not approved'),
    onSuccess: (bill) => {
      showToast({
        description: 'It is billed in the complimentary series and sent to the kitchen.',
        title: `Approved: bill ${bill.billNumber ?? ''}`.trim(),
        variant: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.posBills() });
      done();
    },
  });
  const reject = useMutation({
    mutationFn: async () =>
      (await organizationApi.rejectComplimentary(request.id, reason.trim())).data,
    onError: fail('Not rejected'),
    onSuccess: () => {
      showToast({ title: 'Rejected: nothing was billed', variant: 'success' });
      done();
    },
  });
  const busy = approve.isPending || reject.isPending;
  const sender = request.requestedBy || 'Someone';
  const where = [request.restaurantName, request.roomNumber ? `Room ${request.roomNumber}` : null]
    .filter(Boolean)
    .join(' · ');

  return (
    <li aria-label={`${sender}, ${formatDateTime(request.createdAt)}`} className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1 text-sm">
          <p className="font-semibold text-ds-text">
            {request.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')}
          </p>
          <p className="text-ds-text-2">Reason: {request.reason}</p>
          <p className="text-xs text-ds-muted">
            {sender} · {formatDateTime(request.createdAt)}
            {where ? ` · ${where}` : ''}
          </p>
          {request.status === 'REJECTED' ? (
            <p className="text-xs text-ds-status-bad-fg">
              Rejected by {request.decidedBy ?? 'an approver'}
              {request.rejectReason ? `: ${request.rejectReason}` : ''}
            </p>
          ) : request.status === 'APPROVED' ? (
            <p className="text-xs text-ds-status-ok-fg">
              Approved by {request.decidedBy ?? 'an approver'}
            </p>
          ) : null}
        </div>
        {canApprove && request.status === 'PENDING' && !rejecting ? (
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => approve.mutate()} size="sm" type="button">
              {approve.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              Approve
            </Button>
            <Button
              disabled={busy}
              onClick={() => setRejecting(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              <X className="h-4 w-4" />
              Reject
            </Button>
          </div>
        ) : (
          <StatusChip status={request.status} />
        )}
      </div>
      {rejecting ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (reason.trim()) reject.mutate();
          }}
        >
          <label className="min-w-56 flex-1 text-sm">
            <span className="mb-1 block font-medium text-ds-text-2">Why it is rejected</span>
            <Input
              aria-invalid={tried && !reason.trim()}
              maxLength={200}
              onChange={(event) => setReason(event.target.value)}
              value={reason}
            />
          </label>
          <Button disabled={busy} size="sm" type="submit" variant="outline">
            {reject.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Reject meal
          </Button>
          <Button
            disabled={busy}
            onClick={() => setRejecting(false)}
            size="sm"
            type="button"
            variant="secondary"
          >
            Keep it
          </Button>
          {tried && !reason.trim() ? (
            <p className="w-full text-xs text-ds-status-bad-fg" role="alert">
              Say why it is rejected.
            </p>
          ) : null}
        </form>
      ) : null}
    </li>
  );
}
