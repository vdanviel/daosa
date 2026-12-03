'use client';

import { useEffect, useState } from 'react';
import { Loader2, MessageCircle } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError, type Channel } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { launchWhatsappSignup } from '@/lib/meta-signup';
import { cn } from '@/lib/utils';

/**
 * CARD "CANAIS:" — seleção única de canal do agente.
 *
 * Carrega os canais de `GET /channel/all` e os exibe como tags (ícone +
 * nome). A tag selecionada é o `channel_id` enviado no register/update.
 *
 * Os canais `whatsapp` e `discord` são especiais: só são selecionáveis com a
 * integração correspondente conectada (`GET /integration/user?provider=...`).
 * Sem integração, o clique abre um modal explicativo. Para WhatsApp usa-se o
 * Embedded Signup (popup); para Discord usa-se o fluxo OAuth2 padrão (redirect).
 *
 * Nada de conexão acontece só ao abrir o modal: só quando o usuário clica em
 * "Conectar". No WhatsApp, 1º `POST /whatsapp/connect` e, se der certo,
 * 2º `POST /whatsapp/callback`.
 */

/** Canais que exigem integração conectada antes de poderem ser escolhidos. */
type ConnectableProvider = 'whatsapp' | 'discord';

/** Estado da integração do provider no usuário. */
type ConnectionStatus = 'loading' | 'connected' | 'disconnected';

export function ChannelPicker({
  value: selectedChannelId,
  onChange: onChannelChange,
  returnPath,
  resumeData,
  initialChannel,
}: {
  /** `channel_id` selecionado (`''` = nenhum). */
  value: string;
  onChange: (channelId: string) => void;
  /** Caminho de retorno usado no fluxo OAuth do Discord (padrão: URL atual). */
  returnPath?: string;
  /** Dados de texto do agente digitados antes de conectar o Discord (repostos no callback). */
  resumeData?: Record<string, string>;
  /** Canal a pré-selecionar ao voltar do Discord (ex.: 'discord'). */
  initialChannel?: string;
}) {
  const { user } = useAuth();

  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Canais cujo `icon_url` falhou ao carregar — caem no ícone padrão. */
  const [brokenIconIds, setBrokenIconIds] = useState<number[]>([]);

  /** Integração WhatsApp/Meta do usuário. */
  const [whatsappStatus, setWhatsappStatus] = useConnectionStatus('whatsapp', user?.id);
  /** Integração Discord do usuário. */
  const [discordStatus] = useConnectionStatus('discord', user?.id);

  /** Modal explicativo exibido quando ainda não há integração (WhatsApp ou Discord). */
  const [isConnectDialogOpen, setIsConnectDialogOpen] = useState(false);
  /** Qual provider o modal está a tratar. */
  const [connectDialogProvider, setConnectDialogProvider] = useState<ConnectableProvider | null>(null);
  /** Conexão em andamento (botões travados, spinner). */
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectDialogError, setConnectDialogError] = useState<string | null>(null);

  // Carrega os canais e remove possíveis linhas duplicadas do banco
  // (mesmo `id` repetido), que faziam cada tag aparecer várias vezes na tela.
  useEffect(() => {
    let isActive = true;

    api.channel
      .all()
      .then((fetchedChannels) => {
        if (!isActive) return;
        const uniqueChannels = Array.from(
          new Map(
            (Array.isArray(fetchedChannels) ? fetchedChannels : []).map((channel) => [String(channel.id), channel])
          ).values()
        );
        setChannels(uniqueChannels);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!isActive) return;
        setLoadError(error instanceof ApiError ? error.message : 'Falha ao carregar os canais.');
      });

    return () => {
      isActive = false;
    };
  }, []);

  // Volta do consentimento do Discord: já deixa o canal Discord selecionado,
  // só quando o usuário não escolheu outro canal ainda.
  useEffect(() => {
    if (initialChannel !== 'discord') return;
    if (selectedChannelId) return; // já tem canal selecionado, não sobrescreve
    if (!channels) return;

    const discordChannel = channels.find((channel) => channel.type === 'discord');
    if (discordChannel) onChannelChange(String(discordChannel.id));
  }, [initialChannel, channels, selectedChannelId]);

  const handleChannelClick = (channel: Channel) => {
    // Canais que não exigem integração especial: seleciona direto.
    if (channel.type !== 'whatsapp' && channel.type !== 'discord') {
      onChannelChange(String(channel.id));
      return;
    }

    const connectionStatus = channel.type === 'whatsapp' ? whatsappStatus : discordStatus;

    // Ainda carregando a integração: não dá para decidir, espera responder.
    if (connectionStatus === 'loading') return;

    // Conectado: seleciona. Não conectado: abre o modal explicativo.
    if (connectionStatus === 'connected') {
      onChannelChange(String(channel.id));
      return;
    }

    setConnectDialogError(null);
    setConnectDialogProvider(channel.type);
    setIsConnectDialogOpen(true);
  };

  const closeConnectDialog = () => {
    setIsConnectDialogOpen(false);
    setConnectDialogProvider(null);
  };

  /**
   * WhatsApp Embedded Signup.
   * Só dispara no clique do "Conectar":
   *   1. `POST /whatsapp/connect` → cria/atualiza `processing` e devolve `connect_code`.
   *   2. Popup da Meta (`FB.login`).
   *   3. `POST /whatsapp/callback` → ativa a integração. Só roda se o 1º e o popup derem certo.
   */
  const connectWhatsapp = async () => {
    setIsConnecting(true);
    setConnectDialogError(null);

    try {
      // 1º endpoint
      const { connect_code } = await api.whatsapp.connect();

      const assets = await launchWhatsappSignup();

      // Cliente fechou o popup: fecha sem selecionar nada e sem ir pro 2º endpoint.
      if (!assets) {
        setIsConnectDialogOpen(false);
        return;
      }

      // 2º endpoint
      await api.whatsapp.callback({ connect_code, ...assets });

      setWhatsappStatus('connected');
      closeConnectDialog();

      const whatsappChannel = channels?.find((channel) => channel.type === 'whatsapp');
      if (whatsappChannel) onChannelChange(String(whatsappChannel.id));
    } catch (error) {
      setConnectDialogError(
        error instanceof ApiError
          ? error.message
          : (error as Error)?.message || 'Falha ao conectar com o Facebook.'
      );
    } finally {
      setIsConnecting(false);
    }
  };

  /** Discord OAuth2: `POST /discord/connect` devolve o link; redireciona pra autorizar o bot. */
  const connectDiscord = async () => {
    setIsConnecting(true);
    setConnectDialogError(null);

    try {
      // O return_path preserva a página atual para o backend redirecionar de volta.
      // Os dados de texto do agente vão junto para o backend devolvê-los no callback.
      const discordReturnPath = returnPath ?? window.location.pathname + window.location.search;
      const { d_consent_link } = await api.discord.connect({ ...resumeData, return_path: discordReturnPath });

      if (!d_consent_link) {
        throw new Error('Link de consentimento não retornado pelo backend.');
      }

      window.location.href = d_consent_link;
    } catch (error) {
      setConnectDialogError(
        error instanceof ApiError
          ? error.message
          : (error as Error)?.message || 'Falha ao iniciar conexão com Discord.'
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const handleConfirmConnect = async () => {
    if (!connectDialogProvider || isConnecting) return;
    if (connectDialogProvider === 'whatsapp') return connectWhatsapp();
    if (connectDialogProvider === 'discord') return connectDiscord();
  };

  return (
    <>
      <div className="rounded-lg border border-border/60 bg-background/60 p-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Canais:
        </div>

        {loadError ? (
          <p className="text-xs text-destructive">{loadError}</p>
        ) : !channels ? (
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-8 w-36 rounded-full" />
            <Skeleton className="h-8 w-32 rounded-full" />
          </div>
        ) : channels.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nenhum canal disponível.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {channels.map((channel) => {
              const isSelected = String(channel.id) === selectedChannelId;
              // Registro anterior à coluna `icon_url` guarda o ícone dentro de `config`.
              const iconUrl = brokenIconIds.includes(channel.id)
                ? null
                : channel.icon_url || channel.config?.icon_url || null;
              // Apaga a logo enquanto a conta não está conectada.
              const isIconDimmed =
                (channel.type === 'whatsapp' && whatsappStatus === 'disconnected') ||
                (channel.type === 'discord' && discordStatus === 'disconnected');

              return (
                <button
                  key={channel.id}
                  type="button"
                  onClick={() => handleChannelClick(channel)}
                  aria-pressed={isSelected}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isSelected
                      ? 'border-primary bg-secondary font-medium text-secondary-foreground'
                      : 'border-border/60 text-muted-foreground hover:border-primary/50 hover:text-foreground'
                  )}
                >
                  {iconUrl ? (
                    <img
                      src={channelIconSrc(iconUrl)}
                      alt=""
                      aria-hidden="true"
                      className={cn('h-4 w-4 shrink-0 object-contain', isIconDimmed && 'opacity-40')}
                      onError={() => setBrokenIconIds((prev) => [...prev, channel.id])}
                    />
                  ) : (
                    <MessageCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
                  )}
                  <span className="max-w-40 truncate">{channel.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {isConnectDialogOpen && (
        <ChannelConnectDialog
          provider={connectDialogProvider}
          isOpen={isConnectDialogOpen}
          isConnecting={isConnecting}
          error={connectDialogError}
          onConfirm={handleConfirmConnect}
          onClose={closeConnectDialog}
        />
      )}
    </>
  );
}

/** Estado da integração de um provider, com o setter pra refletir conexão feita à mão. */
function useConnectionStatus(provider: ConnectableProvider, userId: string | undefined) {
  const [status, setStatus] = useState<ConnectionStatus>('loading');

  useEffect(() => {
    if (!userId) return;
    let isActive = true;

    api.integration
      .byProvider(provider)
      .then((integration) => {
        if (isActive) setStatus(integration?.status === 'active' ? 'connected' : 'disconnected');
      })
      .catch(() => {
        if (isActive) setStatus('disconnected');
      });

    return () => {
      isActive = false;
    };
  }, [provider, userId]);

  return [status, setStatus] as const;
}

/** Modal explicativo exibido quando ainda não há integração (WhatsApp ou Discord). */
function ChannelConnectDialog({
  provider,
  isOpen,
  isConnecting,
  error,
  onConfirm,
  onClose,
}: {
  provider: ConnectableProvider | null;
  isOpen: boolean;
  isConnecting: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const isWhatsapp = provider === 'whatsapp';
  const title = isWhatsapp ? 'Conectar ao WhatsApp Business' : 'Conectar ao Discord';
  const description = isWhatsapp
    ? 'Sua conta ainda não está conectada ao Facebook Business.'
    : 'Sua conta ainda não está conectada ao Discord.';
  const helperText = isWhatsapp
    ? 'Ao continuar, um popup do Facebook abre para entrar na conta, escolher ou criar a conta do WhatsApp Business e aceitar as permissões.'
    : 'Ao continuar, você será redirecionado para o Discord para autorizar o bot.';
  const connectButtonLabel = isWhatsapp ? 'Conectar ao Facebook' : 'Conectar ao Discord';

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => { if (!open) onClose(); }}
    >
      {/* z-[60] para o aviso ficar por cima do modal de edição do agente. */}
      <DialogContent className="z-[60] sm:max-w-md">
        <DialogHeader className="text-center">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{helperText}</p>
        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive text-center">
            {error}
          </p>
        )}
        <DialogFooter className="flex items-center flex-row justify-center pt-4 gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={isConnecting}>
            Cancelar
          </Button>
          <Button type="button" onClick={onConfirm} disabled={isConnecting}>
            {isConnecting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {connectButtonLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * `icon_url` relativo (ex.: `/public/images/...`) é estático do backend e não
 * existe no SPA — passa pelo proxy `/api` para não responder 404.
 */
function channelIconSrc(iconUrl: string) {
  return iconUrl.startsWith('/') ? `/api${iconUrl}` : iconUrl;
}
