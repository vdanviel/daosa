import * as React from 'react';

import { cn } from '@/lib/utils';

export interface FormErrorProps extends React.HTMLAttributes<HTMLParagraphElement> {
  /** Mensagem de erro/aviso. Não renderiza nada quando vazia. */
  message?: string | null;
}

/**
 * Aviso padrão DENTRO de formulários.
 * Substitui toasts de erro/aviso: mostra a mensagem no próprio formulário.
 */
const FormError = React.forwardRef<HTMLParagraphElement, FormErrorProps>(
  ({ message, className, ...props }, ref) => {
    if (!message) return null;

    return (
      <p
        ref={ref}
        role="alert"
        className={cn(
          'rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive',
          className
        )}
        {...props}
      >
        {message}
      </p>
    );
  }
);
FormError.displayName = 'FormError';

export { FormError };
