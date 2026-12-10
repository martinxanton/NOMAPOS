import React from 'react';
import { AlertTriangle, Inbox, Loader2, ShieldAlert } from 'lucide-react';
import { Button } from './Button';

export function LoadingState({ message = 'Cargando información...' }: { message?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white p-8 text-center"
    >
      <Loader2 className="h-7 w-7 animate-spin text-slate-600" />
      <p className="text-sm text-slate-600">{message}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
      <div className="rounded-full bg-slate-100 p-3 text-slate-500">
        <Inbox className="h-6 w-6" />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="mt-1 max-w-md text-sm text-slate-500">{description}</p>
      </div>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Ocurrió un error al cargar',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-xl border border-rose-200 bg-rose-50/50 p-8 text-center"
    >
      <div className="rounded-full bg-rose-100 p-3 text-rose-600">
        <AlertTriangle className="h-6 w-6" />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-rose-900">{title}</h3>
        <p className="mt-1 max-w-md text-sm text-rose-700">{message}</p>
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Reintentar
        </Button>
      ) : null}
    </div>
  );
}

export function ForbiddenState({
  title = 'Acceso restringido',
  description = 'Tu rol actual no tiene permiso para ver o ejecutar esta sección.',
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div
      role="alert"
      className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-xl border border-amber-200 bg-amber-50/50 p-8 text-center"
    >
      <div className="rounded-full bg-amber-100 p-3 text-amber-700">
        <ShieldAlert className="h-6 w-6" />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-amber-900">{title}</h3>
        <p className="mt-1 max-w-md text-sm text-amber-800">{description}</p>
      </div>
    </div>
  );
}
