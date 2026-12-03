import Env from '../util/Env.js';
import { putServiceErrorLog } from './aws/s3.js';

function graphUrl(path, query = {}) {
  const url = new URL(`https://graph.facebook.com/${Env.getMetaGraphVersion()}${path}`);

  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }

  return url;
}

async function graph(path, { method = 'GET', token, query = {}, body } = {}) {
  const response = await fetch(graphUrl(path, query), {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(method !== 'GET' && { 'Content-Type': 'application/json' })
    },
    ...(method !== 'GET' && { body: body !== undefined ? JSON.stringify(body) : JSON.stringify({}) })
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok || payload?.error) {
    const error = new Error(payload?.error?.message || `Graph API respondeu ${response.status}.`);
    error.status = response.status === 401 || response.status === 403 ? 403 : 400;
    error.meta = payload?.error ?? null;
    throw error;
  }

  return payload;
}

async function exchangeBusinessToken(code) {
  let payload;

  try {
    payload = await graph('/oauth/access_token', {
      query: {
        client_id: Env.getMetaAppId(),
        client_secret: Env.getMetaAppSecret(),
        code
      }
    });
  } catch (error) {
    await putServiceErrorLog(`exchange-business-token${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_CODE_INVALID';
    error.message = 'O código do Facebook expirou ou já foi usado. Tente conectar novamente.';
    throw error;
  }

  if (!payload?.access_token) {
    const error = new Error('A Meta não devolveu um token para esse código.');
    error.status = 400;
    error.code = 'WHATSAPP_CODE_INVALID';
    throw error;
  }

  return payload.access_token;
}

async function fetchWaba(wabaId, token) {
  try {
    return await graph(`/${wabaId}`, { token, query: { fields: 'name' } });
  } catch (error) {
    await putServiceErrorLog(`fetch-waba${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_ASSET_UNAUTHORIZED';
    error.message = 'O token recebido não deu acesso a essa conta do WhatsApp Business.';
    throw error;
  }
}

async function fetchPhoneNumber(phoneNumberId, token) {
  try {
    return await graph(`/${phoneNumberId}`, {
      token,
      query: { fields: 'display_phone_number,verified_name,quality_rating' }
    });
  } catch (error) {
    await putServiceErrorLog(`fetch-phone-number${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_ASSET_UNAUTHORIZED';
    error.message = 'O token recebido não deu acesso a esse número de telefone.';
    throw error;
  }
}

async function subscribeApp(wabaId, token) {
  try {
    return await graph(`/${wabaId}/subscribed_apps`, {
      method: 'POST',
      token
    });
  } catch (error) {
    await putServiceErrorLog(`subscribe-app${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_SUBSCRIBE_APP_FAILED';
    error.message = 'Não foi possível inscrever o aplicativo na conta do WhatsApp Business.';
    throw error;
  }
}

async function registerPhoneNumber(phoneNumberId, token, pin) {
  try {
    return await graph(`/${phoneNumberId}/register`, {
      method: 'POST',
      token,
      body: { messaging_product: 'whatsapp', pin }
    });
  } catch (error) {

    if (error?.message?.includes('133016')) {
      console.warn('Rate limit de registro atingido (#133016), prosseguindo pois o número já foi registrado antes.');
      return { success: true, alreadyConnected: true };
    }
    await putServiceErrorLog(`register-phone-number${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_REGISTER_FAILED';
    error.message = 'Não foi possível registrar o número de WhatsApp.';
    throw error;
  }
}

async function createMessageTemplateTest(wabaId, token) {

  try {

    //verifica se ja existe
    const existing = await graph(`/${wabaId}/message_templates`, {
      method: 'GET',
      token
    });

    const found = existing?.data?.find(
      (t) => t.name === "test" && t.language === "pt_BR"
    );

    if (found) {
      console.log("Template já existente reaproveitado:", found);
      return found;
    }

    // só cria se não existir
    let result = await graph(`/${wabaId}/message_templates`, {
      method: 'POST',
      token,
      body: {
        name: "confirmacao_atendimento_ativo",
        language: "pt_BR",
        category: "UTILITY",
        components: [
          {
            type: "BODY",
            text: "Olá! Seu canal de atendimento via WhatsApp foi ativado com sucesso. Responda esta mensagem se precisar de suporte."
          }
        ]
      }
    });

    return result;

  } catch (error) {
    await putServiceErrorLog(`create-test-message-template${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_CREATE_TEMPLATE_FAILED';
    error.message = 'Não foi possível criar o template de mensagem.';
    throw error;
  }
}


async function getTemplateMessageData(messageTemplateId, token) {
  try {
    return await graph(messageTemplateId, { token });
  } catch (error) {
    await putServiceErrorLog(`get-template-message-data${Date.now()}.log`, JSON.stringify(error, Object.getOwnPropertyNames(error), 2));
    error.code = 'WHATSAPP_GRAPH_ME_FAILED';
    error.message = 'Não foi possível obter informações do token.';
    throw error;
  }
}

export { graph, exchangeBusinessToken, fetchPhoneNumber, fetchWaba, subscribeApp, registerPhoneNumber, createMessageTemplateTest, getTemplateMessageData };
