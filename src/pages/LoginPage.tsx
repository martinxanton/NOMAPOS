import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { resolveAuthEmail } from '@/lib/format';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';

const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(6, 'Ingresa tu DNI (8 dígitos) o correo electrónico'),
  password: z.string().min(6, 'Ingresa tu contraseña'),
});

type LoginForm = z.infer<typeof loginSchema>;

export function LoginPage() {
  const { session, loading: authLoading } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [resetLoading, setResetLoading] = useState(false);

  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { identifier: '', password: '' },
  });

  if (!authLoading && session) {
    return <Navigate to="/" replace />;
  }

  const onSubmit = async (values: LoginForm) => {
    setServerError(null);
    setResetMessage(null);
    const email = resolveAuthEmail(values.identifier);
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password: values.password,
    });
    if (error) {
      setServerError('Credenciales inválidas o usuario inactivo. Verifica tu DNI/correo y contraseña.');
    }
  };

  const handlePasswordReset = async () => {
    setServerError(null);
    setResetMessage(null);
    const identifier = getValues('identifier').trim();
    if (!identifier || !identifier.includes('@')) {
      setServerError(
        'Para recuperar contraseña por correo, ingresa un email válido o solicita al Propietario restablecer tu clave.'
      );
      return;
    }
    setResetLoading(true);
    const { error } = await supabase.auth.resetPasswordForEmail(identifier, {
      redirectTo: `${window.location.origin}/login`,
    });
    setResetLoading(false);
    if (error) {
      setServerError('No se pudo enviar el enlace de recuperación. Intenta nuevamente.');
      return;
    }
    setResetMessage('Si el correo existe, recibirás instrucciones para restablecer tu contraseña.');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-3 flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-base font-bold text-white">
              N
            </div>
            <div>
              <CardTitle>Noma Gestión Comercial</CardTitle>
              <CardDescription>Acceso autorizado por membresía</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <div>
              <label htmlFor="identifier" className="mb-1.5 block text-sm font-medium text-slate-700">
                DNI o Correo electrónico
              </label>
              <Input
                id="identifier"
                type="text"
                autoComplete="username"
                placeholder="Ej. 72730416"
                {...register('identifier')}
              />
              {errors.identifier ? (
                <p className="mt-1 text-xs text-rose-600">{errors.identifier.message}</p>
              ) : null}
            </div>

            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-slate-700">
                Contraseña
              </label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                placeholder="••••••••"
                {...register('password')}
              />
              {errors.password ? (
                <p className="mt-1 text-xs text-rose-600">{errors.password.message}</p>
              ) : null}
            </div>

            {serverError ? (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                {serverError}
              </div>
            ) : null}

            {resetMessage ? (
              <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700">
                {resetMessage}
              </div>
            ) : null}

            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Ingresando...
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" />
                  Iniciar sesión
                </>
              )}
            </Button>

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={resetLoading}
                onClick={() => void handlePasswordReset()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {resetLoading ? 'Enviando...' : 'Recuperar contraseña'}
              </button>
              <span className="text-[11px] text-slate-400">PEN · America/Lima</span>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
