import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import type { PermissionCode } from '@/types/domain';
import { ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

export function ProtectedRoute({
  children,
  requiredAny,
}: {
  children: React.ReactNode;
  requiredAny?: PermissionCode[];
}) {
  const { session, activeBusiness, loading, error, refreshContext, hasAnyPermission, signOut } =
    useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <LoadingState message="Verificando sesión y permisos del negocio..." />
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <ErrorState message={error} onRetry={() => void refreshContext()} />
      </div>
    );
  }

  if (!activeBusiness) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <ForbiddenState
          title="Sin membresía activa"
          description="Tu cuenta no tiene una membresía activa en ninguna empresa. Solicita al Propietario que te asigne acceso."
        />
        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={() => void signOut()}
            className="text-sm font-medium text-slate-700 underline hover:text-slate-900"
          >
            Cerrar sesión
          </button>
        </div>
      </div>
    );
  }

  if (requiredAny && requiredAny.length > 0 && !hasAnyPermission(requiredAny)) {
    return <ForbiddenState />;
  }

  return <>{children}</>;
}
