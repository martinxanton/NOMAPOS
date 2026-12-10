import { useCallback, useEffect, useState } from 'react';
import { Building2, History, Plus, Shield, Users } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { formatLimaDateTime } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

interface WarehouseRow {
  id: string;
  name: string;
  address: string | null;
  is_default: boolean;
  is_active: boolean;
}

interface MemberRow {
  id: string;
  user_id: string;
  status: string;
  profile: { dni: string | null; display_name: string } | null;
  membership_roles: { role: { id: string; name: string; role_key: string } | null }[];
}

interface RoleRow {
  id: string;
  name: string;
  role_key: string;
  description: string | null;
  role_permissions: { permission: { code: string; description: string } | null }[];
}

interface PermissionRow {
  id: string;
  code: string;
  module: string;
  description: string;
}

interface AuditRow {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  created_at: string;
  after_data: Record<string, unknown> | null;
  actor: { dni: string | null; display_name: string } | null;
}

export function AdminPage() {
  const { activeBusiness, hasAnyPermission, hasPermission, isOnline, refreshContext } = useAuth();
  const [tab, setTab] = useState<'company' | 'team' | 'audit'>('company');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [bizName, setBizName] = useState('');
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [newWarehouseName, setNewWarehouseName] = useState('');

  const [members, setMembers] = useState<MemberRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [allPermissions, setAllPermissions] = useState<PermissionRow[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');

  const [auditLogs, setAuditLogs] = useState<AuditRow[]>([]);
  const [auditPage, setAuditPage] = useState(0);
  const AUDIT_PAGE_SIZE = 15;

  const canAccessAdmin = hasAnyPermission([
    'settings.manage',
    'team.users.manage',
    'team.roles.manage',
    'audit.read',
  ]);

  const loadData = useCallback(async () => {
    if (!activeBusiness || !canAccessAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const bizId = activeBusiness.business_id;
    setBizName(activeBusiness.business_name);

    try {
      const [whRes, memRes, roleRes, permRes] = await Promise.all([
        supabase
          .from('warehouses')
          .select('id, name, address, is_default, is_active')
          .eq('business_id', bizId)
          .order('created_at', { ascending: true }),
        supabase
          .from('memberships')
          .select('id, user_id, status, profile:profiles(dni, display_name), membership_roles(role:roles(id, name, role_key))')
          .eq('business_id', bizId)
          .order('created_at', { ascending: true }),
        supabase
          .from('roles')
          .select('id, name, role_key, description, role_permissions(permission:permissions(code, description))')
          .eq('business_id', bizId)
          .order('created_at', { ascending: true }),
        supabase.from('permissions').select('id, code, module, description').order('module').order('code'),
      ]);

      if (whRes.error) throw whRes.error;
      if (memRes.error) throw memRes.error;
      if (roleRes.error) throw roleRes.error;
      if (permRes.error) throw permRes.error;

      setWarehouses((whRes.data ?? []) as WarehouseRow[]);
      setMembers((memRes.data ?? []) as unknown as MemberRow[]);
      const loadedRoles = (roleRes.data ?? []) as unknown as RoleRow[];
      setRoles(loadedRoles);
      setAllPermissions((permRes.data ?? []) as PermissionRow[]);
      if (!selectedRoleId && loadedRoles.length > 0) {
        setSelectedRoleId(loadedRoles.find((r) => r.role_key !== 'owner')?.id ?? loadedRoles[0].id);
      }

      if (hasPermission('audit.read')) {
        const from = auditPage * AUDIT_PAGE_SIZE;
        const to = from + AUDIT_PAGE_SIZE - 1;
        const auditRes = await supabase
          .from('audit_logs')
          .select('id, action, entity_type, entity_id, created_at, after_data, actor:profiles(dni, display_name)')
          .eq('business_id', bizId)
          .order('created_at', { ascending: false })
          .range(from, to);
        if (auditRes.error) throw auditRes.error;
        setAuditLogs((auditRes.data ?? []) as unknown as AuditRow[]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando administración.');
    } finally {
      setLoading(false);
    }
  }, [activeBusiness, auditPage, canAccessAdmin, hasPermission, selectedRoleId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!canAccessAdmin) return <ForbiddenState />;
  if (loading) return <LoadingState message="Cargando configuración y permisos..." />;
  if (error) return <ErrorState message={error} onRetry={() => void loadData()} />;

  const handleRenameBusiness = async () => {
    if (!activeBusiness || !isOnline || !bizName.trim()) return;
    setFeedback(null);
    const { error: updErr } = await supabase
      .from('businesses')
      .update({ name: bizName.trim() })
      .eq('id', activeBusiness.business_id);
    if (updErr) {
      setError(updErr.message);
      return;
    }
    setFeedback('Nombre de empresa actualizado.');
    await refreshContext();
  };

  const handleCreateWarehouse = async () => {
    if (!activeBusiness || !isOnline || !newWarehouseName.trim()) return;
    setFeedback(null);
    const { error: rpcErr } = await supabase.rpc('upsert_warehouse', {
      p_business_id: activeBusiness.business_id,
      p_name: newWarehouseName.trim(),
      p_is_default: warehouses.length === 0,
      p_is_active: true,
    });
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setNewWarehouseName('');
    setFeedback('Almacén creado correctamente.');
    void loadData();
  };

  const selectedRole = roles.find((r) => r.id === selectedRoleId);
  const selectedRolePerms = new Set(
    (selectedRole?.role_permissions ?? [])
      .map((rp) => rp.permission?.code)
      .filter((c): c is string => Boolean(c))
  );

  const handleTogglePermission = async (code: string) => {
    if (!activeBusiness || !selectedRole || !isOnline) return;
    setFeedback(null);
    const next = new Set(selectedRolePerms);
    if (next.has(code)) next.delete(code);
    else next.add(code);

    const { error: rpcErr } = await supabase.rpc('admin_set_role_permissions', {
      p_business_id: activeBusiness.business_id,
      p_role_id: selectedRole.id,
      p_permission_codes: Array.from(next),
    });
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setFeedback(`Permisos actualizados para ${selectedRole.name}.`);
    await refreshContext();
    void loadData();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Administración</h1>
          <p className="text-sm text-slate-500">Empresa, almacenes, roles/permisos granulares y auditoría.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={tab === 'company' ? 'primary' : 'outline'}
            onClick={() => setTab('company')}
          >
            <Building2 className="h-4 w-4" />
            Empresa y almacenes
          </Button>
          <Button
            size="sm"
            variant={tab === 'team' ? 'primary' : 'outline'}
            onClick={() => setTab('team')}
          >
            <Users className="h-4 w-4" />
            Equipo y permisos
          </Button>
          <Button
            size="sm"
            variant={tab === 'audit' ? 'primary' : 'outline'}
            onClick={() => setTab('audit')}
          >
            <History className="h-4 w-4" />
            Auditoría
          </Button>
        </div>
      </div>

      {feedback ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      ) : null}

      {tab === 'company' ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Datos generales de empresa</CardTitle>
              <CardDescription>Moneda PEN · Zona horaria America/Lima · Anticipo S/ 5.00</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label htmlFor="biz-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Nombre comercial
                </label>
                <div className="flex gap-2">
                  <Input
                    id="biz-name"
                    value={bizName}
                    onChange={(e) => setBizName(e.target.value)}
                    disabled={!hasPermission('settings.manage') || !isOnline}
                  />
                  <Button
                    disabled={!hasPermission('settings.manage') || !isOnline}
                    onClick={() => void handleRenameBusiness()}
                  >
                    Guardar
                  </Button>
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                <p>Descuentos V1: <strong>Deshabilitados</strong></p>
                <p>Reloj de reserva: <strong>48 horas desde stock físico asignado</strong></p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Almacenes</CardTitle>
              <CardDescription>Un almacén principal inicial, preparado para múltiples ubicaciones.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-2">
                {warehouses.map((w) => (
                  <li
                    key={w.id}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  >
                    <span className="font-medium text-slate-800">{w.name}</span>
                    <div className="flex items-center gap-1.5">
                      {w.is_default ? <Badge variant="info">Principal</Badge> : null}
                      <Badge variant={w.is_active ? 'success' : 'default'}>
                        {w.is_active ? 'Activo' : 'Inactivo'}
                      </Badge>
                    </div>
                  </li>
                ))}
              </ul>
              {hasPermission('settings.manage') ? (
                <div className="flex gap-2">
                  <Input
                    placeholder="Nombre del nuevo almacén"
                    value={newWarehouseName}
                    onChange={(e) => setNewWarehouseName(e.target.value)}
                    disabled={!isOnline}
                  />
                  <Button disabled={!isOnline} onClick={() => void handleCreateWarehouse()}>
                    <Plus className="h-4 w-4" />
                    Añadir
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {tab === 'team' ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Miembros activos</CardTitle>
              <CardDescription>Usuarios con acceso verificado a {activeBusiness?.business_name}</CardDescription>
            </CardHeader>
            <CardContent>
              {members.length === 0 ? (
                <EmptyState title="Sin miembros" description="No hay membresías registradas." />
              ) : (
                <ul className="space-y-2.5">
                  {members.map((m) => {
                    const role = m.membership_roles[0]?.role;
                    return (
                      <li
                        key={m.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 p-3 text-sm"
                      >
                        <div>
                          <p className="font-medium text-slate-900">
                            {m.profile?.display_name || 'Sin nombre'}
                          </p>
                          <p className="text-xs text-slate-500">DNI: {m.profile?.dni ?? '—'}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant="info">{role?.name ?? 'Sin rol'}</Badge>
                          <Badge variant={m.status === 'active' ? 'success' : 'warning'}>
                            {m.status}
                          </Badge>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Shield className="h-4 w-4" />
                Matriz granular de permisos por rol
              </CardTitle>
              <CardDescription>
                Propietario mantiene control total; los demás roles obedecen las restricciones de 03_matriz_permisos.md.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label htmlFor="role-select" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Rol seleccionado
                </label>
                <select
                  id="role-select"
                  value={selectedRoleId}
                  onChange={(e) => setSelectedRoleId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.role_key})
                    </option>
                  ))}
                </select>
              </div>

              <div className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
                {allPermissions.map((perm) => {
                  const checked = selectedRolePerms.has(perm.code);
                  const disabled =
                    !hasPermission('team.roles.manage') ||
                    !isOnline ||
                    selectedRole?.role_key === 'owner';
                  return (
                    <label
                      key={perm.id}
                      className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs hover:bg-slate-50"
                    >
                      <div>
                        <p className="font-medium text-slate-800">{perm.description}</p>
                        <p className="text-[11px] text-slate-400">{perm.code}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => void handleTogglePermission(perm.code)}
                        className="h-4 w-4 accent-slate-900"
                      />
                    </label>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {tab === 'audit' ? (
        !hasPermission('audit.read') ? (
          <ForbiddenState description="No tienes permiso para consultar el registro de auditoría." />
        ) : auditLogs.length === 0 ? (
          <EmptyState
            title="Sin eventos en esta página"
            description="No hay registros de auditoría para mostrar."
          />
        ) : (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Registro inmutable de auditoría</CardTitle>
                <CardDescription>Ordenado del más reciente al más antiguo (America/Lima)</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={auditPage === 0}
                  onClick={() => setAuditPage((p) => Math.max(0, p - 1))}
                >
                  Anterior
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={auditLogs.length < AUDIT_PAGE_SIZE}
                  onClick={() => setAuditPage((p) => p + 1)}
                >
                  Siguiente
                </Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-4">Fecha</th>
                    <th className="py-2 pr-4">Actor</th>
                    <th className="py-2 pr-4">Acción</th>
                    <th className="py-2 pr-4">Entidad</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 pr-4 whitespace-nowrap text-slate-600">
                        {formatLimaDateTime(log.created_at)}
                      </td>
                      <td className="py-2 pr-4 text-slate-800">
                        {log.actor?.display_name || log.actor?.dni || 'Sistema'}
                      </td>
                      <td className="py-2 pr-4 font-mono text-slate-900">{log.action}</td>
                      <td className="py-2 pr-4 text-slate-600">{log.entity_type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )
      ) : null}
    </div>
  );
}
