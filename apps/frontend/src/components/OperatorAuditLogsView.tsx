import { useEffect, useState } from 'react';
import { AdminAuditLogDTO, AdminTenantDTO } from '@review-system/shared';
import { api } from '../api.js';

interface OperatorAuditLogsViewProps {
  tenants: AdminTenantDTO[];
  onAccessError?: (err: any) => void;
}

export function OperatorAuditLogsView({ tenants, onAccessError }: OperatorAuditLogsViewProps) {
  const [logs, setLogs] = useState<AdminAuditLogDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tenantFilter, setTenantFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [appliedAction, setAppliedAction] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const limit = 15;

  const tenantNameMap = new Map(tenants.map((t) => [t.id, t.displayName]));

  const loadLogs = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getAuditLogs({
        tenantId: tenantFilter || undefined,
        action: appliedAction || undefined,
        page,
        limit,
      });
      setLogs(res.logs);
      setTotal(res.pagination.total);
    } catch (err: any) {
      if (err?.isAccessAuthError) onAccessError?.(err);
      setError(err.message || 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLogs();
  }, [tenantFilter, appliedAction, page]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedAction(actionFilter.trim());
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          backgroundColor: '#fff',
          padding: '16px 20px',
          borderRadius: '8px',
          border: '1px solid #e5e7eb',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: '18px' }}>Operator Audit Logs (Read-Only)</h2>
          <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#6b7280' }}>
            Immutable security trail of onboarding, edits, lifecycle actions, and quota changes.
          </p>
        </div>

        <form
          onSubmit={handleSearchSubmit}
          style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
        >
          <select
            aria-label="Filter by Business"
            value={tenantFilter}
            onChange={(e) => {
              setTenantFilter(e.target.value);
              setPage(1);
            }}
            style={{
              padding: '7px 10px',
              border: '1px solid #d1d5db',
              borderRadius: '6px',
              fontSize: '13px',
              backgroundColor: '#fff',
            }}
          >
            <option value="">All Businesses</option>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.displayName}
              </option>
            ))}
          </select>

          <input
            type="text"
            aria-label="Filter by Action"
            placeholder="Action (e.g. tenant.suspended)"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            style={{
              padding: '7px 10px',
              border: '1px solid #d1d5db',
              borderRadius: '6px',
              fontSize: '13px',
              width: '210px',
            }}
          />

          <button
            type="submit"
            style={{
              padding: '7px 14px',
              backgroundColor: '#0f172a',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '13px',
            }}
          >
            Filter
          </button>
        </form>
      </div>

      {error && (
        <div role="alert" style={{ padding: '12px 16px', backgroundColor: '#fee2e2', color: '#991b1b', borderRadius: '6px', fontSize: '13px' }}>
          {error}
        </div>
      )}

      {loading ? (
        <p style={{ color: '#6b7280' }}>Loading audit trail...</p>
      ) : logs.length === 0 ? (
        <div
          style={{
            padding: '32px',
            textAlign: 'center',
            backgroundColor: '#fff',
            border: '1px dashed #d1d5db',
            borderRadius: '8px',
            color: '#6b7280',
          }}
        >
          No audit events match the selected filters.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {logs.map((log) => {
            const bizLabel = log.targetTenantId
              ? tenantNameMap.get(log.targetTenantId) || log.targetTenantId
              : 'Platform';

            return (
              <div
                key={log.id}
                style={{
                  backgroundColor: '#fff',
                  border: '1px solid #e5e7eb',
                  borderRadius: '8px',
                  padding: '12px 16px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                  gap: '10px',
                }}
              >
                <div style={{ flex: '1 1 280px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                    <span
                      style={{
                        fontSize: '12px',
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        backgroundColor: '#eff6ff',
                        color: '#1e40af',
                        fontFamily: 'monospace',
                      }}
                    >
                      {log.action}
                    </span>
                    <span style={{ fontSize: '13px', fontWeight: 600, color: '#111827' }}>{bizLabel}</span>
                    {log.targetEntityType && (
                      <span style={{ fontSize: '11px', color: '#6b7280' }}>
                        [{log.targetEntityType}]
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '12px', color: '#4b5563' }}>
                    Actor: <strong>{log.actorEmail}</strong>
                    {log.metadata && Object.keys(log.metadata).length > 0 && (
                      <span style={{ marginLeft: '10px', color: '#6b7280', fontFamily: 'monospace', fontSize: '11px' }}>
                        {JSON.stringify(log.metadata)}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ fontSize: '12px', color: '#6b7280', whiteSpace: 'nowrap' }}>
                  {new Date(log.createdAt).toLocaleString(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px' }}>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            style={{
              padding: '6px 12px',
              border: '1px solid #d1d5db',
              borderRadius: '6px',
              backgroundColor: '#fff',
              cursor: page <= 1 ? 'not-allowed' : 'pointer',
              opacity: page <= 1 ? 0.5 : 1,
            }}
          >
            &larr; Previous
          </button>
          <span style={{ fontSize: '13px', color: '#4b5563' }}>
            Page {page} of {totalPages} ({total} events)
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            style={{
              padding: '6px 12px',
              border: '1px solid #d1d5db',
              borderRadius: '6px',
              backgroundColor: '#fff',
              cursor: page >= totalPages ? 'not-allowed' : 'pointer',
              opacity: page >= totalPages ? 0.5 : 1,
            }}
          >
            Next &rarr;
          </button>
        </div>
      )}
    </div>
  );
}
