import { graph } from '../../connection/meta.js';

async function sendTemplateMessage(phoneNumberId, accessToken, to, templateName, languageCode = 'en_US') {
  return graph(`/${phoneNumberId}/messages`, {
    method: 'POST',
    token: accessToken,
    body: {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode }
      }
    }
  });
}

export { sendTemplateMessage };