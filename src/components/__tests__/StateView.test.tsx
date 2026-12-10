import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from '@/components/ui/StateView';

describe('StateView UI states', () => {
  it('renderiza LoadingState con rol status', () => {
    render(<LoadingState message="Cargando datos..." />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando datos...');
  });

  it('renderiza EmptyState con título y descripción', () => {
    render(<EmptyState title="Sin registros" description="Crea tu primer elemento." />);
    expect(screen.getByText('Sin registros')).toBeInTheDocument();
    expect(screen.getByText('Crea tu primer elemento.')).toBeInTheDocument();
  });

  it('renderiza ErrorState y ejecuta onRetry al pulsar Reintentar', () => {
    const onRetry = vi.fn();
    render(<ErrorState message="Fallo de red" onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Fallo de red');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renderiza ForbiddenState con rol alert', () => {
    render(<ForbiddenState />);
    expect(screen.getByRole('alert')).toHaveTextContent('Acceso restringido');
  });
});
