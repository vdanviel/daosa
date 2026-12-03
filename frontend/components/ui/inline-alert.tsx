import * as React from 'react';
import { AlertCircle, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface InlineAlertProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Mensagem de erro/aviso. Não renderiza nada quando vazia. */
  message?: string | null;
  /** Ícone à esquerda (lucide). Padrão: AlertCircle. */
  icon?: LucideIcon;
}

/**
 * Aviso padrão FORA de formulários (tela sem <form>).
 * Substitui toasts de erro/aviso: mostra a mensagem inline na própria tela.
 */
const InlineAlert = React.forwardRef<HTMLDivElement, InlineAlertProps>(
  ({ message, icon: Icon = AlertCircle, className, ...props }, ref) => {
    if (!message) return null;

    return (
      <div
        ref={ref}
        role="alert"
        className={cn('bg-red-500 p-3 flex flex-row gap-3 items-center w-full', className)}
        {...props}
      >
        <Icon className="h-5 w-5 shrink-0 text-white" />
        <p className="text-white font-bold text-[20px]">{message}</p>
      </div>
    );
  }
);
InlineAlert.displayName = 'InlineAlert';

export { InlineAlert };
