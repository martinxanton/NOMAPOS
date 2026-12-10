import { useCallback, useEffect, useState } from 'react';
import { Bell, Check, CheckCheck, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatLimaDateTime } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface NotificationRow {
  id: string;
  notification_type: string;
  title: string;
  body: string | null;
  severity: 'info' | 'warning' | 'critical';
  read_at: string | null;
  dismissed_at: string | null;
  created_at: string;
}

export function NotificationsPage() {
  const { activeBusiness, hasPermission, isOnline } = useAuth();
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread' | 'critical'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canRead = hasPermission('notifications.read');

  const fetchNotifications = useCallback(async () => {
    if (!activeBusiness || !canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      let query = supabase
        .from('notifications')
        .select('id, notification_type, title, body, severity, read_at, dismissed_at, created_at')
        .eq('business_id', activeBusiness.business_id)
        .is('dismissed_at', null)
        .order('created_at', { ascending: false })
        .limit(50);

      if (filter === 'unread') query = query.is('read_at', null);
      if (filter === 'critical') query = query.eq('severity', 'critical');

      const { data, error: qErr } = await query;
      if (qErr) throw qErr;
      setItems((data ?? []) as NotificationRow[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar las notificaciones.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, canRead, filter]);

  useEffect(() => {
    void fetchNotifications();
  }, [fetchNotifications]);

  if (!canRead) return <ForbiddenState />;

  const handleMarkRead = async (id: string) => {
    if (!activeBusiness || !isOnline) return;
    await supabase.rpc('mark_notification_read', {
      p_business_id: activeBusiness.business_id,
      p_notification_id: id,
    });
    void fetchNotifications();
  };

  const handleMarkAll = async () => {
    if (!activeBusiness || !isOnline) return;
    await supabase.rpc('mark_all_notifications_read', {
      p_business_id: activeBusiness.business_id,
    });
    void fetchNotifications();
  };

  const handleDismiss = async (id: string) => {
    if (!activeBusiness || !isOnline) return;
    await supabase.rpc('dismiss_notification', {
      p_business_id: activeBusiness.business_id,
      p_notification_id: id,
    });
    void fetchNotifications();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Notificaciones</h1>
          <p className="text-sm text-slate-500">Bandeja operativa de alertas del negocio.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={filter === 'all' ? 'primary' : 'outline'}
            onClick={() => setFilter('all')}
          >
            Todas
          </Button>
          <Button
            size="sm"
            variant={filter === 'unread' ? 'primary' : 'outline'}
            onClick={() => setFilter('unread')}
          >
            No leídas
          </Button>
          <Button
            size="sm"
            variant={filter === 'critical' ? 'primary' : 'outline'}
            onClick={() => setFilter('critical')}
          >
            Críticas
          </Button>
          <Button size="sm" variant="secondary" disabled={!isOnline} onClick={() => void handleMarkAll()}>
            <CheckCheck className="h-4 w-4" />
            Marcar todas
          </Button>
        </div>
      </div>

      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void fetchNotifications()} />
      ) : items.length === 0 ? (
        <EmptyState
          title="Bandeja limpia"
          description="No tienes notificaciones pendientes para el filtro seleccionado."
        />
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <Card key={item.id} className={item.read_at ? 'opacity-80' : 'border-slate-300'}>
              <CardContent className="flex flex-col gap-3 pt-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-slate-500" />
                    <span className="font-semibold text-slate-900">{item.title}</span>
                    <Badge
                      variant={
                        item.severity === 'critical'
                          ? 'danger'
                          : item.severity === 'warning'
                            ? 'warning'
                            : 'info'
                      }
                    >
                      {item.severity}
                    </Badge>
                    {!item.read_at ? <Badge variant="success">Nueva</Badge> : null}
                  </div>
                  {item.body ? <p className="text-sm text-slate-600">{item.body}</p> : null}
                  <p className="text-xs text-slate-400">{formatLimaDateTime(item.created_at)}</p>
                </div>
                <div className="flex items-center gap-2">
                  {!item.read_at ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!isOnline}
                      onClick={() => void handleMarkRead(item.id)}
                    >
                      <Check className="h-3.5 w-3.5" />
                      Leída
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!isOnline}
                    onClick={() => void handleDismiss(item.id)}
                  >
                    <X className="h-3.5 w-3.5" />
                    Descartar
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
