'use client';

import * as React from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api';
import { formatDate, cn } from "@/lib/utils";
import { InlineAlert } from '@/components/ui/inline-alert';
import { Loader2, Send, Trash2, HelpCircle } from 'lucide-react';

/* -------------------------------------------------------------------------- */
/*                                   Tipos                                    */
/* -------------------------------------------------------------------------- */

type BaseIntegration = {
  id: number;
  user_id: number;
  channel_id: number | null;
  label: string;
  icon_url: string;
  auth_type: string;
  status: 'active' | 'inactive' | 'error' | string;
  created_at: string;
  updated_at: string;
};

export type WhatsappMetadata = {
  waba_id: string;
  waba_name: string;
  verified_name: string;
  quality_rating: string;
  phone_number_id: string;
  display_phone_number: string;
  pin_registered_phone_code?: string;
  connected_at: string;
};

export type GoogleMetadata = {
  g_user_data?: {
    scope?: string;
    id_token?: string;
    token_type?: string;
  };
};

export type DiscordMetadata = {
  bot_guilds?: Array<{ id: string; name?: string } | string>;
  connected_at?: string;
};

export type Integration =
  | (BaseIntegration & { provider: 'whatsapp'; metadata: WhatsappMetadata })
  | (BaseIntegration & { provider: 'google'; metadata: GoogleMetadata })
  | (BaseIntegration & { provider: 'discord'; metadata: DiscordMetadata });

type IntegrationInfoDialogProps = {
  integration: Integration | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleteRequest?: (provider: string) => void;
};

type InfoItem = { label: string; value: React.ReactNode };

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

/** Lê apenas o payload público do id_token (JWT) para pegar nome/email/foto. */
function decodeJwtPayload(
  token?: string
): { email?: string; name?: string; picture?: string } | null {
  if (!token) return null;
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
        .join('')
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const GOOGLE_SCOPE_LABELS: Record<string, string> = {
  'https://www.googleapis.com/auth/drive.readonly': 'Google Drive (somente leitura)',
  'https://www.googleapis.com/auth/userinfo.email': 'Endereço de e-mail',
  'https://www.googleapis.com/auth/userinfo.profile': 'Perfil básico',
  openid: 'Identificação (OpenID)',
};

const STATUS_LABELS: Record<string, { text: string; className: string }> = {
  active: { text: 'Ativa', className: 'bg-green-100 text-green-700' },
  inactive: { text: 'Inativa', className: 'bg-gray-100 text-gray-700' },
  error: { text: 'Com erro', className: 'bg-red-100 text-red-700' },
};

/* -------------------------------------------------------------------------- */
/*                         Conteúdo específico por provider                   */
/* -------------------------------------------------------------------------- */

function WhatsappContent({ metadata }: { metadata: WhatsappMetadata }) {
  const [testNumber, setTestNumber] = React.useState('');
  const [sending, setSending] = React.useState(false);
  /** Erro/aviso do envio de mensagem de teste, exibido inline. */
  const [testError, setTestError] = React.useState<string | null>(null);
  const [templateStatus, setTemplateStatus] = React.useState<{
    exists: boolean;
    status?: string;
    loading: boolean;
  }>({ exists: false, loading: true });

  React.useEffect(() => {
    const checkTemplate = async () => {
      try {
        const result = await api.whatsapp.verifyTemplate();
        setTemplateStatus({
          exists: result.data?.exists ?? false,
          status: result.data?.status,
          loading: false
        });
      } catch {
        setTemplateStatus({ exists: false, loading: false });
      }
    };
    checkTemplate();
  }, []);

  const handleSendTest = async () => {
    setTestError(null);
    if (!testNumber.trim()) {
      setTestError('Digite um número de telefone.');
      return;
    }
    setSending(true);
    try {
      await api.whatsapp.sendTemplate({
        phone_number_id: metadata.phone_number_id,
        to: testNumber.replace(/\D/g, ''),
        language_code: 'pt_BR',
      });
      setTestNumber('');
    } catch (err: any) {
      setTestError(err instanceof ApiError ? err.message : 'Falha ao enviar mensagem de teste.');
    } finally {
      setSending(false);
    }
  };

  const getStatusConfig = () => {
    if (templateStatus.loading) {
      return { className: 'text-muted-foreground', label: 'Verificando...' };
    }
    if (!templateStatus.exists) {
      return { className: 'text-destructive', label: 'Template não criado' };
    }
    switch (templateStatus.status) {
      case 'APPROVED':
        return { className: 'text-green-600', label: 'Aprovado' };
      case 'PENDING':
        return { className: 'text-yellow-600', label: 'Pendente de aprovação' };
      case 'REJECTED':
        return { className: 'text-destructive', label: 'Rejeitado' };
      default:
        return { className: 'text-muted-foreground', label: templateStatus.status || 'Desconhecido' };
    }
  };

  const statusClassName = getStatusConfig().className;
  const statusLabel = getStatusConfig().label;

  const items: InfoItem[] = [
    { label: 'Nome verificado', value: metadata.verified_name },
    { label: 'Número', value: metadata.display_phone_number },
    { label: 'Conta WhatsApp Business', value: metadata.waba_name },
    { label: 'WABA ID', value: <Mono>{metadata.waba_id}</Mono> },
    { label: 'Phone number ID', value: <Mono>{metadata.phone_number_id}</Mono> },
    {
      label: 'PIN de verificação',
      value: metadata.pin_registered_phone_code ? (
        <Mono>{metadata.pin_registered_phone_code}</Mono>
      ) : (
        'N/A'
      ),
    },
    { label: 'Conectado em', value: formatDate(metadata.connected_at) },
  ];

  return (
    <div className="grid grid-cols-1 gap-4">
      <InfoList items={items} />
      <div className="border-t pt-4">
        <div className="flex items-center justify-between mb-3">
          <p className="text-sm font-medium">Enviar mensagem de teste</p>
          <div className="flex items-center gap-1.5">
            <span className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium', statusClassName)}>
              {statusLabel}
            </span>
            <TooltipProvider delayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="text-muted-foreground cursor-help hover:text-foreground transition-colors"
                    aria-label="Status do template de teste no WhatsApp"
                  >
                    <HelpCircle className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-[16rem] whitespace-normal text-xs leading-relaxed">
                  Status do template de testes no WhatsApp:
                  <br />
                  <span className="font-medium">Aprovado</span> = pronto para uso
                  <br />
                  <span className="font-medium">Pendente</span> = aguardando revisão da Meta
                  <br />
                  <span className="font-medium">Rejeitado</span> = precisa recriar
                  <br />
                  <span className="font-medium">Não criado</span> = reconecte o WhatsApp
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          Envia mensagem de teste em template para o número informado.
        </p>
        <div className="flex gap-2">
          <Input
            placeholder="5511999999999"
            value={testNumber}
            onChange={(e) => setTestNumber(e.target.value)}
            disabled={sending}
            className="flex-1"
            maxLength={15}
          />
          <Button
            size="sm"
            onClick={handleSendTest}
            disabled={sending || !testNumber.trim()}
          >
            {sending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4" />
                Enviando...
              </>
            ) : (
              <>
                <Send className="mr-2 h-4 w-4" />
                Enviar
              </>
            )}
          </Button>
        </div>
        <InlineAlert message={testError} className="mt-2" />
      </div>
    </div>
  );
}

function GoogleContent({ metadata }: { metadata: GoogleMetadata }) {
  const user = decodeJwtPayload(metadata.g_user_data?.id_token);
  const scopes = metadata.g_user_data?.scope?.split(' ').filter(Boolean) ?? [];

  return (
    <div className="grid grid-cols-1 gap-4">
      {user && (
        <div className="flex items-center gap-3 rounded-lg border p-3">
          {user.picture && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={user.picture}
              alt={user.name ?? 'Avatar'}
              referrerPolicy="no-referrer"
              className="h-10 w-10 rounded-full"
            />
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{user.name}</p>
            <p className="truncate text-sm text-muted-foreground">{user.email}</p>
          </div>
        </div>
      )}

      <div>
        <p className="mb-2 text-sm font-medium">Permissões concedidas</p>
        {scopes.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma permissão registrada.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-1.5">
            {scopes.map((scope) => (
              <li
                key={scope}
                className="rounded-md bg-muted px-2.5 py-1.5 text-sm"
              >
                {GOOGLE_SCOPE_LABELS[scope] ?? scope}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function DiscordContent({ metadata }: { metadata: DiscordMetadata }) {
  const guilds = metadata.bot_guilds ?? [];

  return (
    <div className="grid grid-cols-1 gap-4">
      <InfoList
        items={[{ label: 'Conectado em', value: formatDate(metadata.connected_at) }]}
      />

      <div>
        <p className="mb-2 text-sm font-medium">
          Servidores com o bot ({guilds.length})
        </p>
        {guilds.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            O bot ainda não foi adicionado a nenhum servidor.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-1.5">
            {guilds.map((guild) => {
              const id = typeof guild === 'string' ? guild : guild.id;
              const name = typeof guild === 'string' ? guild : guild.name ?? guild.id;
              return (
                <li key={id} className="rounded-md bg-muted px-2.5 py-1.5 text-sm">
                  {name}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                               UI reutilizável                              */
/* -------------------------------------------------------------------------- */

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="break-all font-mono text-xs">{children}</span>;
}

function InfoList({ items }: { items: InfoItem[] }) {
  return (
    <dl className="grid grid-cols-1 gap-3">
      {items.map((item) => (
        <div
          key={item.label}
          className="grid grid-cols-1 gap-0.5 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-3"
        >
          <dt className="text-sm text-muted-foreground">{item.label}</dt>
          <dd className="min-w-0 text-sm">{item.value || 'N/A'}</dd>
        </div>
      ))}
    </dl>
  );
}

/* -------------------------------------------------------------------------- */
/*                                 Componente                                 */
/* -------------------------------------------------------------------------- */

export function IntegrationInfoDialog({
  integration,
  open,
  onOpenChange,
  onDeleteRequest,
}: IntegrationInfoDialogProps) {
  if (!integration) return null;

  const status = STATUS_LABELS[integration.status] ?? {
    text: integration.status,
    className: 'bg-gray-100 text-gray-700',
  };

  const renderContent = () => {
    switch (integration.provider) {
      case 'whatsapp':
        return <WhatsappContent metadata={integration.metadata} />;
      case 'google':
        return <GoogleContent metadata={integration.metadata} />;
      case 'discord':
        return <DiscordContent metadata={integration.metadata} />;
      default:
        return null;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto overflow-x-hidden">
        <DialogHeader>
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={ api.baseUrl + "/" + integration.icon_url}
              alt={integration.provider}
              className="h-10 w-10 object-contain"
            />
            <div className="min-w-0 text-left">
              <DialogTitle className="truncate">{integration.label}</DialogTitle>
              <DialogDescription className="mt-1 flex items-center gap-2">
                <span className="capitalize">{integration.provider}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.className}`}
                >
                  {status.text}
                </span>
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {renderContent()}

        <div className="flex items-center justify-between border-t pt-3">
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => {
              onDeleteRequest?.(integration.provider);
              onOpenChange(false);
            }}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            Deletar
          </Button>
          <div className="text-xs text-muted-foreground">
            Criada em {formatDate(integration.created_at)}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}